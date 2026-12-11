/**
 * DOM dumps: the two modals that load their own shifts.
 *  - /my-roster: MyOffersModal, Pending tab, table and card views;
 *  - /my-swaps: UnifiedSwapModal, once per case as the requested shift, plus
 *    once with one of the viewer's shifts selected.
 *
 * Both run their REAL queries and mappers (`getMyOffers`, `getEmployeeShifts` →
 * `normalizeShiftRow`, swaps.api `getSwapById` → `mapDbToSwapRequest`) over a
 * fake Supabase client that answers by table. The fake ignores filters, so each
 * test hands it only the rows the query's WHERE clause would return.
 * `checkCompliance` is fixed to a clean pass, so the eligibility badges are
 * deterministic.
 *
 * Not covered: the Accepted/Declined tabs (`getMyOfferHistory` joins
 * shift_events; the same OfferItem renders them).
 */
import { describe, it, vi, beforeEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { TooltipProvider } from '@/modules/core/ui/primitives/tooltip';
import type { Shift } from '@/modules/rosters/domain/shift.entity';
import { MyOffersModal } from '@/modules/rosters/ui/my-roster/MyOffersModal';
import { UnifiedSwapModal } from '@/modules/planning/swapping/ui/components/UnifiedSwapModal';
import { CASES } from './fixtures';
import { asSwapShiftRow, swapRow } from './swap-fixtures';
import { expectDumps, setupDumpEnv } from './harness';

/** The viewer; a UUID because the queries refuse anything else. */
const ME = '00000000-0000-4000-8000-0000000000aa';

const db = vi.hoisted(() => ({ tables: {} as Record<string, unknown[]> }));

vi.mock('@/platform/supabase/client', () => {
    const query = (table: string): unknown => {
        const rows = () => db.tables[table] ?? [];
        const builder: unknown = new Proxy({}, {
            get(_target, prop) {
                if (prop === 'then') {
                    return (ok: (v: unknown) => unknown, fail: (e: unknown) => unknown) =>
                        Promise.resolve({ data: rows(), error: null }).then(ok, fail);
                }
                if (prop === 'single' || prop === 'maybeSingle') {
                    return () => Promise.resolve({ data: rows()[0] ?? null, error: null });
                }
                return () => builder;
            },
        });
        return builder;
    };
    return { supabase: { from: query, rpc: async () => ({ data: null, error: null }) } };
});
vi.mock('@/modules/compliance', async (orig) => ({
    ...(await orig<Record<string, unknown>>()),
    checkCompliance: async () => ({
        status: 'PASS',
        raw: { server: { qualificationViolations: [], warnings: [], violations: [] } },
    }),
}));
vi.mock('framer-motion', async () => (await import('./harness')).framerMotionStub);
vi.mock('@/modules/core/hooks/use-mobile', () => ({ useIsMobile: () => false }));
vi.mock('@/modules/core/hooks/use-toast', () => ({ useToast: () => ({ toast: () => {} }) }));
vi.mock('@/platform/auth/useAuth', () => ({
    useAuth: () => ({ user: { id: ME, fullName: 'Viewer Person' }, activeContract: { organizationId: 'org-1' }, hasPermission: () => true }),
}));

setupDumpEnv();

const TODAY = '2026-10-01';
const mine = (s: Shift) => ({ ...asSwapShiftRow(s), assigned_employee_id: ME });

/** What `getMyOffers` selects: Published, not yet answered, from today on. */
const offerRows = CASES
    .map((c) => c.shift)
    .filter((s) => s.lifecycle_status === 'Published' && s.shift_date >= TODAY)
    .map((s) => ({ ...mine(s), assignment_outcome: null, offer_expires_at: null }));

/** What `getEmployeeShifts` selects for the next 90 days. */
const myShiftRows = CASES
    .map((c) => c.shift)
    .filter((s) => ['Published', 'InProgress', 'Completed'].includes(s.lifecycle_status) && s.shift_date >= TODAY)
    .map(mine);

const renderWithQuery = (ui: React.ReactElement) =>
    render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
            <TooltipProvider>{ui}</TooltipProvider>
        </QueryClientProvider>,
    );

beforeEach(() => {
    db.tables = {};
});

describe('MyOffersModal Pending (/my-roster)', () => {
    it.each(['table', 'card'] as const)('%s view', async (view) => {
        db.tables = { shifts: offerRows };
        renderWithQuery(<MyOffersModal isOpen onClose={() => {}} defaultViewMode={view} />);
        await waitFor(() => screen.getAllByText('Bartender'));
        await expectDumps('my-offers-modal', view);
    });
});

describe('UnifiedSwapModal (/my-swaps)', () => {
    const open = async (requested: Shift) => {
        db.tables = { shift_swaps: [swapRow(requested)], swap_offers: [], shifts: myShiftRows };
        renderWithQuery(
            <UnifiedSwapModal isOpen onClose={() => {}} onConfirmOffer={() => {}} isSubmitting={false} swapId={`swap-${requested.id}`} />,
        );
        // Settled: the requester's name has loaded, and every one of my shifts carries its eligibility.
        await waitFor(() => screen.getAllByText(/Alex Nguyen|Sam Lee/));
        await waitFor(() => {
            if (document.body.querySelector('.animate-spin')) throw new Error('eligibility still loading');
        });
    };

    it.each(CASES.map((c) => [c.key, c] as const))('requested %s', async (key, c) => {
        await open(c.shift);
        await expectDumps('unified-swap-modal', key);
    });

    it('one of my shifts selected', async () => {
        await open(CASES[0].shift);
        const first = document.body.querySelector('input[name="select-offer-shift"]') as HTMLInputElement;
        act(() => fireEvent.click(first));
        await waitFor(() => {
            if (!document.body.querySelector('input[name="select-offer-shift"]:checked')) throw new Error('not selected');
        });
        await expectDumps('unified-swap-modal', 'selected');
    });
});
