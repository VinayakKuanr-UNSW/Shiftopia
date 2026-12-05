/**
 * Displays the governing rule name and exact citation from the organisation's
 * resolved rule sets before an employee or manager confirms a consent.
 */
import React from 'react';
import { Scale } from 'lucide-react';
import type { ResolvedConsentRuleInfo } from './consentRules';

interface ConsentRuleNoticeProps {
    info: ResolvedConsentRuleInfo;
}

export const ConsentRuleNotice: React.FC<ConsentRuleNoticeProps> = ({ info }) => (
    <div
        className="rounded-xl border border-border/80 bg-muted/30 p-3.5 space-y-1.5"
        data-testid="consent-rule-notice"
    >
        <div className="flex items-start gap-2">
            <Scale className="h-4 w-4 text-primary shrink-0 mt-0.5" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="text-[13px] font-semibold text-foreground">{info.ruleName}</span>
                    <span className="font-mono text-[11px] text-muted-foreground">{info.ruleId}</span>
                </div>
                {info.activeInOrg ? (
                    <div className="text-[13px] text-foreground">
                        <span className="font-medium">Citation: </span>
                        <span>{info.citation ?? 'Enabled in active rule set'}</span>
                        {info.ruleSetName && (
                            <span className="text-muted-foreground"> · {info.ruleSetName}</span>
                        )}
                    </div>
                ) : (
                    <div className="text-[11px] text-muted-foreground">
                        Not currently enabled in this organisation&apos;s active rule set.
                    </div>
                )}
                <p className="text-[13px] text-muted-foreground leading-snug">{info.description}</p>
            </div>
        </div>
    </div>
);
