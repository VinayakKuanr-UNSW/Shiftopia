import { describe, expect, it } from 'vitest';
import { byDisplayOrder, nextSortOrder, reorderMoves, validateName } from '../domain/shiftGroups';

const rows = (...orders: number[]) => orders.map((sortOrder, i) => ({ id: `g${i}`, name: `G${i}`, sortOrder }));

describe('reorderMoves', () => {
    it('swaps a row with its neighbour and writes only the numbers that change', () => {
        expect(reorderMoves(rows(1, 2, 3), 'g2', 'up')).toEqual([
            { id: 'g2', sortOrder: 2 },
            { id: 'g1', sortOrder: 3 },
        ]);
    });

    it('does nothing at the ends or for an unknown row', () => {
        expect(reorderMoves(rows(1, 2), 'g0', 'up')).toEqual([]);
        expect(reorderMoves(rows(1, 2), 'g1', 'down')).toEqual([]);
        expect(reorderMoves(rows(1, 2), 'nope', 'down')).toEqual([]);
    });

    it('heals duplicate orders by renumbering 1..n in display order', () => {
        // g0 and g1 both say 5 (name breaks the tie); moving g2 up lands it between them.
        expect(reorderMoves(rows(5, 5, 9), 'g2', 'up')).toEqual([
            { id: 'g0', sortOrder: 1 },
            { id: 'g2', sortOrder: 2 },
            { id: 'g1', sortOrder: 3 },
        ]);
    });
});

describe('ordering helpers', () => {
    it('sorts by order, then name', () => {
        expect(byDisplayOrder([{ name: 'B', sortOrder: 1 }, { name: 'A', sortOrder: 1 }, { name: 'C', sortOrder: 0 }])
            .map((r) => r.name)).toEqual(['C', 'A', 'B']);
    });

    it('puts a new row after everything already there', () => {
        expect(nextSortOrder(rows(3, 7, 2))).toBe(8);
        expect(nextSortOrder([])).toBe(1);
    });
});

describe('validateName', () => {
    it('trims, and refuses empty or over-long names the database would refuse', () => {
        expect(validateName('  Hall A ')).toEqual({ ok: true, name: 'Hall A' });
        expect(validateName('   ').ok).toBe(false);
        expect(validateName('x'.repeat(61)).ok).toBe(false);
        expect(validateName('x'.repeat(60)).ok).toBe(true);
    });
});
