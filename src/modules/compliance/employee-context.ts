/**
 * Re-export shim — moved to `./context/employee-context.ts` in Phase 1 Step 3.
 * Preserves the single shared context cache while callers migrate.
 */
export {
    clearEmployeeContextCache,
    fetchV8EmployeeContext,
    fetchEmployeeShiftsV2,
} from './context/employee-context';
