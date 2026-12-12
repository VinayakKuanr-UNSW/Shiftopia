import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Every shift card is parts plus layout (consolidation plan, Phase 2).
 *
 * Each card used to spell a shift's times itself, and the copies disagreed: a
 * closing midnight read 00:00 on one card and 24:00 on the next, a missing time
 * was blank on one and `--:--` on another, net hours were rounded three ways.
 * `parts/format.ts` now spells every time, duration and break once, and the
 * cards only lay the parts out. This keeps it that way: a card that formats a
 * time, slices one, does AM/PM arithmetic or turns minutes into hours fails here.
 *
 * Comments are stripped first: a source-reading test in this repo once passed
 * against the comment describing its own bug.
 */

const ROOT = join(process.cwd(), 'src/modules');

/** The shift cards, and the dialog that heads the timecard with its own summary line. */
const CARD_FILES = [
    'core/ui/shift-card/ShiftDetail.tsx',
    'core/ui/shift-card/detail/ScheduledSection.tsx',
    'core/ui/shift-card/detail/ActualSection.tsx',
    'core/ui/shift-card/detail/PayrollSection.tsx',
    'core/ui/shift-card/detail/VarianceSection.tsx',
    'rosters/ui/components/PlannerShiftTile.tsx',
    'rosters/ui/modes/UnfilledShiftsPanel.tsx',
    'core/ui/shift-card/ShiftSummary.tsx',
    'core/ui/shift-card/ShiftTile.tsx',
    'rosters/ui/dialogs/ShiftExpandDialog.tsx',
];

const FORBIDDEN: Array<[RegExp, string]> = [
    [/\bformat(WindowEnd|WindowStart|TimeWindow|InTimezone|ClockTime|ShiftTime)\s*\(/, 'calls a time formatter'],
    [/['"`][^'"`\n]*\bH{1,2}:mm/, 'spells an HH:mm format'],
    [/\.(slice|substring)\(\s*0\s*,\s*5\s*\)/, 'slices a clock time'],
    [/\/(am|pm)\/i|\b(AM|PM)\b/, 'does AM/PM logic'],
    [/--:--/, 'spells the missing-time placeholder'],
    [/\.toFixed\(/, 'rounds a number for display'],
    // A division, not a Tailwind opacity (`text-primary/60`): a space or `)` before the slash, or a minutes variable.
    [/[\s)]\/\s*60\b|(minutes|mins|Minutes|Mins)\/60\b/, 'turns minutes into hours'],
];

const stripComments = (src: string) => src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/(^|[^:])\/\/.*$/gm, '$1');

const read = (file: string) => stripComments(readFileSync(join(ROOT, file), 'utf8'));

describe('shift cards are parts plus layout', () => {
    it.each(CARD_FILES)('%s takes its parts (or a shared card) from core/ui/shift-card', (file) => {
        expect(read(file)).toMatch(/from '@\/modules\/core\/ui\/shift-card(\/(parts|ShiftSummary|ShiftTile|ShiftDetail))?'/);
    });

    it.each(CARD_FILES)('%s formats no time itself', (file) => {
        const src = read(file);
        const offences = FORBIDDEN.flatMap(([pattern, what]) =>
            src.split('\n').filter((line) => pattern.test(line)).map((line) => `${what}: ${line.trim()}`),
        );
        expect(offences).toEqual([]);
    });
});
