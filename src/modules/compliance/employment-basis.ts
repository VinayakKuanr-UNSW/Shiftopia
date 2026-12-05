/**
 * Jurisdiction-scoped employment-type catalogue (Phase 3, Step 5 / M9).
 *
 * Rules in every engine key on four canonical employment bases:
 *   `'FT' | 'PT' | 'FPT' | 'CASUAL'`
 *
 * Local employment types (e.g. AU `'Flexible Part-Time'`, BCEC cl 2.2(1)(e)
 * `'Temporary'`, `'Fixed-Term Full-Time'`, `'Fixed-Term Part-Time'`, or future
 * overseas categories) map to one of the four bases via the jurisdiction lineage
 * (mirroring `public.jurisdiction_employment_types` and
 * `public.resolve_employment_basis(jurisdiction, local_type)`).
 */

import type { V8ContractType } from './v8/types';

export type CanonicalRuleBasis = 'FT' | 'PT' | 'FPT' | 'CASUAL';

export interface JurisdictionEmploymentTypeEntry {
    readonly jurisdiction: string;
    readonly localCode: string;
    readonly displayName: string;
    readonly ruleBasis: CanonicalRuleBasis;
}

/** Seeded AU catalogue matching `20261205140000_role_overlays_and_employment_types.sql`. */
export const AU_EMPLOYMENT_TYPES: readonly JurisdictionEmploymentTypeEntry[] = Object.freeze([
    { jurisdiction: 'AU', localCode: 'Full-Time', displayName: 'Full-Time', ruleBasis: 'FT' },
    { jurisdiction: 'AU', localCode: 'FT', displayName: 'Full-Time', ruleBasis: 'FT' },
    { jurisdiction: 'AU', localCode: 'FULL_TIME', displayName: 'Full-Time', ruleBasis: 'FT' },
    { jurisdiction: 'AU', localCode: 'Part-Time', displayName: 'Part-Time', ruleBasis: 'PT' },
    { jurisdiction: 'AU', localCode: 'PT', displayName: 'Part-Time', ruleBasis: 'PT' },
    { jurisdiction: 'AU', localCode: 'PART_TIME', displayName: 'Part-Time', ruleBasis: 'PT' },
    { jurisdiction: 'AU', localCode: 'Flexible Part-Time', displayName: 'Flexible Part-Time', ruleBasis: 'FPT' },
    { jurisdiction: 'AU', localCode: 'FPT', displayName: 'Flexible Part-Time', ruleBasis: 'FPT' },
    { jurisdiction: 'AU', localCode: 'FLEXI_PART_TIME', displayName: 'Flexible Part-Time', ruleBasis: 'FPT' },
    { jurisdiction: 'AU', localCode: 'Casual', displayName: 'Casual', ruleBasis: 'CASUAL' },
    { jurisdiction: 'AU', localCode: 'CASUAL', displayName: 'Casual', ruleBasis: 'CASUAL' },
    { jurisdiction: 'AU', localCode: 'Temporary', displayName: 'Temporary (Full-Time basis)', ruleBasis: 'FT' },
    { jurisdiction: 'AU', localCode: 'Fixed-Term Full-Time', displayName: 'Fixed-Term Full-Time', ruleBasis: 'FT' },
    { jurisdiction: 'AU', localCode: 'Fixed-Term Part-Time', displayName: 'Fixed-Term Part-Time', ruleBasis: 'PT' },
]);

/**
 * Derive a jurisdiction's specificity-ordered lineage from its dash-separated code
 * (e.g. `'AU-QLD-BNE'` → `['AU-QLD-BNE', 'AU-QLD', 'AU']`), matching
 * `public.jurisdiction_lineage`.
 */
export function jurisdictionLineage(code: string | null | undefined): string[] {
    const clean = (code ?? '').trim();
    if (!clean) return ['AU'];
    const parts = clean.split('-').filter(Boolean);
    const lineage: string[] = [];
    for (let i = parts.length; i >= 1; i--) {
        lineage.push(parts.slice(0, i).join('-'));
    }
    return lineage;
}

/**
 * Map a jurisdiction-local employment type to its canonical rule basis
 * (`'FT' | 'PT' | 'FPT' | 'CASUAL'`), mirroring `public.resolve_employment_basis`.
 */
export function resolveEmploymentBasis(
    localType: string | null | undefined,
    jurisdiction: string | null | undefined = 'AU',
    catalogue: readonly JurisdictionEmploymentTypeEntry[] = AU_EMPLOYMENT_TYPES,
): CanonicalRuleBasis {
    const norm = (localType ?? '').trim().toLowerCase();
    if (!norm) return 'CASUAL';

    const lineage = jurisdictionLineage(jurisdiction);
    for (const jur of lineage) {
        const hit = catalogue.find(
            e => e.jurisdiction === jur && e.localCode.trim().toLowerCase() === norm,
        );
        if (hit) return hit.ruleBasis;
    }

    if (norm.startsWith('flexible')) return 'FPT';
    if (norm.startsWith('full')) return 'FT';
    if (norm.startsWith('part')) return 'PT';
    return 'CASUAL';
}

export function ruleBasisToV8ContractType(basis: CanonicalRuleBasis): V8ContractType {
    switch (basis) {
        case 'FT': return 'FULL_TIME';
        case 'PT': return 'PART_TIME';
        case 'FPT': return 'FLEXI_PART_TIME';
        case 'CASUAL': return 'CASUAL';
    }
}
