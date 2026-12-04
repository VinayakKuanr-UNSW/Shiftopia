/**
 * Employee consents to work past a limit (public.compliance_consents).
 *
 * An employee gives and withdraws their own in the app; a manager with
 * shift.assign in scope records a paper one, with the signed copy uploaded to
 * the private compliance-evidence bucket at <organization>/<employee>/<file>.
 * The database checks every write (supabase/migrations/20261205160000_compliance_consents.sql);
 * row-level security limits reads to the employee and those who can see their
 * schedule.
 */
import { supabase } from '@/platform/supabase/client';
import type { ConsentKind, V8Consent } from '../v8/types';

export const CONSENT_KINDS: readonly ConsentKind[] = [
    'overtime',
    'work_on_rest_day',
    'weekend_over_cap',
    'extra_consecutive_day',
    'shorter_rest_gap',
    'short_notice_change',
];

export const EVIDENCE_BUCKET = 'compliance-evidence';

export interface ComplianceConsent extends V8Consent {
    employeeId: string;
    organizationId: string;
    method: 'in_app' | 'recorded_by_manager' | 'migrated';
    givenAt: string;
    evidencePath: string | null;
    note: string | null;
}

interface ConsentRow {
    id: string;
    employee_id: string;
    organization_id: string;
    kind: string;
    valid_from: string | null;
    valid_to: string | null;
    shift_ids: string[] | null;
    given_at: string;
    method: string;
    evidence_path: string | null;
    note: string | null;
    withdrawn_at: string | null;
}

const COLUMNS = 'id, employee_id, organization_id, kind, valid_from, valid_to, shift_ids, given_at, method, evidence_path, note, withdrawn_at';

function toConsent(row: ConsentRow): ComplianceConsent {
    return {
        id: row.id,
        kind: row.kind as ConsentKind,
        from: row.valid_from ?? undefined,
        to: row.valid_to ?? undefined,
        shift_ids: row.shift_ids ?? undefined,
        withdrawn_at: row.withdrawn_at ?? undefined,
        employeeId: row.employee_id,
        organizationId: row.organization_id,
        method: row.method as ComplianceConsent['method'],
        givenAt: row.given_at,
        evidencePath: row.evidence_path,
        note: row.note,
    };
}

/** Consents for these employees, keyed by employee, as the engines read them. */
export async function listConsents(
    employeeIds: readonly string[],
    organizationId?: string | null,
): Promise<Record<string, ComplianceConsent[]>> {
    const ids = [...new Set(employeeIds.filter(Boolean))];
    if (ids.length === 0) return {};
    let query = supabase.from('compliance_consents').select(COLUMNS).in('employee_id', ids);
    if (organizationId) query = query.eq('organization_id', organizationId);
    const { data, error } = await query.order('given_at', { ascending: false });
    if (error) throw new Error(`Could not load consents: ${error.message}`);
    const out: Record<string, ComplianceConsent[]> = Object.fromEntries(ids.map(id => [id, []]));
    for (const row of (data ?? []) as ConsentRow[]) out[row.employee_id]?.push(toConsent(row));
    return out;
}

export interface ConsentScope {
    organizationId: string;
    kind: ConsentKind;
    /** A date range, or `shiftIds` for named shifts; neither means open-ended. */
    validFrom?: string | null;
    validTo?: string | null;
    shiftIds?: readonly string[] | null;
    note?: string | null;
}

/** The signed-in employee consents for themselves. Returns the consent's id. */
export async function giveConsent(scope: ConsentScope): Promise<string> {
    const { data, error } = await supabase.rpc('give_compliance_consent', {
        p_organization_id: scope.organizationId,
        p_kind: scope.kind,
        p_valid_from: scope.validFrom ?? undefined,
        p_valid_to: scope.validTo ?? undefined,
        p_shift_ids: scope.shiftIds && scope.shiftIds.length > 0 ? [...scope.shiftIds] : undefined,
        p_note: scope.note ?? undefined,
    });
    if (error) throw new Error(error.message);
    return data as string;
}

/**
 * A manager records an employee's paper consent: the signed copy is uploaded
 * first, then the consent is recorded against it. Returns the consent's id.
 */
export async function recordConsent(employeeId: string, scope: ConsentScope, evidence: File): Promise<string> {
    const safeName = evidence.name.replace(/[^A-Za-z0-9._-]+/g, '_');
    const path = `${scope.organizationId}/${employeeId}/${crypto.randomUUID()}-${safeName}`;
    const upload = await supabase.storage.from(EVIDENCE_BUCKET).upload(path, evidence, { upsert: false });
    if (upload.error) throw new Error(`Could not upload the signed consent: ${upload.error.message}`);

    const { data, error } = await supabase.rpc('record_compliance_consent', {
        p_employee_id: employeeId,
        p_organization_id: scope.organizationId,
        p_kind: scope.kind,
        p_evidence_path: path,
        p_valid_from: scope.validFrom ?? undefined,
        p_valid_to: scope.validTo ?? undefined,
        p_shift_ids: scope.shiftIds && scope.shiftIds.length > 0 ? [...scope.shiftIds] : undefined,
        p_note: scope.note ?? undefined,
    });
    if (error) throw new Error(error.message);
    return data as string;
}

/** Withdraw a consent: it covers nothing from today on. */
export async function withdrawConsent(consentId: string): Promise<void> {
    const { error } = await supabase.rpc('withdraw_compliance_consent', { p_consent_id: consentId });
    if (error) throw new Error(error.message);
}

/** A short-lived link to a recorded consent's signed copy. */
export async function evidenceUrl(path: string): Promise<string> {
    const { data, error } = await supabase.storage.from(EVIDENCE_BUCKET).createSignedUrl(path, 300);
    if (error || !data) throw new Error(`Could not open the signed consent: ${error?.message ?? 'no link'}`);
    return data.signedUrl;
}
