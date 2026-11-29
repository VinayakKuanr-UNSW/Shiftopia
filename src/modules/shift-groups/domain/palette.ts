/**
 * The shift-group colour palette.
 *
 * A group stores a token name, never a hex value: the database allows exactly
 * these tokens (CHECK on shift_groups.color, migration 20261129012819), and the
 * client turns each into shades that hold up in light and dark mode. Keep this
 * list and that CHECK identical — palette.test.ts reads the migration to make
 * sure.
 *
 * Class strings are written out in full so Tailwind's scanner keeps them.
 */
import type React from 'react';

export const SHIFT_GROUP_COLORS = [
    'blue', 'sky', 'cyan', 'teal', 'emerald', 'green', 'lime',
    'amber', 'orange', 'red', 'rose', 'pink', 'violet', 'indigo',
] as const;

export type ShiftGroupColor = (typeof SHIFT_GROUP_COLORS)[number];

export const DEFAULT_SHIFT_GROUP_COLOR: ShiftGroupColor = 'blue';

export interface GroupColorClasses {
    /** A solid dot or swatch. */
    swatch: string;
    /** A soft pill: tinted background, readable text, faint border. */
    badge: string;
    /** A faint wash for a list row or card. */
    tint: string;
    /** A left stripe colour (pair with border-l-4). */
    stripe: string;
    /** A table row: tint, stronger on hover, and a stripe on its first cell. */
    row: string;
}

/**
 * Literal classes per colour, for code that builds class strings outside render
 * (data mappers). Rendering code prefers groupToneStyle + GROUP_TONE below.
 */
