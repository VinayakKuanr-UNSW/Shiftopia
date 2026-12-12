import React from 'react';
import type { Shift } from '@/modules/rosters';
import { ShiftSummary } from '@/modules/core/ui/shift-card/ShiftSummary';
import { summaryFromShift } from '@/modules/core/ui/shift-card/summary';
import { useAuth } from '@/platform/auth/useAuth';
import { findShiftGroup, resolveGroupColor, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';

interface MyRosterShiftSummaryProps {
  shiftData: {
    shift: Shift;
    groupName: string;
    groupColor?: string;
    subGroupName?: string;
  };
  onClick?: () => void;
}

/** One of the viewer's shifts in a My Roster list or drawer: the summary card in its group colour. */
export const MyRosterShiftSummary: React.FC<MyRosterShiftSummaryProps> = ({ shiftData, onClick }) => {
  const { shift, groupName, groupColor } = shiftData;
  const { user } = useAuth();
  const groupIndex = useShiftGroupIndex();
  // The group decides: the colour the row carries, else its group, else its group's name. Neutral when none.
  const color = resolveGroupColor(groupColor, shift, groupIndex) ?? findShiftGroup(groupName, groupIndex)?.color;
  // The shift's target type, else the viewer's own.
  const facts = summaryFromShift(shift, { employmentFallback: user?.employmentType });

  return <ShiftSummary facts={facts} groupColor={color} onClick={onClick} />;
};
