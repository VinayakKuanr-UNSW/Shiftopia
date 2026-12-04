/**
 * Re-export shim — moved to `@/modules/compliance/engines/server` in Phase 1 Step 3.
 * Deleted in Step 8 once all callers move onto `checkCompliance`.
 */
export {
    validateCompliance,
    complianceService,
    mapEbaRowsToComplianceResult,
    type ComplianceResult,
    type QualificationViolation,
} from '@/modules/compliance/engines/server';
