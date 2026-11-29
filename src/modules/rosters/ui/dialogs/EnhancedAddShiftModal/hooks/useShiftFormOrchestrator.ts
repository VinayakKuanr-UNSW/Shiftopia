/**
 * useShiftFormOrchestrator
 *
 * Owns all business logic for the EnhancedAddShiftModal:
 *   - form setup + watchers
 *   - context resolution (UUID lookup from names)
 *   - read-only & lock rules
 *   - step navigation wiring
 *   - compliance lifecycle (v2 engine)
 *   - create / update submission
 *
 * The modal component itself becomes a pure rendering layer that
 * spreads these values into its JSX.
 */

import { ORD_CYCLE_ANCHOR_DEFAULT, ORD_CYCLE_WEEKS_DEFAULT } from '@/modules/compliance/ordinary-hours-cycle';
import { useState, useEffect, useMemo, useCallback } from 'react';
// Deep import: `from 'lodash'` pulls the whole CJS bundle, which Rollup cannot
// tree-shake and then hoists into the EAGER entry chunk (72 KB) because
// recharts also depends on it. This module path is ~5 KB and stays in this
// lazy modal's own chunk.
import isEqual from 'lodash/isEqual';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { format, startOfDay, parse } from 'date-fns';
import { useToast } from '@/modules/core/hooks/use-toast';
import { useScopeFilter } from '@/platform/auth/useScopeFilter';
import { useQueryClient } from '@tanstack/react-query';
import { useCreateShift, useUpdateShift, useUnpublishShift } from '@/modules/rosters/state/useRosterShifts';
import { shiftKeys, rosterKeys } from '@/modules/rosters/api/queryKeys';
import { applyShiftOp } from '@/modules/rosters/api/shifts.api';
import { mapShiftOpResultToUx, type ShiftOpResult } from '@/modules/rosters/domain/shift-ops.contract';
import { formatInTimezone, parseZonedDateTime, todayISO } from '@/modules/core/lib/date.utils';
import { getShiftDayType } from '@/modules/core/lib/holidays';
import { useJurisdiction } from '@/modules/core/hooks/useJurisdiction';
import { venueZone } from '@/modules/core/lib/venue';
import { isValidUuid } from '@/modules/rosters/domain/shift.entity';
import { useShiftGroupStore } from '@/modules/shift-groups/state/shiftGroupStore';
import { calculateShiftLength, defaultShiftLevel, isDateInPast, isShiftStarted, newShiftStartRefusal } from '../utils';
import { formSchema, FormValues, EnhancedAddShiftModalProps, ShiftContext } from '../types';
import { useShiftFormData } from './useShiftFormData';
import { useHardValidation } from './useHardValidation';
import { useComplianceRunner } from './useComplianceRunner';
import type { V8OrchestratorInput } from '@/modules/compliance/v8/orchestrator/types';
import { evaluateShiftShape, requiredMinEngagementMinutes, DEFAULT_SHAPE_CONFIG, breakSpanMinutes } from '@/modules/compliance/shape';
import { isSecurityRoleName } from '@/modules/compliance/security-role';
import { initialTargetEmploymentType } from '@/modules/core/model/employment.types';
import { daysFromTemplateDay } from '../components/TemplateDaySelect';
import { useCompliancePanel } from '@/modules/compliance/ui/useCompliancePanel';
import { fetchV8EmployeeContext } from '@/modules/compliance/employee-context';
import { getAvailabilityView } from '@/modules/availability/api/availability-view.api';
import { parseScheduledBreaks } from '@/modules/rosters/domain/break-items';

// ---------------------------------------------------------------------------
// Hook
// ---------------------------------------------------------------------------

