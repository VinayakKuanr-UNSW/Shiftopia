/**
 * The shift card: the one entry point (consolidation plan, Phase 7).
 *
 * A shift is drawn at one of three densities, each from its own input:
 *
 * - `ShiftTile`: a grid cell (planner, My Roster). Plain values, so its memo
 *   holds across thousands of tiles; times come from `shiftTimes(row)`.
 * - `ShiftSummary`: a list row. `facts` from `summaryFromShift` /
 *   `summaryFromTemplateShift`.
 * - `ShiftDetail`: everything about one shift. Its data from
 *   `toShiftDetailProps(fromShift(...) | fromTimesheetRow(...))`, or
 *   `useShiftCardModel(row)` in a component.
 *
 * Code outside this folder imports from here only (`entry-point.guard.test.ts`);
 * the files behind it are private. Docs: docs/modules/shift-card.md.
 */
export { ShiftTile, type ShiftTileProps } from './ShiftTile';
export { ShiftSummary, type ShiftSummaryProps } from './ShiftSummary';
export {
    ShiftDetail,
    type ShiftDetailProps,
    type ShiftDetailData,
    type DetailSectionId,
} from './ShiftDetail';
export {
    fromShift,
    fromTimesheetRow,
    shiftTimes,
    toShiftDetailProps,
    type ShiftCardModel,
    type ShiftCardContext,
    type ShiftRowLike,
    type ShiftTimes,
} from './model';
export { summaryFromShift, summaryFromTemplateShift, type ShiftSummaryFacts } from './summary';
export { useShiftCardModel } from './useShiftCardModel';
export * from './parts';
