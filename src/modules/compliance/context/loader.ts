/**
 * Compliance Context Loader
 *
 * Consolidates the context, shift-history, availability, security-role, and
 * jurisdiction lookups that `assignShift.command`, `DndAssignModal`,
 * `swaps.api`, `shift-shape-gate`, and `scenario-loader` previously duplicated.
 */

import { supabase } from '@/platform/supabase/client';
import { getAvailabilitySlots } from '@/modules/availability/api/availability.api';
import { getAssignedShiftsForAvailability } from '@/modules/availability/api/availability-view.api';
import { getOrganizationJurisdiction } from '@/modules/core/lib/jurisdiction-registry';
import { fetchOrganizationJurisdiction } from '@/modules/core/lib/organizationJurisdiction';
import { isSecurityRole, isSecurityRoleName } from '../security-role';
import { fetchV8EmployeeContext } from './employee-context';
import type { V8AvailabilityData } from '../v8/orchestrator/types';
import type { PrefetchedEmployeeData } from '../api/types';

// =============================================================================
// SECURITY ROLE CACHE (Promise-cached so concurrent creates share one request)
// =============================================================================

let _securityRoleIdsPromise: Promise<ReadonlySet<string>> | null = null;

async function fetchSecurityRoleIds(): Promise<ReadonlySet<string>> {
    const { data, error } = await supabase.from('roles').select('id, name, compliance_overlays');
    if (error) throw error;
    const ids = new Set<string>();
    for (const r of (data ?? []) as Array<{ id?: string; name?: string | null; compliance_overlays?: string[] | null }>) {
        if (r?.id && isSecurityRole(r)) ids.add(r.id);
    }
    return ids;
}

export function resolveSecurityRoleIds(): Promise<ReadonlySet<string>> {
    if (!_securityRoleIdsPromise) {
        _securityRoleIdsPromise = fetchSecurityRoleIds().catch(error => {
            _securityRoleIdsPromise = null;
            console.warn('[compliance/context] could not resolve Security roles; Schedule 3 not applied', error);
            return new Set<string>();
        });
    }
    return _securityRoleIdsPromise;
}

export function resetComplianceSecurityRoleCache(): void {
    _securityRoleIdsPromise = null;
}

export async function resolveShiftIsSecurity(input: {
    isSecurity?: boolean | null;
    complianceOverlays?: readonly string[] | null;
    roleName?: string | null;
    roleId?: string | null;
}): Promise<boolean> {
    if (input.isSecurity !== undefined && input.isSecurity !== null) {
        return input.isSecurity;
    }
    if (Array.isArray(input.complianceOverlays)) {
        return input.complianceOverlays.includes('security');
    }
    if (input.roleId) {
        const ids = await resolveSecurityRoleIds();
        if (ids.size > 0 || input.roleName === undefined || input.roleName === null) {
            return ids.has(input.roleId);
        }
    }
    if (input.roleName !== undefined && input.roleName !== null) {
        return isSecurityRoleName(input.roleName);
    }
    return false;
}

export async function resolveShiftJurisdiction(input: {
    jurisdiction?: string | null;
    organizationId?: string | null;
}): Promise<string | undefined> {
    if (input.jurisdiction) return input.jurisdiction;
    if (!input.organizationId) return undefined;
    return (
        getOrganizationJurisdiction(input.organizationId) ??
        (await fetchOrganizationJurisdiction(input.organizationId))
    );
}

// =============================================================================
// AVAILABILITY LOADER (declared slots + assigned shifts for a single day)
// =============================================================================

export async function fetchComplianceAvailability(params: {
    employeeId: string;
    shiftDate: string;
    excludeShiftId?: string | null;
    subDepartmentId?: string | null;
}): Promise<V8AvailabilityData> {
    const { employeeId, shiftDate, excludeShiftId, subDepartmentId } = params;
    const [declared, assigned] = await Promise.all([
        getAvailabilitySlots(employeeId, shiftDate, shiftDate, subDepartmentId),
        getAssignedShiftsForAvailability(employeeId, shiftDate, shiftDate),
    ]);

    return {
        declared_slots: declared.map(s => ({
            slot_date: s.slot_date,
            start_time: s.start_time,
            end_time: s.end_time,
        })),
        assigned_shifts: assigned
            .filter(s => !excludeShiftId || s.id !== excludeShiftId)
            .map(s => ({
                id: s.id,
                date: s.shift_date,
                start_time: s.start_time,
                end_time: s.end_time,
            })),
    };
}

// =============================================================================
// EMPLOYEE COMPLIANCE PROFILE LOADER (for AutoScheduler scenario loader)
// =============================================================================

export type ComplianceEmployeeProfile = NonNullable<PrefetchedEmployeeData['employeeProfile']>;

/**
 * Load an employee's compliance profile (contracts, qualifications, cycle,
 * security/visa/salaried flags) mapped onto the front-door `employeeProfile`
 * shape. Keeps contract-type mapping inside `src/modules/compliance/`.
 */
export async function loadEmployeeComplianceProfile(employeeId: string): Promise<ComplianceEmployeeProfile> {
    const ctx = await fetchV8EmployeeContext(employeeId);
    const contractType: 'FT' | 'PT' | 'CASUAL' =
        ctx.contract_type === 'FULL_TIME'
            ? 'FT'
            : ctx.contract_type === 'PART_TIME' || ctx.contract_type === 'FLEXI_PART_TIME'
                ? 'PT'
                : 'CASUAL';

    return {
        contractType,
        contractedWeeklyHours: ctx.contracted_weekly_hours || undefined,
        ordinaryHoursCycleWeeks: ctx.ordinary_hours_cycle_weeks,
        ordinaryHoursCycleAnchor: ctx.ordinary_hours_cycle_anchor,
        leaveDays: ctx.leave_days,
        employmentStatuses: ctx.employment_statuses,
        isSecurityRole: ctx.is_security_role,
        isStudentVisa: ctx.is_student_visa,
        isSalaried: ctx.is_salaried,
        payBasis: ctx.pay_basis,
        contracts: ctx.contracts,
        qualifications: ctx.qualifications,
    };
}
