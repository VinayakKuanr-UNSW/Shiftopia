/**
 * One rule set's rules, read-only: grouped by compliance domain, with inactive
 * (`Off`) rules collapsed by default behind a toggle so active obligations stand
 * out clearly.
 */
import React, { useMemo, useState } from 'react';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/modules/core/ui/primitives/table';
import type { RuleSetRule } from '../../api/ruleSets.api';
import { formatParams, ruleName } from './policyDraft';

export interface RuleDomainGroup {
    readonly id: string;
    readonly label: string;
    readonly ruleIds: readonly string[];
}

export const RULE_DOMAIN_GROUPS: readonly RuleDomainGroup[] = Object.freeze([
    {
        id: 'duration',
        label: 'Shift Duration & Minimums',
        ruleIds: [
            'SHAPE_FT_MIN_DAY',
            'SHAPE_MIN_ENGAGEMENT',
            'SHAPE_MAX_DURATION',
            'SHAPE_SPREAD_GUARDRAIL',
            'V8_MAX_DAILY_HOURS',
        ],
    },
    {
        id: 'breaks',
        label: 'Meal Breaks & Rest Pauses',
        ruleIds: [
            'SHAPE_BREAK_WINDOW',
            'SHAPE_MEAL_BREAK',
            'SHAPE_MEAL_BREAK_CEILING',
            'SHAPE_MEAL_BREAK_TIMING',
            'SHAPE_SECURITY_PAID_BREAK',
            'SHAPE_REST_PAUSES',
            'V8_DAILY_MEAL_BREAK',
            'V8_NIGHT_MEAL_BREAK',
        ],
    },
    {
        id: 'splits',
        label: 'Split Shifts & Daily Caps',
        ruleIds: [
            'FT_ONE_SHIFT_PER_DAY',
            'V8_MAX_DAILY_ENGAGEMENTS',
            'V8_SPLIT_SHIFT',
            'V8_SPLIT_SHIFT_SPREAD',
            'V8_CASUAL_SECURITY_SPREAD',
            'V8_CASUAL_SECURITY_ENGAGEMENT',
            'V8_MULTI_HIRE_ELIGIBILITY',
        ],
    },
    {
        id: 'fatigue',
        label: 'Rest Gaps, Fatigue & Roster Notice',
        ruleIds: [
            'V8_MIN_REST_GAP',
            'V8_STREAK_LIMIT',
            'V8_20_IN_28',
            'V8_CONSECUTIVE_DAYS',
            'V8_WEEKLY_REST',
            'V8_WEEKEND_DAYS_CAP',
            'V8_FT_DAYS_OFF',
            'V8_ROSTER_CHANGE_NOTICE',
        ],
    },
    {
        id: 'hours',
        label: 'Hours, Averaging & Overtime',
        ruleIds: [
            'V8_ORD_HOURS_AVG',
            'V8_ORD_HOURS_CONTRACTED',
            'V8_ORD_HOURS_PEAK',
            'V8_OVERTIME_CAP',
            'V8_CONTINUOUS_CONTRACT',
        ],
    },
    {
        id: 'eligibility',
        label: 'Statutory, Eligibility & Preferences',
        ruleIds: [
            'V8_STUDENT_VISA_LIMIT',
            'V8_AVAILABILITY_CONFLICT',
        ],
    },
    {
        id: 'guardrails',
        label: 'Platform Guardrails',
        ruleIds: [
            'SHAPE_VALID_RANGE',
            'SHAPE_BREAK_EXCEEDS_SHIFT',
            'V8_NO_OVERLAP',
            'V8_LEAVE_CONFLICT',
            'V8_QUALIFICATIONS',
            'V8_EMPLOYMENT_TARGET',
        ],
    },
]);

const DOMAIN_INDEX = new Map<string, { groupIdx: number; orderIdx: number; label: string }>();
RULE_DOMAIN_GROUPS.forEach((group, groupIdx) => {
    group.ruleIds.forEach((ruleId, orderIdx) => {
        DOMAIN_INDEX.set(ruleId, { groupIdx, orderIdx, label: group.label });
    });
});

function groupRulesByDomain(rules: readonly RuleSetRule[]): Array<{ id: string; label: string; rules: RuleSetRule[] }> {
    const buckets = new Map<string, { sortKey: number; label: string; rules: Array<{ order: number; rule: RuleSetRule }> }>();

    for (const rule of rules) {
        const meta = DOMAIN_INDEX.get(rule.ruleId);
        const groupId = meta ? RULE_DOMAIN_GROUPS[meta.groupIdx].id : 'other';
        const sortKey = meta ? meta.groupIdx : RULE_DOMAIN_GROUPS.length;
        const label = meta ? meta.label : 'Other Rules';
        const order = meta ? meta.orderIdx : Number.MAX_SAFE_INTEGER;

        let bucket = buckets.get(groupId);
        if (!bucket) {
            bucket = { sortKey, label, rules: [] };
            buckets.set(groupId, bucket);
        }
        bucket.rules.push({ order, rule });
    }

    return [...buckets.entries()]
        .sort(([, a], [, b]) => a.sortKey - b.sortKey)
        .map(([id, b]) => ({
            id,
            label: b.label,
            rules: b.rules
                .sort((a, c) => (a.order !== c.order ? a.order - c.order : a.rule.ruleId.localeCompare(c.rule.ruleId)))
                .map((x) => x.rule),
        }));
}

