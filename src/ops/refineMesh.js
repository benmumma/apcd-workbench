// Refine mesh: smaller, rounder triangles in the selected area, the ground's
// shape unchanged. See mesh/refine.js.

import { makePatch } from './patch.js';
import { refine, MAX_TRIANGLES } from '../mesh/refine.js';

/** The refine as a patch (also used by paste to prepare its target). */
export function refinePatch(ctx, tris, { target, flip }) {
  const T = ctx.terrain;
  const p = makePatch('Refine mesh', '');
  const r = refine(T, tris, { target, flip, eligible: (t) => !ctx.isLaidStrip(t) && !ctx.isWater(t) });
  const skipped = r.stuck ? ` ${r.stuck.toLocaleString()} triangles kept a long edge next to a seam strip, water or the area's edge.` : '';
  if (!r.terrain) { p.summary = `Nothing to refine: no edge in the area is longer than ${target} ft.${skipped}`; return { patch: p, result: r }; }
  p.mesh = { before: T, after: r.terrain, touchedTris: r.touchedTris, touchedPoints: r.touchedPoints, touchedWords: r.touchedWords };
  const n = (k, word) => `${k.toLocaleString()} ${word}${k === 1 ? '' : 's'}`;
  p.summary = `${n(r.added, 'triangle')} and ${n(r.terrain.pointCount - T.pointCount, 'point')} added, ${n(r.flipped, 'diagonal')} flipped. Ground shape unchanged.${skipped}`
    + (r.full ? ` Stopped at the ${MAX_TRIANGLES.toLocaleString()}-triangle limit of a course.` : '');
  return { patch: p, result: r };
}

export default {
  id: 'refine',
  label: 'Refine mesh',
  help: 'Split long edges in the selected area until none is longer than the target, and flip diagonals for rounder triangles. The ground keeps its shape. Seam strips, cart paths and water are left alone.',
  knobs: [
    { key: 'target', label: 'Longest edge (ft)', type: 'number', min: 0.5, max: 100, step: 0.5, default: () => 6 },
    { key: 'flip', label: 'Rounder triangles (flip diagonals on flat ground)', type: 'select', options: [['yes', 'Yes'], ['no', 'No']], default: () => 'yes' },
  ],
  usesSelection: true,

  plan(ctx, knobs) {
    if (!ctx.selection.size) { const p = makePatch(this.label, 'Select an area first (Lasso on the map).'); return p; }
    const { patch, result } = refinePatch(ctx, [...ctx.selection], { target: knobs.target, flip: knobs.flip === 'yes' });
    patch.selectAfter = result.region;
    return patch;
  },
};