export const GROUP_COLOR_CLASSES: Record<ShiftGroupColor, GroupColorClasses> = {
    blue:    {
        swatch: 'bg-blue-500',
        badge: 'bg-blue-500/12 text-blue-700 border-blue-500/30 dark:text-blue-300',
        tint: 'bg-blue-500/[0.06] dark:bg-blue-500/[0.10]',
        stripe: 'border-l-blue-500/70 dark:border-l-blue-400/70',
        row: '!bg-blue-500/[0.14] hover:!bg-blue-500/[0.22] dark:!bg-blue-500/[0.20] dark:hover:!bg-blue-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-blue-500/80',
    },
    sky:     {
        swatch: 'bg-sky-500',
        badge: 'bg-sky-500/12 text-sky-700 border-sky-500/30 dark:text-sky-300',
        tint: 'bg-sky-500/[0.06] dark:bg-sky-500/[0.10]',
        stripe: 'border-l-sky-500/70 dark:border-l-sky-400/70',
        row: '!bg-sky-500/[0.14] hover:!bg-sky-500/[0.22] dark:!bg-sky-500/[0.20] dark:hover:!bg-sky-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-sky-500/80',
    },
    cyan:    {
        swatch: 'bg-cyan-500',
        badge: 'bg-cyan-500/12 text-cyan-700 border-cyan-500/30 dark:text-cyan-300',
        tint: 'bg-cyan-500/[0.06] dark:bg-cyan-500/[0.10]',
        stripe: 'border-l-cyan-500/70 dark:border-l-cyan-400/70',
        row: '!bg-cyan-500/[0.14] hover:!bg-cyan-500/[0.22] dark:!bg-cyan-500/[0.20] dark:hover:!bg-cyan-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-cyan-500/80',
    },
    teal:    {
        swatch: 'bg-teal-500',
        badge: 'bg-teal-500/12 text-teal-700 border-teal-500/30 dark:text-teal-300',
        tint: 'bg-teal-500/[0.06] dark:bg-teal-500/[0.10]',
        stripe: 'border-l-teal-500/70 dark:border-l-teal-400/70',
        row: '!bg-teal-500/[0.14] hover:!bg-teal-500/[0.22] dark:!bg-teal-500/[0.20] dark:hover:!bg-teal-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-teal-500/80',
    },
    emerald: {
        swatch: 'bg-emerald-500',
        badge: 'bg-emerald-500/12 text-emerald-700 border-emerald-500/30 dark:text-emerald-300',
        tint: 'bg-emerald-500/[0.06] dark:bg-emerald-500/[0.10]',
        stripe: 'border-l-emerald-500/70 dark:border-l-emerald-400/70',
        row: '!bg-emerald-500/[0.14] hover:!bg-emerald-500/[0.22] dark:!bg-emerald-500/[0.20] dark:hover:!bg-emerald-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-emerald-500/80',
    },
    green:   {
        swatch: 'bg-green-500',
        badge: 'bg-green-500/12 text-green-700 border-green-500/30 dark:text-green-300',
        tint: 'bg-green-500/[0.06] dark:bg-green-500/[0.10]',
        stripe: 'border-l-green-500/70 dark:border-l-green-400/70',
        row: '!bg-green-500/[0.14] hover:!bg-green-500/[0.22] dark:!bg-green-500/[0.20] dark:hover:!bg-green-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-green-500/80',
    },
    lime:    {
        swatch: 'bg-lime-500',
        badge: 'bg-lime-500/12 text-lime-800 border-lime-500/30 dark:text-lime-300',
        tint: 'bg-lime-500/[0.06] dark:bg-lime-500/[0.10]',
        stripe: 'border-l-lime-500/70 dark:border-l-lime-400/70',
        row: '!bg-lime-500/[0.14] hover:!bg-lime-500/[0.22] dark:!bg-lime-500/[0.20] dark:hover:!bg-lime-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-lime-500/80',
    },
    amber:   {
        swatch: 'bg-amber-500',
        badge: 'bg-amber-500/12 text-amber-800 border-amber-500/30 dark:text-amber-300',
        tint: 'bg-amber-500/[0.06] dark:bg-amber-500/[0.10]',
        stripe: 'border-l-amber-500/70 dark:border-l-amber-400/70',
        row: '!bg-amber-500/[0.14] hover:!bg-amber-500/[0.22] dark:!bg-amber-500/[0.20] dark:hover:!bg-amber-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-amber-500/80',
    },
    orange:  {
        swatch: 'bg-orange-500',
        badge: 'bg-orange-500/12 text-orange-700 border-orange-500/30 dark:text-orange-300',
        tint: 'bg-orange-500/[0.06] dark:bg-orange-500/[0.10]',
        stripe: 'border-l-orange-500/70 dark:border-l-orange-400/70',
        row: '!bg-orange-500/[0.14] hover:!bg-orange-500/[0.22] dark:!bg-orange-500/[0.20] dark:hover:!bg-orange-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-orange-500/80',
    },
    red:     {
        swatch: 'bg-red-500',
        badge: 'bg-red-500/12 text-red-700 border-red-500/30 dark:text-red-300',
        tint: 'bg-red-500/[0.06] dark:bg-red-500/[0.10]',
        stripe: 'border-l-red-500/70 dark:border-l-red-400/70',
        row: '!bg-red-500/[0.14] hover:!bg-red-500/[0.22] dark:!bg-red-500/[0.20] dark:hover:!bg-red-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-red-500/80',
    },
    rose:    {
        swatch: 'bg-rose-500',
        badge: 'bg-rose-500/12 text-rose-700 border-rose-500/30 dark:text-rose-300',
        tint: 'bg-rose-500/[0.06] dark:bg-rose-500/[0.10]',
        stripe: 'border-l-rose-500/70 dark:border-l-rose-400/70',
        row: '!bg-rose-500/[0.14] hover:!bg-rose-500/[0.22] dark:!bg-rose-500/[0.20] dark:hover:!bg-rose-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-rose-500/80',
    },
    pink:    {
        swatch: 'bg-pink-500',
        badge: 'bg-pink-500/12 text-pink-700 border-pink-500/30 dark:text-pink-300',
        tint: 'bg-pink-500/[0.06] dark:bg-pink-500/[0.10]',
        stripe: 'border-l-pink-500/70 dark:border-l-pink-400/70',
        row: '!bg-pink-500/[0.14] hover:!bg-pink-500/[0.22] dark:!bg-pink-500/[0.20] dark:hover:!bg-pink-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-pink-500/80',
    },
    violet:  {
        swatch: 'bg-violet-500',
        badge: 'bg-violet-500/12 text-violet-700 border-violet-500/30 dark:text-violet-300',
        tint: 'bg-violet-500/[0.06] dark:bg-violet-500/[0.10]',
        stripe: 'border-l-violet-500/70 dark:border-l-violet-400/70',
        row: '!bg-violet-500/[0.14] hover:!bg-violet-500/[0.22] dark:!bg-violet-500/[0.20] dark:hover:!bg-violet-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-violet-500/80',
    },
    indigo:  {
        swatch: 'bg-indigo-500',
        badge: 'bg-indigo-500/12 text-indigo-700 border-indigo-500/30 dark:text-indigo-300',
        tint: 'bg-indigo-500/[0.06] dark:bg-indigo-500/[0.10]',
        stripe: 'border-l-indigo-500/70 dark:border-l-indigo-400/70',
        row: '!bg-indigo-500/[0.14] hover:!bg-indigo-500/[0.22] dark:!bg-indigo-500/[0.20] dark:hover:!bg-indigo-500/[0.30] [&>td:first-child]:border-l-4 [&>td:first-child]:border-l-indigo-500/80',
    },
};

