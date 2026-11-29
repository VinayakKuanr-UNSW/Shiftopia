// src/types/templates.ts
// Complete TypeScript types for Templates module - Production Ready

import type { TargetEmploymentType } from '@/modules/core/model/employment.types';
import { parseScheduledBreaks } from '@/modules/rosters/domain/break-items';

/* ============================================================
   BASE TYPES
   ============================================================ */

type TemplateStatus = 'draft' | 'published' | 'archived';






/* ============================================================
      FRONTEND TYPES (camelCase)
      ============================================================ */

export interface TemplateShift {
  id: string | number;
  name?: string;
  roleId?: string;
  roleName?: string;
  remunerationLevel?: number;
  remunerationLevelName?: string;
  startTime: string;
  endTime: string;
  netLength?: number;
  /** The paid rest pauses (cl 37) only. */
  paidBreakDuration: number;
  /** The meal break's length, or 0 where it is paid (security). */
  unpaidBreakDuration: number;
  /** Meal-break start and end, `HH:mm`. Required once the shift runs over 5 hours (cl 36.1). */
  breakStart?: string | null;
  breakEnd?: string | null;
  /** Ordered scheduled unpaid breaks (`[{ sno, start, end, duration }]`). */
  unpaidBreaks?: Array<{ sno?: number; start: string; end: string; duration?: number }> | null;
  requiredStaff?: number;
  skills: string[];
  licenses: string[];
  siteTags: string[];
  eventTags: string[];
  notes?: string;
  sortOrder: number;
  /**
   * 0 = Sunday .. 6 = Saturday; null means "any day".
   *
   * apply_template_to_date_range_v2 stamps a shift when
   * `day_of_week IS NULL OR day_of_week = <the day>`, so null and 0 are
   * distinct states — never coerce one into the other.
   */
  dayOfWeek?: number | null;
  /**
   * Which employment type this shift is for. NOT NULL in the database with no
   * default, so a shift saved without it is rejected outright — see
   * `template_shifts_target_employment_type_check` ('FT' | 'PT' | 'Casual').
   *
   * The shift modal has always collected this (it is a required field there);
   * the template editor dropped it while building its payload, which made every
   * new template shift unsaveable once the column became mandatory.
   */
  targetEmploymentType?: TargetEmploymentType | null;
  /** Narrows a 'PT' target to Flexible Part-Time only. Invalid on FT/Casual. */
  targetRequiresFlexible?: boolean;
}

export interface SubGroup {
  id: string | number;
  name: string;
  description?: string;
  shifts: TemplateShift[];
  sortOrder: number;
  /** The sub-department's list entry this template subgroup stands for. */
  subgroupId?: string;
  /** 'administration' for Office's locked subgroup. */
  systemKey?: string | null;
  archived?: boolean;
}

export interface Group {
  id: string | number;
  name: string;
  description?: string;
  color: string;
  icon?: string;
  subGroups: SubGroup[];
  sortOrder: number;
  /** The organisation's group (shift_groups.id). Name and colour come from it. */
  groupId?: string;
  /** 'office' for the locked full-time group. */
  systemKey?: string | null;
  /** Archived in Settings: shown while the template still holds it, takes no new subgroups. */
  archived?: boolean;
}


export interface Template {
  id: string | number;
  name: string;
  description?: string;
  status: TemplateStatus;
  organizationId: string;
  departmentId: string;
  subDepartmentId: string;
  organizationName?: string;
  departmentName?: string;
  subDepartmentName?: string;
  publishedMonth?: string;
  publishedAt?: string;
  publishedBy?: string;
  startDate?: string;
  endDate?: string;
  createdBy?: string;
  lastEditedBy?: string;
  version: number;
  appliedCount: number;
  createdAt: string;
  updatedAt: string;
  isBaseTemplate?: boolean;
  isActive?: boolean;
  groups: Group[];
}

export interface TemplateBatch {
  id: string;
  templateId: string;
  startDate: string;
  endDate: string;
  source: 'templates_page' | 'roster_modal';
  appliedBy: string;
  appliedByName?: string;
  appliedAt: string;
}


/* ============================================================
      INPUT TYPES
      ============================================================ */

export interface CreateTemplateInput {
  name: string;
  description?: string;
  organizationId: string;
  departmentId: string;
  subDepartmentId: string;
  month?: string; // YYYY-MM
}




/* ============================================================
      RPC RESPONSE TYPES
      ============================================================ */

export interface SaveTemplateResult {
  success: boolean;
  new_version: number | null;
  error_message: string | null;
}


