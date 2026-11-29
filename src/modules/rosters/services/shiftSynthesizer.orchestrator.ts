import {
  DemandTensor,
  SynthesizedShift,
  minutesToTime,
  applySupervisorRatios,
  applyMinimumStaff,
} from '../domain/shiftSynthesizer.policy';
import {
  synthesizeShifts,
  getCoverageWindow,
} from './shiftSynthesizer.service';
import { SLOT_MINUTES } from '../domain/shiftSynthesizer.policy';
import type { DemandTensorInsertRow } from '../api/demandTensor.queries';
import { shiftsCommands } from '../api/shifts.commands';
import { synthesisRunsQueries } from '../api/synthesisRuns.queries';
import { processInChunks } from '../domain/bulk-action-engine';
import {
  fetchSupervisoryRatios,
  fetchMinimumStaffRules,
} from '../api/workRules.queries';
import type { CreateShiftData } from '../api/shifts.dto';
import { OFFICE_SYSTEM_KEY, ADMINISTRATION_SYSTEM_KEY } from '../domain/subgroupRules';
import { supabase } from '@/platform/supabase/client';
import { createModuleLogger } from '@/modules/core/lib/logger';
import { tryAutoBuildTemplate, buildClusterKey } from './templateBuilder.service';
import { deriveRoomCount } from './eventFeatureBuilder.service';

// ── Compliance Engine v2 ──────────────────────────────────────────────────────
// Rewired from capstone's compliance.service to the parent's unified engine.
// All synthesized shifts are inserted as Draft for manager review (option b).
// Hard-blocked shifts are NOT silently dropped — they land as Draft with a
// compliance_status flag so a manager can inspect and approve or discard.
//
// TODO: The `shifts` table may not yet have a `compliance_status` column.
//       When it is added (planned for a later phase), stamp it here on insert.
//       For now we log the compliance result and proceed with Draft insertion.
import { runV8Orchestrator } from '@/modules/compliance/v8/index';
import { evaluateShiftShape } from '@/modules/compliance/shape';
import type { ShapeEmploymentTarget } from '@/modules/compliance/shape';
import { buildSkeletonInput } from '@/modules/planning/unified/compliance/input-builder';
import type { V8OrchestratorShift } from '@/modules/compliance/v8/index';
import { fetchOrganizationJurisdiction } from '@/modules/core/lib/organizationJurisdiction';

const logger = createModuleLogger('shiftSynthesizer.orchestrator');

export interface SynthesizeAndInsertParams {
  demandTensors?: DemandTensor[];
  demandTensorRows?: DemandTensorInsertRow[];
  /** Optional legacy roster audit reference (shifts themselves are placed by `subgroup_id`). */
  rosterId?: string | null;
  departmentId: string;
  shiftDate: string; // YYYY-MM-DD
  organizationId?: string;
  timezone?: string;
  /** When provided, stamped onto every created shift so the run can be rolled back. */
  synthesisRunId?: string;
  /** Pre-synthesized shifts from templates (Step 1). */
  baselineShifts?: SynthesizedShift[];
  /** Pass the array of unassigned shift IDs computed from dry run for immediate deletion. */
  suggestedDeletions?: string[];
  /** Gate supervisor-ratio expansion (Step 6). Default true. */
  enforceSupervisorRatios?: boolean;
  /** Gate minimum-staff enforcement (Step 7). Default true. */
  enforceMinimumStaff?: boolean;
  /** Gate min 3h / max 12h shift duration (Steps 8-9). Default true. */
  enforceMinMax?: boolean;
  /** Merge sub-1h spikes into adjacent shifts. Default false. */
  mergeMicroPeaks?: boolean;
  /**
   * When true (default), attempt to auto-build or refresh an L9 demand template
   * for each unique event_id found in demandTensorRows after a successful insert.
   * Set to false in tests or callers that want to skip the post-synthesis step.
   */
  enableTemplateBuilder?: boolean;
}

export interface SynthesizeAndInsertResult {
  createdCount: number;
  deletedCount: number;
  failed: Array<{ index: number; reason: string }>;
  synthesizedShifts: SynthesizedShift[];
}