/** For a shift in none of the organisation's groups: neutral slate. */
export const NEUTRAL_COLOR_CLASSES: GroupColorClasses = {
    swatch: 'bg-slate-400',
    badge: 'bg-slate-500/10 text-slate-600 border-slate-500/25 dark:text-slate-300',
    tint: 'bg-slate-500/[0.04] dark:bg-slate-500/[0.08]',
    stripe: 'border-l-slate-400/70 dark:border-l-slate-500/70',
    row: '[&>td:first-child]:border-l-4 [&>td:first-child]:border-l-slate-400/60',
};

export function isShiftGroupColor(value: unknown): value is ShiftGroupColor {
    return typeof value === 'string' && (SHIFT_GROUP_COLORS as readonly string[]).includes(value);
}

/** The classes for a stored token; an unknown value falls back to the default rather than rendering colourless. */
export function groupColorClasses(color: string | null | undefined): GroupColorClasses {
    return GROUP_COLOR_CLASSES[isShiftGroupColor(color) ? color : DEFAULT_SHIFT_GROUP_COLOR];
}

/** "emerald" → "Emerald", for labels and screen readers. */
export function colorLabel(color: ShiftGroupColor): string {
    return color.charAt(0).toUpperCase() + color.slice(1);
}

// ── Tones: one set of classes for every colour ──────────────────────────────
// A card sets its group's colour as CSS variables (groupToneStyle) and uses the
// fixed GROUP_TONE classes, or the .group-* rules in index.css, which read them.
// So a colour added to the palette needs one RGB entry here and nothing else.

/** "r g b" of the 500, 700 and 300 shades: base, strong text (light), soft text (dark). */
interface ToneRgb { base: string; strong: string; soft: string }

const GROUP_RGB: Record<ShiftGroupColor, ToneRgb> = {
    blue:    { base: '59 130 246',  strong: '29 78 216',  soft: '147 197 253' },
    sky:     { base: '14 165 233',  strong: '3 105 161',  soft: '125 211 252' },
    cyan:    { base: '6 182 212',   strong: '14 116 144', soft: '103 232 249' },
    teal:    { base: '20 184 166',  strong: '15 118 110', soft: '94 234 212' },
    emerald: { base: '16 185 129',  strong: '4 120 87',   soft: '110 231 183' },
    green:   { base: '34 197 94',   strong: '21 128 61',  soft: '134 239 172' },
    lime:    { base: '132 204 22',  strong: '77 124 15',  soft: '190 242 100' },
    amber:   { base: '245 158 11',  strong: '180 83 9',   soft: '252 211 77' },
    orange:  { base: '249 115 22',  strong: '194 65 12',  soft: '253 186 116' },
    red:     { base: '239 68 68',   strong: '185 28 28',  soft: '252 165 165' },
    rose:    { base: '244 63 94',   strong: '190 18 60',  soft: '253 164 175' },
    pink:    { base: '236 72 153',  strong: '190 24 93',  soft: '249 168 212' },
    violet:  { base: '139 92 246',  strong: '109 40 217', soft: '196 181 253' },
    indigo:  { base: '99 102 241',  strong: '67 56 202',  soft: '165 180 252' },
};

/** A shift with no known group: neutral slate, never a borrowed group colour. */
const NEUTRAL_RGB: ToneRgb = { base: '100 116 139', strong: '51 65 85', soft: '203 213 225' };

export type GroupToneStyle = React.CSSProperties & Record<'--gc' | '--gc-strong' | '--gc-soft', string>;

/** The CSS variables for a group's colour (or neutral), to put on a card's root element. */
export function groupToneStyle(color: string | null | undefined): GroupToneStyle {
    const rgb = isShiftGroupColor(color) ? GROUP_RGB[color] : NEUTRAL_RGB;
    return { '--gc': rgb.base, '--gc-strong': rgb.strong, '--gc-soft': rgb.soft } as GroupToneStyle;
}

/** Utility classes that read the variables groupToneStyle sets (on this element or an ancestor). */
export const GROUP_TONE = {
    dot: 'bg-[rgb(var(--gc))]',
    text: 'text-[rgb(var(--gc-strong))] dark:text-[rgb(var(--gc-soft))]',
    tint: 'bg-[rgb(var(--gc)/0.08)] dark:bg-[rgb(var(--gc)/0.12)]',
    tintStrong: 'bg-[rgb(var(--gc)/0.15)] dark:bg-[rgb(var(--gc)/0.22)]',
    border: 'border-[rgb(var(--gc)/0.35)]',
    stripe: 'border-l-[rgb(var(--gc)/0.7)]',
    ring: 'ring-[rgb(var(--gc)/0.5)]',
} as const;

/** A box tinted in its group's colour: tint, border and text together. */
export const GROUP_TONE_BOX = `${GROUP_TONE.tintStrong} ${GROUP_TONE.border} ${GROUP_TONE.text}`;
