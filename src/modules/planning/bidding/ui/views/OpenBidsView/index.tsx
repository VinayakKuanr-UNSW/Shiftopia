// src/modules/planning/bidding/ui/views/OpenBidsView/index.tsx

import { formatWindowEnd } from '@/modules/core/lib/time-window';
import { PageState } from '@/modules/core/ui/components/PageState';
import React, { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import { createPortal } from 'react-dom';
import { motion, AnimatePresence } from 'framer-motion';
import { format } from 'date-fns';
import { formatCalendarDate, formatClockTime } from '@/modules/core/lib/date.utils';

import { useToast } from '@/modules/core/hooks/use-toast';
import { useQueryClient } from '@tanstack/react-query';
import { supabase } from '@/platform/supabase/client';
import { shiftKeys } from '@/modules/rosters/api/queryKeys';
import { cn } from '@/modules/core/lib/utils';
import { useIsMobile } from '@/modules/core/hooks/use-mobile';
import { Drawer, DrawerContent, DrawerTitle } from '@/modules/core/ui/primitives/drawer';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription } from '@/modules/core/ui/primitives/dialog';
import {
  Search, Clock, CheckCircle, CircleSlash, Loader2, Inbox,
  Users, Zap, ShieldCheck, 
  CircleX, XCircle, TriangleAlert, ChevronRight, ChevronLeft,
  Sparkles, UserCheck as LucideUserCheck, ArrowUp, ArrowDown, 
  Layers,
} from 'lucide-react';
import type { RowGroupBy } from '@/modules/core/lib/row-grouping';
import { groupOpenBids } from './open-bids-grouping';
import { FacetedLoadingSpinner } from '@/modules/core/ui/components/FacetedLoadingSpinner';
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from '@/modules/core/ui/primitives/tooltip';
import { Input } from '@/modules/core/ui/primitives/input';
import { Button } from '@/modules/core/ui/primitives/button';
import { Badge } from '@/modules/core/ui/primitives/badge';
import { Avatar, AvatarFallback } from '@/modules/core/ui/primitives/avatar';
import { Separator } from '@/modules/core/ui/primitives/separator';
import { ScrollArea } from '@/modules/core/ui/primitives/scroll-area';
import { checkCompliance, computeComplianceHistoryRange, fetchComplianceRuleSet, type ComplianceRuleSet, type V8Hit } from '@/modules/compliance';
import { calculateTimeRemaining } from './utils';
import type { BidToggle, ManagerBidShift, EmployeeBid, ToggleCounts } from './types';
import { useManagerBidShifts } from './useOpenShifts';
import { useShiftBids } from './useShiftBids';
import { biddingApi } from '@/modules/planning/bidding/api/bidding.api';

import { ManagerBidShiftDetail } from './ManagerBidShiftDetail';
import { useTimeTicker } from './useTimeTicker';
import { getAvailabilitySlots } from '@/modules/availability/api/availability.api';
import {
  classifyBuckets,
  getBucketSummary,
  type UseCompliancePanelReturn,
  type PanelStatus,
  type PanelResult,
} from '@/modules/compliance/ui';
import { GROUP_TONE, groupToneStyle } from '@/modules/shift-groups/domain/palette';
import { useShiftGroupOf } from '@/modules/shift-groups/state/shiftGroupStore';

// =============================================================================
// GROUP COLOR SYSTEM — venue-inherited theming
// All class strings are written statically so Tailwind can scan them.
// =============================================================================


/** The bid screens' accents, in the shift's group colour (variables set on each row's root). */
const TONE_THEME = {
  bar: GROUP_TONE.dot,
  ring: 'ring-[rgb(var(--gc)/0.3)]',
  dot: GROUP_TONE.dot,
} as const;


// =============================================================================
// HELPERS
// =============================================================================


function getInitials(name: string): string {
  return name.split(' ').map(p => p[0]).join('').toUpperCase().slice(0, 2);
}

// =============================================================================
// useBidsCompliancePanel — custom hook wrapping DB-fetch compliance for bids
// =============================================================================

export function useBidsCompliancePanel(
  selectedBid: EmployeeBid | null,
  expandedShift: ReturnType<typeof useManagerBidShifts>['shifts'][number] | null,
  toastFn: ReturnType<typeof useToast>['toast'],
): UseCompliancePanelReturn {
  const [status, setStatus]   = useState<PanelStatus>('idle');
  const [result, setResult]   = useState<PanelResult | null>(null);
  const [error,  setError]    = useState<string | null>(null);
  const [warningsAcknowledged, setWarningsAcknowledged] = useState(false);
  const [ruleSet, setRuleSet] = useState<ComplianceRuleSet | null>(null);
  const runningRef = useRef(false);
  // Bumped on every selection change and every run: a check whose id is no
  // longer current belongs to a previous bidder and must not write state.
  const requestIdRef = useRef(0);

  // Resolve the governing rule set so idle & passed lists include enabled opt-in rules.
  useEffect(() => {
    if (!expandedShift?.organizationId) {
      setRuleSet(null);
      return;
    }
    let cancelled = false;
    fetchComplianceRuleSet(expandedShift.organizationId, expandedShift.date)
      .then((rs) => { if (!cancelled) setRuleSet(rs); })
      .catch(() => { /* fall back to default non-opt-in list */ });
    return () => { cancelled = true; };
  }, [expandedShift?.organizationId, expandedShift?.date]);

  // Reset when selection changes
  useEffect(() => {
    requestIdRef.current += 1;
    runningRef.current = false;
    setStatus('idle');
    setResult(null);
    setError(null);
    setWarningsAcknowledged(false);
  }, [selectedBid?.id, expandedShift?.id]);

  const run = useCallback(async () => {
    if (!selectedBid || !expandedShift || runningRef.current) return;
    const requestId = ++requestIdRef.current;
    const isStale = () => requestId !== requestIdRef.current;
    runningRef.current = true;
    setStatus('running');
    setError(null);
    setWarningsAcknowledged(false);

    try {
      const resolvedRuleSet = ruleSet
        ?? (expandedShift.organizationId
          ? await fetchComplianceRuleSet(expandedShift.organizationId, expandedShift.date).catch(() => null)
          : null);
      if (resolvedRuleSet && !ruleSet && !isStale()) setRuleSet(resolvedRuleSet);

      const { startDate, endDate } = computeComplianceHistoryRange(expandedShift.date, 30, resolvedRuleSet, 14);

      // Fetch existing shifts
      const { data: existingRaw } = await supabase
        .from('shifts')
        .select('id, start_time, end_time, shift_date, unpaid_break_minutes')
        .eq('assigned_employee_id', selectedBid.employeeId)
        .gte('shift_date', startDate)
        .lte('shift_date', endDate)
        .eq('is_cancelled', false);

      const existingShifts = (existingRaw || [])
        .filter((s: any) => s.id !== expandedShift.id)
        .map((s: any, idx: number) => ({
          id:                     s.id || `s-${idx}`,
          shiftDate:              s.shift_date,
          startTime:              (s.start_time || '').replace(/:\d{2}$/, ''),
          endTime:                (s.end_time   || '').replace(/:\d{2}$/, ''),
          roleId:                 '',
          requiredQualifications: [] as string[],
          unpaidBreakMinutes:     s.unpaid_break_minutes || 0,
        }));

      const v8Verdict = await checkCompliance({
        stage: 'bid_preview',
        changes: [{
          employeeId: selectedBid.employeeId,
          gains: [{
            id:                     expandedShift.id,
            shiftDate:              expandedShift.date,
            startTime:              expandedShift.startTime,
            endTime:                expandedShift.endTime,
            roleId:                 expandedShift.roleId || '',
            organizationId:         expandedShift.organizationId,
            departmentId:           expandedShift.departmentId,
            subDepartmentId:        expandedShift.subDepartmentId,
            requiredQualifications: [],
            unpaidBreakMinutes:     expandedShift.unpaidBreak || 0,
          }],
          loses: [],
          prefetched: { existingShifts },
        }],
      });

      const v2Result = v8Verdict.raw?.v8?.[selectedBid.employeeId];
      const allHits: V8Hit[] = [...(v2Result?.hits || [])];

      // Server-side qual/eligibility check → convert to V8Hit
      try {
        const _toMin = (t: string) => { const [h, m] = t.split(':').map(Number); return h * 60 + (m || 0); };
        const _sMin = _toMin(expandedShift.startTime);
        const _eMin = _toMin(expandedShift.endTime);
        const _dur  = _eMin > _sMin ? _eMin - _sMin : _eMin + 1440 - _sMin;
        const _net  = Math.max(1, _dur - (expandedShift.unpaidBreak || 0));

        const serverVerdict = await checkCompliance({
          stage: 'bid_preview',
          engineOverride: 'server',
          excludeShiftId: expandedShift.id,
          changes: [{
            employeeId: selectedBid.employeeId,
            gains: [{
              id:                 expandedShift.id,
              shiftDate:          expandedShift.date,
              startTime:          expandedShift.startTime + ':00',
              endTime:            expandedShift.endTime   + ':00',
              netLengthMinutes:   _net,
              unpaidBreakMinutes: expandedShift.unpaidBreak || 0,
            }],
            loses: [],
          }],
        });
        const bucketAResult = serverVerdict.raw?.server;

        if (serverVerdict.status === 'UNCHECKED' || !bucketAResult) {
          allHits.push({
            rule_id:         'SERVER_UNCHECKED',
            rule_name:       'Server Eligibility Check',
            status:          'WARNING',
            summary:         'Not checked — compliance engine unreachable.',
            details:         'Server role and qualification eligibility could not be checked. The database still enforces compliance on award.',
            affected_shifts: [expandedShift.id],
            blocking:        false,
          } as V8Hit);
        } else {
          (bucketAResult.qualificationViolations ?? []).forEach((v: any) => {
            allHits.push({
              rule_id:         'V8_QUALIFICATIONS',
              rule_name:       'Qualifications',
              status:          'BLOCKING',
              summary:         v.message || 'Missing required qualification.',
              details:         'Employee must hold all required qualifications.',
              affected_shifts: [expandedShift.id],
              blocking:        true,
            });
          });

          (bucketAResult.violations || []).filter((v: string) =>
            v.toLowerCase().includes('contract') || v.toLowerCase().includes('role')
          ).forEach((v: string) => {
            allHits.push({
              rule_id:         'V8_QUALIFICATIONS',
              rule_name:       'Qualifications',
              status:          'BLOCKING',
              summary:         v,
              details:         'Ensure employee is contracted for the required role.',
              affected_shifts: [expandedShift.id],
              blocking:        true,
            } as V8Hit);
          });

          (bucketAResult.warnings || []).filter((w: string) =>
            w.toLowerCase().includes('availability') || w.toLowerCase().includes('locked')
          ).forEach((w: string) => {
            allHits.push({
              rule_id:         'V8_AVAILABILITY_CONFLICT',
              rule_name:       'Availability Conflict',
              status:          'WARNING',
              summary:         w,
              details:         '',
              affected_shifts: [expandedShift.id],
              blocking:        false,
            } as V8Hit);
          });
        }
      } catch {
        allHits.push({
          rule_id:         'SERVER_UNCHECKED',
          rule_name:       'Server Eligibility Check',
          status:          'WARNING',
          summary:         'Not checked — compliance engine unreachable.',
          details:         'Server role and qualification eligibility could not be checked. The database still enforces compliance on award.',
          affected_shifts: [expandedShift.id],
          blocking:        false,
        } as V8Hit);
      }

      // Availability check: lightweight inline overlap test against the
      // employee's declared slots for the shift date. The deeper, V8-engine
      // version of this check has been removed; the server-side compliance
      // pass below covers the authoritative case.
      if (!allHits.some(h => h.rule_id === 'V8_AVAILABILITY_CONFLICT')) {
        try {
          const slots = await getAvailabilitySlots(selectedBid.employeeId, expandedShift.date, expandedShift.date);
          const toMins = (t: string) => {
            const [h, m] = t.split(':').map(Number);
            return (h || 0) * 60 + (m || 0);
          };
          const sStart = toMins(expandedShift.startTime);
          const sEnd = toMins(expandedShift.endTime);
          const adjustedEnd = sEnd <= sStart ? sEnd + 1440 : sEnd;
          const covered = (slots ?? []).some((slot: any) => {
            if (!slot?.start_time || !slot?.end_time) return false;
            const aStart = toMins(slot.start_time);
            const aEnd = toMins(slot.end_time);
            const adjustedSlotEnd = aEnd <= aStart ? aEnd + 1440 : aEnd;
            return aStart <= sStart && adjustedSlotEnd >= adjustedEnd;
          });
          if (!covered) {
            allHits.push({
              rule_id:         'V8_AVAILABILITY_CONFLICT',
              rule_name:       'Availability Conflict',
              status:          'WARNING',
              summary:         'Shift falls outside declared availability.',
              details:         '',
              affected_shifts: [expandedShift.id],
              blocking:        false,
            } as V8Hit);
          }
        } catch { /* availability check optional */ }
      }

      const buckets = classifyBuckets(allHits, resolvedRuleSet);
      const summary  = getBucketSummary(buckets);

      if (isStale()) return;

      setResult({
        buckets,
        summary,
        evaluatedAt: new Date(),
        rawResult:   v2Result!,
      });
      setStatus('results');
    } catch (e: unknown) {
      if (isStale()) return;
      console.error('[useBidsCompliancePanel] Error during compliance check:', e);
      setError(e instanceof Error ? e.message : 'Compliance check failed');
      setStatus('error');
    } finally {
      if (!isStale()) runningRef.current = false;
    }
  }, [selectedBid, expandedShift, toastFn]);

  const canProceed =
    status === 'results' &&
    result !== null &&
    result.buckets.A.length   === 0 &&
    result.summary.systemFails === 0 &&
    (result.buckets.B.length  === 0 || warningsAcknowledged);

  return {
    status,
    result,
    error,
    warningsAcknowledged,
    canProceed,
    ruleSet,
    run,
    acknowledgeWarnings: setWarningsAcknowledged,
    markStale: () => setStatus(prev => prev === 'results' ? 'stale' : prev),
    reset: () => { setStatus('idle'); setResult(null); setError(null); setWarningsAcknowledged(false); },
  };
}