export interface ResolveSynthesizerSubgroupParams {
  organizationId: string;
  subDepartmentId: string;
  isFullTime: boolean;
  preferredGroupHint?: string | null;
}

interface ActiveShiftGroupRow {
  id: string;
  name: string;
  system_key: string | null;
  sort_order: number;
}

interface ActiveShiftSubgroupRow {
  id: string;
  name: string;
  group_id: string;
  system_key: string | null;
  sort_order: number;
}

async function fetchActiveShiftGroups(organizationId: string): Promise<ActiveShiftGroupRow[]> {
  const { data, error } = await supabase
    .from('shift_groups')
    .select('id, name, system_key, sort_order')
    .eq('organization_id', organizationId)
    .is('archived_at', null)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });
  if (error) throw new Error(`Failed to read shift groups: ${error.message}`);
  return (data ?? []) as ActiveShiftGroupRow[];
}

/**
 * Resolve (or create a `'General'` row in `shift_subgroups` for) the subgroup
 * a synthesized shift belongs in:
 *  - Full-time (`isFullTime === true`) → locked Office / Administration subgroup
 *    (`system_key = 'office'` / `'administration'`).
 *  - Non-FT → active non-Office group matching `preferredGroupHint` (by id or
 *    normalised name) if any, else first active non-Office group that already
 *    has a subgroup in `subDepartmentId`, else first active non-Office group —
 *    creating a `'General'` row in `shift_subgroups` only if none exists.
 */
export async function resolveSynthesizerSubgroupId(
  params: ResolveSynthesizerSubgroupParams,
  prefetchedGroups?: ActiveShiftGroupRow[],
): Promise<string> {
  const groups = prefetchedGroups ?? await fetchActiveShiftGroups(params.organizationId);
  const { data: sgRows, error: sgErr } = await supabase
    .from('shift_subgroups')
    .select('id, name, group_id, system_key, sort_order')
    .eq('organization_id', params.organizationId)
    .eq('sub_department_id', params.subDepartmentId)
    .is('archived_at', null)
    .order('sort_order', { ascending: true })
    .order('name', { ascending: true });
  if (sgErr) throw new Error(`Failed to read shift subgroups: ${sgErr.message}`);

  const subgroups = (sgRows ?? []) as ActiveShiftSubgroupRow[];

  if (params.isFullTime) {
    const officeGroup = groups.find((g) => g.system_key === OFFICE_SYSTEM_KEY);
    if (!officeGroup) {
      throw new Error(
        `Cannot place full-time synthesized shift: no active Office shift group exists for organisation ${params.organizationId}.`,
      );
    }
    const adminSubgroup =
      subgroups.find((sg) => sg.group_id === officeGroup.id && sg.system_key === ADMINISTRATION_SYSTEM_KEY)
      ?? subgroups.find((sg) => sg.group_id === officeGroup.id);
    if (!adminSubgroup) {
      throw new Error(
        `Cannot place full-time synthesized shift: no active Administration subgroup exists for sub-department ${params.subDepartmentId}.`,
      );
    }
    return adminSubgroup.id;
  }

  const nonOfficeGroups = groups.filter((g) => g.system_key !== OFFICE_SYSTEM_KEY);
  if (nonOfficeGroups.length === 0) {
    throw new Error(
      `Cannot place synthesized shift: no active non-Office shift group exists for organisation ${params.organizationId}.`,
    );
  }

  const normalizedHint = params.preferredGroupHint?.trim().toLowerCase().replace(/_/g, ' ') || '';
  const hintedGroup = normalizedHint
    ? nonOfficeGroups.find(
        (g) => g.id === params.preferredGroupHint || g.name.trim().toLowerCase() === normalizedHint,
      )
    : undefined;

  const targetGroup =
    hintedGroup
    ?? nonOfficeGroups.find((g) => subgroups.some((sg) => sg.group_id === g.id))
    ?? nonOfficeGroups[0];

  const groupSubgroups = subgroups.filter((sg) => sg.group_id === targetGroup.id);
  const existingSubgroup =
    groupSubgroups.find((sg) => sg.name.trim().toLowerCase() === 'general')
    ?? groupSubgroups[0];
  if (existingSubgroup) {
    return existingSubgroup.id;
  }

  const { data: created, error: createErr } = await supabase
    .from('shift_subgroups')
    .insert({
      organization_id: params.organizationId,
      sub_department_id: params.subDepartmentId,
      group_id: targetGroup.id,
      name: 'General',
      sort_order: 0,
    })
    .select('id')
    .single();
  if (createErr || !created) {
    throw new Error(`Failed to create default shift subgroup: ${createErr?.message}`);
  }
  return created.id;
}

