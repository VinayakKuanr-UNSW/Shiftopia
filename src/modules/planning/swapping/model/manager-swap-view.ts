import { formatWindowEnd } from '@/modules/core/lib/time-window';
import { format, parse } from 'date-fns';
import { SwapRequestWithDetails, SwapStatus } from './swap.types';

export type ComplianceStatus = 'PASS' | 'WARNING' | 'BLOCKING' | null;

export interface SwapRequestManagement {
    id: string;
    requestor: {
        employeeName: string;
        roleName: string;
        date: string;
        formattedDate: string;
        time: string;
        duration: string;
        durationNum: number;
        netLengthMinutes: number;
        paidBreakMinutes: number;
        unpaidBreakMinutes: number;
        avatar?: string;
        deptName?: string;
        subDeptName?: string;
        groupId?: string | null;
        groupName?: string | null;
        subGroupName?: string;
        orgName?: string;
        groupType?: string;
        organizationId?: string;
        subDepartmentId?: string;
        lifecycleStatus?: string;
        stateId?: string;
        /** The shift row itself (a `mapDbShift` superset), for the shared card model. */
        row?: Record<string, any>;
    };




    recipient: {
        employeeName: string;
        roleName: string;
        date: string;
        formattedDate: string;
        time: string;
        duration: string;
        durationNum: number;
        netLengthMinutes: number;
        paidBreakMinutes: number;
        unpaidBreakMinutes: number;
        avatar?: string;
        deptName?: string;
        subDeptName?: string;
        groupId?: string | null;
        groupName?: string | null;
        subGroupName?: string;
        orgName?: string;
        groupType?: string;
        organizationId?: string;
        subDepartmentId?: string;
        lifecycleStatus?: string;
        stateId?: string;
        /** The shift row itself (a `mapDbShift` superset), for the shared card model. */
        row?: Record<string, any>;
    } | null;




    status: SwapStatus;
    reason: string;
    requestedAt: string;
    tags: string[];
    hoursDiff: number;
    complianceStatus: ComplianceStatus;
    shiftStateId: string;
    combinedStateId: string;
    deptName: string;
    // Raw IDs needed for manager compliance re-check
    requesterEmployeeId: string;
    offererEmployeeId: string | null;
    requesterV8ShiftId: string;
    offererV8ShiftId: string | null;
    // Compliance snapshot saved at acceptance time (from swap_offers)
    complianceSnapshot: any | null;
}


/**
 * Swap request → the manager view's model. Hours only: a swap's pay effect is
 * not shown here — pay is shown in Gross Pay alone (decision 2026-10-09).
 */