// =============================================================================
// BIDDER ROW — selection dot drives Compliance Engine
// =============================================================================

interface BidderRowProps {
  bid: EmployeeBid;
  index: number;
  isSelected: boolean;
  isWinner: boolean;
  /** The shift's group: id, name or legacy key. */
  groupRef?: unknown;
  onSelect: () => void;
}

const BidderRow: React.FC<BidderRowProps> = ({ bid, index, isSelected, isWinner, groupRef, onSelect }) => {
  const theme = TONE_THEME;
  const toneStyle = groupToneStyle(useShiftGroupOf(groupRef)?.color);

  const formattedTime = useMemo(() => formatClockTime(bid.submittedAt, 'HH:mm', '') ?? '', [bid.submittedAt]);

  const sssColorCls = bid.sss >= 85
    ? 'bg-emerald-500/10 text-emerald-400 border-emerald-500/20'
    : bid.sss >= 70
    ? 'bg-amber-500/10 text-amber-400 border-amber-500/20'
    : 'bg-slate-500/10 text-slate-400 border-slate-500/20';

  return (
    <motion.button
      initial={{ opacity: 0, x: -8 }}
      animate={{ opacity: 1, x: 0 }}
      transition={{ duration: 0.2, delay: index * 0.04, ease: [0.23, 1, 0.32, 1] }}
      onClick={onSelect}
      style={toneStyle}
      className={cn(
        'w-full flex items-center gap-2.5 px-3 py-2.5 rounded-2xl transition-colors text-left group/bid relative overflow-hidden',
        isSelected
          ? `bg-white/[0.06] ring-1 ${theme.ring}`
          : 'hover:bg-white/[0.03]',
        isWinner && 'opacity-50 pointer-events-none',
      )}
    >
      {/* Selected left bar */}
      {isSelected && (
        <motion.div
          layoutId="bidder-bar"
          className={cn('absolute left-0 top-2 bottom-2 w-[3px] rounded-full', theme.bar)}
          transition={{ type: 'spring', stiffness: 500, damping: 40 }}
        />
      )}

      {/* Avatar */}
      <Avatar className="h-7 w-7 shrink-0 border border-white/[0.08]">
        <AvatarFallback className={cn(
          'text-[11px] font-black tracking-tight',
          isWinner
            ? 'bg-emerald-500/20 text-emerald-400'
            : isSelected
            ? 'bg-primary/20 text-primary'
            : 'bg-white/[0.04] text-white/30',
        )}>
          {getInitials(bid.employeeName)}
        </AvatarFallback>
      </Avatar>

      {/* Name + meta */}
      <div className="flex-1 min-w-0">
        <span className={cn(
          'text-[11px] font-semibold leading-tight block truncate transition-colors',
          isSelected ? 'text-white' : 'text-white/70'
        )}>
          {bid.employeeName}
        </span>
        <div className="flex items-center gap-1.5 mt-0.5">
          <span className="text-[11px] font-mono text-white/30 uppercase tracking-wider">{bid.employmentType}</span>
          {formattedTime && (
            <>
              <span className="text-white/10 text-[11px]">•</span>
              <span className="text-[11px] font-mono text-white/30">{formattedTime}</span>
            </>
          )}
          {bid.fatigueRisk === 'high' && (
            <span className="text-[11px] font-black text-rose-500/70 bg-rose-500/10 px-1 rounded leading-none py-0.5">FATIGUE</span>
          )}
        </div>
      </div>

      {/* SSS Score Badge with breakdown Tooltip */}
      <Tooltip>
        <TooltipTrigger asChild>
          <div className={cn(
            'px-1.5 py-0.5 rounded-md border text-[11px] font-mono font-bold shrink-0 flex items-center gap-1 transition-all hover:scale-105',
            sssColorCls
          )}>
            <span className="opacity-70 text-[11px]">SSS</span>
            <span className="font-extrabold">{bid.sss}</span>
          </div>
        </TooltipTrigger>
        <TooltipContent side="right" className="bg-slate-900 border-slate-700 p-2.5 max-w-[200px] text-[11px] text-slate-200 shadow-xl">
          <div className="font-semibold border-b border-slate-700/60 pb-1 mb-1.5 flex justify-between items-center text-[11px] text-slate-300 uppercase tracking-wider">
            <span>Shift Suitability</span>
            <span className="font-mono text-cyan-400 font-bold">{bid.sss}/100</span>
          </div>
          {bid.sssBreakdown ? (
            <div className="space-y-1 text-[11px]">
              <div className="flex justify-between text-slate-300">
                <span>Reliability:</span>
                <span className="font-mono font-bold">{bid.sssBreakdown.reliability}%</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Attendance:</span>
                <span className="font-mono font-bold">{bid.sssBreakdown.attendance}%</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Acceptance:</span>
                <span className="font-mono font-bold">{bid.sssBreakdown.acceptance}%</span>
              </div>
              <div className="flex justify-between text-slate-300">
                <span>Skill Match:</span>
                <span className="font-mono font-bold">{bid.sssBreakdown.skillMatch}%</span>
              </div>
              {bid.sssBreakdown.penalty < 100 && (
                <div className="flex justify-between text-rose-400">
                  <span>No-show / cancel:</span>
                  <span className="font-mono font-bold">-{100 - bid.sssBreakdown.penalty}%</span>
                </div>
              )}
              {bid.sssFlag === 'INSUFFICIENT_DATA' && (
                <div className="pt-1 mt-1 border-t border-slate-700/60 text-amber-400/90 text-[11px]">New bidder — ranked on skill match only.</div>
              )}
              {bid.sssFlag === 'LIMITED' && (
                <div className="pt-1 mt-1 border-t border-slate-700/60 text-amber-400/80 text-[11px]">Limited history — score may be provisional.</div>
              )}
            </div>
          ) : (
            <div className="text-[11px] text-slate-400">Suitability score derived from performance metrics & skill match.</div>
          )}
        </TooltipContent>
      </Tooltip>

      {/* Right badge */}
      {isWinner ? (
        <CheckCircle className="h-3.5 w-3.5 text-emerald-500/60 shrink-0" />
      ) : isSelected ? (
        <motion.div
          animate={{ scale: [1, 1.4, 1] }}
          transition={{ repeat: Infinity, duration: 2, ease: 'easeInOut' }}
          className={cn('h-1.5 w-1.5 rounded-full shrink-0', theme.dot)}
        />
      ) : null}
    </motion.button>
  );
};

// =============================================================================
// ROLE CARD — debit card design with venue-inherited theming
// =============================================================================

interface RoleCardProps {
  shift: ManagerBidShift;
  isSelected: boolean;
  onSelect: () => void;

}