function subgroupResolutionKey(shift: SynthesizedShift): string {
  return `${shift.subDepartmentId}|${shift.target_employment_type === 'FT' ? 'FT' : 'NON_FT'}|${shift.buildingType ?? ''}`;
}

/**
 * The breaks a synthesized shift owes. The synthesiser is the one shift creator
 * with no manager in the loop, so it places the meal break itself: 30 minutes
 * (cl 36.1) once the span passes five hours, in the middle of the span on the
 * quarter hour, so neither stretch is longer than it has to be (cl 36.2). Then
 * the paid rest pauses cl 37 owes on what is left.
 *
 * Skeletons used to be written break-less under a shape exemption — which the
 * table's CHECK constraints refused, so every synthesized shift over five hours
 * failed to insert. A real break costs half an hour of coverage per person;
 * a shift that cannot be saved costs all of it.
 */
function skeletonBreaks(startMinutes: number, endMinutes: number): {
  break_start: string | null;
  break_end: string | null;
  unpaid_break_minutes: number;
  paid_break_minutes: number;
} {
  const gross = endMinutes - startMinutes;
  const meal = gross > 300 ? 30 : 0;
  const net = gross - meal;
  const paid = net >= 480 ? 30 : net >= 240 ? 15 : 0;
  if (meal === 0) {
    return { break_start: null, break_end: null, unpaid_break_minutes: 0, paid_break_minutes: paid };
  }
  const from = startMinutes + Math.floor((gross - meal) / 2 / 15) * 15;
  return {
    break_start: minutesToTime(from),
    break_end: minutesToTime(from + meal),
    unpaid_break_minutes: meal,
    paid_break_minutes: paid,
  };
}

/**
 * Validate a synthesized shift before insertion (no employee assigned yet).
 *
 * Two layers, because they answer different questions:
 *
 *   1. SHAPE — is this shift lawful in itself? Minimum engagement (or the
 *      full-time 7.6h floor), maximum duration, meal break, rest pauses. These
 *      depend only on the shift, so they are checked here at CREATION. This
 *      used to be done by running the V8 engine with `employee_id: 'skeleton'`
 *      so that "only structural rules fire" — a workaround for the fact that
 *      those rules lived behind an employee-scoped API. They no longer do.
 *
 *   2. V8 skeleton — the remaining employee-independent structural rules.
 *
 * Returns the combined status. 'BLOCKING' shifts are still inserted as Draft so
 * managers can review — they are never silently dropped.
 */
function runSkeletonCompliance(
  shift: SynthesizedShift,
  shiftDate: string,
  organizationId?: string,
  jurisdiction?: string,
): { status: string; blocked: boolean } {
  const startTime = minutesToTime(shift.startMinutes);
  const endTime = minutesToTime(shift.endMinutes);
  const breaks = skeletonBreaks(shift.startMinutes, shift.endMinutes);

  // Layer 1 — shift shape, judged with the breaks the payload will carry.
  const shapeResult = evaluateShiftShape({
    shift_date: shiftDate,
    start_time: startTime,
    end_time: endTime,
    ...breaks,
    is_training: false,
    target_employment_type: (shift.target_employment_type as ShapeEmploymentTarget) ?? 'Casual',
    target_requires_flexible: shift.target_requires_flexible ?? false,
    jurisdiction,
  });

  // Layer 2 — remaining structural V8 rules.
  const candidateShift: V8OrchestratorShift = {
    id: `synth-${shift.roleId}-${shift.startMinutes}-${shift.endMinutes}`,
    date: shiftDate,
    start_time: startTime,
    end_time: endTime,
    organization_id: organizationId,
    jurisdiction,
    role_id: shift.roleId,
    required_qualifications: [],
    break_minutes: breaks.unpaid_break_minutes,
  };

  const result = runV8Orchestrator(buildSkeletonInput({ candidateShift }));

  const blocked = shapeResult.blocking || result.overall_status === 'BLOCKING';
  const status = blocked
    ? 'BLOCKING'
    : (shapeResult.status === 'WARNING' || result.overall_status === 'WARNING')
      ? 'WARNING'
      : result.overall_status;

  return { status, blocked };
}