export interface VersionCheckResult {
  version_match: boolean;
  current_version: number | null;
  last_edited_by: string | null;
  last_edited_at: string | null;
}


/* ============================================================
      VALIDATION TYPES
      ============================================================ */

interface ValidationResult {
  valid: boolean;
  errors: string[];
}

/* ============================================================
      CONVERSION FUNCTIONS
      ============================================================ */

/**
 * Coerce a remuneration level to its smallint number.
 * DB column is smallint (HR framework); older editor state / payloads may
 * carry the display label ("Level 4") — strip to the digits so the
 * save_template_full RPC never sees a non-numeric value.
 */
export function normalizeRemunerationLevel(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string') {
    const n = parseInt(v.replace(/\D+/g, ''), 10);
    return Number.isNaN(n) ? null : n;
  }
  return null;
}

export function dbShiftToFrontend(dbShift: any): TemplateShift {
  return {
    id: dbShift.id,
    name: dbShift.name || undefined,
    roleId: dbShift.roleId || dbShift.role_id || undefined,
    roleName: dbShift.roleName || dbShift.role_name || undefined,
    remunerationLevel:
      normalizeRemunerationLevel(dbShift.remunerationLevel ?? dbShift.remuneration_level) ?? undefined,
    remunerationLevelName:
      dbShift.remunerationLevelName || dbShift.remuneration_level_name || undefined,
    startTime: dbShift.startTime || dbShift.start_time || '09:00',
    endTime: dbShift.endTime || dbShift.end_time || '17:00',
    netLength:
      dbShift.netLength ||
      dbShift.net_length_hours ||
      dbShift.net_length ||
      undefined,
    paidBreakDuration:
      dbShift.paidBreakDuration ??
      dbShift.paid_break_minutes ??
      dbShift.paid_break_duration ??
      0,
    unpaidBreakDuration:
      dbShift.unpaidBreakDuration ??
      dbShift.unpaid_break_minutes ??
      dbShift.unpaid_break_duration ??
      0,
    skills: dbShift.skills || dbShift.required_skills || [],
    licenses: dbShift.licenses || dbShift.required_licenses || [],
    siteTags: dbShift.siteTags || dbShift.site_tags || [],
    eventTags: dbShift.eventTags || dbShift.event_tags || [],
    notes: dbShift.notes || undefined,
    sortOrder: dbShift.sortOrder ?? dbShift.sort_order ?? 0,
    breakStart: dbShift.breakStart ?? dbShift.break_start ?? null,
    breakEnd: dbShift.breakEnd ?? dbShift.break_end ?? null,
    unpaidBreaks: Array.isArray(dbShift.unpaidBreaks ?? dbShift.unpaid_breaks)
      ? parseScheduledBreaks(dbShift.unpaidBreaks ?? dbShift.unpaid_breaks)
      : null,
    // `?? null`, never `?? 0` — 0 is Sunday, not "unset". Coercing here made
    // every weekday-less shift claim to be a Sunday shift.
    // Check !== undefined explicitly so null (the "every day" choice) is not skipped.
    dayOfWeek:
      dbShift.dayOfWeek !== undefined
        ? dbShift.dayOfWeek
        : dbShift.day_of_week !== undefined
          ? dbShift.day_of_week
          : null,
    targetEmploymentType: dbShift.targetEmploymentType ?? dbShift.target_employment_type ?? null,
    targetRequiresFlexible: dbShift.targetRequiresFlexible ?? dbShift.target_requires_flexible ?? false,
  };
}

function dbSubgroupToFrontend(dbSubgroup: any): SubGroup {
  const shifts = Array.isArray(dbSubgroup.shifts) ? dbSubgroup.shifts : [];
  return {
    id: dbSubgroup.id,
    name: dbSubgroup.name,
    description: dbSubgroup.description || undefined,
    shifts: shifts
      .map(dbShiftToFrontend)
      .sort((a, b) => a.sortOrder - b.sortOrder),
    sortOrder: dbSubgroup.sortOrder ?? dbSubgroup.sort_order ?? 0,
    subgroupId: dbSubgroup.subgroupId ?? undefined,
    systemKey: dbSubgroup.systemKey ?? null,
    archived: dbSubgroup.archived ?? false,
  };
}