export function useShiftFormOrchestrator({
    isOpen,
    onClose,
    onSuccess,
    context,
    isTemplateMode = false,
    editMode = false,
    existingShift,
    onShiftCreated,
    lockedFields,
}: EnhancedAddShiftModalProps) {
    const safeContext = context ?? {};
    const { toast } = useToast();
    // The venue the shift is for: its zone (wall clock ↔ instant) and holiday
    // jurisdiction. The database re-stamps the zone from the organization.
    const venueOrgId = existingShift?.organization_id ?? safeContext.organizationId;
    const venueTz = venueZone(venueOrgId);

    const resolveGroupSystemKey = (ctx: typeof context): string | null | undefined => {
        if (ctx?.groupId && isValidUuid(ctx.groupId)) {
            const grp = useShiftGroupStore.getState().index.byId.get(ctx.groupId);
            if (grp) return grp.systemKey;
        }
        return ctx?.group_type || ctx?.groupName?.toLowerCase().replace(/\s+/g, '_');
    };

    /** See `initialTargetEmploymentType`: the Office group starts as FT. */
    const defaultTargetFor = (ctx: typeof context) => initialTargetEmploymentType(
        ctx?.targetEmploymentType,
        resolveGroupSystemKey(ctx),
    );
    const { scopeTree } = useScopeFilter('managerial');
    const queryClient = useQueryClient();

    // ── Mutations ────────────────────────────────────────────────────────────
    const createShiftMutation = useCreateShift();
    const updateShiftMutation = useUpdateShift();
    const isLoading = createShiftMutation.isPending || updateShiftMutation.isPending;

    // ── Local UI state ───────────────────────────────────────────────────────
    const [showCancelConfirm, setShowCancelConfirm] = useState(false);
    const [selectedRosterId, setSelectedRosterId] = useState<string>(safeContext.rosterId || '');

    // ── Compliance state ─────────────────────────────────────────────────────
    const [complianceHasRun, setComplianceHasRun] = useState(false);
    const [complianceResults, setComplianceResults] = useState<Record<string, any>>({});

    // Stable setter with equality guard (takes full results map)
    const setComplianceResultsWithGuard = useCallback((results: Record<string, any>) => {
        setComplianceResults(prev => {
            if (isEqual(prev, results)) return prev;
            return results;
        });
    }, []);

    // ── Form ─────────────────────────────────────────────────────────────────
    const form = useForm<FormValues>({
        resolver: zodResolver(formSchema),
        defaultValues: {
            paid_break_minutes: undefined,
            break_start: undefined,
            break_end: undefined,
            unpaid_breaks: [],
            timezone: venueTz,
            assigned_employee_id: safeContext.employeeId || null,
            required_skills: [],
            required_licenses: [],
            event_ids: [],
            notes: '',
            group_type: (isTemplateMode
                ? (safeContext.group_type || safeContext.groupName?.toLowerCase().replace(/\s+/g, '_') || '')
                : (safeContext.groupId || safeContext.group_type || '')) as FormValues['group_type'],
            sub_group_name: isTemplateMode
                ? (safeContext.sub_group_name || safeContext.subGroupName || '')
                : (safeContext.subGroupId || safeContext.sub_group_name || safeContext.subGroupName || ''),
            // Never a default token: seeding e.g. 'Casual' would silently decide
            // who may work the shift, and the match is HARD. Only a caller that
            // has ALREADY decided (the Office group: full-time by definition)
            // supplies one; everywhere else this is undefined and the planner
            // must choose.
            target_employment_type: defaultTargetFor(safeContext),
            target_requires_flexible: false,
            // Deliberately undefined rather than null. `null` is the "every day"
            // wildcard and a legitimate choice, but it must be CHOSEN: it was
            // the silent default that left all 26 production template shifts
            // stamping onto every date in the range.
            day_of_week: undefined,
        },
    });

    // ── Watchers ─────────────────────────────────────────────────────────────
    const watchStart = form.watch('start_time');
    const watchEnd = form.watch('end_time');
    const watchBreakStart = form.watch('break_start');
    const watchBreakEnd = form.watch('break_end');
    const watchUnpaidBreaks = form.watch('unpaid_breaks');
    const watchPaidBreak = form.watch('paid_break_minutes');
    const watchV8RoleId = form.watch('role_id');
    const watchDayOfWeek = form.watch('day_of_week');
    const watchSkills = form.watch('required_skills');
    const watchLicenses = form.watch('required_licenses');
    const watchEmployeeId = form.watch('assigned_employee_id');
    const watchShiftDate = form.watch('shift_date');
    const watchRemLevel = form.watch('remuneration_level');
    const watchTimezone = form.watch('timezone') || venueTz;
    const watchGroup = form.watch('group_type');
    const watchSubGroupName = form.watch('sub_group_name');
    const watchIsTraining = form.watch('is_training');
    const watchTargetEmploymentType = form.watch('target_employment_type');
    const watchTargetRequiresFlexible = form.watch('target_requires_flexible');

    // ── Data hooks ───────────────────────────────────────────────────────────
    const {
        roles,
        remunerationLevels,
        employees,
        skills,
        licenses,
        events,
        rosters,
        availableGroups,
        rosterStructure,
        activeSubGroups,
        isLoadingData,
    } = useShiftFormData({
        isOpen,
        context: safeContext,
        editMode,
        existingShift,
        selectedRosterId,
        setSelectedRosterId,
        selectedV8RoleId: watchV8RoleId,
        selectedSkills: watchSkills,
        selectedLicenses: watchLicenses,
    });

    // ── Context resolution ───────────────────────────────────────────────────
    // Resolve group, subgroup, and owning sub-department from the live catalogue
    // (`availableGroups`) and scope tree.
    const resolvedContext = useMemo((): ShiftContext => {
        const orgId = safeContext.organizationId;
        const deptId = safeContext.departmentId || safeContext.departmentIds?.[0];
        const subDeptId = safeContext.subDepartmentId || safeContext.subDepartmentIds?.[0];

        const orgInfo = scopeTree?.organizations?.find(o => o.id === orgId);

        let matchedGroup = (watchGroup && availableGroups.find(g => g.id === watchGroup))
            || (isValidUuid(safeContext.groupId) ? availableGroups.find(g => g.id === safeContext.groupId) : undefined)
            || (safeContext.groupName
                ? availableGroups.find(g => g.name.trim().toLowerCase() === safeContext.groupName!.trim().toLowerCase())
                : undefined);

        const allSubGroups = availableGroups.flatMap(g => g.subGroups);
        let matchedSubGroup = (watchSubGroupName && matchedGroup?.subGroups.find(sg => sg.id === watchSubGroupName))
            || (isValidUuid(watchSubGroupName) ? allSubGroups.find(sg => sg.id === watchSubGroupName) : undefined)
            || (isValidUuid(safeContext.subGroupId) ? allSubGroups.find(sg => sg.id === safeContext.subGroupId) : undefined)
            || (watchSubGroupName && matchedGroup
                ? matchedGroup.subGroups.find(sg => sg.name.trim().toLowerCase() === watchSubGroupName.trim().toLowerCase())
                : undefined)
            || (safeContext.subGroupName && matchedGroup
                ? matchedGroup.subGroups.find(sg => sg.name.trim().toLowerCase() === safeContext.subGroupName!.trim().toLowerCase())
                : undefined);

        if (!matchedGroup && matchedSubGroup) {
            matchedGroup = availableGroups.find(g => g.subGroups.some(sg => sg.id === matchedSubGroup!.id));
        }

        const groupId = matchedGroup?.id
            || (isValidUuid(watchGroup) ? watchGroup : undefined)
            || (isValidUuid(safeContext.groupId) ? safeContext.groupId : undefined);
        const subGroupId = matchedSubGroup?.id
            || (isValidUuid(watchSubGroupName) ? watchSubGroupName : undefined)
            || (isValidUuid(safeContext.subGroupId) ? safeContext.subGroupId : undefined);

        // Composite FK `shifts_subgroup_scope_fkey` requires `shifts.sub_department_id`
        // to match `shift_subgroups.sub_department_id`. When a subgroup is selected in
        // a multi-sub-department view, stamp its owning sub-department (and derive its
        // parent department from `scopeTree` if needed).
        const effectiveSubDeptId = matchedSubGroup?.subDepartmentId || subDeptId || null;
        let effectiveDeptId = deptId || null;
        if (!effectiveDeptId && effectiveSubDeptId && orgInfo) {
            const parentDept = orgInfo.departments?.find(d =>
                d.subdepartments?.some(sd => sd.id === effectiveSubDeptId),
            );
            if (parentDept) effectiveDeptId = parentDept.id;
        }

        const effectiveDeptInfo = orgInfo?.departments?.find(d => d.id === effectiveDeptId);
        const effectiveSubDeptInfo = effectiveDeptInfo?.subdepartments?.find(sd => sd.id === effectiveSubDeptId);

        return {
            ...safeContext,
            organizationId: orgId,
            organizationName: orgInfo?.name || safeContext.organizationName,
            departmentId: effectiveDeptId ?? undefined,
            departmentName: effectiveDeptInfo?.name || (effectiveDeptId === null ? 'All Departments' : safeContext.departmentName),
            subDepartmentId: effectiveSubDeptId ?? undefined,
            subDepartmentName:
                matchedSubGroup?.subDepartmentName
                || effectiveSubDeptInfo?.name
                || (effectiveSubDeptId === null ? 'All Sub-Departments' : safeContext.subDepartmentName),
            groupId,
            groupName: matchedGroup?.name || safeContext.groupName,
            subGroupId,
            subGroupName: matchedSubGroup?.name || safeContext.subGroupName,
        };
    }, [scopeTree, availableGroups, safeContext, watchGroup, watchSubGroupName]);

    // ── Hard validation ──────────────────────────────────────────────────────
    const { hardValidation, employeeExistingShifts, studentVisaEnforcement, restGapAgreement8h, contractType, isLoadingShifts } = useHardValidation({
        watchStart,
        watchEnd,
        watchShiftDate,
        watchEmployeeId,
        isTemplateMode,
        existingV8ShiftId: existingShift?.id,
        timezone: watchTimezone,
        targetEmploymentType: watchTargetEmploymentType,
    });

    // ── Computed values ──────────────────────────────────────────────────────
    const shiftLength = useMemo(
        () => calculateShiftLength(watchStart, watchEnd),
        [watchStart, watchEnd],
    );

    // The unpaid minutes are DERIVED, never typed: the sum of scheduled break
    // windows across midnight, or 0 where Schedule 3 makes meal breaks paid (security).
    // Paid rest pauses do NOT shorten the shift.
    const isSecurityShift = isSecurityRoleName(roles.find(r => r.id === watchV8RoleId)?.name);
    const resolvedBreaks = useMemo(() => {
        if (Array.isArray(watchUnpaidBreaks) && watchUnpaidBreaks.length > 0) {
            return watchUnpaidBreaks.map((b, i) => ({
                sno: i + 1,
                start: b.start || '',
                end: b.end || '',
                duration: breakSpanMinutes(b.start, b.end) ?? 0,
            }));
        }
        if ((watchBreakStart && watchBreakStart.trim() !== '') || (watchBreakEnd && watchBreakEnd.trim() !== '')) {
            return [{
                sno: 1,
                start: watchBreakStart ?? '',
                end: watchBreakEnd ?? '',
                duration: breakSpanMinutes(watchBreakStart, watchBreakEnd) ?? 0,
            }];
        }
        return [];
    }, [watchUnpaidBreaks, watchBreakStart, watchBreakEnd]);

    const totalScheduledBreakMinutes = useMemo(
        () => resolvedBreaks.reduce((acc, b) => acc + (b.duration ?? 0), 0),
        [resolvedBreaks],
    );
    const unpaidBreak = isSecurityShift ? 0 : totalScheduledBreakMinutes;

    const netLength = Math.max(0, shiftLength - unpaidBreak / 60);

    const selectedRemLevel = remunerationLevels.find(r => r.level_number === watchRemLevel);

    const shiftJurisdiction = useJurisdiction({
        jurisdiction: existingShift?.organizations?.jurisdiction,
        organizationId: resolvedContext.organizationId ?? existingShift?.organization_id ?? safeContext.organizationId,
    });

    // ── Shift shape compliance ───────────────────────────────────────────────
    const shape = useMemo(() => evaluateShiftShape({
        shift_date: watchShiftDate ? format(watchShiftDate, 'yyyy-MM-dd') : todayISO(),
        start_time: watchStart || '',
        end_time:   watchEnd || '',
        unpaid_break_minutes: unpaidBreak,
        paid_break_minutes:   Number(watchPaidBreak) || 0,
        break_start: resolvedBreaks[0]?.start || null,
        break_end:   resolvedBreaks[0]?.end || null,
        unpaid_breaks: resolvedBreaks,
        is_training: watchIsTraining || false,
        target_employment_type: watchTargetEmploymentType || 'Casual',
        target_requires_flexible: watchTargetRequiresFlexible ?? false,
        is_security: isSecurityShift,
        jurisdiction: shiftJurisdiction,
    }), [
        watchShiftDate, watchStart, watchEnd, resolvedBreaks, isSecurityShift,
        unpaidBreak, watchPaidBreak, watchIsTraining,
        watchTargetEmploymentType, watchTargetRequiresFlexible,
        watchV8RoleId, roles, shiftJurisdiction,
    ]);

    // Retained for the step-1 length readout. `minShiftHours` is now derived
    // from the shape layer rather than recomputed, so the number the form shows
    // can never disagree with the number it enforces.
    const minShiftHours = useMemo(() => {
        if (watchTargetEmploymentType === 'FT') return DEFAULT_SHAPE_CONFIG.ft_min_ordinary_day_minutes / 60;
        const { isSunday, isPublicHoliday: isPH } = getShiftDayType(
            watchShiftDate ? format(watchShiftDate, 'yyyy-MM-dd') : '',
            shiftJurisdiction,
        );
        return requiredMinEngagementMinutes({
            target: watchTargetEmploymentType || 'Casual',
            isFlexible: watchTargetRequiresFlexible ?? false,
            isTraining: watchIsTraining || false,
            isSunday,
            isPublicHoliday: isPH,
        }).requiredMins / 60;
    }, [
        watchIsTraining, watchShiftDate,
        watchTargetEmploymentType, watchTargetRequiresFlexible,
        shiftJurisdiction,
    ]);

    /** Blocking shape findings only — what the form renders and what gates Save. */
    const shapeBlockers = useMemo(() => shape.hits.filter(h => h.blocking), [shape]);

    // Both gates now read the same source. Times must be present before a shape
    // verdict means anything — an empty form is "incomplete", not "invalid".

    // ── Read-only checks ─────────────────────────────────────────────────────
    const isPast = useMemo(() => isDateInPast(watchShiftDate, watchTimezone), [watchShiftDate, watchTimezone]);
    const isStarted = useMemo(() => isShiftStarted(watchShiftDate, watchStart, watchTimezone), [watchShiftDate, watchStart, watchTimezone]);
    const isPublished = useMemo(() => !isTemplateMode && existingShift?.lifecycle_status === 'Published', [isTemplateMode, existingShift]);

    // Hard read-only ONLY for existing shifts or published shifts.
    // For NEW shifts, we allow the fields to be editable even if "past" so the user can fix their inputs.
    const isReadOnly = (editMode && (isPast || isStarted)) || isPublished;

    // ── Unpublish eligibility (state-machine.md §8.1) ───────────────────────
    // Unpublish is allowed from: S3 (Offered), S5/S6 (OnBidding)
    // Blocked for: S4 (Confirmed), S7 (EmergencyAssigned), InProgress, Completed, Cancelled
    const canUnpublish = useMemo(() => {
        if (!editMode || !existingShift || isTemplateMode || isPast || isStarted) return false;
        const lifecycle = existingShift.lifecycle_status;
        if (lifecycle !== 'Published') return false;
        const outcome = existingShift.assignment_outcome;
        const bidding = existingShift.bidding_status;
        // S4: Confirmed — blocked
        if (outcome === 'confirmed') return false;
        // S7: EmergencyAssigned — blocked
        if (outcome === 'emergency_assigned') return false;
        // S3: Offered — allowed
        if (outcome === 'offered') return true;
        // S5/S6: OnBidding — allowed
        if (bidding === 'on_bidding_normal' || bidding === 'on_bidding_urgent' || bidding === 'on_bidding') return true;
        return false;
    }, [editMode, existingShift, isTemplateMode, isPast, isStarted]);

    // ── Roster / context locks ───────────────────────────────────────────────
    const isGridLaunch = safeContext.launchSource === 'grid';
    const isEditModeSource = safeContext.launchSource === 'edit';

    const hasDepartment = !!resolvedContext.departmentId;
    const derivedRosterId = selectedRosterId || safeContext.rosterId || (editMode ? existingShift?.roster_id : null);
    const hasRoster = !!derivedRosterId;


    const isContextInherited = isGridLaunch || isEditModeSource;

    /*
     * A caller can name fields it has already decided.
     *
     * The locks below are each gated on a particular `mode` — group locks group,
     * roles locks role, people locks employee — so no mode locks all of them at
     * once. A surface where the grid POSITION is the answer needs exactly that:
     * the Office week grid fixes employee and date by which cell was clicked,
     * target type by being full-time, and role, group and sub-group by contract
     * and convention. Declaring them beats inventing a mode whose only meaning is
     * "lock more things".
     */
    const explicitlyLocked = useMemo(
        () => new Set<string>(lockedFields ?? []),
        [lockedFields],
    );
    const isLockedField = (field: keyof FormValues) => explicitlyLocked.has(field);

    const isRosterLocked = isContextInherited && !!derivedRosterId;
    const isGroupLocked = isLockedField('group_type')
        || (isContextInherited && (!!resolvedContext.groupId || !!resolvedContext.groupName || !!resolvedContext.group_type) && safeContext.mode === 'group')
        || (safeContext.mode === 'template' && (!!safeContext.groupName || !!safeContext.group_type));
    const isSubGroupLocked = isLockedField('sub_group_name')
        || (isContextInherited && (!!resolvedContext.subGroupId || !!resolvedContext.subGroupName) && safeContext.mode === 'group')
        || (safeContext.mode === 'template' && !!safeContext.subGroupName);
    const isRoleLocked = isLockedField('role_id')
        || (isContextInherited && safeContext.mode === 'roles' && !!safeContext.roleId);
    const isEmployeeLocked = isLockedField('assigned_employee_id')
        || (isContextInherited && safeContext.mode === 'people' && !!safeContext.employeeId);
    /*
     * No prior equivalent. `shift_date` needs none — the sheet already renders
     * the date as a ReadOnlyField, so it is never editable from here.
     */
    const isTargetTypeLocked = isLockedField('target_employment_type');

    // Assignment is disabled for templates (always unassigned) and in read-only modes.
    // In Group/Role modes, we allow selection even if times aren't set yet (though compliance will be pending).
    const isScheduleDefined = !!watchV8RoleId && (!!watchShiftDate || isTemplateMode) && !!watchStart && !!watchEnd;
    const isAssignmentEnabled = !isReadOnly && !isTemplateMode;

    // ── Effects ──────────────────────────────────────────────────────────────

    // Invalidate compliance whenever any scheduling input changes
    useEffect(() => {
        setComplianceHasRun(false);
        compliancePanel.markStale();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [
        watchStart, watchEnd,
        watchShiftDate?.toISOString(),
        watchV8RoleId, watchEmployeeId,
        unpaidBreak, watchPaidBreak,
        watchIsTraining,
        // stringify to avoid object identity issues
        // (moving a break without changing its length keeps unpaidBreak equal)
        JSON.stringify(resolvedBreaks.map(b => [b.start, b.end])),
        JSON.stringify(watchSkills),
        JSON.stringify(watchLicenses),
    ]);

    // Auto-select remuneration level when the chosen role has a default
    useEffect(() => {
        if (watchV8RoleId && roles.length > 0) {
            const level = defaultShiftLevel(roles.find(r => r.id === watchV8RoleId));
            if (level != null) {
                form.setValue('remuneration_level', level);
            }
        }
    }, [watchV8RoleId, roles, form]);

    // Late-sync: role data may arrive after context propagates defaultValues
    useEffect(() => {
        if (isOpen && !editMode && safeContext.roleId && !watchV8RoleId && roles.length > 0) {
            const match = roles.find(r => r.id === safeContext.roleId);
            if (match) {
                form.setValue('role_id', match.id);
                const level = defaultShiftLevel(match);
                if (level != null) {
                    form.setValue('remuneration_level', level);
                }
            }
        }
    }, [isOpen, editMode, safeContext.roleId, watchV8RoleId, roles, form]);

    // Late-sync: if a roster shift was seeded with only subgroup_id (watchSubGroupName),
    // backfill group_type (group_id) once availableGroups finishes loading.
    useEffect(() => {
        if (isOpen && !isTemplateMode && !watchGroup && watchSubGroupName && isValidUuid(watchSubGroupName) && availableGroups.length > 0) {
            const owner = availableGroups.find(g => g.subGroups.some(sg => sg.id === watchSubGroupName));
            if (owner) {
                form.setValue('group_type', owner.id as FormValues['group_type']);
            }
        }
    }, [isOpen, isTemplateMode, watchGroup, watchSubGroupName, availableGroups, form]);

    // Reset on open / mode change
    useEffect(() => {
        if (!isOpen) return;

        if (editMode && existingShift) {
            // Roster shifts arrive snake_cased, TEMPLATE shifts camelCased --
            // the same split that blanked target_employment_type on edit.
            // We check !== undefined explicitly because null is the legitimate
            // "every day" choice, and `null ?? undefined` would turn null into undefined.
            const existingDay: number | null | undefined =
                existingShift.day_of_week !== undefined
                    ? existingShift.day_of_week
                    : existingShift.dayOfWeek !== undefined
                        ? existingShift.dayOfWeek
                        : undefined;
            const rawExistingBreaks = existingShift.unpaid_breaks ?? existingShift.unpaidBreaks;
            const legacyStart = (existingShift.break_start ?? existingShift.breakStart)?.slice(0, 5) || '';
            const legacyEnd = (existingShift.break_end ?? existingShift.breakEnd)?.slice(0, 5) || '';
            const initialUnpaidBreaks = Array.isArray(rawExistingBreaks) && rawExistingBreaks.length > 0
                ? parseScheduledBreaks(rawExistingBreaks).map((b, i) => ({
                    sno: i + 1, start: b.start, end: b.end, duration: breakSpanMinutes(b.start, b.end) ?? 0,
                }))
                : (legacyStart || legacyEnd)
                    ? [{ sno: 1, start: legacyStart, end: legacyEnd, duration: breakSpanMinutes(legacyStart, legacyEnd) ?? 0 }]
                    : [];

            const initialGroup = isTemplateMode
                ? (existingShift.group_type || existingShift.groupName?.toLowerCase().replace(/\s+/g, '_') || safeContext.group_type || safeContext.groupName?.toLowerCase().replace(/\s+/g, '_'))
                : (existingShift.group_id || existingShift.shift_subgroup?.group_id || safeContext.groupId || existingShift.group_type || '');
            const initialSubGroup = isTemplateMode
                ? (existingShift.sub_group_name || existingShift.subGroupName || safeContext.sub_group_name || safeContext.subGroupName || '')
                : (existingShift.subgroup_id || existingShift.shift_subgroup?.id || safeContext.subGroupId || existingShift.sub_group_name || '');

            form.reset({
                group_type: (initialGroup || undefined) as FormValues['group_type'],
                sub_group_name: initialSubGroup,
                role_id: existingShift.role_id || existingShift.roleId || '',
                remuneration_level: existingShift.remuneration_level || undefined,
                shift_date: existingShift.shift_date ? startOfDay(parse(existingShift.shift_date, 'yyyy-MM-dd', new Date())) : undefined,
                start_time: existingShift.start_time || existingShift.startTime || '',
                end_time: existingShift.end_time || existingShift.endTime || '',
                paid_break_minutes: existingShift.paid_break_minutes ?? existingShift.paidBreakDuration ?? undefined,
                // Roster rows carry `HH:mm:ss`; the time input wants `HH:mm`.
                // Template rows arrive camelCased, like everything else here.
                break_start: initialUnpaidBreaks[0]?.start || undefined,
                break_end: initialUnpaidBreaks[0]?.end || undefined,
                unpaid_breaks: initialUnpaidBreaks,
                timezone: existingShift.timezone || venueTz,
                assigned_employee_id: existingShift.assigned_employee_id || existingShift.assignedEmployeeId || null,
                required_skills: (existingShift.required_skills || existingShift.skills || []).map((s: any) => typeof s === 'object' && s ? s.id : s),
                required_licenses: (existingShift.required_licenses || existingShift.licenses || []).map((l: any) => typeof l === 'object' && l ? l.id : l),
                event_ids: existingShift.event_ids || [],
                notes: existingShift.notes || '',
                is_training: existingShift.is_training || false,
                // Legacy shifts created before the column was mandatory read back
                // as undefined, which forces the planner to pick one before they
                // can save — the intended migration path for those rows.
                // Roster shifts arrive snake_cased; TEMPLATE shifts arrive as a
                // camelCase `TemplateShift`. Reading only the snake_case spelling
                // blanked the target every time an existing template shift was
                // edited, quietly turning a valid row into an unsaveable one.
                target_employment_type:
                    existingShift.target_employment_type
                    ?? existingShift.targetEmploymentType
                    ?? safeContext.targetEmploymentType
                    ?? undefined,
                target_requires_flexible:
                    existingShift.target_requires_flexible
                    ?? existingShift.targetRequiresFlexible
                    ?? false,
                day_of_week: existingDay,
                days_of_week: daysFromTemplateDay(existingDay),
            });
            if (!selectedRosterId && existingShift.roster_id) {
                setSelectedRosterId(existingShift.roster_id);
            }
        } else {
            form.reset({
                group_type: (isTemplateMode
                    ? (context?.group_type || context?.groupName?.toLowerCase().replace(/\s+/g, '_') || '')
                    : (context?.groupId || context?.group_type || '')) as FormValues['group_type'],
                sub_group_name: isTemplateMode
                    ? (context?.sub_group_name || context?.subGroupName || '')
                    : (context?.subGroupId || context?.sub_group_name || context?.subGroupName || ''),
                role_id: context?.roleId || '',
                remuneration_level: context?.remunerationLevel || undefined,
                shift_date: context?.date ? startOfDay(parse(context.date, 'yyyy-MM-dd', new Date())) : undefined,
                start_time: context?.eventStartTime || '',
                end_time: context?.eventEndTime || '',
                paid_break_minutes: undefined,
                break_start: undefined,
                break_end: undefined,
                unpaid_breaks: [],
                timezone: venueTz,
                assigned_employee_id: isTemplateMode ? null : (context?.employeeId || null),
                required_skills: [],
                required_licenses: [],
                event_ids: [],
                notes: '',
                is_training: false,
                target_employment_type: defaultTargetFor(context),
                target_requires_flexible: false,
                day_of_week: undefined,
            });
        }// eslint-disable-next-line react-hooks/exhaustive-deps
    }, [isOpen, editMode, existingShift, context, isTemplateMode]);

    // ── Compliance (v1 runner — used by AssignmentStep hover/select flow) ────
    const buildComplianceInput = useCallback(() => ({
        employee_id: watchEmployeeId || 'preview',
        action_type: 'add' as const,
        candidate_shift: {
            start_time: watchStart || '',
            end_time: watchEnd || '',
            shift_date: isTemplateMode
                ? formatInTimezone(new Date(), watchTimezone, 'yyyy-MM-dd')
                : (watchShiftDate ? format(watchShiftDate, 'yyyy-MM-dd') : formatInTimezone(new Date(), watchTimezone, 'yyyy-MM-dd')),
            unpaid_break_minutes: unpaidBreak || 0,
            paid_break_minutes: watchPaidBreak || 0,
            break_start: resolvedBreaks[0]?.start || null,
            break_end: resolvedBreaks[0]?.end || null,
            unpaid_breaks: resolvedBreaks,
        },
        existing_shifts: employeeExistingShifts,
        exclude_shift_id: existingShift?.id || undefined,
        overrideV8RoleId: watchV8RoleId || undefined,
        overrideSkillIds: watchSkills?.length ? watchSkills : undefined,
        overrideLicenseIds: watchLicenses?.length ? watchLicenses : undefined,
        candidate_is_training: watchIsTraining || false,
        student_visa_enforcement: studentVisaEnforcement,
        // ICC EBA cl. 40.2: 8h cross-day break by written agreement, else 10h.
        rest_gap_hours: restGapAgreement8h ? 8 : 10,
        // Contract type hydrates split-shift (PT/flexi) + ord-hours rules.
        employee_context: { contract_type: contractType },
    }), [watchEmployeeId, watchStart, watchEnd, watchShiftDate, unpaidBreak, watchPaidBreak, resolvedBreaks, isTemplateMode, employeeExistingShifts, watchTimezone, existingShift?.id, watchV8RoleId, watchSkills, watchLicenses, watchIsTraining, studentVisaEnforcement, restGapAgreement8h, contractType]);

    const {
        runChecks,
        clearResults    } = useComplianceRunner({
        buildComplianceInput,
        setComplianceResults: setComplianceResultsWithGuard,
        setHasRun: setComplianceHasRun,
        shiftId: existingShift?.id,
    });

    // ── Compliance v2 engine integration ─────────────────────────────────────

    // Build the v2 V8OrchestratorInput from current form state.
    // Returns null if required fields are missing.
    const buildV2ComplianceInput = useCallback((): V8OrchestratorInput | null => {
        // Base requirements for any check: times and role.
        if (!watchStart || !watchEnd || !watchV8RoleId) {
            return null;
        }

        // Rostered shifts REQUIRE a date and an employee.
        // Templates do not (they use mocks if missing).
        if (!isTemplateMode && (!watchEmployeeId || !watchShiftDate)) {
            return null;
        }

        const shiftDateStr = watchShiftDate 
            ? format(watchShiftDate, 'yyyy-MM-dd') 
            : todayISO();

        return {
            employee_id: watchEmployeeId ?? '',
            // employee_context is a placeholder — buildInputs replaces it with
            // the real context fetched from fetchV8EmployeeContext()
            employee_context: {
                employee_id:             watchEmployeeId || 'unassigned',
                contract_type:           'CASUAL',
                contracted_weekly_hours: 0,
                ordinary_hours_cycle_weeks:  ORD_CYCLE_WEEKS_DEFAULT,
                ordinary_hours_cycle_anchor: ORD_CYCLE_ANCHOR_DEFAULT,
                assigned_role_ids:       [],
                contracts:               [],
                qualifications:          [],
            },
            existing_shifts: (employeeExistingShifts || [])
                .filter((s: any) => {
                    // Only filter if we are in EDIT mode (existingShift has an ID)
                    if (!existingShift?.id) return true;
                    return s.shift_id !== existingShift.id && s.id !== existingShift.id;
                })
                .map((s: any) => ({
                    id: s.shift_id || s.id || String(Math.random()),
                    date: s.shift_date,
                    shift_date: s.shift_date,
                    start_time: (s.start_time || '').slice(0, 5),
                    end_time: (s.end_time || '').slice(0, 5),
                    role_id: s.role_id || watchV8RoleId || '',
                    // The link governs a committed shift — the role fallback
                    // above is the CANDIDATE's role, not this shift's.
                    user_contract_id: s.user_contract_id ?? null,
                    required_qualifications: [],
                    break_minutes: s.unpaid_break_minutes || 0,
                    unpaid_break_minutes: s.unpaid_break_minutes || 0,
                    paid_break_minutes: s.paid_break_minutes || 0,
                    is_training: s.is_training || false,
                })),
            candidate_changes: {
                add_shifts: [{
                    id:                existingShift?.id ?? `candidate-${Date.now()}`,
                    date:              shiftDateStr,
                    shift_date:        shiftDateStr,
                    start_time:        (watchStart || '').slice(0, 5),
                    end_time:          (watchEnd || '').slice(0, 5),
                    role_id:           watchV8RoleId,
                    // Org/dept hierarchy for R10 contract matching
                    organization_id:   resolvedContext.organizationId ?? undefined,
                    department_id:     resolvedContext.departmentId ?? undefined,
                    sub_department_id: resolvedContext.subDepartmentId ?? undefined,
                    required_qualifications: [],
                    is_training: watchIsTraining || false,
                    break_minutes:     0,
                    unpaid_break_minutes: Number(unpaidBreak) || 0,
                    paid_break_minutes: Number(watchPaidBreak) || 0,
                }],
                remove_shifts: existingShift?.id ? [existingShift.id] : [],
            },
            mode: 'SIMULATED',
            operation_type: 'ASSIGN',
            stage: 'DRAFT',
            // config: min_shift_hours is not a V8Config field; omit to avoid type error
            config: {},
        };
    }, [watchEmployeeId, watchStart, watchEnd, watchShiftDate, watchV8RoleId, unpaidBreak, watchPaidBreak, employeeExistingShifts, existingShift, resolvedContext, minShiftHours]);

    const compliancePanel = useCompliancePanel({
        buildInputs: useCallback(async () => {
            if (isLoadingShifts) throw new Error('Fetching employee information...');
            const input = buildV2ComplianceInput();
            
            if (!input) {
                // If the form is incomplete, don't throw a red error. 
                // Return a skeleton that the engine can process silently or that the UI can label as "Pending".
                const mockDateStr = watchShiftDate ? format(watchShiftDate, 'yyyy-MM-dd') : todayISO();
                return [{
                    employee_id: watchEmployeeId || 'incomplete',
                    employee_context: {
                        employee_id: watchEmployeeId || 'incomplete',
                        contract_type: 'CASUAL',
                        contracted_weekly_hours: 0,
                        ordinary_hours_cycle_weeks:  ORD_CYCLE_WEEKS_DEFAULT,
                        ordinary_hours_cycle_anchor: ORD_CYCLE_ANCHOR_DEFAULT,
                        assigned_role_ids: [],
                        contracts: [],
                        qualifications: [],
                    },
                    existing_shifts: [],
                    candidate_changes: {
                        add_shifts: [{
                            id: 'skeleton',
                            date: mockDateStr,
                            shift_date: mockDateStr,
                            start_time: watchStart || '09:00',
                            end_time: watchEnd || '17:00',
                            role_id: watchV8RoleId || 'unassigned',
                            is_training: watchIsTraining || false,
                            break_minutes: 0,
                            unpaid_break_minutes: Number(unpaidBreak) || 0,
                            paid_break_minutes: Number(watchPaidBreak) || 0,
                            required_qualifications: [],
                        }],
                        remove_shifts: [],
                    },
                    mode: 'SIMULATED',
                    operation_type: 'ASSIGN',
                    stage: 'DRAFT',
                }] as [V8OrchestratorInput];
            }
            // Fetch real employee context (contracts, qualifications, visa flag) from DB
            const employeeCtx = await fetchV8EmployeeContext(input.employee_id);

            // Fetch declared availability + assigned shifts so R_AVAILABILITY_MATCH can run
            let availabilityData: V8OrchestratorInput['availability_data'] | undefined;
            if (input.employee_id && watchShiftDate) {
                try {
                    const shiftDateStr = format(watchShiftDate, 'yyyy-MM-dd');
                    const avView = await getAvailabilityView(input.employee_id, shiftDateStr, shiftDateStr);
                    availabilityData = {
                        declared_slots: avView.declaredSlots.map(s => ({
                            slot_date:  s.slot_date,
                            start_time: s.start_time,
                            end_time:   s.end_time,
                        })),
                        assigned_shifts: avView.assignedShifts
                            // Exclude the shift being edited so we don't flag its own slot
                            .filter(s => s.id !== existingShift?.id)
                            .map(s => ({
                                id:         s.id,
                                date:       s.shift_date,
                                shift_date: s.shift_date,
                                start_time: s.start_time,
                                end_time:   s.end_time,
                            })),
                    };
                } catch {
                    // Availability fetch failed — skip AV rule silently (don't block compliance)
                }
            }

            return [{ ...input, employee_context: employeeCtx, availability_data: availabilityData }] as [V8OrchestratorInput];
        }, [buildV2ComplianceInput, watchStart, watchEnd, watchShiftDate, watchV8RoleId, unpaidBreak, watchPaidBreak, existingShift?.id, minShiftHours, isLoadingShifts]),
        stage: 'DRAFT',
    });

    // ── Save guard ───────────────────────────────────────────────────────────
    // All four gates must pass for the Create Shift button to be enabled:
    //   1. Step 1 complete (schedule fields + valid duration)
    //   2. Hard validation (no time/overlap errors)
    //   3. Department selected
    //   4. Compliance run and passed (skipped in template mode or unassigned)
    //
    // A roster is deliberately NOT required. On a day nobody has scheduled yet
    // there is no roster to select, and sm_create_shift resolves-or-creates one
    // from department + sub-department + shift_date (sm_resolve_roster). The
    // roster picker in ScheduleStep stays as a way to target a SPECIFIC existing
    // roster, not as a precondition.
    /**
     * The save gate, as an ORDERED list of conditions that each carry their own
     * reason. Returning a reason rather than a bare boolean is the point: the
     * primary action disables itself on six different conditions, and a greyed
     * button with no explanation is a dead end the user cannot diagnose. Both
     * the desktop header button and the mobile sheet render `saveBlockReason`.
     *
     * Order matters — it is the order a person fills the form in, so the reason
     * shown is always the NEXT thing to do, not an arbitrary failing gate.
     */
    const saveGate = useMemo<{ ok: boolean; reason: string | null }>(() => {
        if (isReadOnly) {
            return { ok: false, reason: isPublished ? 'Unpublish this shift to edit it' : 'This shift can no longer be edited' };
        }
        if (!watchV8RoleId)                       return { ok: false, reason: 'Select a role' };
        if (!watchShiftDate && !isTemplateMode)   return { ok: false, reason: 'Pick a shift date' };
        // A template shift repeats on a WEEKDAY where a roster shift has a date,
        // so the two are the same gate at different granularity. `undefined` is
        // "not chosen"; `null` is the explicit "every day" wildcard and passes.
        if (isTemplateMode && watchDayOfWeek === undefined) {
            return { ok: false, reason: 'Choose which day this repeats on' };
        }
        // Keyed on the shape verdict, not on the fields being non-empty, so a
        // half-typed time counts as "not set yet" rather than as a real shift.
        if (shape.status === 'INCOMPLETE')        return { ok: false, reason: 'Set a start and end time' };
        // A new shift may not start in the past, earlier today included —
        // trg_shift_not_started refuses it, so say so before the round trip.
        const startRefusal = newShiftStartRefusal({
            editMode, isTemplateMode, date: watchShiftDate, startTime: watchStart, timezone: watchTimezone,
        });
        if (startRefusal) return { ok: false, reason: startRefusal };
        if (!hasDepartment)                       return { ok: false, reason: 'Department not resolved — check the context header' };

        if (!hardValidation.passed) {
            const first = hardValidation.errors[0] as any;
            const msg = typeof first === 'string' ? first : first?.message;
            return { ok: false, reason: msg || 'Fix the time validation errors' };
        }

        // A full-time shift is never left without its employee
        // (trg_full_time_shift_rules: FT_NO_UNASSIGN). Caught here because the
        // edit save is not atomic — the field edit is written BEFORE the
        // unassign op, so letting the database refuse it would half-save.
        const prevAssignee = existingShift?.assigned_employee_id ?? existingShift?.assignedEmployeeId ?? null;
        const savedTarget = existingShift?.target_employment_type ?? existingShift?.targetEmploymentType;
        if (editMode && savedTarget === 'FT' && prevAssignee && !watchEmployeeId) {
            return { ok: false, reason: 'A full-time shift keeps its employee — choose someone else, or delete the shift' };
        }

        // Shift shape. This gate previously existed ONLY in step-1 navigation,
        // so `canSave` re-derived its own list and silently omitted duration —
        // and the unassigned early-return below skipped it altogether, letting
        // an unassigned shift save at any length.
        if (shape.blocking) {
            const n = shapeBlockers.length;
            return {
                ok: false,
                reason: n === 1
                    ? shapeBlockers[0].summary
                    : `${n} shift issues — ${shapeBlockers[0].summary}`,
            };
        }

        if (isTemplateMode) return { ok: true, reason: null };

        // Compliance is required ONLY when an employee is assigned. An
        // unassigned / open shift has nothing employee-specific left to check —
        // its shape was validated above.
        if (!watchEmployeeId) return { ok: true, reason: null };

        if (compliancePanel.status !== 'results') {
            return { ok: false, reason: 'Checking compliance for the assigned employee…' };
        }
        if (!compliancePanel.canProceed) {
            const blockers = compliancePanel.result?.summary?.blockers ?? 0;
            return {
                ok: false,
                reason: blockers > 0
                    ? `Resolve ${blockers} compliance blocker${blockers === 1 ? '' : 's'}`
                    : 'Resolve the compliance blockers',
            };
        }
        return { ok: true, reason: null };
    }, [
        isReadOnly, isPublished, watchTimezone, watchV8RoleId, watchShiftDate, watchStart, watchEnd,
        hasDepartment, isTemplateMode, watchDayOfWeek, watchEmployeeId, hardValidation,
        shape.status, shape.blocking, shapeBlockers, compliancePanel.status, compliancePanel.canProceed,
        compliancePanel.result, editMode, existingShift,
    ]);

    const canSave = saveGate.ok;
    /** Why `canSave` is false, phrased as the next action. `null` when saveable. */
    const saveBlockReason = saveGate.reason;

    // v2-powered "Run All" — replaces v1 rule runners in ComplianceTabContent.
    // Maps v2 V8Hit[] results back to the v1 ComplianceResult format so
    // existing rule card visualizations continue to work unchanged.

    // ── Handlers ─────────────────────────────────────────────────────────────

    const handleCancel = useCallback(() => {
        if (form.formState.isDirty) {
            setShowCancelConfirm(true);
        } else {
            onClose();
        }
    }, [form.formState.isDirty, onClose]);

    const unpublishMutation = useUnpublishShift();

    const handleUnpublish = useCallback(async () => {
        if (!existingShift?.id || !canUnpublish) {
            toast({
                title: 'Cannot Unpublish',
                description: 'This shift cannot be unpublished from its current state.',
                variant: 'destructive',
            });
            return;
        }

        try {
            await unpublishMutation.mutateAsync({ shiftId: existingShift.id, reason: 'Unpublished via Edit Modal' });
            toast({
                title: 'Shift Unpublished',
                description: 'The shift has been reverted to Draft.',
            });
            onSuccess?.();
            onClose();
        } catch (err: any) {
            toast({
                title: 'Unpublish Failed',
                description: err?.message || 'Failed to unpublish shift.',
                variant: 'destructive',
            });
        }
    }, [existingShift?.id, canUnpublish, unpublishMutation, toast, onSuccess, onClose]);

    const handleSubmit = useCallback(async (values: FormValues) => {
        if (!canSave) {
            if (!hardValidation.passed) {
                toast({
                    title: 'Validation Failed',
                    // The errors are objects; joining them printed "[object Object]".
                    description: hardValidation.errors
                        .map((e: any) => (typeof e === 'string' ? e : e?.message))
                        .filter(Boolean)
                        .join('. ') || 'Hard validation failed.',
                    variant: 'destructive',
                });
            } else if (!isTemplateMode && !!watchEmployeeId && !complianceHasRun) {
                toast({
                    title: 'Compliance Required',
                    description: 'Please run compliance checks before saving this assigned shift.',
                    variant: 'destructive',
                });
            } else {
                toast({
                    title: 'Validation Error',
                    description: `Please check: ${!hasDepartment ? 'Department ' : ''}${!watchV8RoleId ? 'Role' : ''}`.trim(),
                    variant: 'destructive',
                });
            }
            return;
        }

        if (!resolvedContext.departmentId) {
            toast({ title: 'Missing Context', description: 'Department is required.', variant: 'destructive' });
            return;
        }

        const startRefusal = newShiftStartRefusal({
            editMode, isTemplateMode, date: values.shift_date, startTime: values.start_time, timezone: watchTimezone,
        });
        if (startRefusal) {
            toast({ title: 'Invalid Start', description: startRefusal, variant: 'destructive' });
            return;
        }

        const onMutationSuccess = () => {
            // The gateway edit/assign ops call applyShiftOp directly (not via the
            // useUpdateShift mutation), so nothing invalidates the roster cache. With
            // staleTime 30s, returning to /rosters would otherwise show STALE shifts
            // (e.g. a just-applied assignment missing from the bucket). Mark the list
            // + roster + summary queries stale here so the grid refetches when it remounts.
            queryClient.invalidateQueries({ queryKey: shiftKeys.lists });
            queryClient.invalidateQueries({ queryKey: shiftKeys.summaries });
            queryClient.invalidateQueries({ queryKey: rosterKeys.all });
            toast({
                title: editMode ? 'Shift Updated' : 'Shift Created',
                description: `Shift ${editMode ? 'updated' : 'created'} for ${format(values.shift_date!, 'dd MMM yyyy')}`,
            });
            onSuccess?.();
            form.reset();
            onClose();
        };

        const onMutationError = (error: unknown) => {
            toast({
                title: 'Error',
                description: (error as Error)?.message || `Failed to ${editMode ? 'update' : 'create'} shift`,
                variant: 'destructive',
            });
        };

        try {
            if (isTemplateMode && onShiftCreated) {
                const role = roles.find(r => r.id === values.role_id);
                const remLevel = remunerationLevels.find(r => r.level_number === values.remuneration_level);

                const submittedBreaks = Array.isArray(values.unpaid_breaks) && values.unpaid_breaks.length > 0
                    ? values.unpaid_breaks.map((b, i) => ({
                        sno: i + 1,
                        start: b.start,
                        end: b.end,
                        duration: breakSpanMinutes(b.start, b.end) ?? 0,
                    }))
                    : (values.break_start && values.break_end)
                        ? [{
                            sno: 1,
                            start: values.break_start,
                            end: values.break_end,
                            duration: breakSpanMinutes(values.break_start, values.break_end) ?? 0,
                        }]
                        : [];

                const templateShift = {
                    name: role?.name || 'Shift',
                    role_id: values.role_id,
                    roleId: values.role_id,
                    roleName: role?.name,
                    // remuneration_level is a smallint in the DB (HR framework) —
                    // the numeric level goes here; the label goes in ...Name.
                    remunerationLevel: remLevel?.level_number ?? values.remuneration_level ?? null,
                    remunerationLevelName: remLevel?.level_name,
                    start_time: values.start_time,
                    startTime: values.start_time,
                    end_time: values.end_time,
                    endTime: values.end_time,
                    paid_break_minutes: values.paid_break_minutes || 0,
                    paidBreakDuration: values.paid_break_minutes || 0,
                    unpaid_break_minutes: unpaidBreak,
                    unpaidBreakDuration: unpaidBreak,
                    break_start: submittedBreaks[0]?.start || null,
                    breakStart: submittedBreaks[0]?.start || null,
                    break_end: submittedBreaks[0]?.end || null,
                    breakEnd: submittedBreaks[0]?.end || null,
                    unpaid_breaks: submittedBreaks,
                    unpaidBreaks: submittedBreaks,
                    skills: values.required_skills || [],
                    licenses: values.required_licenses || [],
                    notes: values.notes,
                    netLength,
                    // Groups/SubGroups are inherited by TemplateEditor but we pass them for completeness/UI
                    group_type: values.group_type,
                    sub_group_name: values.sub_group_name,
                    shift_group_id: resolvedContext.groupId,
                    shift_subgroup_id: resolvedContext.subGroupId,
                    is_training: values.is_training || false,
                    // `template_shifts.target_employment_type` is NOT NULL with no
                    // default. The form has always required this (a zod enum), but
                    // this template-mode payload dropped it while the roster branch
                    // below carried it — so every template shift save failed at the
                    // database with a not-null violation. Both spellings are sent
                    // because TemplateEditor accepts either.
                    target_employment_type: values.target_employment_type,
                    targetEmploymentType: values.target_employment_type,
                    target_requires_flexible:
                        values.target_employment_type === 'PT'
                            ? (values.target_requires_flexible ?? false)
                            : false,
                    // The field existed on the row and in save_template_full all
                    // along; nothing ever SENT it, so TemplateEditor's `?? null`
                    // always won and every template shift repeated on every day.
                    // `?? null` here is the explicit "every day" choice, not a
                    // default -- the save gate requires the author to pick first.
                    // Both spellings, because TemplateEditor accepts either.
                    day_of_week: values.day_of_week ?? null,
                    dayOfWeek: values.day_of_week ?? null,
                };

                // A template row holds ONE weekday, so several picked days save
                // one shift per day. Editing and "every day" (null) stay one row.
                const days = !editMode && values.days_of_week && values.days_of_week.length > 1
                    ? values.days_of_week
                    : [templateShift.day_of_week];
                for (const day of days) {
                    onShiftCreated({ ...templateShift, day_of_week: day, dayOfWeek: day });
                }

                toast({ title: days.length > 1 ? `${days.length} Shifts Added` : 'Shift Added' });
                onSuccess?.();
                form.reset();
                onClose();
            } else {
                const resolvedSubgroupId =
                    (isValidUuid(values.sub_group_name) ? values.sub_group_name : null)
                    ?? (isValidUuid(resolvedContext.subGroupId) ? resolvedContext.subGroupId : null)
                    ?? (isValidUuid(existingShift?.subgroup_id) ? existingShift.subgroup_id : null);

                if (!resolvedSubgroupId) {
                    toast({
                        title: 'Missing Subgroup',
                        description: 'Please choose a shift group and subgroup before saving.',
                        variant: 'destructive',
                    });
                    return;
                }

                const submittedBreaks = Array.isArray(values.unpaid_breaks) && values.unpaid_breaks.length > 0
                    ? values.unpaid_breaks.map((b, i) => ({
                        sno: i + 1,
                        start: b.start,
                        end: b.end,
                        duration: breakSpanMinutes(b.start, b.end) ?? 0,
                    }))
                    : (values.break_start && values.break_end)
                        ? [{
                            sno: 1,
                            start: values.break_start,
                            end: values.break_end,
                            duration: breakSpanMinutes(values.break_start, values.break_end) ?? 0,
                        }]
                        : [];

                const basePayload = {
                    roster_id: null as string | null,
                    shift_date: format(values.shift_date!, 'yyyy-MM-dd'),
                    start_time: values.start_time,
                    end_time: values.end_time,
                    organization_id: resolvedContext.organizationId || null,
                    department_id: resolvedContext.departmentId,
                    sub_department_id: resolvedContext.subDepartmentId || null,
                    subgroup_id: resolvedSubgroupId,
                    role_id: values.role_id || null,
                    remuneration_level: values.remuneration_level || null,
                    paid_break_minutes: values.paid_break_minutes || 0,
                    unpaid_break_minutes: unpaidBreak,
                    // null, not '', so an edit that removes the break clears it.
                    break_start: submittedBreaks[0]?.start || null,
                    break_end: submittedBreaks[0]?.end || null,
                    unpaid_breaks: submittedBreaks,
                    timezone: values.timezone,
                    assigned_employee_id: values.assigned_employee_id || null,
                    required_skills: values.required_skills || [],
                    required_licenses: values.required_licenses || [],
                    event_ids: values.event_ids || [],
                    notes: values.notes || null,
                    display_order: 0,
                    // Source tracking
                    // `context.creationSource` wins when a surface sets it: the FT
                    // trigger matches this value EXACTLY, so 'manual' here is a
                    // failed save on the Office grid rather than a mislabelled row.
                    creation_source: context?.creationSource
                        ?? (isTemplateMode ? 'template' : 'manual'),
                    // Assigned-on-create → 'pending' (becomes an offer on publish).
                    // Emergency is no longer a distinct outcome; urgency/emergency is
                    // derived from time-to-start at read time.
                    assignment_outcome: (values.assigned_employee_id ? 'pending' : null) as 'pending' | null,
                    is_training: values.is_training ?? false,
                    // Planning target. Mandatory — zod has already rejected the
                    // submit if it is unset, so this is always a real token. The
                    // flexible flag is only coherent for a PT target
                    // (shifts_target_flexible_requires_pt_check), so collapse it
                    // here rather than relying on the UI having reset it.
                    target_employment_type: values.target_employment_type,
                    target_requires_flexible:
                        values.target_employment_type === 'PT'
                            ? (values.target_requires_flexible ?? false)
                            : false,
                };

                // Calculate UTC canonical timestamps (start_at, end_at)
                const shiftDateStr = format(values.shift_date!, 'yyyy-MM-dd');
                const tzone = values.timezone || venueTz;
                const startAtDate = parseZonedDateTime(shiftDateStr, values.start_time, tzone);

                const [sh, sm] = values.start_time.split(':').map(Number);
                const [eh, em] = values.end_time.split(':').map(Number);
                const startMin = sh * 60 + sm;
                const endMin = eh * 60 + em;
                const isOvernight = endMin <= startMin;

                const endAtDate = parseZonedDateTime(shiftDateStr, values.end_time, tzone);
                if (isOvernight) {
                    endAtDate.setDate(endAtDate.getDate() + 1);
                }

                const basePayloadWithUtc = {
                    ...basePayload,
                    start_at: startAtDate.toISOString(),
                    end_at: endAtDate.toISOString(),
                };

                // Only include lifecycle_status for new shifts — updateShift ignores it
                // and including it causes the optimistic cache to flash wrong status.
                const payload = editMode
                    ? basePayloadWithUtc
                    : { ...basePayloadWithUtc, lifecycle_status: 'Draft' as const, fulfillment_status: (values.assigned_employee_id ? 'scheduled' : 'none') as 'scheduled' | 'none' };

                if (editMode && existingShift?.id) {
                    // Route through the shift-mutation gateway for version-CAS + conflict UX.
                    // The gateway's edit branch covers all the fields in basePayloadWithUtc
                    // except structural ones (roster_id, department_id, organization_id,
                    // assigned_employee_id) which are deliberately excluded.
                    try {
                        const gatewayPayload: Record<string, unknown> = {
                            // Schedule
                            start_time: basePayloadWithUtc.start_time,
                            end_time: basePayloadWithUtc.end_time,
                            shift_date: basePayloadWithUtc.shift_date,
                            // Breaks
                            paid_break_minutes: basePayloadWithUtc.paid_break_minutes,
                            unpaid_break_minutes: basePayloadWithUtc.unpaid_break_minutes,
                            break_start: basePayloadWithUtc.break_start,
                            break_end: basePayloadWithUtc.break_end,
                            unpaid_breaks: basePayloadWithUtc.unpaid_breaks,
                            // References
                            role_id: basePayloadWithUtc.role_id || '',
                            sub_department_id: basePayloadWithUtc.sub_department_id || '',
                            remuneration_level: basePayloadWithUtc.remuneration_level || null,
                            subgroup_id: resolvedSubgroupId,
                            // Grouping
                            display_order: basePayloadWithUtc.display_order ?? 0,
                            // Timezone — start_at/end_at are recomputed by the
                            // trg_recalc_shift_utc_timestamps trigger, so we don't send them.
                            timezone: basePayloadWithUtc.timezone,
                            // Training
                            is_training: basePayloadWithUtc.is_training ?? false,
                            // Text
                            notes: basePayloadWithUtc.notes ?? '',
                            // Skills, certs, and events
                            required_skills: basePayloadWithUtc.required_skills || [],
                            required_licenses: basePayloadWithUtc.required_licenses || [],
                            event_ids: basePayloadWithUtc.event_ids || [],
                        };

                        // Surface a gateway failure without closing the modal.
                        const showOpFailure = (res: ShiftOpResult) => {
                            const ux = mapShiftOpResultToUx(res);
                            toast({
                                title: ux.toast ?? 'Update Failed',
                                description: res.code === 'VERSION_CONFLICT'
                                    ? 'Another user modified this shift. Please close and reopen to see the latest version.'
                                    : ux.toast ?? 'Could not update the shift.',
                                variant: 'destructive',
                            });
                            // Don't close modal — let user retry or close manually
                        };

                        // 1) Field edit. The gateway's `edit` op owns schedule/grouping
                        // fields but DELIBERATELY excludes assignment (see _apply_shift_op_write),
                        // so the assignee is applied separately in step 2.
                        const editResult = await applyShiftOp({
                            shiftId: existingShift.id,
                            expectedVersion: existingShift.version ?? 0,
                            op: 'edit',
                            payload: gatewayPayload,
                        });

                        if (!editResult.ok) {
                            showOpFailure(editResult);
                            return;
                        }

                        // 2) Assignment delta. Assignment is owned by the `assign` op (which
                        // also sets assigned_at / assignment_status / outcome), NOT `edit`, so
                        // a changed assignee must go through it — version-chained off the edit's
                        // new version (each applied op bumps shifts.version via the CAS trigger).
                        const prevAssignee =
                            existingShift.assigned_employee_id ?? existingShift.assignedEmployeeId ?? null;
                        const nextAssignee = values.assigned_employee_id || null;

                        if (nextAssignee && nextAssignee !== prevAssignee) {
                            const assignResult = await applyShiftOp({
                                shiftId: existingShift.id,
                                expectedVersion: editResult.version ?? (existingShift.version ?? 0) + 1,
                                op: 'assign',
                                payload: { employee_id: nextAssignee },
                            });
                            if (!assignResult.ok) {
                                showOpFailure(assignResult);
                                return;
                            }
                        } else if (!nextAssignee && prevAssignee) {
                            // Removing the assignee → the `unassign` op (inverse of assign).
                            // Legal only from S2 (Draft assigned) → S1; a published shift would
                            // be rejected as ILLEGAL_TRANSITION (unpublish it first).
                            const unassignResult = await applyShiftOp({
                                shiftId: existingShift.id,
                                expectedVersion: editResult.version ?? (existingShift.version ?? 0) + 1,
                                op: 'unassign',
                            });
                            if (!unassignResult.ok) {
                                showOpFailure(unassignResult);
                                return;
                            }
                        }

                        // 3) Planning target. NOT part of the gateway's `edit`
                        // whitelist — `_apply_shift_op_write` does not carry these
                        // keys, so sending them in gatewayPayload would be silently
                        // dropped. They drive no FSM transition, so they take the
                        // same direct-update path as the other planning fields (see
                        // `excludedPayload` in shifts.commands.ts). Only written when
                        // actually changed, to avoid a redundant round-trip on every
                        // edit.
                        const prevTarget = existingShift.target_employment_type ?? undefined;
                        const prevFlexible = existingShift.target_requires_flexible ?? false;
                        const nextTarget = basePayloadWithUtc.target_employment_type;
                        const nextFlexible = basePayloadWithUtc.target_requires_flexible;

                        if (nextTarget !== prevTarget || nextFlexible !== prevFlexible) {
                            await updateShiftMutation.mutateAsync({
                                shiftId: existingShift.id,
                                updates: {
                                    target_employment_type: nextTarget,
                                    target_requires_flexible: nextFlexible,
                                },
                            });
                        }

                        onMutationSuccess();
                    } catch (err: unknown) {
                        onMutationError(err);
                    }
                } else {
                    // Optimistic create: useCreateShift inserts a provisional card into
                    // the grid caches in onMutate, so the shift is visible immediately.
                    // Close the modal now instead of blocking on the server round-trip
                    // (compliance check + sm_create_shift + detail refetch); a failure
                    // rolls the card back and surfaces a destructive toast.
                    //
                    // mutateAsync().then(), NOT mutate(payload, { onSuccess }). The
                    // modal closes on the next line, and a caller may UNMOUNT it on
                    // close (the Office grid does). TanStack drops per-call
                    // `mutate` callbacks once the calling component unmounts, so
                    // the caller's `onSuccess` — the Office grid's refetch — never
                    // ran: a created shift stayed invisible until a hard refresh.
                    // The promise from mutateAsync settles regardless of unmount.
                    // The mutation's own hooks (optimistic insert, rollback) are
                    // unaffected either way.
                    createShiftMutation.mutateAsync(payload)
                        .then(() => onSuccess?.())
                        .catch(onMutationError);
                    toast({
                        title: 'Shift Created',
                        description: `Shift created for ${format(values.shift_date!, 'dd MMM yyyy')}`,
                    });
                    form.reset();
                    onClose();
                }
            }
        } catch (error: unknown) {
            if (!editMode && !createShiftMutation.isPending && !updateShiftMutation.isPending) {
                toast({
                    title: 'Error',
                    description: (error as Error)?.message || 'An unexpected error occurred',
                    variant: 'destructive',
                });
            }
        }
    }, [
        canSave, hardValidation, hasDepartment, hasRoster, watchV8RoleId,
        resolvedContext, selectedRosterId, isTemplateMode, editMode, watchTimezone,
        onShiftCreated, roles, remunerationLevels, employees, netLength,
        onSuccess, form, onClose, createShiftMutation, updateShiftMutation,
        existingShift, toast, complianceHasRun, queryClient,
        watchEmployeeId,
    ]);

    // ── Return ────────────────────────────────────────────────────────────────
    const exposedValues = {
        form,
        isLoading,

        // UI state
        showCancelConfirm,
        setShowCancelConfirm,

        // Data
        roles,
        remunerationLevels,
        employees,
        skills,
        licenses,
        events,
        rosters,
        availableGroups,
        rosterStructure,
        activeSubGroups,
        isLoadingData,

        // Resolved context for step props + header
        resolvedContext,
        safeContext,

        // Step navigation
        isAssignmentEnabled,

        // Computed values
        shiftLength,
        netLength,
        minShiftHours,
        selectedRemLevel,

        // Shift shape (employee-free EBA checks — see @/modules/compliance/shape)
        shape,
        shapeBlockers,

        // Lock state
        isRosterLocked,
        isGroupLocked,
        isSubGroupLocked,
        isRoleLocked,
        isEmployeeLocked,
        isTargetTypeLocked,

        // Read-only
        isPast,
        isStarted,
        isPublished,
        isReadOnly,

        // Roster
        selectedRosterId,
        setSelectedRosterId,
        derivedRosterId,

        // Validation
        canSave,
        saveBlockReason,
        hasDepartment,
        hardValidation,
        studentVisaEnforcement,
        isLoadingShifts,

        // Compliance
        complianceResults,
        setComplianceResults,
        runChecks,
        clearResults,
        buildComplianceInput,
        compliancePanel,

        // Watched fields passed to steps
        watchEmployeeId,
        watchTimezone,

        isScheduleDefined,
    };

    // ── Sync v2 panel → legacy complianceHasRun ──────────────────────────────
    // The RE-RUN button calls compliancePanel.run() directly (v2 path).
    // Without this sync, complianceHasRun (v1 flag used by isStepValid) would
    // never become true after the panel run, keeping canSave = false even when
    // all 9 rules pass.
    useEffect(() => {
        if (compliancePanel.status === 'results') {
            setComplianceHasRun(true);
        }
    }, [compliancePanel.status]); // eslint-disable-line react-hooks/exhaustive-deps

    return {
        ...exposedValues,
        // Handlers
        handleSubmit,
        handleCancel,
        handleUnpublish,
        canUnpublish,
    };
}
