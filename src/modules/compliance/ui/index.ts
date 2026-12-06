/**
 * Compliance Module — Public UI Surface (`@/modules/compliance/ui`)
 *
 * The only UI entry point external modules and the router may import.
 */

export { CompliancePanel } from './CompliancePanel';
export { useCompliancePanel } from './useCompliancePanel';
export type {
    UseCompliancePanelReturn,
    PanelStatus,
    PanelResult,
} from './useCompliancePanel';

export {
    classifyBuckets,
    getBucketSummary,
    getV8BucketSummary,
    UI_VALIDATED_RULES,
} from './bucket-map';
export type {
    BucketMap,
    BucketSummary,
} from './bucket-map';

export { default as ComplianceStudioPage } from './pages/ComplianceStudioPage';
export { ComplianceRuleSetsSettings } from './settings/ComplianceRuleSetsSettings';
export { EmployeeMyConsentsSection, ComplianceTeamConsentsView } from './consents/ComplianceConsentsSection';
