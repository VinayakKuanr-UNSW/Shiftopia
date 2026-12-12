import React from 'react';
import { ShiftWithDetails } from '@/modules/rosters';
import { ShiftTile } from '@/modules/core/ui/shift-card/ShiftTile';
import { shiftTimes } from '@/modules/core/ui/shift-card/model';
import { findShiftGroup, resolveGroupColor, useShiftGroupIndex } from '@/modules/shift-groups/state/shiftGroupStore';

/**
 * Props are deliberately all primitives plus one referentially-stable object, so
 * the `React.memo` at the bottom of this file actually holds.
 *
 * The desktop month grid renders up to 126 of these (42 cells x 3 chips). Before
 * memo, opening a shift dialog re-rendered every one of them, because the parent
 * re-renders on `selectedShift` and the old contract passed an inline
 * `onClick={() => ...}` arrow and an inline `style={{ height }}` object — two
 * fresh identities per card per render, which defeat memo on their own.
 *
 * Hence `onSelect` + `dateKey` instead of a closure, and `height` as a number
 * instead of a style object. The tile below is memoised too and takes only
 * primitives, so it holds the same way.
 */
interface MyRosterShiftProps {
  data: ShiftWithDetails;
  /**
   * The calendar day this instance is rendered under, `YYYY-MM-DD`.
   *
   * NOT always `data.shift.shift_date`: the 3-day view asks for continuations,
   * so an overnight shift also appears under the following day and the dialog
   * must open on the day the user actually clicked.
   */
  dateKey: string;
  /** Pixel height when laid out in a time grid; absent in the desktop month grid. */
  height?: number;
  onSelect?: (data: ShiftWithDetails, dateKey: string) => void;
}

const MyRosterShiftImpl: React.FC<MyRosterShiftProps> = ({
  data,
  dateKey,
  height,
  onSelect,
}) => {
  const { shift, groupName, groupColor, subGroupName } = data;
  const handleClick = React.useCallback(() => onSelect?.(data, dateKey), [onSelect, data, dateKey]);
  const groupIndex = useShiftGroupIndex();
  // The group decides: the colour the shift carries, else its group, else its group's name. Neutral when none.
  const color = resolveGroupColor(groupColor, shift, groupIndex) ?? findShiftGroup(groupName, groupIndex)?.color;
  // `start_time` and `end_time` are NOT NULL in the database, but this object is
  // also built from optimistic cache writes and realtime payloads, and the
  // nearest error boundary is at the ROUTE. `shiftTimes` reads a missing time as
  // null, so one bad tile shows a placeholder instead of unmounting the roster.
  const times = shiftTimes(shift);

  return (
    <ShiftTile
      layout={height == null ? 'fixed' : 'fill'}
      height={height}
      role={shift.roles?.name}
      start={times.start}
      end={times.end}
      tradingStatus={shift.trading_status}
      groupColor={color}
      groupName={groupName}
      subGroupName={subGroupName}
      onClick={handleClick}
    />
  );
};

/**
 * Memoised on a shallow prop compare. `data` comes from `useMyRoster`'s date
 * index, which builds each `ShiftWithDetails` once per fetch, so identity is
 * stable across re-renders of the parent — the precondition this relies on.
 */
const MyRosterShift = React.memo(MyRosterShiftImpl);
MyRosterShift.displayName = 'MyRosterShift';

export default MyRosterShift;