export const mapToUIModel = (apiData: SwapRequestWithDetails): SwapRequestManagement => {
    const getShiftValue = (shift?: any) => {
        const netLength = shift?.net_length_minutes ?? shift?.netLength ?? 0;
        return { durationHours: netLength / 60 };
    };

    const reqVal = getShiftValue(apiData.originalShift);
    const recVal = getShiftValue(apiData.requestedShift);

    const activeOffer = apiData.swap_offers?.find(o =>
        (o.offered_shift_id === apiData.offered_shift_id) ||
        (o.status === 'SELECTED')
    ) ?? apiData.swap_offers?.find(o => o.status !== 'rejected' && o.status !== 'withdrawn');

    const snap = activeOffer?.compliance_snapshot;
    let complianceStatus: ComplianceStatus = null;
    if (snap !== null && snap !== undefined) {
        if (snap.status === 'PASS' || snap.status === 'WARNING' || snap.status === 'BLOCKING') {
            complianceStatus = snap.status as ComplianceStatus;
        } else if (snap.passed === true) {
            complianceStatus = (snap.warnings_count ?? 0) > 0 ? 'WARNING' : 'PASS';
        } else if (snap.passed === false) {
            complianceStatus = 'BLOCKING';
        }
    }

    // Duration delta — use offered_shift when requestedShift absent
    const offerVal = getShiftValue(activeOffer?.offered_shift);
    const offerDurationHours = offerVal.durationHours;
    const hoursDiff = apiData.requestedShift
        ? (recVal.durationHours - reqVal.durationHours)
        : activeOffer?.offered_shift
            ? (offerDurationHours - reqVal.durationHours)
            : -reqVal.durationHours;

    // Build recipient — fall back to activeOffer.offered_shift for open-market swaps
    let recipient: SwapRequestManagement['recipient'] = null;
    if (apiData.requestedShift || apiData.targetEmployee) {
        const recNet = apiData.requestedShift?.netLength ?? Math.round(recVal.durationHours * 60);
        recipient = {
            employeeName: apiData.targetEmployee?.fullName || (apiData.requestedShift ? 'Open Swap' : 'Unknown'),
            roleName: apiData.requestedShift?.roles?.name || 'Any Role',
            date: apiData.requestedShift?.shiftDate || '',
            formattedDate: apiData.requestedShift?.shiftDate ? format(parse(apiData.requestedShift.shiftDate, 'yyyy-MM-dd', new Date()), 'EEE, MMM d, yyyy') : '',
            time: apiData.requestedShift ? `${apiData.requestedShift.startTime} - ${formatWindowEnd(apiData.requestedShift.endTime)}` : 'No Shift',
            duration: recVal.durationHours > 0 ? `${recVal.durationHours.toFixed(1)}h` : '0h',
            durationNum: recVal.durationHours,
            netLengthMinutes: recNet,
            paidBreakMinutes: apiData.requestedShift?.paidBreakDuration ?? 0,
            unpaidBreakMinutes: apiData.requestedShift?.unpaidBreakDuration ?? 0,
            avatar: apiData.targetEmployee?.avatarUrl,
            deptName: apiData.requestedShift?.departments?.name || 'General',
            subDeptName: apiData.requestedShift?.sub_departments?.name,
            groupId: (apiData.requestedShift as any)?.group_id ?? (apiData.requestedShift as any)?.shift_subgroup?.group_id ?? null,
            groupName: (apiData.requestedShift as any)?.group_name ?? (apiData.requestedShift as any)?.shift_subgroup?.shift_groups?.name ?? null,
            subGroupName: (apiData.requestedShift as any)?.sub_group_name ?? (apiData.requestedShift as any)?.shift_subgroup?.name ?? apiData.requestedShift?.sub_departments?.name,
            orgName: apiData.requestedShift?.organizations?.name || '',
            groupType: (apiData.requestedShift as any)?.group_id ?? (apiData.requestedShift as any)?.group_name ?? '',
            organizationId: apiData.requestedShift?.organizationId,
            subDepartmentId: apiData.requestedShift?.subDepartmentId,
            lifecycleStatus: apiData.requestedShift?.lifecycleStatus || 'Published',
            stateId: apiData.requestedShift?.stateId || 'S?',
            row: apiData.requestedShift ?? undefined,
        };
    } else if (activeOffer?.offered_shift) {
        // Open-market swap where an offer was accepted
        const os = activeOffer.offered_shift as any;
        const offererName = activeOffer.offerer
            ? `${activeOffer.offerer.first_name} ${activeOffer.offerer.last_name}`.trim()
            : 'Offerer';
        const osNet = Math.round(offerDurationHours * 60);
        const osDateRaw = os.shiftDate;
        const osStart = os.startTime ?? '00:00:00';
        const osEnd = os.endTime ?? '00:00:00';
        recipient = {
            employeeName: offererName,
            roleName: os.roles?.name || 'Unknown Role',
            date: osDateRaw,
            formattedDate: osDateRaw ? format(parse(osDateRaw, 'yyyy-MM-dd', new Date()), 'EEE, MMM d, yyyy') : '',
            time: `${osStart} - ${formatWindowEnd(osEnd)}`,
            duration: `${offerDurationHours.toFixed(1)}h`,
            durationNum: offerDurationHours,
            netLengthMinutes: osNet,
            paidBreakMinutes: 0,
            unpaidBreakMinutes: os.unpaidBreakMinutes ?? 0,
            avatar: activeOffer.offerer?.avatar_url,
            deptName: os.departments?.name || 'General',
            subDeptName: os.sub_departments?.name,
            groupId: os.group_id ?? os.shift_subgroup?.group_id ?? null,
            groupName: os.group_name ?? os.shift_subgroup?.shift_groups?.name ?? null,
            subGroupName: os.sub_group_name ?? os.shift_subgroup?.name ?? os.sub_departments?.name,
            orgName: os.organizations?.name,
            groupType: os.group_id ?? os.group_name ?? '',
            organizationId: os.organizationId,
            subDepartmentId: os.subDepartmentId,
            lifecycleStatus: os.lifecycleStatus ?? 'Published',
            stateId: os.stateId || 'S?',
            row: os,
        };
    }

    return {
        id: apiData.id,
        requestor: {
            employeeName: apiData.requestorEmployee?.fullName || 'Unknown',
            roleName: apiData.originalShift?.roles?.name || 'Unknown Role',
            date: apiData.originalShift?.shiftDate || '',
            formattedDate: apiData.originalShift?.shiftDate ? format(parse(apiData.originalShift.shiftDate, 'yyyy-MM-dd', new Date()), 'EEE, MMM d, yyyy') : '',
            time: `${apiData.originalShift?.startTime} - ${formatWindowEnd(apiData.originalShift?.endTime)}`,
            duration: `${reqVal.durationHours.toFixed(1)}h`,
            durationNum: reqVal.durationHours,
            netLengthMinutes: apiData.originalShift?.netLength ?? Math.round(reqVal.durationHours * 60),
            paidBreakMinutes: apiData.originalShift?.paidBreakDuration ?? 0,
            unpaidBreakMinutes: apiData.originalShift?.unpaidBreakDuration ?? 0,
            avatar: apiData.requestorEmployee?.avatarUrl,
            deptName: apiData.originalShift?.departments?.name || 'General',
            subDeptName: apiData.originalShift?.sub_departments?.name,
            groupId: (apiData.originalShift as any)?.group_id ?? (apiData.originalShift as any)?.shift_subgroup?.group_id ?? null,
            groupName: (apiData.originalShift as any)?.group_name ?? (apiData.originalShift as any)?.shift_subgroup?.shift_groups?.name ?? null,
            subGroupName: (apiData.originalShift as any)?.sub_group_name ?? (apiData.originalShift as any)?.shift_subgroup?.name ?? apiData.originalShift?.sub_departments?.name,
            orgName: apiData.originalShift?.organizations?.name || '',
            groupType: (apiData.originalShift as any)?.group_id ?? (apiData.originalShift as any)?.group_name ?? '',
            organizationId: apiData.originalShift?.organizationId,
            subDepartmentId: apiData.originalShift?.subDepartmentId,
            lifecycleStatus: apiData.originalShift?.lifecycleStatus || 'Published',
            stateId: apiData.originalShift?.stateId || 'S?',
            row: apiData.originalShift ?? undefined,
        },
        recipient,
        status: apiData.status as any,
        reason: apiData.reason || '',
        requestedAt: apiData.created_at,
        tags: [apiData.originalShift?.departments?.name || 'General'],
        hoursDiff,
        complianceStatus,
        deptName: apiData.originalShift?.departments?.name || 'General',
        ...deriveStateIds(apiData.status),
        requesterEmployeeId: apiData.requested_by_employee_id,
        offererEmployeeId: apiData.swap_with_employee_id || activeOffer?.offerer_id || null,
        requesterV8ShiftId: apiData.original_shift_id,
        offererV8ShiftId: apiData.offered_shift_id || activeOffer?.offered_shift_id || null,
        complianceSnapshot: activeOffer?.compliance_snapshot ?? null,
    };
};


const deriveStateIds = (status: string): { shiftStateId: string; combinedStateId: string } => {
    switch (status) {
        case 'OPEN': return { shiftStateId: 'S6', combinedStateId: 'C2' };
        case 'MANAGER_PENDING': return { shiftStateId: 'S7', combinedStateId: 'C3' };
        case 'APPROVED': return { shiftStateId: 'S4', combinedStateId: 'C4' };
        case 'REJECTED': return { shiftStateId: 'S4', combinedStateId: 'C5' };
        case 'CANCELLED': return { shiftStateId: 'S4', combinedStateId: 'C6' };
        case 'EXPIRED': return { shiftStateId: 'S4', combinedStateId: 'C7' };
        default: return { shiftStateId: '??', combinedStateId: '??' };
    }
};
