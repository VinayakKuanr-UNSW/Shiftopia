import React from 'react';
import { ShiftWithDetails } from '@/modules/rosters';
import ShiftPill from './ShiftPill';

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
 * instead of a style object.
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
  const style = React.useMemo<React.CSSProperties | undefined>(
    () => (height == null ? undefined : { height }),
    [height],
  );

  return (
    <ShiftPill
      shift={shift}
      groupName={groupName}
      groupColor={groupColor}
      subGroupName={subGroupName}
      onClick={handleClick}
      style={style}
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

