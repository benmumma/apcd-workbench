// Copy and paste an area at full fidelity.
//
// Copy keeps the selected piece of mesh itself: its points, triangles, edge
// sharpness and ground (bunker lips' blends included). Paste cuts the
// target's mesh out under the piece and a thin ring round it, drops the
// piece in exactly as it was (moved, turned, and set on the ground there),
// and stitches the ring with new triangles. See mesh/splice.js.
//
// Heights: "follow the ground here" lays the piece's bumps and hollows
// (measured from the plane through its own edge) on the plane through the
// hole's edge, so a bunker pasted on a hillside tilts with the hill; "same
// heights" keeps the piece's heights, lifted or lowered so its edge meets
// the ground there on average.
//
// Laid path strips and water never move: they are left out of a copy, and a
// paste over them is refused.

import { makePatch } from './patch.js';
import { extractCopy, splice } from '../mesh/splice.js';

/** The clipboard for the selected area, or { error }. */
export function copyArea(ctx) {
  return extractCopy(ctx.terrain, ctx.selection, (t) => !ctx.isStrip(t) && !ctx.isWater(t));
}

/** The pasted outline at a spot, turned by `turn` degrees. */
export function placeOutline(clip, at, turn) {
  const a = (turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  return clip.outline.map(([x, y]) => {
    const dx = x - clip.center[0], dy = y - clip.center[1];
    return [at[0] + c * dx - s * dy, at[1] + s * dx + c * dy];
  });
}

export default {
  id: 'paste',
  label: 'Paste',
  knobs: [
    { key: 'mode', label: 'Heights', type: 'select', options: [['relief', 'Follow the ground here'], ['absolute', 'Same heights as the copy']], default: () => 'relief' },
    { key: 'margin', label: 'Stitch ring round the edge (ft)', hint: 'The ground this far round the copy is re-stitched to meet it.', type: 'number', min: 1, max: 40, step: 0.5, default: () => 3 },
    { key: 'turn', label: 'Turn (degrees)', type: 'number', min: -180, max: 180, step: 5, default: () => 0 },
    { key: 'ground', label: 'Ground types', type: 'select', options: [['yes', "The copy's own (exact copy)"], ['no', 'Keep the ground here (shape only)']], default: () => 'yes' },
  ],

  /** knobs.at = [x, y] feet: where the copy's middle goes. */
  plan(ctx, knobs) {
    const clip = ctx.clipboard;
    if (!clip || clip.error) return makePatch('Paste', 'Copy an area first.');
    const r = splice(ctx.terrain, clip, {
      at: knobs.at, turn: knobs.turn, mode: knobs.mode, margin: knobs.margin, ground: knobs.ground !== 'no',
      eligible: (t) => !ctx.isStrip(t) && !ctx.isWater(t),
    });
    if (r.error) return makePatch('Paste', `Not pasted: ${r.error}`);
    const p = makePatch('Paste', '');
    p.mesh = { before: ctx.terrain, after: r.terrain, touchedTris: r.touchedTris, touchedPoints: r.touchedPoints, touchedWords: r.touchedWords, movedPoints: r.movedPoints };
    const s = r.stats;
    p.summary = `Pasted ${s.pieceTris.toLocaleString()} triangles exactly as copied, stitched in with ${s.stitchTris.toLocaleString()} new ones round the edge`
      + ` (replacing ${s.holeTris.toLocaleString()} here`
      + (s.addedTris ? `; ${s.addedTris.toLocaleString()} triangles and ${s.addedPoints.toLocaleString()} points added to the course` : '')
      + ').';
    p.selectAfter = r.region;
    return p;
  },
};