function dbGroupToFrontend(dbGroup: any): Group {
  const subGroups = Array.isArray(dbGroup.subGroups) ? dbGroup.subGroups : [];
  return {
    id: dbGroup.id,
    name: dbGroup.name,
    description: dbGroup.description || undefined,
    color: dbGroup.color || 'blue',
    icon: dbGroup.icon || undefined,
    subGroups: subGroups
      .map(dbSubgroupToFrontend)
      .sort((a, b) => a.sortOrder - b.sortOrder),
    sortOrder: dbGroup.sortOrder ?? dbGroup.sort_order ?? 0,
    groupId: dbGroup.groupId ?? undefined,
    systemKey: dbGroup.systemKey ?? null,
    archived: dbGroup.archived ?? false,
  };
}

export function dbTemplateToFrontend(dbTemplate: any): Template {
  if (!dbTemplate) {
    throw new Error('Cannot convert null template');
  }

  const groups = Array.isArray(dbTemplate.groups) ? dbTemplate.groups : [];

  return {
    id: dbTemplate.id,
    name: dbTemplate.name,
    description: dbTemplate.description || undefined,
    status: dbTemplate.status || 'draft',
    organizationId:
      dbTemplate.organization_id || dbTemplate.organizationId || '',
    departmentId: dbTemplate.department_id || dbTemplate.departmentId || '',
    subDepartmentId: dbTemplate.sub_department_id || dbTemplate.subDepartmentId || '',
    organizationName: dbTemplate.organization_name || dbTemplate.organizationName || undefined,
    departmentName: dbTemplate.department_name || dbTemplate.departmentName || undefined,
    subDepartmentName: dbTemplate.sub_department_name || dbTemplate.subDepartmentName || undefined,
    publishedMonth:
      dbTemplate.published_month || dbTemplate.publishedMonth || undefined,
    publishedAt: dbTemplate.published_at || dbTemplate.publishedAt || undefined,
    publishedBy: dbTemplate.published_by || dbTemplate.publishedBy || undefined,
    startDate: dbTemplate.start_date || dbTemplate.startDate || undefined,
    endDate: dbTemplate.end_date || dbTemplate.endDate || undefined,
    createdBy: dbTemplate.created_by || dbTemplate.createdBy || undefined,
    lastEditedBy:
      dbTemplate.last_edited_by || dbTemplate.lastEditedBy || undefined,
    version: dbTemplate.version ?? 1,
    appliedCount: dbTemplate.applied_count ?? 0,
    isBaseTemplate: dbTemplate.is_base_template || dbTemplate.isBaseTemplate || false,
    isActive: dbTemplate.is_active || dbTemplate.isActive || false,
    createdAt:
      dbTemplate.created_at || dbTemplate.createdAt || new Date().toISOString(),
    updatedAt:
      dbTemplate.updated_at || dbTemplate.updatedAt || new Date().toISOString(),
    groups: groups
      .map(dbGroupToFrontend)
      .sort((a, b) => a.sortOrder - b.sortOrder),
  };
}

export function frontendToDbGroups(groups: Group[]): any[] {
  return groups.map((g, gIdx) => ({
    id: String(g.id).startsWith('temp-') ? g.id : g.id,
    groupId: g.groupId ?? null,
    name: g.name,
    description: g.description || null,
    color: g.color,
    icon: g.icon || null,
    sortOrder: gIdx,
    subGroups: g.subGroups.map((sg, sgIdx) => ({
      id: String(sg.id).startsWith('temp-') ? sg.id : sg.id,
      name: sg.name,
      description: sg.description || null,
      sortOrder: sgIdx,
      shifts: sg.shifts.map((sh, shIdx) => ({
        id: String(sh.id).startsWith('temp-') ? sh.id : sh.id,
        name: sh.name || null,
        roleId: sh.roleId || null,
        roleName: sh.roleName || null,
        remunerationLevel: normalizeRemunerationLevel(sh.remunerationLevel),
        remunerationLevelName: sh.remunerationLevelName || null,
        startTime: sh.startTime,
        endTime: sh.endTime,
        paidBreakDuration: sh.paidBreakDuration || 0,
        unpaidBreakDuration: sh.unpaidBreakDuration || 0,
        skills: sh.skills || [],
        licenses: sh.licenses || [],
        siteTags: sh.siteTags || [],
        eventTags: sh.eventTags || [],
        notes: sh.notes || null,
        // save_template_full reads (v_shift->>'dayOfWeek')::integer. Omitting
        // the key sent NULL for every shift, and NULL is the "any day" wildcard
        // apply_template_to_date_range_v2 checks first — so a single save in the
        // editor silently turned a Tue/Wed/Thu template into an every-day one.
        dayOfWeek: sh.dayOfWeek ?? null,
        // NOT NULL in the database with no default. Sent explicitly rather than
        // defaulted here: guessing an employment target is how shifts ended up
        // priced off an `|| 'Casual'` fallback. If it is missing the save should
        // fail loudly, which is what the column's NOT NULL is for.
        targetEmploymentType: sh.targetEmploymentType ?? null,
        targetRequiresFlexible: sh.targetRequiresFlexible ?? false,
        sortOrder: shIdx,
        // save_template_full writes NULLIF(breakStart, ''), so an omitted key
        // erased the template's meal break on every save.
        breakStart: sh.breakStart ?? null,
        breakEnd: sh.breakEnd ?? null,
        unpaidBreaks: sh.unpaidBreaks ?? null,
      })),
    })),
  }));
}