/**
 * Expand a single SynthesizedShift (which may have headcount > 1)
 * into individual CreateShiftData payloads ready for DB insertion.
 */
function expandToCreatePayloads(
  shifts: SynthesizedShift[],
  params: SynthesizeAndInsertParams,
  organizationId: string,
  subgroupByKey: ReadonlyMap<string, string>,
): CreateShiftData[] {
  const payloads: CreateShiftData[] = [];

  for (const shift of shifts) {
    const subgroupId = subgroupByKey.get(subgroupResolutionKey(shift));
    if (!subgroupId) {
      throw new Error(`Missing resolved shift_subgroup_id for sub-department ${shift.subDepartmentId}`);
    }
    const base: CreateShiftData = {
      roster_id: null,
      department_id: params.departmentId,
      shift_date: params.shiftDate,
      start_time: minutesToTime(shift.startMinutes),
      end_time: minutesToTime(shift.endMinutes),
      sub_department_id: shift.subDepartmentId,
      role_id: shift.roleId,
      organization_id: organizationId,
      timezone: params.timezone ?? 'Australia/Sydney',
      creation_source: 'synthesizer',
      // A lawful break, placed by the synthesiser — see skeletonBreaks. The
      // manager can move it; there is no exemption to write one without.
      ...skeletonBreaks(shift.startMinutes, shift.endMinutes),
      synthesis_run_id: params.synthesisRunId ?? null,
      subgroup_id: subgroupId,
      notes: shift.reasons?.[0],
      demand_source: shift.demand_source,
      target_employment_type: shift.target_employment_type,
      demand_group_id: shift.demand_group_id,
    };

    for (let i = 0; i < shift.headcount; i++) {
      payloads.push({ ...base });
    }
  }

  return payloads;
}

/**
 * Phase 2 Refactor: Maps native `demand_tensor` (L7) rows to `DemandTensor` objects.
 * Performs a lookup in `function_map` and `roles` to resolve the exact `role_id`
 * and `sub_department_id` for each (function, level) bucket.
 */
async function mapRowsToTensors(rows: DemandTensorInsertRow[]): Promise<DemandTensor[]> {
  if (rows.length === 0) return [];

  // 1. Fetch the taxonomy mappings
  const { data: fmap, error: fErr } = await supabase.from('function_map').select('*');
  // TODO: 'employment_type' does not exist on the roles table in the generated types (schema drift).
  // Cast as any to access the column until the generated types are regenerated.
  const { data: roles, error: rErr } = await (supabase as any).schema('hr').from('roles').select('id, remuneration_level, subdepartment_id, employment_type') as { data: any[] | null; error: any };

  if (fErr || rErr) {
    logger.error('Failed to fetch taxonomy for demand mapping', { fErr, rErr, operation: 'mapRowsToTensors' });
    return [];
  }

  // 2. Group headcounts by resolved role_id
  const roleTensors = new Map<string, DemandTensor>();

  for (const row of rows) {
    // A single function_code can map to multiple sub-departments (e.g., F&B -> Culinary & Service)
    const matches = (fmap ?? []).filter(f => f.function_code === row.function_code);

    for (const m of matches) {
      // Find the specific role matching this sub-department and level
      const targetRole = (roles ?? []).find(r =>
        r.subdepartment_id === m.sub_department_id &&
        r.remuneration_level === row.level
      );

      if (!targetRole) {
        // This is expected for roles outside the current department scope
        continue;
      }

      const roleId = targetRole.id;
      if (!roleTensors.has(roleId)) {
        roleTensors.set(roleId, {
          roleId,
          subDepartmentId: m.sub_department_id,
          demandSource: 'derived',
          slots: SLOT_MINUTES.map(start => ({
            slotStart: start,
            slotEnd: start + 30,
            requiredHeadcount: 0,
            residualHeadcount: 0,
            residualHeadcountInt: 0,
          })),
        });
      }

      const tensor = roleTensors.get(roleId)!;
      const weightedHeadcount = Math.round(row.headcount * (m.weight ?? 1.0));

      if (row.slice_idx >= 0 && row.slice_idx < tensor.slots.length) {
        const slot = tensor.slots[row.slice_idx];
        slot.requiredHeadcount += weightedHeadcount;
        slot.residualHeadcount += weightedHeadcount;
        slot.residualHeadcountInt += weightedHeadcount;

        // Append explanations from the L7 row to the slot
        if (row.explanation && Array.isArray(row.explanation)) {
          const reasons = slot.reasons ?? [];
          // Deduplicate and append
          for (const exp of row.explanation) {
            if (typeof exp === 'string' && !reasons.includes(exp)) {
              reasons.push(exp);
            }
          }
          slot.reasons = reasons;
        }
      }
    }
  }

  return Array.from(roleTensors.values());
}