const RoleCard: React.FC<RoleCardProps> = ({
  shift, isSelected, onSelect,
}) => {
  const theme = TONE_THEME;
  const toneStyle = groupToneStyle(useShiftGroupOf(shift.groupId || shift.groupType || shift.group)?.color);
  const isResolved = shift.toggle === 'resolved';
  const isExpired = shift.toggle === 'expired';

  useTimeTicker(1000);



  const netLength = (() => {
    const toMin = (t: string) => { const [h, m] = (t || '00:00').split(':').map(Number); return h * 60 + (m || 0); };
    let gross = toMin(shift.endTime) - toMin(shift.startTime);
    if (gross < 0) gross += 1440;
    return Math.max(1, gross - shift.unpaidBreak);
  })();

  const h = Math.floor(netLength / 60);
  const m = Math.round(netLength % 60);
  const netStr = h > 0 ? `${h}h${m > 0 ? ` ${m}m` : ''}` : `${m}m`;

  return (
    <motion.button
      onClick={onSelect}
      style={toneStyle}
      className={cn(
        "w-full flex items-center justify-between gap-3 px-4 py-1.5 rounded-full border transition-all text-left group relative overflow-hidden",
        isSelected
          ? "bg-primary/10 border-primary/40 ring-1 ring-primary/20 shadow-md"
          : "bg-white dark:bg-slate-900 border-border/50 hover:bg-slate-50 dark:hover:bg-slate-800/50 hover:border-border",
        (isResolved || isExpired) && "opacity-60"
      )}
      whileHover={{ y: -1 }}
      whileTap={{ scale: 0.98 }}
    >
      {/* Selected highlight bar (pill style) */}
      {isSelected && (
        <motion.div
          layoutId="role-pill-bar"
          className={cn('absolute left-0 top-0 bottom-0 w-1', theme.bar)}
          transition={{ type: 'spring', stiffness: 500, damping: 40 }}
        />
      )}

      <div className="flex items-center gap-3 min-w-0">
        {/* Date */}
        <div className="flex flex-col shrink-0 min-w-[32px]">
          <span className="text-[11px] font-black uppercase tracking-wider text-muted-foreground/60 leading-none">
            {shift.dayLabel.slice(0, 3)}
          </span>
          <span className="text-[11px] font-mono font-bold text-foreground leading-none mt-1">
            {formatCalendarDate(shift.date, 'dd')}
          </span>
        </div>

        <div className="w-px h-4 bg-border/40 shrink-0" />

        {/* Time & Net */}
        <div className="flex flex-col shrink-0">
          <span className="text-[11px] font-mono font-bold text-foreground leading-none">
            {shift.startTime}–{formatWindowEnd(shift.endTime)}
          </span>
          <span className="text-[11px] font-medium text-muted-foreground/50 mt-1 leading-none">
            Net: {netStr}
          </span>
        </div>

        <div className="w-px h-4 bg-border/40 shrink-0" />

        {/* Role & Dept */}
        <div className="flex flex-col min-w-0">
          <span className="text-[12px] font-bold text-primary truncate leading-none">
            {shift.role}
          </span>
          <span className="text-[11px] text-muted-foreground/60 truncate leading-none mt-1">
            {shift.department}
          </span>
        </div>
      </div>

      {/* Right side: Bids & Status */}
      <div className="flex items-center gap-2 shrink-0">
        <div className={cn(
          "flex items-center gap-1.5 px-2 py-0.5 rounded-full border text-[11px] font-black tabular-nums transition-all",
          isSelected
            ? "bg-primary text-primary-foreground border-primary"
            : "bg-muted/50 text-muted-foreground/60 border-transparent group-hover:border-border/50"
        )}>
          <Users className="h-2.5 w-2.5" />
          <span>{shift.bidCount}</span>
        </div>

        {isResolved && (
          <CheckCircle className="h-3.5 w-3.5 text-emerald-500" />
        )}

        {isExpired && (
          <CircleSlash className="h-3.5 w-3.5 text-slate-400" />
        )}
      </div>
    </motion.button>
  );
};

// ===================================
// PANE HELPERS
// ===================================

const PaneHeader: React.FC<{ title: string; subtitle?: string; icon?: React.ReactNode; count?: number; accentClass?: string }> = ({ title, subtitle, icon, count, accentClass }) => (
  <div className="shrink-0 px-5 pt-5 pb-4 border-b border-white/[0.05] flex items-center justify-between">
    <div className="flex items-center gap-2.5">
      {icon && (
        <div className={cn('shrink-0', accentClass ?? 'text-white/20')}>
          {icon}
        </div>
      )}
      <div>
        <span className="text-[11px] font-bold uppercase tracking-[0.18em] text-white/40 block leading-none">{title}</span>
        {subtitle && <span className="text-[11px] text-white/20 mt-1.5 block leading-none font-mono truncate max-w-[160px]">{subtitle}</span>}
      </div>
    </div>
    {count !== undefined && (
      <span className="text-[11px] font-bold tabular-nums text-white/25">
        {count}
      </span>
    )}
  </div>
);

const BiddersSortBar: React.FC<{
  sortField: 'timestamp' | 'sss';
  sortDirection: 'asc' | 'desc';
  onSortChange: (field: 'timestamp' | 'sss') => void;
}> = ({ sortField, sortDirection, onSortChange }) => (
  <div className="px-3 py-2 bg-muted/15 border-b border-border/40 flex items-center justify-between text-[11px] shrink-0 backdrop-blur-sm">
    <span className="text-muted-foreground/50 font-bold uppercase tracking-wider text-[11px]">Sort Bidders:</span>
    <div className="flex items-center gap-1">
      <button
        onClick={() => onSortChange('sss')}
        className={cn(
          'px-2 py-1 rounded-md font-bold text-[11px] flex items-center gap-1 transition-all',
          sortField === 'sss'
            ? 'bg-primary/20 text-primary border border-primary/30 shadow-sm'
            : 'text-muted-foreground/60 hover:text-muted-foreground hover:bg-muted/30 border border-transparent'
        )}
      >
        <span>SSS Score</span>
        {sortField === 'sss' && (
          sortDirection === 'desc' ? <ArrowDown className="h-2.5 w-2.5" /> : <ArrowUp className="h-2.5 w-2.5" />
        )}
      </button>
      <button
        onClick={() => onSortChange('timestamp')}
        className={cn(
          'px-2 py-1 rounded-md font-bold text-[11px] flex items-center gap-1 transition-all',
          sortField === 'timestamp'
            ? 'bg-primary/20 text-primary border border-primary/30 shadow-sm'
            : 'text-muted-foreground/60 hover:text-muted-foreground hover:bg-muted/30 border border-transparent'
        )}
      >
        <span>Timestamp</span>
        {sortField === 'timestamp' && (
          sortDirection === 'desc' ? <ArrowDown className="h-2.5 w-2.5" /> : <ArrowUp className="h-2.5 w-2.5" />
        )}
      </button>
    </div>
  </div>
);


// Toggle Chip Helper

interface ToggleChipProps {
  active: boolean;
  onClick: () => void;
  icon: React.ReactNode;
  label: string;
  count: number;
  activeClass: string;
}

const ToggleChip: React.FC<ToggleChipProps> = ({ active, onClick, icon, label, count, activeClass }) => (
  <button
    onClick={onClick}
    className={cn(
      'relative px-3.5 py-1.5 rounded-xl text-[11px] font-semibold uppercase tracking-wider transition-colors duration-150 flex items-center gap-2 border',
      active
        ? activeClass
        : 'text-white/25 border-transparent hover:text-white/50 hover:bg-white/[0.03]',
    )}
  >
    {icon}
    {label}
    <span className={cn(
      'text-[11px] font-bold tabular-nums min-w-[18px] text-center',
      active ? 'opacity-80' : 'text-white/20',
    )}>
      {count}
    </span>
  </button>
);

// =============================================================================
// MAIN VIEW
// =============================================================================

interface OpenBidsViewProps {
  organizationId?: string | null;
  departmentId?: string | null;
  subDepartmentId?: string | null;
  externalSearchQuery?: string;
  viewMode?: 'card' | 'table';
  groupBy?: RowGroupBy;
  /**
   * Controlled filter state. When provided, parent owns the toggle and the
   * view's internal toolbar is hidden — parent must render the filter UI
   * (e.g. inside GoldStandardHeader).
   */
  activeToggle?: BidToggle;
  onToggleChange?: (toggle: BidToggle) => void;
  /** Reports filtered counts up so parent can render badges. */
  onCountsChange?: (counts: ToggleCounts) => void;
  /** Reports loaded shifts up so parent can render the footer stats. */
  /** Hands a ready-to-call auto-assign function back to the parent. */
  onAutoAssignReady?: (fn: { run: () => void; isRunning: boolean }) => void;
  startDate?: Date;
  endDate?: Date;
  /** View-only manager (delta, epsilon): bids and compliance show, nothing is assigned. */
  readOnly?: boolean;
}