const RuleRow: React.FC<{ rule: RuleSetRule; muted?: boolean }> = ({ rule: r, muted = false }) => (
    <TableRow className={muted ? 'opacity-70' : undefined}>
        <TableCell>
            <div className="font-medium text-foreground">{ruleName(r.ruleId)}</div>
            <div className="text-[11px] font-mono text-muted-foreground">{r.ruleId}</div>
        </TableCell>
        <TableCell>
            <span
                className={
                    r.enabled
                        ? 'inline-flex items-center rounded-full bg-emerald-500/10 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-400'
                        : 'inline-flex items-center rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground'
                }
            >
                {r.enabled ? 'On' : 'Off'}
            </span>
        </TableCell>
        <TableCell>
            <span
                className={
                    r.tier === 'BLOCKING'
                        ? 'inline-flex items-center rounded-full bg-rose-500/10 px-2 py-0.5 text-[11px] font-medium text-rose-700 dark:text-rose-400'
                        : 'inline-flex items-center rounded-full bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 dark:text-amber-400'
                }
            >
                {r.tier === 'BLOCKING' ? 'Blocking' : 'Warning'}
            </span>
        </TableCell>
        <TableCell className="text-muted-foreground">{formatParams(r.params)}</TableCell>
        <TableCell className="text-muted-foreground">{r.citation || '—'}</TableCell>
    </TableRow>
);

export interface RuleSetRulesTableProps {
    rules: readonly RuleSetRule[];
    /** Optional rule IDs to exclude (e.g. platform invariants shown in their own section). */
    excludeRuleIds?: ReadonlySet<string>;
}

export const RuleSetRulesTable: React.FC<RuleSetRulesTableProps> = ({ rules, excludeRuleIds }) => {
    const [showInactive, setShowInactive] = useState(false);

    const { activeGroups, inactiveRules, activeCount } = useMemo(() => {
        const filtered = excludeRuleIds
            ? rules.filter((r) => !excludeRuleIds.has(r.ruleId))
            : rules;
        const active = filtered.filter((r) => r.enabled);
        const inactive = filtered
            .filter((r) => !r.enabled)
            .sort((a, b) => a.ruleId.localeCompare(b.ruleId));
        return {
            activeGroups: groupRulesByDomain(active),
            inactiveRules: inactive,
            activeCount: active.length,
        };
    }, [rules, excludeRuleIds]);

    const showGroupHeaders = activeGroups.length > 1;

    if (activeCount === 0 && inactiveRules.length === 0) {
        return (
            <div className="px-4 py-4 text-[13px] text-muted-foreground">
                No rules configured in this layer.
            </div>
        );
    }

    return (
        <div>
            <Table>
                <TableHeader>
                    <TableRow>
                        <TableHead>Rule</TableHead>
                        <TableHead>State</TableHead>
                        <TableHead>Tier</TableHead>
                        <TableHead>Parameters</TableHead>
                        <TableHead>Citation</TableHead>
                    </TableRow>
                </TableHeader>
                <TableBody>
                    {activeGroups.map((group) => (
                        <React.Fragment key={group.id}>
                            {showGroupHeaders && (
                                <TableRow className="bg-muted/40 hover:bg-muted/40">
                                    <TableCell colSpan={5}>
                                        <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                            {group.label} ({group.rules.length})
                                        </span>
                                    </TableCell>
                                </TableRow>
                            )}
                            {group.rules.map((r) => (
                                <RuleRow key={r.ruleId} rule={r} />
                            ))}
                        </React.Fragment>
                    ))}
                    {showInactive && inactiveRules.length > 0 && (
                        <>
                            <TableRow className="bg-muted/30 hover:bg-muted/30">
                                <TableCell colSpan={5}>
                                    <span className="text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                                        Inactive in this rule set ({inactiveRules.length})
                                    </span>
                                </TableCell>
                            </TableRow>
                            {inactiveRules.map((r) => (
                                <RuleRow key={r.ruleId} rule={r} muted />
                            ))}
                        </>
                    )}
                </TableBody>
            </Table>

            {inactiveRules.length > 0 && (
                <div className="border-t border-border/60 px-4 py-2 bg-muted/20 rounded-b-2xl">
                    <button
                        type="button"
                        onClick={() => setShowInactive((prev) => !prev)}
                        aria-expanded={showInactive}
                        className="inline-flex items-center gap-1.5 text-[12px] font-medium text-muted-foreground hover:text-foreground transition-colors"
                    >
                        {showInactive ? (
                            <>
                                <ChevronUp className="h-3.5 w-3.5" aria-hidden="true" />
                                Hide {inactiveRules.length} inactive {inactiveRules.length === 1 ? 'rule' : 'rules'}
                            </>
                        ) : (
                            <>
                                <ChevronDown className="h-3.5 w-3.5" aria-hidden="true" />
                                Show {inactiveRules.length} inactive {inactiveRules.length === 1 ? 'rule' : 'rules'}
                            </>
                        )}
                    </button>
                </div>
            )}
        </div>
    );
};
