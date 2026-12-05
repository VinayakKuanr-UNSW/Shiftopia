/**
 * Security role identification — role attribute (`compliance_overlays`) + legacy name helper.
 *
 * Phase 3 (M9): `hr.roles.compliance_overlays text[]` holds `'security'` for roles
 * governed by security-specific agreement rules (e.g. ICC Schedule 3, BCEC Security
 * Memorandum of Agreement). Production compliance and scheduling queries fetch
 * `compliance_overlays` and call `isSecurityRole(role)` / `roleHasOverlay(role, 'security')`,
 * so renaming a role never alters compliance verdicts.
 *
 * `isSecurityRoleName` is retained ONLY as a backward-compatible fallback for callers
 * or legacy test fixtures that hold a role name without a hydrated `roles` row.
 */

export type ComplianceRoleOverlay = 'security';

/** Names containing "security" whose holders are not Security staff (legacy fallback). */
const NOT_SECURITY_PREFIXES = ['executive assistant'] as const;

/**
 * True when a role name denotes a Security role (legacy name-based fallback).
 *
 * Returns a plain `false` for null, undefined and empty names rather than
 * `undefined`, so callers can use the result directly in a `??` chain.
 */
export function isSecurityRoleName(name: string | null | undefined): boolean {
    if (typeof name !== 'string') return false;
    const lower = name.toLowerCase();
    return lower.includes('security') && !NOT_SECURITY_PREFIXES.some(p => lower.startsWith(p));
}

/**
 * True when a hydrated role row carries the given `compliance_overlays` tag.
 */
export function roleHasOverlay(
    role: { compliance_overlays?: readonly string[] | null } | null | undefined,
    overlay: ComplianceRoleOverlay,
): boolean {
    return Array.isArray(role?.compliance_overlays) && role.compliance_overlays.includes(overlay);
}

/**
 * Authoritative security-role check for compliance and scheduling engines.
 *
 * When `compliance_overlays` is present on the role object (including an empty
 * array `[]`), it is authoritative and the role's `name` is NOT consulted.
 * Only when `compliance_overlays` is `undefined` (unhydrated legacy callers /
 * fixtures) does it fall back to `isSecurityRoleName(role?.name)`.
 */
export function isSecurityRole(
    role: { compliance_overlays?: readonly string[] | null; name?: string | null } | null | undefined,
): boolean {
    if (!role) return false;
    if (Array.isArray(role.compliance_overlays)) {
        return role.compliance_overlays.includes('security');
    }
    return isSecurityRoleName(role.name);
}
