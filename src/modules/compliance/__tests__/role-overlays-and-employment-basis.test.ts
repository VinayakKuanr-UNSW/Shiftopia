/**
 * Phase 3 Step 5 — Role Compliance Overlays & Jurisdiction Employment-Type Catalogue (M9)
 */

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
    AU_EMPLOYMENT_TYPES,
    isSecurityRole,
    jurisdictionLineage,
    resolveEmploymentBasis,
    roleHasOverlay,
    ruleBasisToV8ContractType,
    type JurisdictionEmploymentTypeEntry,
} from '../index';
import {
    isFtSecurityShift,
    isShiftSecurity,
    isStandardFtShift,
} from '@/modules/scheduling/auto-scheduler.controller';

const REPO_ROOT = resolve(import.meta.dirname, '../../../..');

describe('Phase 3 Step 5: security role attribute (compliance_overlays)', () => {
    it('trusts compliance_overlays over role name in both directions', () => {
        // Renamed security role keeps security status via overlay
        expect(isSecurityRole({ name: 'Venue Patrol Officer', compliance_overlays: ['security'] })).toBe(true);
        expect(roleHasOverlay({ compliance_overlays: ['security'] }, 'security')).toBe(true);

        // Non-security role containing "Security" in name is NOT treated as security when overlays is empty
        expect(isSecurityRole({ name: 'Information Security Analyst', compliance_overlays: [] })).toBe(false);
        expect(isSecurityRole({ name: 'Security Officer', compliance_overlays: [] })).toBe(false);
        expect(roleHasOverlay({ compliance_overlays: [] }, 'security')).toBe(false);

        // Legacy fallback ONLY when compliance_overlays is undefined (unhydrated fixture)
        expect(isSecurityRole({ name: 'Event Security Supervisor' })).toBe(true);
        expect(isSecurityRole({ name: 'Executive Assistant to Directors of Security' })).toBe(false);
    });

    it('isFtSecurityShift and isStandardFtShift read roleOverlays/isSecurity over roleName', () => {
        const renamedSecShift = {
            target_employment_type: 'FT' as const,
            target_requires_flexible: false,
            roleName: 'Venue Patrol',
            roleOverlays: ['security'],
        };
        expect(isShiftSecurity(renamedSecShift)).toBe(true);
        expect(isFtSecurityShift(renamedSecShift)).toBe(true);
        expect(isStandardFtShift(renamedSecShift)).toBe(false);

        const nonSecNamedSecurity = {
            target_employment_type: 'FT' as const,
            target_requires_flexible: false,
            roleName: 'IT Security Engineer',
            roleOverlays: [],
        };
        expect(isShiftSecurity(nonSecNamedSecurity)).toBe(false);
        expect(isFtSecurityShift(nonSecNamedSecurity)).toBe(false);
        expect(isStandardFtShift(nonSecNamedSecurity)).toBe(true);
    });

    it('SQL and TS compliance/scheduling loaders read compliance_overlays instead of role_name_is_security', () => {
        const loaderSrc = readFileSync(resolve(REPO_ROOT, 'src/modules/compliance/context/loader.ts'), 'utf8');
        const empCtxSrc = readFileSync(resolve(REPO_ROOT, 'src/modules/compliance/context/employee-context.ts'), 'utf8');
        const fetcherSrc = readFileSync(resolve(REPO_ROOT, 'src/modules/scheduling/data/roster-fetcher.ts'), 'utf8');
        const migSql = readFileSync(
            resolve(REPO_ROOT, 'supabase/migrations/20261205140000_role_overlays_and_employment_types.sql'),
            'utf8',
        );

        expect(loaderSrc).toContain('compliance_overlays');
        expect(empCtxSrc).toContain('compliance_overlays');
        expect(fetcherSrc).toContain('compliance_overlays');
        expect(empCtxSrc).not.toContain('isSecurityRoleName');
        expect(fetcherSrc).not.toContain('isSecurityRoleName');

        // Confirm shift_is_security_role and eba_check_assignment in migration use compliance_overlays
        const fnPart = migSql.slice(migSql.indexOf('CREATE OR REPLACE FUNCTION public.shift_is_security_role'));
        expect(fnPart).toContain("'security' = ANY (r.compliance_overlays)");
        expect(fnPart).not.toContain('role_name_is_security');
    });
});

describe('Phase 3 Step 5: jurisdiction-scoped employment-type catalogue', () => {
    it('derives specificity-ordered jurisdiction lineage', () => {
        expect(jurisdictionLineage('AU-QLD-BNE')).toEqual(['AU-QLD-BNE', 'AU-QLD', 'AU']);
        expect(jurisdictionLineage('AU-NSW')).toEqual(['AU-NSW', 'AU']);
        expect(jurisdictionLineage('AU')).toEqual(['AU']);
    });

    it('maps AU employment types one-to-one and resolves BCEC Temporary / Fixed-Term types via lineage', () => {
        expect(resolveEmploymentBasis('Full-Time', 'AU-NSW')).toBe('FT');
        expect(resolveEmploymentBasis('Part-Time', 'AU-NSW')).toBe('PT');
        expect(resolveEmploymentBasis('Flexible Part-Time', 'AU-NSW')).toBe('FPT');
        expect(resolveEmploymentBasis('Casual', 'AU-NSW')).toBe('CASUAL');

        // BCEC UCA 2009 cl 2.2(1)(e) types inherited from AU catalogue under AU-QLD-BNE
        expect(resolveEmploymentBasis('Temporary', 'AU-QLD-BNE')).toBe('FT');
        expect(resolveEmploymentBasis('Fixed-Term Full-Time', 'AU-QLD-BNE')).toBe('FT');
        expect(resolveEmploymentBasis('Fixed-Term Part-Time', 'AU-QLD-BNE')).toBe('PT');

        expect(ruleBasisToV8ContractType('FT')).toBe('FULL_TIME');
        expect(ruleBasisToV8ContractType('PT')).toBe('PART_TIME');
        expect(ruleBasisToV8ContractType('FPT')).toBe('FLEXI_PART_TIME');
        expect(ruleBasisToV8ContractType('CASUAL')).toBe('CASUAL');
    });

    it('allows a more-specific jurisdiction to register or override local employment types without renaming rule bases', () => {
        const extended: JurisdictionEmploymentTypeEntry[] = [
            ...AU_EMPLOYMENT_TYPES,
            { jurisdiction: 'US', localCode: 'Non-Exempt FT', displayName: 'Non-Exempt Full-Time', ruleBasis: 'FT' },
            { jurisdiction: 'US-CA', localCode: 'Per Diem', displayName: 'Per Diem', ruleBasis: 'CASUAL' },
            { jurisdiction: 'AU-QLD-BNE', localCode: 'Temporary', displayName: 'Temporary (PT override)', ruleBasis: 'PT' },
        ];
        expect(resolveEmploymentBasis('Non-Exempt FT', 'US-CA', extended)).toBe('FT');
        expect(resolveEmploymentBasis('Per Diem', 'US-CA', extended)).toBe('CASUAL');
        // More specific jurisdiction wins over parent AU
        expect(resolveEmploymentBasis('Temporary', 'AU-QLD-BNE', extended)).toBe('PT');
        expect(resolveEmploymentBasis('Temporary', 'AU-NSW', extended)).toBe('FT');
    });
});
