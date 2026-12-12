import { useMemo } from 'react';
import { useJurisdiction } from '@/modules/core/hooks/useJurisdiction';
import { fromShift, type ShiftCardContext, type ShiftCardModel, type ShiftRowLike } from './model';

type Extras = Omit<ShiftCardContext, 'jurisdiction'>;

/** `fromShift` for one row, in the row's own jurisdiction. Null while there is no row. */
export function useShiftCardModel(row: ShiftRowLike, extras?: Extras): ShiftCardModel;
export function useShiftCardModel(row: ShiftRowLike | null | undefined, extras?: Extras): ShiftCardModel | null;
export function useShiftCardModel(
    row: ShiftRowLike | null | undefined,
    extras: Extras = {},
): ShiftCardModel | null {
    const jurisdiction = useJurisdiction({
        jurisdiction: row?.organizations?.jurisdiction,
        organizationId: row?.organization_id,
    });
    const { employeeName, group, subGroup, employmentType } = extras;
    return useMemo(
        () => (row ? fromShift(row, { jurisdiction, employeeName, group, subGroup, employmentType }) : null),
        [row, jurisdiction, employeeName, group, subGroup, employmentType],
    );
}
