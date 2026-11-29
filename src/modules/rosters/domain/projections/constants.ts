/**
 * Roster Projection Engine — Design Constants
 *
 * Group colours and labels live in the organisation's `shift_groups` list
 * (`src/modules/shift-groups/domain/palette.ts`). This file holds the
 * non-group constants shared across roster modes.
 */

// ── Level colour mapping ───────────────────────────────────────────────────────

/**
 * Returns Tailwind class string for a remuneration level badge.
 * Single source of truth — replaces the ad-hoc getLevelColor() in RolesModeView.
 */
export function levelColorClass(levelNumber: number): string {
  if (levelNumber >= 7) return 'bg-purple-500/10 text-purple-400 border-purple-500/20';
  if (levelNumber >= 5) return 'bg-blue-500/10   text-blue-400   border-blue-500/20';
  if (levelNumber >= 3) return 'bg-cyan-500/10   text-cyan-400   border-cyan-500/20';
  return                       'bg-emerald-500/10 text-emerald-400 border-emerald-500/20';
}

// ── Avatars ────────────────────────────────────────────────────────────────────

export const UNASSIGNED_BUCKET_ID = 'unassigned-bucket';

export function dicebearUrl(seed: string, style: 'avataaars' | 'shapes' = 'avataaars'): string {
  return `https://api.dicebear.com/7.x/${style}/svg?seed=${encodeURIComponent(seed)}`;
}