export const OpenBidsView: React.FC<OpenBidsViewProps> = ({
  organizationId,
  departmentId,
  subDepartmentId,
  externalSearchQuery,
  viewMode,
  groupBy = 'none',
  activeToggle: controlledToggle,
  onToggleChange,
  onCountsChange,
  onAutoAssignReady,
  startDate,
  endDate,
  readOnly = false,
}) => {
  const { toast } = useToast();
  const queryClient = useQueryClient();
  const isMobile = useIsMobile();

  // Updates countdown timers every 10 seconds
  useTimeTicker(10000);

  // Parent-controlled when `controlledToggle` is provided; otherwise local.
  const isControlled = controlledToggle !== undefined;
  const isToolbarHidden = isControlled || externalSearchQuery !== undefined;

  // ── State ──────────────────────────────────────────────────────────────────
  const [internalToggle, setInternalToggle] = useState<BidToggle>('open');
  const activeToggle = isControlled ? controlledToggle! : internalToggle;
  const setActiveToggle = (next: BidToggle) => {
    if (isControlled) onToggleChange?.(next);
    else setInternalToggle(next);
  };
  const [searchQuery, setSearchQuery] = useState('');
  const [expandedV8ShiftId, setExpandedV8ShiftId] = useState<string | null>(null);
  const [selectedBid, setSelectedBid] = useState<EmployeeBid | null>(null);
  const [isAssigning, setIsAssigning] = useState(false);
  const [isAutoAssigning, setIsAutoAssigning] = useState(false);
  const cancelAutoAssignRef = useRef<boolean>(false);
  const [autoAssignProgress, setAutoAssignProgress] = useState<{
    total: number;
    current: number;
    currentRoleName?: string;
    assigned: number;
    skipped: number;
    failed: number;
    isCancelling: boolean;
  } | null>(null);

  const handleCancelAutoAssign = useCallback(() => {
    cancelAutoAssignRef.current = true;
    setAutoAssignProgress(prev => prev ? { ...prev, isCancelling: true } : null);
  }, []);

  // ── Mobile State ───────────────────────────────────────────────────────────
  const [mobileStep, setMobileStep] = useState<'roles' | 'bidders'>('roles');
  const [drawerBidId, setDrawerBidId] = useState<string | null>(null);

  // ── Data ───────────────────────────────────────────────────────────────────
  const { shifts, isLoading } = useManagerBidShifts({
    organizationId: organizationId ?? undefined,
    departmentId: departmentId ?? undefined,
    subDepartmentId: subDepartmentId ?? undefined,
    startDate: startDate ? format(startDate, 'yyyy-MM-dd') : undefined,
    endDate: endDate ? format(endDate, 'yyyy-MM-dd') : undefined,
  });


  const { bids, isLoading: isLoadingBids } = useShiftBids(expandedV8ShiftId);

  // ── Bid Sorting State & Derived ───────────────────────────────────────────
  const [bidSortField, setBidSortField] = useState<'timestamp' | 'sss'>('sss');
  const [bidSortDirection, setBidSortDirection] = useState<'desc' | 'asc'>('desc');

  const handleBidSortChange = useCallback((field: 'timestamp' | 'sss') => {
    if (bidSortField === field) {
      setBidSortDirection(d => (d === 'desc' ? 'asc' : 'desc'));
    } else {
      setBidSortField(field);
      setBidSortDirection('desc');
    }
  }, [bidSortField]);

  const sortedBids = useMemo(() => {
    return [...bids].sort((a, b) => {
      if (bidSortField === 'sss') {
        const diff = (b.sss ?? 0) - (a.sss ?? 0);
        return bidSortDirection === 'desc' ? diff : -diff;
      } else {
        const timeA = new Date(a.submittedAt).getTime();
        const timeB = new Date(b.submittedAt).getTime();
        const diff = timeB - timeA;
        return bidSortDirection === 'desc' ? diff : -diff;
      }
    });
  }, [bids, bidSortField, bidSortDirection]);

  // ── Derived ────────────────────────────────────────────────────────────────
  const expandedShift = useMemo(
    () => shifts.find(s => s.id === expandedV8ShiftId) ?? null,
    [shifts, expandedV8ShiftId],
  );

  const counts: ToggleCounts = useMemo(() => ({
    open:     shifts.filter(s => s.toggle === 'open').length,
    resolved: shifts.filter(s => s.toggle === 'resolved').length,
    expired:  shifts.filter(s => s.toggle === 'expired').length,
  }), [shifts]);



  // Report counts up to controlling parent (GoldStandardHeader filter chips).
  const countsKey = `${counts.open}-${counts.resolved}-${counts.expired}`;
  useEffect(() => {
    onCountsChange?.(counts);
  }, [countsKey, onCountsChange]);

  const activeSearchQuery = externalSearchQuery !== undefined ? externalSearchQuery : searchQuery;

  const filteredShifts = useMemo(() => {
    let result = shifts.filter(s => s.toggle === activeToggle);
    if (activeSearchQuery) {
      const q = activeSearchQuery.toLowerCase();
      result = result.filter(s =>
        s.role.toLowerCase().includes(q) ||
        s.department.toLowerCase().includes(q) ||
        s.subDepartment.toLowerCase().includes(q),
      );
    }
    return result;
  }, [shifts, activeToggle, activeSearchQuery]);

  const groupedShifts = useMemo(
    () => groupOpenBids(filteredShifts, groupBy),
    [filteredShifts, groupBy],
  );

  // If the expanded shift is no longer visible under the active toggle/search
  // (toggle switched, search narrowed, or it moved to "Resolved" after being
  // assigned), clear the expansion + candidate selection so the Bidders /
  // Intelligence panes don't keep showing a stale shift's bidders.
  useEffect(() => {
    if (expandedV8ShiftId && !filteredShifts.some(s => s.id === expandedV8ShiftId)) {
      setExpandedV8ShiftId(null);
      setSelectedBid(null);
      setDrawerBidId(null);
    }
  }, [filteredShifts, expandedV8ShiftId]);



  // ── Compliance Panel ───────────────────────────────────────────────────────
  const bidsPanel = useBidsCompliancePanel(selectedBid, expandedShift, toast);

  // Derived from bidsPanel.result for Intelligence pane
  const blockingIssues = bidsPanel.result?.buckets.A ?? [];
  const warningIssues  = bidsPanel.result?.buckets.B ?? [];
  // Hard blocks = compliance blockers (bucket A) or failing system/qual checks
  // (bucket D). Warnings (bucket B) are NOT hard blocks — they are overridable
  // via the amber "Override & Assign" button (clicking it IS the acknowledgment).
  // Mirrors the canonical gate in CompliancePanel.tsx.
  const systemFails    = bidsPanel.result?.summary.systemFails ?? 0;
  const hardBlocked    = blockingIssues.length > 0 || systemFails > 0;

  // ── Handlers ───────────────────────────────────────────────────────────────

  const handleExpand = useCallback((shiftId: string) => {
    setExpandedV8ShiftId(prev => {
      const next = prev === shiftId ? null : shiftId;
      if (next !== prev) {
        setSelectedBid(null);
      }
      return next;
    });
    // On mobile, transition to the bidders step when a role is tapped
    setMobileStep('bidders');
  }, []);

  const handleSelectBid = useCallback((bid: EmployeeBid, openDrawer = false) => {
    setSelectedBid(prev => prev?.id === bid.id ? null : bid);
    if (openDrawer) {
      setDrawerBidId(bid.id);
    }
  }, []);

  const handleAssign = useCallback(async () => {
    if (!selectedBid || !expandedV8ShiftId || isAssigning) return;
    // Only hard blocks prevent assignment — compliance blockers (bucket A) or
    // failing system/qual checks (bucket D). Warnings are overridable, so the
    // amber "Override & Assign" button must proceed without a separate ack step.
    const result = bidsPanel.result;
    if (!result || result.buckets.A.length > 0 || (result.summary.systemFails ?? 0) > 0) return;

    setIsAssigning(true);
    try {
      await biddingApi.selectBidWinner(expandedV8ShiftId, selectedBid.employeeId);

      toast({ title: 'Shift Assigned', description: `Assigned to ${selectedBid.employeeName}.` });
      queryClient.invalidateQueries({ queryKey: shiftKeys.managerBidShiftsRoot });
      queryClient.invalidateQueries({ queryKey: shiftKeys.bids(expandedV8ShiftId) });
      setSelectedBid(null);
      bidsPanel.reset();
    } catch (err: any) {
      toast({ title: 'Assignment Failed', description: err.message || 'Failed to assign.', variant: 'destructive' });
    } finally {
      setIsAssigning(false);
    }
  }, [selectedBid, expandedV8ShiftId, bidsPanel, isAssigning, toast, queryClient, organizationId]);


  const handleAutoAssign = useCallback(async () => {
    // All unfilled open shifts with at least one bid, earliest first so each
    // award is in place before the next shift's compliance check sees it.
    const openShifts = shifts
      .filter(s => s.toggle === 'open' && s.bidCount > 0)
      .sort((a, b) => a.date.localeCompare(b.date));
    if (openShifts.length === 0) {
      toast({ title: 'No Eligible Shifts', description: 'No open shifts with active bids.' });
      return;
    }

    cancelAutoAssignRef.current = false;
    setIsAutoAssigning(true);
    setAutoAssignProgress({
      total: openShifts.length,
      current: 0,
      currentRoleName: openShifts[0]?.role || 'Open Shift',
      assigned: 0,
      skipped: 0,
      failed: 0,
      isCancelling: false,
    });

    let assigned = 0, skipped = 0, failed = 0;
    let wasCancelled = false;
    // Why the database left a shift unfilled (NO_COMPLIANT_BIDDER, BIDDING_CLOSED, …):
    // skipped-with-reason, not a failure.
    const rpcRejections = new Map<string, number>();

    for (let i = 0; i < openShifts.length; i++) {
      if (cancelAutoAssignRef.current) {
        wasCancelled = true;
        break;
      }
      const shift = openShifts[i];
      setAutoAssignProgress({
        total: openShifts.length,
        current: i + 1,
        currentRoleName: shift.role || 'Open Shift',
        assigned,
        skipped,
        failed,
        isCancelling: cancelAutoAssignRef.current,
      });

      try {
        // First come, first served, on the server: sm_auto_assign_shift tries the
        // pending bids oldest first and awards the first that passes compliance.
        const outcome = await biddingApi.autoAssignShift(shift.id);
        if (outcome.assigned) {
          assigned++;
        } else {
          rpcRejections.set(outcome.code, (rpcRejections.get(outcome.code) ?? 0) + 1);
          skipped++;
        }
      } catch {
        failed++;
      }
    }

    setIsAutoAssigning(false);
    setAutoAssignProgress(null);
    queryClient.invalidateQueries({ queryKey: shiftKeys.managerBidShiftsRoot });

    if (wasCancelled) {
      toast({
        title:       'Auto-Assign Cancelled Midway',
        description: `${assigned} assigned · ${skipped} skipped · ${failed} failed before cancellation.`,
      });
      return;
    }

    // Human-readable breakdown of why shifts were left unfilled, appended to the toast.
    const REJECTION_LABELS: Record<string, string> = {
      NO_COMPLIANT_BIDDER: 'no bidder passes compliance',
      BIDDING_CLOSED:      'shift already started',
      WINNER_NOT_PENDING:  'bid no longer pending',
      ILLEGAL_STATE:       'not open for selection',
      SHIFT_GONE:          'shift removed',
      FORBIDDEN:           'not yours to assign',
    };
    const rejectionBreakdown = [...rpcRejections.entries()]
      .map(([reason, n]) => `${n} ${REJECTION_LABELS[reason] ?? reason.toLowerCase()}`)
      .join(', ');
    toast({
      title:       'Auto-Assign Complete',
      description:
        `${assigned} assigned · ${skipped} skipped · ${failed} failed` +
        (rejectionBreakdown ? ` (${rejectionBreakdown})` : ''),
    });
  }, [shifts, toast, queryClient]);

  // Expose auto-assign to controlling parent (so the button lives in
  // GoldStandardHeader, not duplicated inside the view).
  // Ref-guard: only notify parent when the exposed values truly change — avoids
  // the parent doing setState with a new object on every child render.
  const lastAutoAssignRef = useRef<{ run: (() => void) | null; isRunning: boolean }>({ run: null, isRunning: false });
  useEffect(() => {
    if (
      lastAutoAssignRef.current.run === handleAutoAssign &&
      lastAutoAssignRef.current.isRunning === isAutoAssigning
    ) return;
    lastAutoAssignRef.current = { run: handleAutoAssign, isRunning: isAutoAssigning };
    onAutoAssignReady?.({ run: handleAutoAssign, isRunning: isAutoAssigning });
  }, [handleAutoAssign, isAutoAssigning, onAutoAssignReady]);

  // ── Render ─────────────────────────────────────────────────────────────────
  return (
    <TooltipProvider delayDuration={0}>
      <div className="flex flex-col h-full bg-transparent select-none text-foreground overflow-hidden">

      {/* Internal toolbar removed — parent (GoldStandardHeader) owns title,
          scope filter, search, view toggle, status chips, and auto-assign.
          See onCountsChange / onAutoAssignReady props. */}
      {!isToolbarHidden && (
        isMobile ? (
          <div className="shrink-0 border-b border-border/60 flex flex-col gap-2 px-4 py-3 bg-card/40 backdrop-blur-xl">
            <div className="relative group/search">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground/40 group-focus-within/search:text-primary transition-colors" />
              <Input
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search roles…"
                className="w-full h-10 bg-muted/30 border-border/50 pl-9 text-[13px] placeholder:text-muted-foreground/30 focus-visible:ring-1 focus-visible:ring-primary/30 rounded-xl"
              />
            </div>
            <div className="flex items-center gap-1 overflow-x-auto flex-nowrap pb-0.5 -mx-1 px-1">
              <ToggleChip active={activeToggle === 'open'} onClick={() => setActiveToggle('open')} icon={<Clock className="h-3 w-3" />} label="Open" count={counts.open} activeClass="bg-amber-500/10 text-amber-400 border-amber-500/20" />
              <ToggleChip active={activeToggle === 'resolved'} onClick={() => setActiveToggle('resolved')} icon={<CheckCircle className="h-3 w-3" />} label="Resolved" count={counts.resolved} activeClass="bg-emerald-500/10 text-emerald-400 border-emerald-500/20" />
              <ToggleChip active={activeToggle === 'expired'} onClick={() => setActiveToggle('expired')} icon={<CircleSlash className="h-3 w-3" />} label="Expired" count={counts.expired} activeClass="bg-slate-500/10 text-slate-400 border-slate-500/20" />
            </div>
          </div>
        ) : (
          <div className="shrink-0 h-14 border-b border-border/60 flex items-center px-6 gap-4 bg-card/40 backdrop-blur-xl">
            <div className="relative group/search">
              <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 h-3.5 w-3.5 text-muted-foreground/40 group-focus-within/search:text-primary transition-colors" />
              <Input
                value={searchQuery}
                onChange={e => setSearchQuery(e.target.value)}
                placeholder="Search roles…"
                className="w-60 h-9 bg-muted/30 border-border/50 pl-9 text-[13px] placeholder:text-muted-foreground/30 focus-visible:ring-1 focus-visible:ring-primary/30 rounded-xl"
              />
            </div>

            <Separator orientation="vertical" className="h-5 bg-border/40" />

            <div className="flex items-center gap-1 p-0.5 bg-muted/20 rounded-xl border border-border/40">
              <ToggleChip active={activeToggle === 'open'} onClick={() => setActiveToggle('open')} icon={<Clock className="h-3 w-3" />} label="Open" count={counts.open} activeClass="bg-amber-500/10 text-amber-400 border-amber-500/20" />
              <ToggleChip active={activeToggle === 'resolved'} onClick={() => setActiveToggle('resolved')} icon={<CheckCircle className="h-3 w-3" />} label="Resolved" count={counts.resolved} activeClass="bg-emerald-500/10 text-emerald-400 border-emerald-500/20" />
              <ToggleChip active={activeToggle === 'expired'} onClick={() => setActiveToggle('expired')} icon={<CircleSlash className="h-3 w-3" />} label="Expired" count={counts.expired} activeClass="bg-slate-500/10 text-slate-400 border-slate-500/20" />
            </div>

            <div className="flex-1" />

            <Button
              onClick={handleAutoAssign}
              disabled={readOnly || isAutoAssigning}
              size="sm"
              className="h-9 px-5 text-[11px] font-semibold uppercase tracking-wider rounded-xl shadow-lg shadow-primary/15"
            >
              <AnimatePresence mode="wait" initial={false}>
                {isAutoAssigning ? (
                  <motion.span key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-2">
                    <Loader2 className="h-3.5 w-3.5 animate-spin" /> Assigning…
                  </motion.span>
                ) : (
                  <motion.span key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="flex items-center gap-2">
                    <Zap className="h-3.5 w-3.5" /> Auto-Assign Safe Bids
                  </motion.span>
                )}
              </AnimatePresence>
            </Button>
          </div>
        )
      )}

      {/* ─── MOBILE LAYOUT ────────────────────────────────────────────── */}
      {isMobile ? (
        <div className="flex-1 flex flex-col overflow-hidden relative">

          <AnimatePresence mode="wait" initial={false}>

            {/* ── Mobile Step 1: Roles List ── */}
            {mobileStep === 'roles' && (
              <motion.div
                key="mobile-roles"
                initial={{ opacity: 0, x: -24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: -24 }}
                transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                className="flex-1 flex flex-col overflow-hidden"
              >
                <ScrollArea className="flex-1">
                  <div className="p-4 space-y-2">
                    <AnimatePresence mode="wait">
                      {isLoading ? (
                        <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex flex-col items-center gap-3">
                          <FacetedLoadingSpinner size="sm" label="Loading…" />
                        </motion.div>
                      ) : filteredShifts.length === 0 ? null : (
                        <motion.div key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-3">
                          {groupedShifts.map((group) => (
                            <div key={group.key} className="space-y-2">
                              {groupBy !== 'none' && group.label && (
                                <div className="sticky top-0 z-10 px-2.5 py-1.5 bg-card/95 backdrop-blur-md border border-border/40 flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-muted-foreground/80 rounded-xl shadow-sm">
                                  <div className="flex items-center gap-1.5 truncate">
                                    <Layers className="h-3 w-3 text-primary/70 shrink-0" />
                                    <span className="truncate">{group.label}</span>
                                  </div>
                                  <span className="px-1.5 py-0.5 rounded-full bg-primary/10 text-primary font-mono text-[11px] font-extrabold">
                                    {group.items.length}
                                  </span>
                                </div>
                              )}
                              <div className="space-y-2">
                                {group.items.map((s) => (
                                  <RoleCard
                                    key={s.id}
                                    shift={s}
                                    isSelected={expandedV8ShiftId === s.id}
                                    onSelect={() => handleExpand(s.id)}
                                  />
                                ))}
                              </div>
                            </div>
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>
                  </div>
                </ScrollArea>
              </motion.div>
            )}

            {/* ── Mobile Step 2: Bidders List ── */}
            {mobileStep === 'bidders' && (
              <motion.div
                key="mobile-bidders"
                initial={{ opacity: 0, x: 24 }}
                animate={{ opacity: 1, x: 0 }}
                exit={{ opacity: 0, x: 24 }}
                transition={{ duration: 0.22, ease: [0.23, 1, 0.32, 1] }}
                className="flex-1 flex flex-col overflow-hidden"
              >
                {/* Back button */}
                <button
                  onClick={() => {
                    setMobileStep('roles');
                    setExpandedV8ShiftId(null);
                    setSelectedBid(null);
                  }}
                  className="shrink-0 flex items-center gap-2 px-4 py-3 text-[13px] font-black border-b border-border/40 bg-card/20 text-foreground/70 hover:text-foreground transition-colors min-h-[44px]"
                >
                  <ChevronLeft className="h-4 w-4" />
                  {expandedShift?.role ?? 'Roles'}
                </button>

                {bids.length > 0 && (
                  <BiddersSortBar
                    sortField={bidSortField}
                    sortDirection={bidSortDirection}
                    onSortChange={handleBidSortChange}
                  />
                )}

                <ScrollArea className="flex-1">
                  <div className="p-4 space-y-1">
                    <AnimatePresence mode="wait">
                      {isLoadingBids ? (
                        <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                          <PageState state="loading" scope="inline" title="Loading bids" />
                        </motion.div>
                      ) : sortedBids.length === 0 ? (
                        <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
                          <PageState state="empty" scope="inline" icon={Users} title="No bids yet" description="Bids appear here as employees place them." />
                        </motion.div>
                      ) : (
                        <motion.div key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-1">
                          {sortedBids.map((bid, i) => (
                            <BidderRow
                              key={bid.id}
                              bid={bid}
                              index={i}
                              isSelected={selectedBid?.id === bid.id}
                              isWinner={expandedShift ? (expandedShift.assignedEmployeeId === bid.employeeId || (!expandedShift.assignedEmployeeId && bid.isWinner)) : false}
                              groupRef={expandedShift?.groupId || expandedShift?.groupType || expandedShift?.group}
                              onSelect={() => {
                                handleSelectBid(bid, true);
                              }}
                            />
                          ))}
                        </motion.div>
                      )}
                    </AnimatePresence>


                  </div>
                </ScrollArea>
              </motion.div>
            )}

          </AnimatePresence>



          {/* ── Bid Detail Drawer ── */}
          <Drawer
            open={!!drawerBidId}
            onOpenChange={(open) => {
              if (!open) {
                setDrawerBidId(null);
              }
            }}
          >
            <DrawerContent className="h-[85dvh] flex flex-col" aria-describedby={undefined}>
              <DrawerTitle className="sr-only">Bid Review</DrawerTitle>
              <div className="flex-1 flex flex-col overflow-hidden">
                {/* Drawer header */}
                <div className="shrink-0 px-5 pt-2 pb-4 border-b border-border/40">
                  <div className="flex items-center justify-between">
                    <div>
                      <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-muted-foreground/50">Bid Review</p>
                      <p className="text-[13px] font-semibold text-foreground mt-0.5 truncate">
                        {selectedBid?.employeeName ?? '—'}
                      </p>
                    </div>
                    {selectedBid && (
                      <div className="text-right text-[11px] font-mono text-muted-foreground/40">
                        <div>{expandedShift?.role}</div>
                        <div>{expandedShift ? `${expandedShift.startTime} – ${formatWindowEnd(expandedShift.endTime)}` : ''}</div>
                      </div>
                    )}
                  </div>
                </div>

                {/* Compliance panel */}
                <ScrollArea className="flex-1">
                  <div className="p-4">
                    {selectedBid && (
                      <>
                        {/* Intelligence cards inline */}
                        {(bidsPanel.status === 'results' || bidsPanel.status === 'stale') && (
                          <div className="mb-4 space-y-2">
                            <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground/40">
                              {(blockingIssues.length + warningIssues.length) > 0
                                ? `${blockingIssues.length} blocker${blockingIssues.length !== 1 ? 's' : ''} · ${warningIssues.length} warning${warningIssues.length !== 1 ? 's' : ''}`
                                : 'All checks passed'}
                            </p>
                            {blockingIssues.map((hit, i) => (
                              <div key={`b-${i}`} className="rounded-2xl border overflow-hidden border-rose-500/20 bg-rose-500/[0.04]">
                                <div className="px-3.5 py-2 border-b border-white/[0.04] flex items-center gap-2">
                                  <CircleX className="h-3 w-3 text-rose-400 shrink-0" />
                                  <span className="text-[11px] font-semibold text-rose-400">{hit.rule_id.replace(/_/g, ' ')}</span>
                                </div>
                                <div className="px-3.5 py-2.5">
                                  <p className="text-[11px] text-muted-foreground/50 leading-relaxed">{hit.summary}</p>
                                  {hit.details && <p className="text-[11px] text-foreground/50 leading-relaxed mt-1.5 border-t border-white/[0.04] pt-1.5">{hit.details}</p>}
                                </div>
                              </div>
                            ))}
                            {warningIssues.map((hit, i) => (
                              <div key={`w-${i}`} className="rounded-2xl border overflow-hidden border-amber-500/20 bg-amber-500/[0.04]">
                                <div className="px-3.5 py-2 border-b border-white/[0.04] flex items-center gap-2">
                                  <TriangleAlert className="h-3 w-3 text-amber-400 shrink-0" />
                                  <span className="text-[11px] font-semibold text-amber-400">{hit.rule_id.replace(/_/g, ' ')}</span>
                                </div>
                                <div className="px-3.5 py-2.5">
                                  <p className="text-[11px] text-muted-foreground/50 leading-relaxed">{hit.summary}</p>
                                  {hit.details && <p className="text-[11px] text-foreground/50 leading-relaxed mt-1.5 border-t border-white/[0.04] pt-1.5">{hit.details}</p>}
                                </div>
                              </div>
                            ))}
                            {blockingIssues.length === 0 && warningIssues.length === 0 && (
                              <div className="py-8 flex flex-col items-center gap-3 rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04]">
                                <ShieldCheck className="h-6 w-6 text-emerald-400/50" />
                                <div className="text-center">
                                  <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400/70">All Clear</p>
                                  <p className="text-[11px] text-muted-foreground/30 mt-1 font-mono">{bidsPanel.result?.summary.passed ?? 0} checks passed</p>
                                </div>
                              </div>
                            )}
                          </div>
                        )}

                      </>
                    )}
                  </div>
                </ScrollArea>

                {/* Action footer */}
                <div className="shrink-0 p-4 border-t border-border/40 space-y-2 bg-card/30 backdrop-blur-sm">
                  {bidsPanel.status === 'idle' || bidsPanel.status === 'error' ? (
                    <Button
                      onClick={bidsPanel.run}
                      disabled={!selectedBid}
                      className="w-full min-h-[44px] text-[11px] font-semibold uppercase tracking-wider rounded-xl shadow-md shadow-primary/10"
                    >
                      <ShieldCheck className="h-4 w-4 mr-2" />
                      Run Compliance
                    </Button>
                  ) : bidsPanel.status === 'running' ? (
                    <Button disabled className="w-full min-h-[44px] rounded-xl text-[11px] font-semibold uppercase tracking-wider">
                      <Loader2 className="h-4 w-4 animate-spin mr-2" /> Analyzing…
                    </Button>
                  ) : (
                    <motion.div whileTap={{ scale: hardBlocked ? 1 : 0.98 }}>
                      <Button
                        onClick={handleAssign}
                        disabled={readOnly || isAssigning || hardBlocked}
                        title={readOnly ? 'View-only access — you cannot assign this shift' : undefined}
                        className={cn(
                          'w-full min-h-[44px] rounded-xl text-[11px] font-semibold uppercase tracking-wider shadow-lg',
                          hardBlocked
                            ? 'bg-muted/50 text-muted-foreground/40 cursor-not-allowed shadow-none border border-border/40'
                            : warningIssues.length > 0
                            ? 'bg-amber-500 text-amber-950 hover:bg-amber-400 shadow-amber-500/20'
                            : 'bg-emerald-500 text-white hover:bg-emerald-400 shadow-emerald-500/20',
                        )}
                      >
                        {isAssigning
                          ? <Loader2 className="h-4 w-4 animate-spin mr-2" />
                          : <LucideUserCheck className="h-4 w-4 mr-2" />}
                        {hardBlocked
                          ? 'Blocked by Compliance'
                          : warningIssues.length > 0
                          ? 'Override & Assign'
                          : 'Assign Role'}
                      </Button>
                    </motion.div>
                  )}
                </div>
              </div>
            </DrawerContent>
          </Drawer>

        </div>
      ) : (isLoading || filteredShifts.length === 0) ? (
        <div className={cn(
          "flex-1 overflow-y-auto custom-scrollbar bg-transparent px-4 lg:px-6 py-6 flex flex-col items-center justify-center"
        )}>
          {isLoading ? (
            <FacetedLoadingSpinner size="md" label="Loading shifts" />
          ) : null}
        </div>
      ) : viewMode === 'card' ? (

      /* ─── MY BIDS CARD-BASED STRATEGY GRID (desktop default) ──────────── */
      <div className="flex-1 flex flex-col overflow-hidden bg-transparent">
        <ScrollArea className="flex-1">
          <div className="p-4 lg:p-6 space-y-6">
            <AnimatePresence mode="wait">
              <motion.div
                key={`card-grid-${groupBy}-${activeToggle}`}
                className="space-y-6"
                initial={{ opacity: 0 }}
                animate={{ opacity: 1 }}
                exit={{ opacity: 0 }}
              >
                {groupedShifts.map((group) => (
                  <div key={group.key} className="space-y-3">
                    {groupBy !== 'none' && group.label && (
                      <div className="sticky top-0 z-10 px-3 py-2 bg-card/95 backdrop-blur-md border border-border/40 flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-muted-foreground/80 rounded-2xl shadow-sm">
                        <div className="flex items-center gap-2">
                          <Layers className="h-4 w-4 text-primary/70 shrink-0" />
                          <span>{group.label}</span>
                        </div>
                        <span className="px-2 py-0.5 rounded-full bg-primary/10 text-primary font-mono text-[11px] font-extrabold">
                          {group.items.length} {group.items.length === 1 ? 'shift' : 'shifts'}
                        </span>
                      </div>
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
                      {group.items.map((s) => (
                        <ManagerBidShiftDetail
                          key={s.id}
                          shift={s}
                          isSelected={expandedV8ShiftId === s.id}
                          onClick={() => handleExpand(s.id)}
                          timeRemaining={calculateTimeRemaining(s.biddingDeadline)}
                        />
                      ))}
                    </div>
                  </div>
                ))}
              </motion.div>
            </AnimatePresence>
          </div>
        </ScrollArea>

        {/* ── Desktop Bid Review Central Modal (Card Mode) ── */}
        <Dialog
          open={!!expandedV8ShiftId && viewMode === 'card'}
          onOpenChange={(open) => {
            if (!open) {
              setExpandedV8ShiftId(null);
              setSelectedBid(null);
            }
          }}
        >
          <DialogContent aria-describedby={undefined} className="w-[92vw] h-[85vh] max-h-[800px] p-0 gap-0 bg-card/95 overflow-hidden flex flex-col" size="2xl">
            <DialogHeader className="sr-only">
              <DialogTitle>Shift Bid Review</DialogTitle>
              <DialogDescription>Review candidate bidders and compliance intelligence for this open shift.</DialogDescription>
            </DialogHeader>

            <div className="flex-1 flex flex-col overflow-hidden">
              {/* Header */}
              <div className="shrink-0 px-6 py-4 border-b border-border/40 bg-card/40 backdrop-blur-md flex items-center justify-between">
                <div>
                  <p className="text-[11px] font-black uppercase tracking-[0.2em] text-muted-foreground/50">Shift Bid Review</p>
                  <p className="text-[14px] font-black text-foreground mt-0.5">
                    {expandedShift?.role ?? 'Role Bid Review'}
                  </p>
                  <p className="text-[11px] text-muted-foreground/60 font-mono mt-0.5">
                    {expandedShift ? `${expandedShift.department} · ${expandedShift.dayLabel} (${expandedShift.startTime}–${formatWindowEnd(expandedShift.endTime)})` : ''}
                  </p>
                </div>
                {expandedShift && (
                  <div className="flex items-center gap-3 mr-6">
                    <Badge variant="outline" className="font-mono text-[11px] font-bold px-3 py-1 bg-primary/10 text-primary border-primary/20">
                      {bids.length} {bids.length === 1 ? 'Bid' : 'Bids'}
                    </Badge>
                  </div>
                )}
              </div>

              {/* Body: Split View (Left: Bidders, Right: Intelligence & Actions) */}
              <div className="flex-1 flex overflow-hidden divide-x divide-border/40">
                {/* Left: Bidders Column */}
                <div className="w-[320px] shrink-0 flex flex-col bg-card/10">
                  <PaneHeader
                    title="Bidders"
                    subtitle={`${bids.length} candidates`}
                    icon={<Users className="h-3.5 w-3.5" />}
                    count={bids.length}
                  />
                  {bids.length > 0 && (
                    <BiddersSortBar
                      sortField={bidSortField}
                      sortDirection={bidSortDirection}
                      onSortChange={handleBidSortChange}
                    />
                  )}
                  <ScrollArea className="flex-1 p-3">
                    {isLoadingBids ? (
                      <div className="py-20 flex justify-center text-muted-foreground/20">
                        <Loader2 className="h-5 w-5 animate-spin" />
                      </div>
                    ) : sortedBids.length === 0 ? (
                      <div className="py-20 flex flex-col items-center gap-3 text-muted-foreground/20">
                        <Users className="h-5 w-5" />
                        <p className="text-[11px] uppercase tracking-widest font-semibold">No bids placed</p>
                      </div>
                    ) : (
                      <div className="space-y-1.5">
                        {sortedBids.map((bid, i) => (
                          <BidderRow
                            key={bid.id}
                            bid={bid}
                            index={i}
                            isSelected={selectedBid?.id === bid.id}
                            isWinner={expandedShift ? (expandedShift.assignedEmployeeId === bid.employeeId || (!expandedShift.assignedEmployeeId && bid.isWinner)) : false}
                            groupRef={expandedShift?.groupId || expandedShift?.groupType || expandedShift?.group}
                            onSelect={() => handleSelectBid(bid)}
                          />
                        ))}
                      </div>
                    )}
                  </ScrollArea>
                </div>

                {/* Right: Intelligence & Compliance */}
                <div className="flex-1 flex flex-col bg-card/20 min-w-0">
                  <PaneHeader
                    title="Intelligence"
                    subtitle="Compliance & assignment"
                    icon={<Sparkles className="h-3.5 w-3.5" />}
                    accentClass="text-violet-400/50"
                  />
                  <ScrollArea className="flex-1 p-5">
                    {!selectedBid ? (
                      <div className="py-20 flex flex-col items-center justify-center gap-3 text-muted-foreground/20">
                        <Zap className="h-6 w-6" />
                        <p className="text-[11px] uppercase tracking-widest font-bold text-center">Select a candidate bidder<br/>to run compliance analysis</p>
                      </div>
                    ) : bidsPanel.status === 'idle' || bidsPanel.status === 'running' ? (
                      <div className="space-y-4 pt-2">
                        <div className="rounded-2xl border border-border/50 bg-muted/10 overflow-hidden">
                          <div className="px-4 py-3 border-b border-border/40">
                            <p className="text-[11px] font-black uppercase tracking-widest text-muted-foreground/50">Selected Candidate</p>
                          </div>
                          <div className="p-4 space-y-3">
                            {[
                              ['Employee', selectedBid.employeeName],
                              ['Role', expandedShift?.role ?? '—'],
                              ['Shift Timings', expandedShift ? `${expandedShift.startTime} – ${formatWindowEnd(expandedShift.endTime)}` : '—'],
                              ['Date', expandedShift?.dayLabel ?? '—'],
                              ['Shift Suitability (SSS)', `${selectedBid.sss} pts`],
                            ].map(([k, v]) => (
                              <div key={k} className="flex justify-between items-baseline gap-2">
                                <span className="text-[11px] font-bold text-muted-foreground/50 uppercase tracking-wider shrink-0">{k}</span>
                                <span className="text-[11px] font-black text-foreground truncate text-right">{v}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      </div>
                    ) : bidsPanel.status === 'error' ? (
                      <div className="py-20 flex flex-col items-center gap-3 text-rose-500/50">
                        <CircleX className="h-6 w-6" />
                        <p className="text-[11px] uppercase tracking-widest font-bold text-center">Compliance Engine Error</p>
                        <p className="text-[11px] font-mono text-center max-w-[240px] break-words">{bidsPanel.error}</p>
                      </div>
                    ) : (
                      <div className="space-y-3">
                        <p className="text-[11px] font-black uppercase tracking-[0.18em] text-muted-foreground/50 px-0.5">
                          {(blockingIssues.length + warningIssues.length) > 0
                            ? `${blockingIssues.length} blocker${blockingIssues.length !== 1 ? 's' : ''} · ${warningIssues.length} warning${warningIssues.length !== 1 ? 's' : ''}`
                            : 'All compliance checks passed'}
                        </p>

                        {blockingIssues.map((hit, i) => (
                          <div key={`b-${i}`} className="rounded-2xl border overflow-hidden border-rose-500/20 bg-rose-500/[0.04]">
                            <div className="px-4 py-2.5 border-b border-white/[0.04] flex items-center gap-2">
                              <CircleX className="h-3.5 w-3.5 text-rose-400 shrink-0" />
                              <span className="text-[11px] font-bold text-rose-400">{hit.rule_name || hit.rule_id.replace(/_/g, ' ')}</span>
                            </div>
                            <div className="px-4 py-3">
                              <p className="text-[11px] text-muted-foreground/60 leading-relaxed">{hit.summary || (hit as any).message}</p>
                              {(hit.details || (hit as any).resolution_hint) && (
                                <p className="text-[11px] text-foreground/60 leading-relaxed mt-2 border-t border-white/[0.04] pt-2">
                                  {hit.details || (hit as any).resolution_hint}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}

                        {warningIssues.map((hit, i) => (
                          <div key={`w-${i}`} className="rounded-2xl border overflow-hidden border-amber-500/20 bg-amber-500/[0.04]">
                            <div className="px-4 py-2.5 border-b border-white/[0.04] flex items-center gap-2">
                              <TriangleAlert className="h-3.5 w-3.5 text-amber-400 shrink-0" />
                              <span className="text-[11px] font-bold text-amber-400">{hit.rule_name || hit.rule_id.replace(/_/g, ' ')}</span>
                            </div>
                            <div className="px-4 py-3">
                              <p className="text-[11px] text-muted-foreground/60 leading-relaxed">{hit.summary || (hit as any).message}</p>
                              {(hit.details || (hit as any).resolution_hint) && (
                                <p className="text-[11px] text-foreground/60 leading-relaxed mt-2 border-t border-white/[0.04] pt-2">
                                  {hit.details || (hit as any).resolution_hint}
                                </p>
                              )}
                            </div>
                          </div>
                        ))}

                        {blockingIssues.length === 0 && warningIssues.length === 0 && (
                          <div className="py-10 flex flex-col items-center gap-3 rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04]">
                            <ShieldCheck className="h-8 w-8 text-emerald-400/60" />
                            <div className="text-center">
                              <p className="text-[11px] font-black uppercase tracking-wider text-emerald-400/80">All Clear</p>
                              <p className="text-[11px] text-muted-foreground/40 mt-1 font-mono">
                                {bidsPanel.result?.summary.passed ?? 0} compliance checks passed
                              </p>
                            </div>
                          </div>
                        )}
                      </div>
                    )}
                  </ScrollArea>

                  {/* Action Footer */}
                  <div className="shrink-0 p-5 border-t border-border/40 bg-card/40 backdrop-blur-md">
                    {!selectedBid ? (
                      <div className="h-11 flex items-center justify-center rounded-xl border border-dashed border-border/40 bg-muted/10">
                        <span className="text-[11px] font-bold uppercase tracking-widest text-muted-foreground/30">Select a candidate bidder</span>
                      </div>
                    ) : bidsPanel.status === 'idle' || bidsPanel.status === 'error' ? (
                      <Button
                        onClick={bidsPanel.run}
                        className="w-full h-11 text-[11px] font-bold uppercase tracking-wider rounded-xl shadow-lg shadow-primary/10"
                      >
                        <ShieldCheck className="h-4 w-4 mr-2" />
                        Run Compliance Check
                      </Button>
                    ) : bidsPanel.status === 'running' ? (
                      <Button disabled className="w-full h-11 rounded-xl text-[11px] font-bold uppercase tracking-wider bg-muted/40">
                        <Loader2 className="h-4 w-4 animate-spin mr-2" /> Running compliance engine…
                      </Button>
                    ) : (
                      <Button
                        onClick={handleAssign}
                        disabled={readOnly || isAssigning || hardBlocked}
                        title={readOnly ? 'View-only access — you cannot assign this shift' : undefined}
                        className={cn(
                          'w-full h-11 rounded-xl text-[11px] font-bold uppercase tracking-wider shadow-lg transition-all duration-300',
                          hardBlocked
                            ? 'bg-muted/50 text-muted-foreground/40 cursor-not-allowed shadow-none border border-border/40'
                            : warningIssues.length > 0
                            ? 'bg-amber-500 text-amber-950 hover:bg-amber-400 shadow-amber-500/20'
                            : 'bg-emerald-500 text-white hover:bg-emerald-400 shadow-emerald-500/20',
                        )}
                      >
                        {isAssigning ? (
                          <><Loader2 className="h-4 w-4 animate-spin mr-2" /> Assigning…</>
                        ) : (
                          <><LucideUserCheck className="h-4 w-4 mr-2" /></>
                        )}
                        {hardBlocked
                          ? 'Blocked by Compliance'
                          : warningIssues.length > 0
                          ? 'Override & Assign Role'
                          : 'Finalize Assignment'}
                      </Button>
                    )}
                  </div>
                </div>
              </div>
            </div>
          </DialogContent>
        </Dialog>
      </div>
    ) : (

      /* ─── 4-PANE SYSTEM (desktop table/pane mode option) ───────────────────────────── */
      <div className="flex-1 flex overflow-hidden divide-x divide-border/40">

        {/* ── Pane 1: Open Roles ─────────────────────────────────────── */}
        <div className="w-[22%] min-w-[240px] max-w-[300px] flex flex-col bg-card/20">
          <PaneHeader
            title="Open Roles"
            subtitle={`${activeToggle} · ${filteredShifts.length} shifts`}
            icon={<Inbox className="h-3.5 w-3.5" />}
            count={filteredShifts.length}
          />
          <ScrollArea className="flex-1">
            <div className="p-3 space-y-2">
              <AnimatePresence mode="wait">
                {isLoading ? (
                  <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex flex-col items-center gap-3 text-muted-foreground/30">
                    <Loader2 className="h-5 w-5 animate-spin" />
                    <span className="text-[11px] uppercase tracking-widest font-semibold">Loading…</span>
                  </motion.div>
                ) : filteredShifts.length === 0 ? (
                  <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex flex-col items-center gap-3 text-muted-foreground/20">
                    <Inbox className="h-6 w-6" />
                    <p className="text-[11px] uppercase tracking-widest font-semibold">No roles</p>
                  </motion.div>
                ) : (
                  <motion.div key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-3">
                    {groupedShifts.map((group) => (
                      <div key={group.key} className="space-y-2">
                        {groupBy !== 'none' && group.label && (
                          <div className="sticky top-0 z-10 px-2.5 py-1.5 bg-card/95 backdrop-blur-md border border-border/40 flex items-center justify-between text-[11px] font-black uppercase tracking-wider text-muted-foreground/80 rounded-xl shadow-sm">
                            <div className="flex items-center gap-1.5 truncate">
                              <Layers className="h-3 w-3 text-primary/70 shrink-0" />
                              <span className="truncate">{group.label}</span>
                            </div>
                            <span className="px-1.5 py-0.5 rounded-full bg-primary/10 text-primary font-mono text-[11px] font-extrabold">
                              {group.items.length}
                            </span>
                          </div>
                        )}
                        <div className="space-y-2">
                          {group.items.map((s) => (
                            <RoleCard
                              key={s.id}
                              shift={s}
                              isSelected={expandedV8ShiftId === s.id}
                              onSelect={() => handleExpand(s.id)}
                            />
                          ))}
                        </div>
                      </div>
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </ScrollArea>
        </div>

        {/* ── Pane 2: Bidders ────────────────────────────────────────── */}
        <div className="w-[18%] min-w-[200px] max-w-[260px] flex flex-col bg-card/10">
          <PaneHeader
            title="Bidders"
            subtitle={expandedShift?.role ?? 'Select a role'}
            icon={<Users className="h-3.5 w-3.5" />}
            count={expandedShift ? bids.length : undefined}
          />
          {expandedShift && bids.length > 0 && (
            <BiddersSortBar
              sortField={bidSortField}
              sortDirection={bidSortDirection}
              onSortChange={handleBidSortChange}
            />
          )}
          <ScrollArea className="flex-1">
            <div className="p-3 space-y-1">
              <AnimatePresence mode="wait">
                {!expandedShift ? (
                  <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex flex-col items-center gap-3 text-muted-foreground/20">
                    <ChevronRight className="h-5 w-5" />
                    <p className="text-[11px] uppercase tracking-widest font-semibold text-center">Select a role</p>
                  </motion.div>
                ) : isLoadingBids ? (
                  <motion.div key="loading" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex justify-center text-muted-foreground/20">
                    <Loader2 className="h-5 w-5 animate-spin" />
                  </motion.div>
                ) : sortedBids.length === 0 ? (
                  <motion.div key="empty" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex flex-col items-center gap-3 text-muted-foreground/20">
                    <Users className="h-5 w-5" />
                    <p className="text-[11px] uppercase tracking-widest font-semibold">No bids yet</p>
                  </motion.div>
                ) : (
                  <motion.div key="list" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-1">
                    {sortedBids.map((bid, i) => (
                      <BidderRow
                        key={bid.id}
                        bid={bid}
                        index={i}
                        isSelected={selectedBid?.id === bid.id}
                        isWinner={expandedShift.assignedEmployeeId === bid.employeeId || (!expandedShift.assignedEmployeeId && bid.isWinner)}
                        groupRef={expandedShift.groupId || expandedShift.groupType || expandedShift.group}
                        onSelect={() => handleSelectBid(bid)}
                      />
                    ))}
                  </motion.div>
                )}
              </AnimatePresence>


            </div>
          </ScrollArea>
        </div>



        {/* ── Pane 3: Intelligence & Actions ─────────────────────────── */}
        <div className="flex-1 flex flex-col bg-card/20 min-w-0">
          <PaneHeader
            title="Intelligence"
            subtitle="Recommendations & actions"
            icon={<Sparkles className="h-3.5 w-3.5" />}
            accentClass="text-violet-400/50"
          />

          <div className="flex-1 flex flex-col overflow-hidden">
            <ScrollArea className="flex-1">
              <div className="p-4 space-y-4">
                <AnimatePresence mode="wait">
                  {!selectedBid ? (
                    <motion.div key="idle" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex flex-col items-center gap-3 text-muted-foreground/20">
                      <Zap className="h-5 w-5" />
                      <p className="text-[11px] uppercase tracking-widest font-semibold text-center">No candidate<br/>selected</p>
                    </motion.div>
                  ) : bidsPanel.status === 'idle' || bidsPanel.status === 'running' ? (
                    <motion.div key="prerun" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-4 pt-2">
                      {/* Context card */}
                      <div className="rounded-2xl border border-border/50 bg-muted/10 overflow-hidden">
                        <div className="px-3.5 py-2.5 border-b border-border/40">
                          <p className="text-[11px] font-semibold uppercase tracking-widest text-muted-foreground/40">Candidate</p>
                        </div>
                        <div className="p-3.5 space-y-2.5">
                          {[
                            ['Employee', selectedBid.employeeName],
                            ['Role', expandedShift?.role ?? '—'],
                            ['Shift', expandedShift ? `${expandedShift.startTime} – ${formatWindowEnd(expandedShift.endTime)}` : '—'],
                            ['Date', expandedShift?.dayLabel ?? '—'],
                          ].map(([k, v]) => (
                            <div key={k} className="flex justify-between items-baseline gap-2">
                              <span className="text-[11px] font-medium text-muted-foreground/40 uppercase tracking-wider shrink-0">{k}</span>
                              <span className="text-[11px] font-semibold text-foreground/60 truncate text-right">{v}</span>
                            </div>
                          ))}
                        </div>
                      </div>
                    </motion.div>
                  ) : bidsPanel.status === 'error' ? (
                    <motion.div key="error" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="py-20 flex flex-col items-center gap-3 text-rose-500/50">
                      <CircleX className="h-5 w-5" />
                      <p className="text-[11px] uppercase tracking-widest font-semibold text-center">Engine Error</p>
                      <p className="text-[11px] font-mono text-center max-w-[200px] break-words">
                        {bidsPanel.error}
                      </p>
                    </motion.div>
                  ) : (
                    <motion.div key="results" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} className="space-y-3">
                      {/* Summary label */}
                      <p className="text-[11px] font-semibold uppercase tracking-[0.18em] text-muted-foreground/40 px-0.5">
                        {(blockingIssues.length + warningIssues.length) > 0
                          ? `${blockingIssues.length} blocker${blockingIssues.length !== 1 ? 's' : ''} · ${warningIssues.length} warning${warningIssues.length !== 1 ? 's' : ''}`
                          : 'All checks passed'}
                      </p>

                      {/* Issue cards — blockers */}
                      {blockingIssues.map((hit, i) => (
                        <motion.div
                          key={`${hit.rule_id}-${i}`}
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: i * 0.06, ease: [0.23, 1, 0.32, 1] }}
                          className="rounded-2xl border overflow-hidden border-rose-500/20 bg-rose-500/[0.04]"
                        >
                          <div className="px-3.5 py-2 border-b border-white/[0.04] flex items-center gap-2">
                            <CircleX className="h-3 w-3 text-rose-400 shrink-0" />
                            <span className="text-[11px] font-semibold text-rose-400">
                              {hit.rule_name || hit.rule_id.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <div className="px-3.5 py-2.5">
                            <p className="text-[11px] text-muted-foreground/50 leading-relaxed">{hit.summary || (hit as any).message}</p>
                            {(hit.details || (hit as any).resolution_hint) && (
                              <p className="text-[11px] text-foreground/50 leading-relaxed mt-1.5 border-t border-white/[0.04] pt-1.5">
                                {hit.details || (hit as any).resolution_hint}
                              </p>
                            )}
                          </div>
                        </motion.div>
                      ))}

                      {/* Issue cards — warnings */}
                      {warningIssues.map((hit, i) => (
                        <motion.div
                          key={`${hit.rule_id}-w-${i}`}
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          transition={{ delay: (blockingIssues.length + i) * 0.06, ease: [0.23, 1, 0.32, 1] }}
                          className="rounded-2xl border overflow-hidden border-amber-500/20 bg-amber-500/[0.04]"
                        >
                          <div className="px-3.5 py-2 border-b border-white/[0.04] flex items-center gap-2">
                            <TriangleAlert className="h-3 w-3 text-amber-400 shrink-0" />
                            <span className="text-[11px] font-semibold text-amber-400">
                              {hit.rule_name || hit.rule_id.replace(/_/g, ' ')}
                            </span>
                          </div>
                          <div className="px-3.5 py-2.5">
                            <p className="text-[11px] text-muted-foreground/50 leading-relaxed">{hit.summary || (hit as any).message}</p>
                            {(hit.details || (hit as any).resolution_hint) && (
                              <p className="text-[11px] text-foreground/50 leading-relaxed mt-1.5 border-t border-white/[0.04] pt-1.5">
                                {hit.details || (hit as any).resolution_hint}
                              </p>
                            )}
                          </div>
                        </motion.div>
                      ))}

                      {/* All clear */}
                      {blockingIssues.length === 0 && warningIssues.length === 0 && (
                        <motion.div
                          initial={{ opacity: 0, scale: 0.97 }}
                          animate={{ opacity: 1, scale: 1 }}
                          className="py-10 flex flex-col items-center gap-3 rounded-2xl border border-emerald-500/20 bg-emerald-500/[0.04]"
                        >
                          <ShieldCheck className="h-7 w-7 text-emerald-400/50" />
                          <div className="text-center">
                            <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-400/70">All Clear</p>
                            <p className="text-[11px] text-muted-foreground/30 mt-1 font-mono">
                              {bidsPanel.result?.summary.passed ?? 0} checks passed
                            </p>
                          </div>
                        </motion.div>
                      )}
                    </motion.div>
                  )}
                </AnimatePresence>
              </div>
            </ScrollArea>

            {/* Action Footer */}
            <div className="shrink-0 p-5 border-t border-white/[0.05] bg-white/[0.02] backdrop-blur-md">
              <AnimatePresence mode="wait">
                {!selectedBid ? (
                  <div className="h-[44px] flex items-center justify-center rounded-xl border border-dashed border-white/[0.05] bg-white/[0.01]">
                    <span className="text-[11px] font-bold uppercase tracking-widest text-white/10">Select a candidate</span>
                  </div>
                ) : bidsPanel.status === 'idle' || bidsPanel.status === 'error' ? (
                  <Button
                    onClick={bidsPanel.run}
                    className="w-full h-11 text-[11px] font-semibold uppercase tracking-wider rounded-xl shadow-lg shadow-primary/10"
                  >
                    <ShieldCheck className="h-4 w-4 mr-2" />
                    Run Compliance Check
                  </Button>
                ) : bidsPanel.status === 'running' ? (
                  <Button disabled className="w-full h-11 rounded-xl text-[11px] font-semibold uppercase tracking-wider bg-white/5">
                    <Loader2 className="h-4 w-4 animate-spin mr-2" /> Compliance logic running…
                  </Button>
                ) : (
                  <motion.div
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    whileTap={{ scale: hardBlocked ? 1 : 0.98 }}
                  >
                    <Button
                      onClick={handleAssign}
                      disabled={isAssigning || hardBlocked}
                      className={cn(
                        'w-full h-11 rounded-xl text-[11px] font-semibold uppercase tracking-wider shadow-lg transition-all duration-300',
                        hardBlocked
                          ? 'bg-muted/50 text-muted-foreground/40 cursor-not-allowed shadow-none border border-border/40'
                          : warningIssues.length > 0
                          ? 'bg-amber-500 text-amber-950 hover:bg-amber-400 shadow-amber-500/20'
                          : 'bg-emerald-500 text-white hover:bg-emerald-400 shadow-emerald-500/20',
                      )}
                    >
                      {isAssigning
                        ? <Loader2 className="h-4 w-4 animate-spin mr-2" />
                        : <LucideUserCheck className="h-4 w-4 mr-2" />}
                      {hardBlocked
                        ? 'Blocked by Compliance'
                        : warningIssues.length > 0
                        ? 'Override & Assign Role'
                        : 'Finalize Assignment'}
                    </Button>
                  </motion.div>
                )}
              </AnimatePresence>
            </div>
          </div>
        </div>

      </div>

      )} {/* end isMobile ternary */}

      {/* ── BATCH EXECUTION BACKDROP BLUR OVERLAY (PORTAL TO DOCUMENT BODY) ──────────────── */}
      {typeof document !== 'undefined' && isAutoAssigning && createPortal(
        <div className="fixed inset-0 z-[99999] flex items-center justify-center p-4 backdrop-blur-2xl bg-background/85 transition-all duration-300 animate-in fade-in select-none">
          <div className="w-full max-w-lg bg-card/95 border border-border/80 rounded-3xl shadow-2xl p-6 flex flex-col gap-6 backdrop-blur-3xl ring-1 ring-white/10">
            {/* Header */}
            <div className="flex items-center justify-between border-b border-border/50 pb-4">
              <div className="flex items-center gap-3">
                <div className="h-12 w-12 rounded-2xl bg-amber-500/10 border border-amber-500/20 flex items-center justify-center text-amber-500 shrink-0 shadow-inner">
                  <Zap className="h-6 w-6 animate-pulse text-amber-400" />
                </div>
                <div>
                  <h3 className="text-[15px] font-black tracking-tight text-foreground">Running Batch Assignment</h3>
                  <p className="text-[11px] font-medium text-muted-foreground">
                    {autoAssignProgress?.isCancelling ? 'Stopping batch operations safely…' : 'Processing candidate bids sequentially…'}
                  </p>
                </div>
              </div>
            </div>

            {/* Current Shift Info & Progress Bar */}
            <div className="space-y-2.5 bg-muted/30 p-4 rounded-2xl border border-border/40">
              <div className="flex justify-between items-center text-[11px] font-mono">
                <span className="font-semibold text-foreground/80 truncate max-w-[240px]">
                  {autoAssignProgress?.currentRoleName || 'Evaluating shifts…'}
                </span>
                <span className="font-black text-primary bg-primary/10 px-2 py-0.5 rounded-full text-[11px]">
                  {autoAssignProgress?.current ?? 0} / {autoAssignProgress?.total ?? 1} ({Math.round(((autoAssignProgress?.current ?? 0) / Math.max(1, autoAssignProgress?.total ?? 1)) * 100)}%)
                </span>
              </div>
              <div className="h-3 w-full bg-muted/80 rounded-full overflow-hidden p-0.5 border border-border/30">
                <div
                  className="h-full bg-gradient-to-r from-amber-500 via-primary to-emerald-500 transition-all duration-300 rounded-full shadow-sm"
                  style={{ width: `${((autoAssignProgress?.current ?? 0) / Math.max(1, autoAssignProgress?.total ?? 1)) * 100}%` }}
                />
              </div>
            </div>

            {/* Counters Grid */}
            <div className="grid grid-cols-3 gap-3">
              <div className="bg-emerald-500/10 border border-emerald-500/20 rounded-2xl p-3.5 text-center shadow-sm">
                <div className="text-[20px] font-black text-emerald-600 dark:text-emerald-400 font-mono">{autoAssignProgress?.assigned ?? 0}</div>
                <div className="text-[11px] font-black uppercase tracking-widest text-emerald-600/80 dark:text-emerald-400/80 mt-0.5">Assigned</div>
              </div>
              <div className="bg-amber-500/10 border border-amber-500/20 rounded-2xl p-3.5 text-center shadow-sm">
                <div className="text-[20px] font-black text-amber-600 dark:text-amber-400 font-mono">{autoAssignProgress?.skipped ?? 0}</div>
                <div className="text-[11px] font-black uppercase tracking-widest text-amber-600/80 dark:text-amber-400/80 mt-0.5">Skipped</div>
              </div>
              <div className="bg-rose-500/10 border border-rose-500/20 rounded-2xl p-3.5 text-center shadow-sm">
                <div className="text-[20px] font-black text-rose-600 dark:text-rose-400 font-mono">{autoAssignProgress?.failed ?? 0}</div>
                <div className="text-[11px] font-black uppercase tracking-widest text-rose-600/80 dark:text-rose-400/80 mt-0.5">Failed</div>
              </div>
            </div>

            {/* Cancel Button */}
            <div className="pt-1 flex flex-col gap-2">
              <Button
                variant="destructive"
                size="lg"
                onClick={handleCancelAutoAssign}
                disabled={autoAssignProgress?.isCancelling}
                className="w-full h-12 rounded-2xl font-black text-[11px] uppercase tracking-[0.18em] shadow-xl shadow-rose-500/20 flex items-center justify-center gap-2 hover:bg-rose-600 active:scale-[0.98] transition-all"
              >
                {autoAssignProgress?.isCancelling ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" /> Stopping Batch Operations…
                  </>
                ) : (
                  <>
                    <XCircle className="h-4 w-4" /> Cancel Batch Midway
                  </>
                )}
              </Button>
              <p className="text-[11px] text-center text-muted-foreground/60 font-mono">
                Cancelling will safely halt execution after the current shift finishes.
              </p>
            </div>
          </div>
        </div>,
        document.body
      )}

    </div>
  </TooltipProvider>
);
};

