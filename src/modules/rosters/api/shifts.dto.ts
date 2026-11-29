import { TemplateGroupType } from '../domain/shift.entity';
import type { TargetEmploymentType } from '@/modules/core/model/employment.types';

export interface CreateShiftData {
    roster_id?: string | null;
    department_id: string;
    shift_date: string;
    start_time: string;
    end_time: string;
    organization_id?: string | null;
    sub_department_id?: string | null;
    /** Dynamic shift-groups catalogue subgroup PK (`shift_subgroups.id`). */
    subgroup_id?: string | null;
    /** @deprecated Legacy group/subgroup fields — omitted when `subgroup_id` is supplied. */
    group_type?: TemplateGroupType | null;
    sub_group_name?: string | null;
    display_order?: number;
    shift_group_id?: string | null;
    shift_subgroup_id?: string | null;
    role_id?: string | null;
    remuneration_level?: number | null;
    /** The paid rest pauses (cl 37) only. The meal break is the window below. */
    paid_break_minutes?: number;
    /** The meal-break window's length, or 0 where the meal break is paid (security). */
    unpaid_break_minutes?: number;
    /** Meal-break start and end, `HH:mm`. Required once a shift runs over 5 hours (cl 36.1). */
    break_start?: string | null;
    break_end?: string | null;
    /** Multi-break scheduled unpaid breaks (`[{ sno, start, end, duration }]`). */
    unpaid_breaks?: Array<{ sno?: number; start: string; end: string; duration?: number }> | null;
    timezone?: string;
    start_at?: string | null;
    end_at?: string | null;
    assigned_employee_id?: string | null;
    required_skills?: string[];
    required_licenses?: string[];
    event_ids?: string[];
    tags?: string[];
    notes?: string | null;
    template_id?: string | null;
    is_from_template?: boolean;
    template_instance_id?: string | null;
    /** How the shift was created: 'manual' | 'template' | 'autoscheduler' */
    creation_source?: string;
    assignment_outcome?: 'confirmed' | 'no_show' | 'emergency_assigned' | 'pending' | null;
    is_training?: boolean;
    synthesis_run_id?: string | null;
    demand_source?: 'baseline' | 'ml_predicted' | 'derived' | null;
    target_employment_type?: TargetEmploymentType | null;
    /** Narrows a 'PT' target to Flexible Part-Time staff only. */
    target_requires_flexible?: boolean;
    demand_group_id?: string | null;
}

export interface UpdateShiftData extends Partial<CreateShiftData> {
    /** Current version read from the shift — enables optimistic concurrency.
     *  If provided and the DB version has moved on, the server returns a
     *  VERSION_CONFLICT error (SQLSTATE 40001 → AppError code 'CONFLICT').
     *  Omit (undefined) to skip the check for non-critical updates. */
    expectedVersion?: number;
}
