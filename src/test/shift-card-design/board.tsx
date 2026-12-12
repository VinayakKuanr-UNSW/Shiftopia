/**
 * Shift-card design board (consolidation plan, Phase 3). DEV ONLY.
 *
 * Renders the real card components over the DOM-dump fixtures, each candidate
 * inside a frame sized like the surface it would sit on, so the product owner
 * can pick D1–D5 from screenshots instead of from descriptions. Served by the
 * Vite dev server at /shift-card-board.html (not a build input, not routed).
 *
 *   ?theme=light|dark   the app theme (default dark)
 *   ?section=d1         one section only
 *
 * No data is fetched: every query is disabled, and auth is a stub viewer.
 */
import React from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { DndProvider } from 'react-dnd';
import { HTML5Backend } from 'react-dnd-html5-backend';
import { format, parseISO } from 'date-fns';
import '@/index.css';
import '@/modules/core/styles/theme.css';

import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import { AuthContext } from '@/platform/auth/AuthProvider';
import { ThemeProvider } from '@/modules/core/contexts/ThemeContext';
import { useShiftGroupStore, findShiftGroup } from '@/modules/shift-groups/state/shiftGroupStore';
import { groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { useRosterStore } from '@/modules/rosters/state/useRosterStore';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import { calculateShiftLayout } from '@/modules/rosters/utils/shift-layout.utils';
import { HOUR_HEIGHT } from '@/modules/rosters/ui/components/TimeGrid';
import { fromShift, toSharedShiftCardProps } from '@/modules/core/ui/shift-card/model';
import { DEFAULT_JURISDICTION } from '@/modules/core/lib/holidays';

import { SmartShiftCard } from '@/modules/rosters/ui/components/SmartShiftCard';
import ShiftPill from '@/modules/rosters/ui/my-roster/ShiftPill';
import { MobileShiftCard } from '@/modules/rosters/ui/my-roster/MobileShiftCard';
import TemplateShiftCard from '@/modules/templates/ui/components/ShiftCard';
import UnfilledShiftsPanel, { fromUnfilledShift } from '@/modules/rosters/ui/modes/UnfilledShiftsPanel';
import { SharedShiftCard } from '@/modules/planning/ui/components/SharedShiftCard';
import { BidOpportunityCard } from '@/modules/planning/bidding/ui/components/BidOpportunityCard';
import { MySwapCard, SwapListItem } from '@/modules/planning/swapping/ui/components/employee-swaps/EmployeeSwapCards';
import type { SwapItemContext } from '@/modules/planning/swapping/ui/components/employee-swaps/employee-swaps.shared';
import type { ShiftSwap } from '@/modules/planning/swapping/api/swaps.api';
import type { TemplateShift } from '@/modules/templates/model/templates.types';
import type { ShiftOpportunity } from '@/modules/planning/bidding/ui/types';

import { CASES, GROUPS, NOW, WEEK_DATES, caseByKey, type ShiftCase } from '../shift-card-dom/fixtures';
import { VIEWER, mapDbToSwapRequest, swapRow } from '../shift-card-dom/swap-fixtures';

/* ── Environment ────────────────────────────────────────────────────────── */

const params = new URLSearchParams(window.location.search);
const THEME = params.get('theme') === 'light' ? 'light' : 'dark';
const ONLY = params.get('section');
localStorage.setItem('theme', THEME);
document.documentElement.classList.remove('light', 'dark');
document.documentElement.classList.add(THEME);

useShiftGroupStore.getState().setGroups(GROUPS);
useRosterStore.setState({ activeMode: 'people' });

const queryClient = new QueryClient({ defaultOptions: { queries: { enabled: false, retry: false } } });

const AUTH_STUB = {
    user: { id: VIEWER, fullName: 'Viewer Person', name: 'Viewer Person', employmentType: 'Casual' },
    isAuthenticated: true, isLoading: false, error: null, hasActiveContracts: true,
    login: async () => {}, logout: async () => {},
    activeContractId: null, activeContract: { organizationId: 'org-1' }, setActiveContractId: () => {},
    activeCertificate: null, activeCertificateId: null, setActiveCertificateId: () => {},
    accessScope: null, organizationJurisdictions: {}, activeJurisdiction: DEFAULT_JURISDICTION,
    organizations: [], selectOrganization: () => {}, permissionObject: null,
    isPermissionsLoading: false, refreshPermissions: async () => {},
} as unknown as React.ContextType<typeof AuthContext>;

const noop = () => {};
const groupOf = (s: Shift) => GROUPS.find((g) => g.id === s.group_id);
const pick = (...keys: string[]) => keys.map(caseByKey);
const isPast = (s: Shift) => s.shift_date < '2026-10-01';

/* ── Layout helpers ─────────────────────────────────────────────────────── */

const Section: React.FC<{ id: string; title: string; question: string; children: React.ReactNode }> = ({ id, title, question, children }) =>
    ONLY && ONLY !== id ? null : (
        <section id={id} data-board-section className="bg-background text-foreground p-4 sm:p-6 space-y-5">
            <header className="space-y-1">
                <h2 className="text-[17px] font-bold">{title}</h2>
                <p className="text-[13px] text-muted-foreground max-w-3xl">{question}</p>
            </header>
            {children}
        </section>
    );

const Candidate: React.FC<{ label: string; note?: string; children: React.ReactNode }> = ({ label, note, children }) => (
    <div className="space-y-2 min-w-0">
        <div className="flex flex-wrap items-baseline gap-x-2">
            <h3 className="text-[13px] font-bold uppercase tracking-[0.12em]">{label}</h3>
            {note && <span className="text-[11px] text-muted-foreground">{note}</span>}
        </div>
        {children}
    </div>
);

const Frame: React.FC<{ context: string; className?: string; children: React.ReactNode }> = ({ context, className, children }) => (
    <figure className="min-w-0">
        <figcaption className="mb-1 text-[11px] font-mono text-muted-foreground">{context}</figcaption>
        <div className={`rounded-lg border border-dashed border-border p-2 ${className ?? ''}`}>{children}</div>
    </figure>
);

const dayLabel = (ymd: string) => format(parseISO(ymd), 'EEE d');

/* ── D1: tiles ──────────────────────────────────────────────────────────── */

const TILE_CASES = CASES;

/**
 * The planner's week as GroupModeView lays it out: a 240 px sub-group column and
 * day columns of at least 280 px, scrolling sideways when the screen is narrower.
 */
const PlannerWeek: React.FC<{ tile: 'compact' | 'pill' }> = ({ tile }) => (
    <div className="overflow-x-auto">
    <div className="grid gap-1" style={{ gridTemplateColumns: '240px repeat(7, minmax(280px, 1fr))' }}>
        <div className="text-[11px] font-semibold text-muted-foreground">Bars</div>
        {WEEK_DATES.map((d) => (
            <div key={d} className="min-w-0 space-y-1">
                <div className="text-[11px] font-semibold text-muted-foreground">{dayLabel(d)}</div>
                {TILE_CASES.filter((c) => c.shift.shift_date === d).map((c) => tile === 'compact' ? (
                    <SmartShiftCard key={c.key} shift={c.shift} variant="compact" groupColor={c.shift.group_id ?? undefined} isPast={isPast(c.shift)} />
                ) : (
                    <ShiftPill key={c.key} shift={c.shift} groupName={groupOf(c.shift)?.name ?? ''} groupColor={groupOf(c.shift)?.color ?? 'default'} subGroupName={c.shift.sub_group_name ?? ''} />
                ))}
            </div>
        ))}
    </div>
    </div>
);

/**
 * My Roster's week as WeekView lays it out: at least 560 px wide, 48 px an hour,
 * each tile at its time and as tall as the shift. Overlapping shifts overlap, as
 * they do in the app.
 */
const MyRosterWeek: React.FC<{ tile: 'compact' | 'pill' }> = ({ tile }) => (
    <div className="overflow-x-auto">
    <div className="grid grid-cols-7 gap-1 min-w-[560px]">
        {WEEK_DATES.map((d) => (
            <div key={d} className="min-w-0">
                <div className="text-[11px] font-semibold text-muted-foreground">{dayLabel(d)}</div>
                <div className="relative bg-muted/20 rounded" style={{ height: HOUR_HEIGHT * 24 }}>
                    {TILE_CASES.filter((c) => c.shift.shift_date === d).map((c) => {
                        const { top, height } = calculateShiftLayout(c.shift, d, HOUR_HEIGHT, 32);
                        return (
                            <div key={c.key} className="absolute left-0.5 right-0.5 overflow-hidden" style={{ top, height }}>
                                {tile === 'pill' ? (
                                    <ShiftPill shift={c.shift} groupName={groupOf(c.shift)?.name ?? ''} groupColor={groupOf(c.shift)?.color ?? 'default'} subGroupName={c.shift.sub_group_name ?? ''} style={{ height }} />
                                ) : (
                                    <SmartShiftCard shift={c.shift} variant="compact" groupColor={c.shift.group_id ?? undefined} isPast={isPast(c.shift)} />
                                )}
                            </div>
                        );
                    })}
                </div>
            </div>
        ))}
    </div>
    </div>
);

/* ── D2: summaries ──────────────────────────────────────────────────────── */

const SUMMARY_CASES = pick('casual-level', 'salaried', 'midnight-end', 'unassigned');

const withDetails = (c: ShiftCase) => ({
    shift: c.shift,
    groupName: groupOf(c.shift)?.name ?? c.shift.group_name ?? 'General',
    groupColor: groupOf(c.shift)?.color ?? 'default',
    subGroupName: c.shift.sub_group_name ?? '',
});

const toTemplateShift = (s: Shift, i: number): TemplateShift => ({
    id: `t-${s.id}`, roleId: s.role_id ?? undefined, roleName: (s as { roles?: { name?: string } }).roles?.name,
    remunerationLevel: s.remuneration_level ?? undefined,
    remunerationLevelName: s.remuneration_level ? `Level ${s.remuneration_level}` : undefined,
    startTime: s.start_time.slice(0, 5), endTime: s.end_time.slice(0, 5), netLength: s.net_length_minutes ?? undefined,
    paidBreakDuration: s.paid_break_minutes, unpaidBreakDuration: s.unpaid_break_minutes,
    requiredStaff: 1, skills: [], licenses: [], siteTags: [], eventTags: [], sortOrder: i, dayOfWeek: null,
    targetEmploymentType: (s.target_employment_type ?? 'Casual') as TemplateShift['targetEmploymentType'],
});

const SummaryList: React.FC<{ kind: 'mobile' | 'template' }> = ({ kind }) => (
    <div className={kind === 'mobile' ? 'space-y-2' : 'divide-y divide-border rounded-lg border border-border'}>
        {SUMMARY_CASES.map((c, i) => kind === 'mobile'
            ? <MobileShiftCard key={c.key} shiftData={withDetails(c)} />
            : <TemplateShiftCard key={c.key} shift={toTemplateShift(c.shift, i)} isReadOnly={false} onEdit={noop} onDelete={noop} />)}
    </div>
);

/* ── D3 / #69: detail ───────────────────────────────────────────────────── */

const detailProps = (c: ShiftCase) => toSharedShiftCardProps(fromShift(c.shift, { jurisdiction: DEFAULT_JURISDICTION }));
const ALL_OPEN = { scheduled: true, actual: true, payroll: true, variance: true };

/* ── D4: bids ───────────────────────────────────────────────────────────── */

const BID_CASES = pick('casual-level', 'salaried', 'overnight');

const toOpportunity = (s: Shift): ShiftOpportunity => ({
    id: s.id, role: s.roles?.name || 'Unknown', organization: s.organizations?.name || '',
    organizationId: s.organization_id ?? null, department: s.departments?.name || 'Unknown',
    subDepartment: s.sub_departments?.name || 'General', subDepartmentId: s.sub_department_id ?? null,
    groupId: s.group_id, group: groupOf(s)?.name, subGroupName: s.sub_group_name, subGroup: s.sub_group_name,
    date: s.shift_date, weekday: format(parseISO(s.shift_date), 'EEE'),
    startTime: s.start_time.slice(0, 5), endTime: s.end_time.slice(0, 5),
    paidBreak: s.paid_break_minutes || 0, unpaidBreak: s.unpaid_break_minutes || 0,
    netLength: s.net_length_minutes ?? 0, remunerationLevel: 'Level-3', assignedTo: s.assigned_employee_id,
    isEligible: true, eligibilityUnchecked: true, groupType: s.group_id, stateId: 'S5',
    lifecycleStatus: s.lifecycle_status, participationStatus: 'not_participated', currentBid: null,
} as unknown as ShiftOpportunity);

/* ── D5: swaps ──────────────────────────────────────────────────────────── */

const SWAP_CASES = pick('casual-level', 'salaried');
const swapOf = (s: Shift) => mapDbToSwapRequest(swapRow(s)) as ShiftSwap;
const swapCtx: SwapItemContext = {
    now: NOW, userId: VIEWER, isBulkModeActive: false, selectedSwapIds: [], myActiveOfferSwapIds: new Set(),
    handleSelectSwap: noop, handleSelectAll: noop, handleDeselectAll: noop,
    toneOf: (ref: unknown) => groupToneStyle(findShiftGroup(ref, useShiftGroupStore.getState().index)?.color),
    onOffer: noop, onViewOffers: noop, onCancel: noop, onWithdraw: noop, onOpenDetail: noop,
    isMakingOffer: false, isCancelling: false, isWithdrawing: false,
};

/* ── The board ──────────────────────────────────────────────────────────── */

const Board: React.FC = () => (
    <div className="min-h-screen bg-background text-foreground divide-y divide-border">
        <Section id="d1" title="D1 — Tile look" question="A shift on a time grid. Which tile becomes THE tile: the planner's compact row (A) or My Roster's pill (B)? Each is shown in both grids. Manager extras (assignee, lock, presence, menu) stay opt-ins either way.">
            <Candidate label="A · Planner compact row" note="today: /rosters group, people, roles and events modes">
                <Frame context="/rosters — group mode week (scrolls sideways)"><PlannerWeek tile="compact" /></Frame>
                <Frame context="/my-roster — week grid, placed at its time"><MyRosterWeek tile="compact" /></Frame>
            </Candidate>
            <Candidate label="B · My Roster pill" note="today: /my-roster day, 3-day, week and desktop month">
                <Frame context="/rosters — group mode week (scrolls sideways)"><PlannerWeek tile="pill" /></Frame>
                <Frame context="/my-roster — week grid, placed at its time"><MyRosterWeek tile="pill" /></Frame>
            </Candidate>
        </Section>

        <Section id="d2" title="D2 — Summary look" question="A shift in a list (scan, pick, tap). Recommended: A, My Roster's card, which carries the most facts; the template row (B) and the unfilled card (C) are near-copies of it.">
            <div className="grid gap-5 lg:grid-cols-3">
                <Candidate label="A · MobileShiftCard (recommended)" note="today: /my-roster agenda, month drawer, drop drawer, swap request">
                    <Frame context="/my-roster — agenda list"><SummaryList kind="mobile" /></Frame>
                </Candidate>
                <Candidate label="B · Template row" note="today: /templates editor">
                    <Frame context="/templates — shift list"><SummaryList kind="template" /></Frame>
                </Candidate>
                <Candidate label="C · Unfilled card" note="today: /rosters people mode side panel (320 px)">
                    <Frame context="/rosters — unfilled panel" className="h-[520px] overflow-hidden">
                        <UnfilledShiftsPanel unfilledShifts={SUMMARY_CASES.map((c) => fromUnfilledShift(c.shift))} />
                    </Frame>
                </Candidate>
            </div>
        </Section>

        <Section id="d3" title="D3 — Detail look" question="One shift, everything. Recommended: unchanged (today's timecard). Shown stacked (a list or drawer) and in columns (the expand dialog).">
            <div className="grid gap-5 xl:grid-cols-[420px_1fr]">
                <Candidate label="Stacked" note="today: bids, swaps, offers, timesheet card, planner drill-down">
                    <Frame context="drawer / list cell, sections open"><SharedShiftCard variant="timecard" identityGrid {...detailProps(caseByKey('salaried'))} defaultExpandedSections={ALL_OPEN} /></Frame>
                </Candidate>
                <Candidate label="Columns" note="today: /rosters ⋯ → Expand">
                    <Frame context="expand dialog, full width"><SharedShiftCard variant="timecard" identityGrid {...detailProps(caseByKey('salaried'))} sectionLayout="columns" /></Frame>
                </Candidate>
            </div>
        </Section>

        <Section id="d4" title="D4 — /my-bids card view" question="Bids are decided on pay and compliance. Recommended: Detail (A, today). Summary (B) would show more shifts per screen but drops the rule badges and sections.">
            <Candidate label="A · Detail (today)">
                <Frame context="/my-bids — card grid"><div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                    {BID_CASES.map((c) => (
                        <BidOpportunityCard key={c.key} opp={toOpportunity(c.shift)} rawShift={{ ...c.shift, shift_bids: [] }} isSelected={false}
                            onToggleSelect={noop} onQuickBid={noop} onWithdraw={noop} isPlacingBid={false} placingBidId={null} isWithdrawing={false} />
                    ))}
                </div></Frame>
            </Candidate>
            <Candidate label="B · Summary">
                <Frame context="/my-bids — card grid"><div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-3 gap-4">
                    {BID_CASES.map((c) => <MobileShiftCard key={c.key} shiftData={withDetails(c)} />)}
                </div></Frame>
            </Candidate>
        </Section>

        <Section id="d5" title="D5 — The one swap card in the old layout" question="/my-swaps list rows use SharedShiftCard's old `default` layout (A); its three sibling cards use the timecard (B). Recommended: B, like its siblings (probably a slip).">
            <div className="grid gap-5 lg:grid-cols-2">
                <Candidate label="A · SwapListItem (default layout, today)">
                    <Frame context="/my-swaps — list"><div className="space-y-3">{SWAP_CASES.map((c) => <SwapListItem key={c.key} swap={swapOf(c.shift)} tab="my-swaps" ctx={swapCtx} />)}</div></Frame>
                </Candidate>
                <Candidate label="B · Timecard, like MySwapCard">
                    <Frame context="/my-swaps — list"><div className="space-y-3">{SWAP_CASES.map((c) => <MySwapCard key={c.key} swap={swapOf(c.shift)} ctx={swapCtx} />)}</div></Frame>
                </Candidate>
            </div>
        </Section>

        <Section id="f69" title="#69 — “Topped Up to Min” beside a Net that is not topped up" question="A casual rostered 10:00–12:00 clocked 10:05–12:00 against the 3h EBA minimum, so pay is topped up to 3h. The Payroll section's Net comes from the payroll times (snapped to the roster) and reads 2h right above the Topped Up badge. Should Net show the paid 3h (with the worked time beside it), or stay as worked time?">
            <div className="max-w-[420px]">
                <Frame context="timecard, Payroll open"><SharedShiftCard variant="timecard" identityGrid {...detailProps(caseByKey('topped-up'))} defaultExpandedSections={ALL_OPEN} /></Frame>
            </div>
        </Section>
    </div>
);

createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={queryClient}>
        <AuthContext.Provider value={AUTH_STUB}>
            <ThemeProvider>
                <MemoryRouter>
                    <TooltipProvider>
                        <DndProvider backend={HTML5Backend}>
                            <Board />
                        </DndProvider>
                    </TooltipProvider>
                </MemoryRouter>
            </ThemeProvider>
        </AuthContext.Provider>
    </QueryClientProvider>,
);
