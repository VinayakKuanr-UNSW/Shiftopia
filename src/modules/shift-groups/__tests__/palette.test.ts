/**
 * The client palette and the database CHECK on shift_groups.color must list the
 * same tokens: a token only the client knows is refused on save, and one only
 * the database knows renders in the fallback colour.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SHIFT_GROUP_COLORS, groupColorClasses, GROUP_COLOR_CLASSES, isShiftGroupColor } from '../domain/palette';

const MIGRATION = resolve(__dirname, '../../../../supabase/migrations/20261129012819_shift_group_catalogue.sql');

function dbColorTokens(): string[] {
    const sql = readFileSync(MIGRATION, 'utf8').replace(/--[^\n]*/g, '');
    const table = sql.slice(sql.indexOf('CREATE TABLE public.shift_groups'));
    const list = /color\s+text[^;]*?CHECK\s*\(\s*color\s+IN\s*\(([^)]*)\)/i.exec(table);
    if (!list) throw new Error('shift_groups.color CHECK not found in the migration');
    return [...list[1].matchAll(/'([a-z]+)'/g)].map((m) => m[1]);
}

describe('shift-group palette', () => {
    it('lists exactly the tokens the database accepts, in the same order', () => {
        expect([...SHIFT_GROUP_COLORS]).toEqual(dbColorTokens());
    });

    it('has classes for every token', () => {
        expect(Object.keys(GROUP_COLOR_CLASSES).sort()).toEqual([...SHIFT_GROUP_COLORS].sort());
    });

    it('falls back to the default colour for an unknown or empty value instead of rendering colourless', () => {
        expect(groupColorClasses('chartreuse')).toBe(GROUP_COLOR_CLASSES.blue);
        expect(groupColorClasses(null)).toBe(GROUP_COLOR_CLASSES.blue);
        expect(groupColorClasses('teal')).toBe(GROUP_COLOR_CLASSES.teal);
        expect(isShiftGroupColor('#3b82f6')).toBe(false);
    });
});
