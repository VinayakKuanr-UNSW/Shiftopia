/**
 * Re-export shim — moved to `@/modules/compliance/context/input-builder` in Phase 1 Step 3.
 * Deleted in Step 8 once all callers move onto `checkCompliance`.
 */
export {
    buildBidInput,
    buildSwapInputs,
    buildAssignInput,
    buildSkeletonInput,
} from '@/modules/compliance/context/input-builder';
