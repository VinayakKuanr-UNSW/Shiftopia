/**
 * One rule set's rules, read-only: what each rule is, whether it is on, how
 * hard it stops a change, its parameters and the clause it cites.
 */
import React from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/modules/core/ui/primitives/table';
import type { RuleSetRule } from '../../api/ruleSets.api';
import { formatParams, ruleName } from './policyDraft';

export const RuleSetRulesTable: React.FC<{ rules: readonly RuleSetRule[] }> = ({ rules }) => (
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
            {rules.map((r) => (
                <TableRow key={r.ruleId}>
                    <TableCell>
                        <div className="font-medium">{ruleName(r.ruleId)}</div>
                        <div className="text-[11px] text-muted-foreground">{r.ruleId}</div>
                    </TableCell>
                    <TableCell>{r.enabled ? 'On' : 'Off'}</TableCell>
                    <TableCell>{r.tier === 'BLOCKING' ? 'Blocking' : 'Warning'}</TableCell>
                    <TableCell className="text-muted-foreground">{formatParams(r.params)}</TableCell>
                    <TableCell className="text-muted-foreground">{r.citation || '—'}</TableCell>
                </TableRow>
            ))}
        </TableBody>
    </Table>
);
