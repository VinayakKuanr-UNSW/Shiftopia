/**
 * Compliance Studio (`/compliance/studio`) tests:
 *  - Renders the 3 live-data tabs (Rule Sets & Policy, Consents, Rejections Audit)
 *    with no legacy hardcoded V8 rule catalog or engineering architecture diagram.
 *  - Passes the header's selected organisation ID to both Rule Sets & Policy and Consents.
 *  - Supports switching tabs and deep-linking via `?tab=consents` / `?tab=audit`.
 *  - Formats rejection timestamps in the selected organisation's timezone (`venueZone(orgId)`).
 */
import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const mocks = vi.hoisted(() => ({
  selectedOrgId: '00000000-0000-0000-0000-000000000002',
  rejections: [
    {
      id: 'rej-1',
      created_at: '2026-12-05T02:00:00Z',
      user_id: 'mgr-1',
      employee_id: 'emp-12345678-aaaa',
      operation_type: 'ASSIGN',
      mode: 'HARD',
      stage: 'commit',
      rule_id: 'V8_ROSTER_CHANGE_NOTICE',
      rule_status: 'BLOCKING',
      summary: 'Published shift changed inside 7-day notice window',
      details: null,
      affected_shifts: ['s-1'],
      calculation: null,
      bypassed: false,
    },
  ],
  venueZoneSpy: vi.fn((orgId?: string | null) =>
    orgId === '00000000-0000-0000-0000-000000000002' ? 'Australia/Brisbane' : 'Australia/Sydney',
  ),
}));

vi.mock('@/platform/auth/useScopeFilter', () => ({
  useScopeFilter: () => ({
    scope: { org_ids: [mocks.selectedOrgId], dept_ids: [], sub_dept_ids: [] },
    setScope: vi.fn(),
    isGammaLocked: false,
  }),
}));

vi.mock('@/modules/core/hooks/use-mobile', () => ({
  useIsMobile: () => false,
}));

vi.mock('@/modules/core/ui/components/GoldStandardHeader', () => ({
  GoldStandardHeader: ({ title, functionBar }: { title: string; functionBar?: React.ReactNode }) => (
    <header>
      <h1>{title}</h1>
      {functionBar}
    </header>
  ),
}));

vi.mock('@/modules/core/lib/venue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/modules/core/lib/venue')>();
  return {
    ...actual,
    venueZone: (orgId?: string | null) => mocks.venueZoneSpy(orgId),
  };
});

vi.mock('../../settings/ComplianceRuleSetsSettings', () => ({
  ComplianceRuleSetsSettings: ({ organizationId }: { organizationId?: string | null }) => (
    <div data-testid="rule-sets-view" data-org-id={organizationId ?? ''}>
      Live Rule Sets &amp; Policy
    </div>
  ),
}));

vi.mock('../../consents/ComplianceConsentsSection', () => ({
  ComplianceTeamConsentsView: ({ organizationId }: { organizationId?: string | null }) => (
    <div data-testid="team-consents-view" data-org-id={organizationId ?? ''}>
      Live Team Consents
    </div>
  ),
}));

vi.mock('@/platform/supabase/client', () => ({
  supabase: {
    from: () => {
      const chain: Record<string, unknown> = {};
      chain.select = () => chain;
      chain.gte = () => chain;
      chain.order = () => chain;
      chain.eq = () => chain;
      chain.limit = () => Promise.resolve({ data: mocks.rejections, error: null });
      return chain;
    },
  },
}));

import ComplianceStudioPage from '../ComplianceStudioPage';

function renderStudio(initialEntry = '/compliance/studio') {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={[initialEntry]}>
        <ComplianceStudioPage />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe('ComplianceStudioPage', () => {
  beforeEach(() => {
    mocks.venueZoneSpy.mockClear();
  });

  it('defaults to Rule Sets & Policy scoped to the selected organisation', () => {
    renderStudio();

    expect(screen.getByRole('heading', { name: 'Compliance Studio' })).toBeInTheDocument();
    expect(screen.getByTestId('rule-sets-view')).toHaveAttribute('data-org-id', mocks.selectedOrgId);
    expect(screen.queryByText(/V8 Active Rules/i)).toBeNull();
    expect(screen.queryByText(/Multi-Layer Compliance & Solver Architecture/i)).toBeNull();
  });

  it('switches to Consents and Rejections Audit and forwards the selected org', async () => {
    renderStudio();

    await userEvent.click(screen.getByRole('radio', { name: /Consents/i }));
    expect(screen.getByTestId('team-consents-view')).toHaveAttribute('data-org-id', mocks.selectedOrgId);

    await userEvent.click(screen.getByRole('radio', { name: /Rejections Audit/i }));
    await waitFor(() => {
      expect(screen.getByText('V8_ROSTER_CHANGE_NOTICE')).toBeInTheDocument();
    });
    expect(screen.getByText('Published shift changed inside 7-day notice window')).toBeInTheDocument();
    expect(mocks.venueZoneSpy).toHaveBeenCalledWith(mocks.selectedOrgId);
    // 2026-12-05T02:00:00Z in Australia/Brisbane (UTC+10, no DST) is 12:00
    expect(screen.getByText('05 Dec, 12:00')).toBeInTheDocument();
  });

  it('respects ?tab=consents deep links', () => {
    renderStudio('/compliance/studio?tab=consents');
    expect(screen.getByTestId('team-consents-view')).toBeInTheDocument();
  });
});
