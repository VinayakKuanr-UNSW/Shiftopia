import { describe, expect, it, vi, beforeEach } from 'vitest';
import { renderHook, waitFor } from '@testing-library/react';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

/**
 * A lookup with no organisation is "not ready yet" — the roster scope is still
 * loading, or the add-shift modal is closed and passes undefined on purpose.
 * Fetching then read every visible role / event / employee, unfiltered, and
 * cost a Sydney↔Singapore round trip each on every Rosters load.
 */

const getRoles = vi.fn().mockResolvedValue([]);
const getEvents = vi.fn().mockResolvedValue([]);
const getEmployees = vi.fn().mockResolvedValue([]);

vi.mock('@/platform/supabase/client', () => ({ supabase: {} }));
vi.mock('../../api/shifts.queries', () => ({
    shiftsQueries: {
        getRoles: (...a: unknown[]) => getRoles(...a),
        getEvents: (...a: unknown[]) => getEvents(...a),
        getEmployees: (...a: unknown[]) => getEmployees(...a),
    },
}));

import { useRoles, useEvents, useEmployees } from '../useRosterShifts';

function wrapper({ children }: { children: React.ReactNode }) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

const cases = [
    { name: 'useRoles', fetch: getRoles, use: (org?: string) => useRoles(org) },
    { name: 'useEvents', fetch: getEvents, use: (org?: string) => useEvents(org) },
    { name: 'useEmployees', fetch: getEmployees, use: (org?: string) => useEmployees(org) },
];

describe('roster lookup hooks wait for an organisation', () => {
    beforeEach(() => vi.clearAllMocks());

    for (const c of cases) {
        it(`${c.name} does not fetch without an organisation`, async () => {
            renderHook(() => c.use(undefined), { wrapper });
            await new Promise((r) => setTimeout(r, 20));
            expect(c.fetch).not.toHaveBeenCalled();
        });

        it(`${c.name} fetches once an organisation is known`, async () => {
            renderHook(() => c.use('org-1'), { wrapper });
            await waitFor(() => expect(c.fetch).toHaveBeenCalledTimes(1));
            expect(c.fetch.mock.calls[0][0]).toBe('org-1');
        });
    }
});
