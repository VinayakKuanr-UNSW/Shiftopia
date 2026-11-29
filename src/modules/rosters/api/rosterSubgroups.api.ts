/**
 * Template-application preview and undo RPCs.
 *
 * Every write here takes `dryRun`. The confirmation dialogs call it with
 * `dryRun: true` and show the counts that come back; the confirm button calls it
 * again with `false`. One code path for both, so the dialog cannot promise
 * something the action then does differently.
 *
 * Per-day subgroup CRUD (`delete_roster_subgroup_v2`, `rename_roster_subgroup_v2`,
 * `add_roster_subgroup_range`) was retired in favour of `shift_subgroups` CRUD
 * (`src/modules/shift-groups/api/shiftGroups.api.ts`).
 */

import { z } from 'zod';
import { callRpc } from '@/platform/supabase/rpc/client';

// ── Template application: preview and undo ─────────────────────────────────────

const TemplateApplicationPreviewRow = z.object({
  from_date: z.string(),
  to_date:   z.string(),
  existing_templates: z.array(z.object({
    template_id:      z.string(),
    name:             z.string(),
    shifts:           z.number(),
    first_date:       z.string(),
    last_date:        z.string(),
    is_this_template: z.boolean(),
  })),
  manual_shifts:   z.number(),
  would_create:    z.number(),
  already_applied: z.number(),
  duplicates:      z.number(),
});

export interface TemplateApplicationPreview {
  fromDate: string;
  toDate: string;
  /** Templates whose shifts are already on these days. */
  existingTemplates: Array<{
    templateId: string;
    name: string;
    shifts: number;
    firstDate: string;
    lastDate: string;
    isThisTemplate: boolean;
  }>;
  /** Shifts on these days that came from no template. */
  manualShifts: number;
  /** Instances the apply would create (before its past / day-typed skips). */
  wouldCreate: number;
  /** Instances already there from an earlier apply of the same template; skipped. */
  alreadyApplied: number;
  /** New instances identical to a shift already there (sub-group, times, role). */
  duplicates: number;
}

export async function previewTemplateApplication(params: {
  templateId: string;
  startDate: string;
  endDate: string;
  targetDepartmentId?: string;
  targetSubDepartmentId?: string;
}): Promise<TemplateApplicationPreview> {
  const r = await callRpc(
    'preview_template_application',
    {
      p_template_id:              params.templateId,
      p_start_date:               params.startDate,
      p_end_date:                 params.endDate,
      p_target_department_id:     params.targetDepartmentId ?? null,
      p_target_sub_department_id: params.targetSubDepartmentId ?? null,
    },
    TemplateApplicationPreviewRow,
  );
  return {
    fromDate: r.from_date,
    toDate:   r.to_date,
    existingTemplates: r.existing_templates.map(t => ({
      templateId:     t.template_id,
      name:           t.name,
      shifts:         t.shifts,
      firstDate:      t.first_date,
      lastDate:       t.last_date,
      isThisTemplate: t.is_this_template,
    })),
    manualShifts:   r.manual_shifts,
    wouldCreate:    r.would_create,
    alreadyApplied: r.already_applied,
    duplicates:     r.duplicates,
  };
}

const TemplateUndoRow = z.union([
  z.object({ success: z.literal(false), message: z.string() }),
  z.object({
    success:        z.literal(true),
    batch_id:       z.string(),
    template_id:    z.string(),
    start_date:     z.string(),
    end_date:       z.string(),
    shifts_deleted: z.number(),
    assigned:       z.number(),
    published:      z.number(),
    shifts_kept:    z.number(),
  }),
]);

export interface TemplateUndo {
  batchId: string;
  templateId: string;
  startDate: string;
  endDate: string;
  shiftsDeleted: number;
  assigned: number;
  published: number;
  /** Shifts that had started, so stay. */
  shiftsKept: number;
}

/** Throws when the application no longer exists (someone else undid it). */
export async function undoTemplateApplication(batchId: string, userId: string, dryRun: boolean): Promise<TemplateUndo> {
  const r = await callRpc(
    'undo_template_batch',
    { p_batch_id: batchId, p_user_id: userId, p_dry_run: dryRun },
    TemplateUndoRow,
  );
  if (!r.success) throw new Error(r.message);
  return {
    batchId:       r.batch_id,
    templateId:    r.template_id,
    startDate:     r.start_date,
    endDate:       r.end_date,
    shiftsDeleted: r.shifts_deleted,
    assigned:      r.assigned,
    published:     r.published,
    shiftsKept:    r.shifts_kept,
  };
}
