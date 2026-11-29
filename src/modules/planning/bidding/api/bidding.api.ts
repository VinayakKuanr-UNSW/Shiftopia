import { supabase } from '@/platform/supabase/client';
import { Shift } from '@/modules/rosters';
import { Bid } from '../model/bid.types';

// --- Helper Functions ---


export const biddingApi = {
    /**
     * Fetch all bids (MANAGER VIEW dashboard)
     */
    async getAllBids(): Promise<Bid[]> {
        const { data, error } = await supabase
            .from('shift_bids')
            .select(`
                *,
                shift:shifts(
                    *,
                    shift_subgroup:shift_subgroups(id, name, group_id, shift_groups(id, name, color))
                ),
                employee:profiles!shift_bids_employee_id_fkey(id, first_name, last_name, email)
            `)
            .order('created_at', { ascending: false });

        if (error) {
            console.error('Error fetching all bids:', error);
            throw error;
        }

        return (data || []).map((row: any) => ({
            ...row,
            employee_name: row.employee ? `${row.employee.first_name} ${row.employee.last_name}` : 'Unknown'
        })) as Bid[];
    },

    /**
     * Fetch all shifts that are currently open for bidding (EMPLOYEE VIEW)
     * Enforces Access Control: Org -> Dept -> SubDept
     */
    async getOpenBidShifts(filters?: {
        organizationId?: string;
        departmentId?: string | string[];
        subDepartmentId?: string | string[];
    }): Promise<Shift[]> {
        const toIdList = (v: string | string[] | undefined): string[] => {
            if (!v) return [];
            return Array.isArray(v) ? v.filter(Boolean) : [v];
        };
        const subDeptIds = toIdList(filters?.subDepartmentId);
        const deptIds = toIdList(filters?.departmentId);

        // Refuse unscoped queries: callers must supply at least one dept or sub-dept
        // bound. An empty-array filter previously fell through to "no scope filter",
        // returning every open bid shift in the org — a scope leak.
        if (subDeptIds.length === 0 && deptIds.length === 0) {
            return [];
        }

        let query = (supabase as any)
            .from('shifts')
            .select(`
                *,
                last_dropped_by,
                organizations(id, name, jurisdiction),
                departments(id, name),
                sub_departments(id, name),
                roles(id, name, remuneration_level),
                shift_subgroup:shift_subgroups(id, name, group_id, shift_groups(id, name, color))
            `)
            // S5 exactly as get_shift_fsm_state defines it: published, unassigned, not cancelled
            .eq('lifecycle_status', 'Published')
            .eq('assignment_status', 'unassigned')
            .eq('is_cancelled', false);

        if (filters?.organizationId) {
            query = query.eq('organization_id', filters.organizationId);
        }

        if (subDeptIds.length > 0) {
            query = query.in('sub_department_id', subDeptIds);
        } else {
            query = query.in('department_id', deptIds);
        }

        const response = await query;
        const queryData = (response as any).data;
        const queryError = (response as any).error;

        if (queryError) {
            console.error('Error fetching open bid shifts:', queryError);
            throw queryError;
        }

        // Urgency is derived from time-to-start at read time by consumers
        // (computeShiftUrgency); no persisted is_urgent column.
        return (queryData || []) as unknown as Shift[];
    },

    /**
     * Fetch bids submitted by the current user (EMPLOYEE VIEW)
     */
    async getMyBids(userId: string): Promise<Bid[]> {
        const { data, error } = await supabase
            .from('shift_bids')
            .select(`
                *,
                shift:shifts(
                    *,
                    organizations(name),
                    departments(name),
                    sub_departments(name),
                    roles(name, remuneration_level),
                    shift_subgroup:shift_subgroups(id, name, group_id, shift_groups(id, name, color))
                )
            `)
            .eq('employee_id', userId)
            .neq('status', 'withdrawn')
            .order('created_at', { ascending: false });

        if (error) {
            console.error('Error fetching my bids:', error);
            throw error;
        }

        // Return all non-withdrawn bids, including past accepted bids.
        // History rendering depends on seeing the winning bid from a round where
        // the employee was selected and later dropped the shift. Filtering it out
        // caused the history to show DNB instead of Accepted for that round.
        // The participation status is now derived from last_dropped_by + current
        // iteration, so stale accepted bids don't pollute the active state.
        return data as unknown as Bid[];
    },

    /**
     * Place a bid on a shift as the signed-in employee (EMPLOYEE ACTION).
     * sm_place_bid owns every rule: open for bidding, before start, not the
     * person who dropped/declined it, no leave/overlap/qualification block.
     * Resolves to the bid id; rejects with the database's reason.
     */
    async placeBid(shiftId: string, notes?: string): Promise<string> {
        const { data, error } = await supabase.rpc('sm_place_bid' as any, {
            p_shift_id: shiftId,
            p_notes: notes ?? null,
        });

        if (error) {
            console.error('Error placing bid:', error);
            throw error;
        }

        const result = data as { success: boolean; bid_id?: string; error?: string; code?: string } | null;
        if (!result?.success || !result.bid_id) {
            throw new Error(result?.error || 'Failed to place bid.');
        }
        return result.bid_id;
    },

    /**
     * Withdraw a bid (EMPLOYEE ACTION)
     */
    async withdrawBid(bidId: string): Promise<void> {
        const { data: { user } } = await supabase.auth.getUser();
        if (!user) throw new Error('Not authenticated');

        const { error } = await supabase.rpc('withdraw_bid_rpc' as any, {
            p_bid_id: bidId,
            p_employee_id: user.id
        });

        if (error) throw error;
    },
};