/* ============================================================
      VALIDATION FUNCTIONS
      ============================================================ */

export function validateTemplateName(name: string): ValidationResult {
  const errors: string[] = [];
  const trimmed = (name || '').trim();

  if (!trimmed) {
    errors.push('Template name is required');
  } else if (trimmed.length < 3) {
    errors.push('Template name must be at least 3 characters');
  } else if (trimmed.length > 100) {
    errors.push('Template name must be less than 100 characters');
  }

  if (/[<>\\]/.test(trimmed)) {
    errors.push('Template name contains invalid characters (<, >, \\)');
  }

  return { valid: errors.length === 0, errors };
}

export function validateShift(shift: Partial<TemplateShift>): ValidationResult {
  const errors: string[] = [];

  if (
    !shift.startTime ||
    !/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(shift.startTime)
  ) {
    errors.push('Valid start time is required (HH:MM)');
  }

  if (
    !shift.endTime ||
    !/^([01]?[0-9]|2[0-3]):[0-5][0-9]$/.test(shift.endTime)
  ) {
    errors.push('Valid end time is required (HH:MM)');
  }

  if (
    shift.paidBreakDuration !== undefined &&
    (shift.paidBreakDuration < 0 || shift.paidBreakDuration > 480)
  ) {
    errors.push('Paid break must be between 0 and 480 minutes');
  }

  if (
    shift.unpaidBreakDuration !== undefined &&
    (shift.unpaidBreakDuration < 0 || shift.unpaidBreakDuration > 480)
  ) {
    errors.push('Unpaid break must be between 0 and 480 minutes');
  }

  return { valid: errors.length === 0, errors };
}



/* ============================================================
      UTILITY FUNCTIONS
      ============================================================ */

// NOTE: sanitizeString and sanitizeTemplateName have been moved to utils/template-sanitizer.ts
// Re-export for backward compatibility
export { sanitizeString, sanitizeTemplateName } from '../utils/template-sanitizer';



export function formatTimeDisplay(time: string): string {
  if (!time) return '--:--';
  if (time.includes('AM') || time.includes('PM')) return time;

  const [hours, minutes] = time.split(':').map(Number);
  if (isNaN(hours) || isNaN(minutes)) return time;

  const period = hours >= 12 ? 'PM' : 'AM';
  const displayHours = hours % 12 || 12;
  return `${displayHours}:${minutes.toString().padStart(2, '0')} ${period}`;
}

export function calculateNetHours(
  startTime: string,
  endTime: string,
  unpaidBreakMinutes: number = 0
): number {
  const [startH, startM] = startTime.split(':').map(Number);
  const [endH, endM] = endTime.split(':').map(Number);

  if (isNaN(startH) || isNaN(startM) || isNaN(endH) || isNaN(endM)) {
    return 0;
  }

  const startMins = startH * 60 + startM;
  let endMins = endH * 60 + endM;

  if (endMins <= startMins) {
    endMins += 24 * 60;
  }

  const totalMins = endMins - startMins;
  const netMins = totalMins - (unpaidBreakMinutes || 0);

  return Math.round((netMins / 60) * 100) / 100;
}


export function deepClone<T>(obj: T): T {
  return JSON.parse(JSON.stringify(obj));
}

// NOTE: generateTempId and isTempId have been moved to utils/id-generator.ts
// Re-export for backward compatibility
export { generateTempId } from '../utils/id-generator';


export function getTemplateStats(template: Template): {
  groupCount: number;
  subgroupCount: number;
  shiftCount: number;
} {
  const groupCount = template.groups.length;
  const subgroupCount = template.groups.reduce(
    (sum, g) => sum + g.subGroups.length,
    0
  );
  const shiftCount = template.groups.reduce(
    (sum, g) => sum + g.subGroups.reduce((s, sg) => s + sg.shifts.length, 0),
    0
  );
  return { groupCount, subgroupCount, shiftCount };
}