/**
 * Fire-and-forget post-synthesis hook: attempt to auto-build (or refresh) an
 * L9 demand template for each unique event_id present in demandTensorRows.
 *
 * Each event is processed independently -- one bad event does not abort the rest.
 * This function must never be awaited before the orchestrator returns its result.
 */
async function runTemplateBuilderForEvents(
  demandTensorRows: DemandTensorInsertRow[],
): Promise<void> {
  // Collect unique non-null event_ids from this run's tensor rows.
  const eventIds = [
    ...new Set(
      demandTensorRows
        .map((r) => r.event_id)
        .filter((id): id is string => id != null && id !== ''),
    ),
  ];

  if (eventIds.length === 0) return;

  await Promise.allSettled(
    eventIds.map(async (eventId) => {
      try {
        const { data: ev, error: evErr } = await supabase
          .from('venueops_events')
          .select('event_type_name, estimated_total_attendance, service_type, alcohol, venue_names')
          .eq('event_id', eventId)
          .single();

        if (evErr || !ev) {
          logger.warn('templateBuilder: could not fetch event row', { operation: 'runTemplateBuilderForEvents', eventId, error: evErr?.message });
          return;
        }

        const clusterKey = buildClusterKey({
          event_type:   ev.event_type_name ?? null,
          pax:          ev.estimated_total_attendance ?? 0,
          service_type: ev.service_type ?? null,
          alcohol:      ev.alcohol ?? null,
          room_count:   deriveRoomCount(ev.venue_names ?? null),
        });

        const template = await tryAutoBuildTemplate(clusterKey);
        if (template) {
          logger.info('templateBuilder: template upserted', {
            operation: 'runTemplateBuilderForEvents',
            eventId,
            templateCode: template.template_code,
            clusterKey,
          });
        } else {
          logger.info('templateBuilder: insufficient sample size, skipped', { operation: 'runTemplateBuilderForEvents', eventId, clusterKey });
        }
      } catch (err) {
        logger.warn('templateBuilder: error processing event', {
          operation: 'runTemplateBuilderForEvents',
          eventId,
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }),
  );
}

/**
 * Full pipeline: synthesize shifts from demand tensors, apply business rules
 * (supervisor ratios + minimum staff), run compliance check per shift,
 * then insert all as draft shifts for manager review.
 *
 * Compliance rewiring (Phase 2c):
 *   - Capstone's compliance.service calls are replaced by runV8Orchestrator()
 *     from the parent's Compliance Engine v2.
 *   - Skeleton mode (employee_id = 'skeleton') evaluates structural rules only.
 *   - Option (b): all synthesized shifts land as Draft regardless of compliance
 *     status -- hard-blocked shifts are flagged in logs for manager review.
 *   - TODO: stamp compliance_status column on shift row once schema supports it.
 */
export async function synthesizeAndInsertShifts(
  params: SynthesizeAndInsertParams,
): Promise<SynthesizeAndInsertResult> {
  // Resolve demand tensors: either passed directly (ML fallback) or mapped from L7 rows (Rules)
  let demandTensors = params.demandTensors || [];
  if (params.demandTensorRows && params.demandTensorRows.length > 0) {
    const mapped = await mapRowsToTensors(params.demandTensorRows);
    // If we have both, prefer the mapped rows (rule-engine primary)
    demandTensors = mapped.length > 0 ? mapped : demandTensors;
  }

  let deletedCount = 0;
  if (params.suggestedDeletions && params.suggestedDeletions.length > 0) {
    try {
      deletedCount = await shiftsCommands.bulkDeleteShifts(
        params.suggestedDeletions,
      );
    } catch (err) {
      logger.error(
        'Failed to remove draft shift redundancies before new allocation',
        {
          err,
          operation: '',
        },
      );
    }
  }

  const enforceSupervisorRatios = params.enforceSupervisorRatios !== false;
  const enforceMinimumStaff = params.enforceMinimumStaff !== false;
  const synthesizeOptions = {
    enforceMinMax: params.enforceMinMax !== false,
    mergeMicroPeaks: params.mergeMicroPeaks === true,
  };

  // 1. Synthesize shifts from each demand tensor with the caller's options.
  const allShifts: SynthesizedShift[] = [];
  let globalCoverageWindow: { start: number; end: number } | null = null;

  for (const tensor of demandTensors) {
    const shifts = synthesizeShifts(tensor, synthesizeOptions);
    allShifts.push(...shifts);

    const cw = getCoverageWindow(tensor.slots);
    if (cw) {
      if (!globalCoverageWindow) {
        globalCoverageWindow = { ...cw };
      } else {
        globalCoverageWindow.start = Math.min(
          globalCoverageWindow.start,
          cw.start,
        );
        globalCoverageWindow.end = Math.max(globalCoverageWindow.end, cw.end);
      }
    }
  }

  if (allShifts.length === 0 && !globalCoverageWindow) {
    return { createdCount: 0, deletedCount, failed: [], synthesizedShifts: [] };
  }

  // 2. Fetch business rules from work_rules table only if we might use them.
  const subDeptIds = [
    ...new Set([
      ...allShifts.map((s) => s.subDepartmentId),
      ...(params.demandTensors ?? []).map((t) => t.subDepartmentId),
    ]),
  ];
  const [ratios, minimums] = await Promise.all([
    enforceSupervisorRatios
      ? fetchSupervisoryRatios(subDeptIds)
      : Promise.resolve([]),
    enforceMinimumStaff
      ? fetchMinimumStaffRules(subDeptIds)
      : Promise.resolve([]),
  ]);

  // 3. Apply supervisor ratios then minimum staff rules, each gated by flag.
  let finalShifts = enforceSupervisorRatios
    ? applySupervisorRatios(allShifts, ratios)
    : allShifts;

  // Add pre-synthesized baseline shifts
  if (params.baselineShifts) {
    finalShifts = [...finalShifts, ...params.baselineShifts];
  }

  if (globalCoverageWindow && enforceMinimumStaff) {
    finalShifts = applyMinimumStaff(
      finalShifts,
      minimums,
      globalCoverageWindow,
    );
  }

  // 4. Run Compliance Engine v2 per synthesized shift (skeleton -- no employee).
  //    All shifts proceed to Draft regardless of compliance status (option b).
  //    Blocked shifts are logged so managers can review them in the Draft queue.
  const jurisdiction = params.organizationId
    ? await fetchOrganizationJurisdiction(params.organizationId)
    : undefined;
  let complianceBlockedCount = 0;
  for (const shift of finalShifts) {
    const { status, blocked } = runSkeletonCompliance(shift, params.shiftDate, params.organizationId, jurisdiction);
    if (blocked) {
      complianceBlockedCount++;
      logger.warn('synthesized shift has structural compliance violation -- inserting as Draft for manager review', {
        operation: 'synthesizeAndInsertShifts',
        roleId: shift.roleId,
        subDepartmentId: shift.subDepartmentId,
        startMinutes: shift.startMinutes,
        endMinutes: shift.endMinutes,
        headcount: shift.headcount,
        complianceStatus: status,
        // TODO: stamp compliance_status on the shift row once the column exists.
      });
    }
  }

  if (complianceBlockedCount > 0) {
    logger.info('compliance check complete -- blocked shifts still inserted as Draft', {
      operation: 'synthesizeAndInsertShifts',
      totalShifts: finalShifts.length,
      complianceBlockedCount,
    });
  }

  // 5. Resolve a live shift_subgroups row for each (subDepartmentId, isFullTime, hint) tuple.
  let organizationId = params.organizationId;
  if (!organizationId) {
    const { data: dept, error: deptErr } = await supabase
      .from('departments')
      .select('organization_id')
      .eq('id', params.departmentId)
      .single();
    if (deptErr || !dept?.organization_id) {
      throw new Error(
        `Cannot resolve organisation for department ${params.departmentId}: ${deptErr?.message ?? 'not found'}`,
      );
    }
    organizationId = dept.organization_id;
  }

  const subgroupByKey = new Map<string, string>();
  if (finalShifts.length > 0) {
    const activeGroups = await fetchActiveShiftGroups(organizationId);
    for (const shift of finalShifts) {
      const key = subgroupResolutionKey(shift);
      if (subgroupByKey.has(key)) continue;
      const resolvedId = await resolveSynthesizerSubgroupId(
        {
          organizationId,
          subDepartmentId: shift.subDepartmentId,
          isFullTime: shift.target_employment_type === 'FT',
          preferredGroupHint: shift.buildingType ?? null,
        },
        activeGroups,
      );
      subgroupByKey.set(key, resolvedId);
    }
  }

  // 6. Expand headcount into individual CreateShiftData payloads
  const payloads = expandToCreatePayloads(
    finalShifts,
    params,
    organizationId,
    subgroupByKey,
  );

  if (payloads.length === 0) {
    return {
      createdCount: 0,
      deletedCount,
      failed: [],
      synthesizedShifts: finalShifts,
    };
  }

  // 7. Bulk insert using processInChunks (20 at a time)
  const results = await processInChunks(
    payloads.map((_, i) => String(i)),
    async (index) => {
      return shiftsCommands.createShift(payloads[Number(index)]);
    },
  );

  const failed: Array<{ index: number; reason: string }> = [];
  let createdCount = 0;
  const createdV8ShiftIds: string[] = [];

  for (const r of results) {
    if (r.ok) {
      createdCount++;
      const shift = (r as { value: { id?: string } }).value;
      if (shift?.id) createdV8ShiftIds.push(shift.id);
    } else {
      failed.push({
        index: Number(r.id),
        reason: (r as { id: string; ok: false; error: string }).error,
      });
    }
  }

  // 8. Stamp synthesis_run_id onto the new rows directly.
  //    The sm_create_shift RPC has a hardcoded field allow-list that predates
  //    this column, so it silently drops synthesis_run_id from the payload.
  if (params.synthesisRunId && createdV8ShiftIds.length > 0) {
    const { error: stampErr } = await supabase
      .from('shifts')
      .update({ synthesis_run_id: params.synthesisRunId })
      .in('id', createdV8ShiftIds);
    if (stampErr) {
      logger.error('failed to stamp synthesis_run_id', {
        runId: params.synthesisRunId,
        shiftIdCount: createdV8ShiftIds.length,
        supabaseError: stampErr.message,
        operation: '',
      });
    }
  }

  // 9. Fire-and-forget: attempt to auto-build / refresh L9 demand templates for
  //    each unique event_id present in this run's tensor rows.
  //    Guard: only when enableTemplateBuilder is not explicitly false, tensor rows
  //    exist, and at least one row carries a non-null event_id.
  const enableTemplateBuilder = params.enableTemplateBuilder !== false;
  const tensorRows = params.demandTensorRows;
  if (
    enableTemplateBuilder &&
    tensorRows &&
    tensorRows.length > 0 &&
    tensorRows.some((r) => r.event_id != null && r.event_id !== '')
  ) {
    // Intentionally not awaited -- must not block the return value.
    void runTemplateBuilderForEvents(tensorRows);
  }

  return { createdCount, deletedCount, failed, synthesizedShifts: finalShifts };
}

/**
 * Rollback a synthesis run. Deletes shifts that match the run id AND are still unassigned.
 * Assigned shifts are kept -- someone has already committed.
 */
export async function rollbackSynthesisRun(runId: string): Promise<{
  deletedCount: number;
  skippedAssigned: number;
  failedDeletes: Array<{ id: string; reason: string }>;
  orphaned: boolean;
}> {
  return synthesisRunsQueries.rollbackRun(runId);
}
