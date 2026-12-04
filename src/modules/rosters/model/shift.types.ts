
// Roster & Shift Types
// Extracted from src/api/models/types.ts

import type { TemplateGroupType } from '@/modules/rosters/domain/shift.entity';

type LifecycleStatus =
    | 'draft'
    | 'scheduled'
    | 'active'
    | 'completed'
    | 'cancelled';

type ShiftFlagType =
    | 'on_bidding'
    | 'trade_requested'
    | 'high_priority'
    | 'compliance_issue';





export interface Shift {
    id: string;
    organizationId: string;
    departmentId: string;
    subDepartmentId: string;
    roleId: string;
    shiftDate: string;
    startTime: string;
    endTime: string;
    paidBreakDuration: number;
    unpaidBreakDuration: number;
    length: number;
    netLength: number;
    scheduledLength: number;
    complianceOverride: boolean;
    remunerationLevelId: string;
    assigned_employee_id?: string;
    lifecycleStatus: LifecycleStatus;
    stateId?: string;
    shiftGroupId?: string;
    shiftSubgroupId?: string;
    isDraft: boolean;
    biddingOpenAt?: string;
    biddingCloseAt?: string;
    cancelledAt?: string;
    createdAt: string;
    updatedAt: string;
    role?: string;
    employeeName?: string;
    remunerationLevel?: string;
    flags?: ShiftFlagType[];
    breakDuration?: number;
    notes?: string;
    templateBatchId?: string;
    /**
     * Legacy fixed-group key (`TemplateGroupType`), kept for display only.
     * `shifts` has no such column any more: a shift's group is its subgroup's
     * (`subgroup_id` → `shift_subgroups` → `shift_groups`, the organisation's
     * own list), and the Roster Planner places shifts by that, never by this.
     */
    group_type?: TemplateGroupType;
    last_dropped_by?: string;
    last_rejected_by?: string;
}


/* ============================================================
   LIFECYCLE CONFIGS
   ============================================================ */


