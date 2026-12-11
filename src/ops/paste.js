// Copy and paste an area: its shape (heights), and if asked its ground types.
//
// Copy keeps the selected triangles' corners, ground and outline. Paste puts
// that outline at a spot (turned if asked) and moves the points inside it:
//   follow the ground here: the copy's bumps and hollows, measured from the
//     plane through its own edge, laid on the plane through the target's
//     edge, so a green complex pasted on a hillside tilts with the hill;
//   same heights: the copy's heights, lifted or lowered so its edge meets
//     the ground here on average.
// A ring inside the outline blends into the ground around it. Only points
// move: a coarse target loses the copy's fine detail, so "refine target
// first" splits the target's long edges down to the copy's own spacing.
// Ground types go only onto triangles of a plain mapping on both sides
// (seam strips, cart paths and water are never repainted).

import { makePatch, groupPatch } from './patch.js';
import { Locator, cornersOf, insidePolygon, distanceToPolygon, trianglesInPolygon } from '../mesh/locate.js';
import { fitPlane } from '../mesh/topology.js';
import { refinePatch } from './refineMesh.js';

const smooth = (t) => t * t * (3 - 2 * t);

/** The clipboard for the selected area (or null). */
export function copyArea(ctx, outline) {
  const T = ctx.terrain;
  const tris = [...ctx.selection];
  if (!tris.length) return null;
  const corners = cornersOf(T, tris);
  const ground = tris.map((t) => (ctx.isLaidStrip(t) || ctx.isWater(t) ? null : [T.material[t], T.mapping[t]]));
  let cx = 0, cy = 0;
  for (const [x, y] of outline) { cx += x; cy += y; }
  cx /= outline.length; cy /= outline.length;
  // Typical edge length, for "refine target first".
  const lens = [];
  for (let i = 0; i < Math.min(tris.length, 4000); i++) {
    const o = 9 * i;
    lens.push(Math.hypot(corners[o] - corners[o + 3], corners[o + 1] - corners[o + 4]));
  }
  lens.sort((a, b) => a - b);
  const spacing = lens[lens.length >> 1] || 4;
  // The plane through the copy's own edge: the points on the selection's
  // boundary. "Follow the ground here" keeps only the bumps above or below it.
  const rimPts = new Set();
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      const n = T.across(t, k);
      if (n < 0 || !ctx.selection.has(n)) for (const v of T.edgePoints(t, k)) rimPts.add(v);
    }
  }
  const rim = [...rimPts].map((v) => [T.x[v], T.y[v], T.z[v]]);
  return { tris: tris.length, corners, ground, outline, center: [cx, cy], spacing, rimPlane: planeOf(rim), locator: new Locator(corners) };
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
    { key: 'blend', label: 'Blend ring at the edge (ft)', type: 'number', min: 0, max: 60, step: 1, default: () => 6 },
    { key: 'turn', label: 'Turn (degrees)', type: 'number', min: -180, max: 180, step: 5, default: () => 0 },
    { key: 'ground', label: 'Paste ground types too', type: 'select', options: [['no', 'No, shape only'], ['yes', 'Yes']], default: () => 'no' },
    { key: 'refine', label: 'Refine the target first', type: 'select', options: [['yes', "Yes, to the copy's spacing"], ['no', 'No']], default: () => 'yes' },
  ],

  /** knobs.at = [x, y] feet: where the copy's middle goes. */
  plan(ctx, knobs) {
    const clip = ctx.clipboard;
    if (!clip) return makePatch('Paste', 'Copy an area first.');
    const outline = placeOutline(clip, knobs.at, knobs.turn);
    const parts = [];
    let notes = '';
    if (knobs.refine === 'yes') {
      const area = trianglesInPolygon(ctx.terrain, outline);
      const { patch } = refinePatch(ctx, area, { target: Math.max(0.5, clip.spacing * 1.2), flip: true });
      if (patch.mesh) { parts.push(patch); notes = ` Target refined first: ${patch.summary.split('.')[0].toLowerCase()}.`; }
    }
    const T = parts.length ? parts[0].mesh.after : ctx.terrain;
    const a = (-knobs.turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
    const toSource = (x, y) => {
      const dx = x - knobs.at[0], dy = y - knobs.at[1];
      return [clip.center[0] + c * dx - s * dy, clip.center[1] + s * dx + c * dy];
    };
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const [x, y] of outline) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
    const inside = [], edgePts = [];
    for (let v = 0; v < T.pointCount; v++) {
      const x = T.x[v], y = T.y[v];
      if (x < x0 - 3 || x > x1 + 3 || y < y0 - 3 || y > y1 + 3) continue;
      const inPoly = insidePolygon(outline, x, y);
      const d = distanceToPolygon(outline, x, y);
      if (d <= 3) edgePts.push(v);
      if (inPoly) inside.push([v, d]);
    }
    const p = makePatch('Paste', '');
    if (edgePts.length < 3 || !inside.length) { p.summary = 'Nothing under the outline here.'; return p; }
    // Target plane from the ground along the outline; source plane through the
    // copy's own edge (taken at copy time).
    const tgt = fitPlane(T, edgePts);
    let offset = 0, n = 0;
    for (const v of edgePts) {
      const [sx, sy] = toSource(T.x[v], T.y[v]);
      offset += T.z[v] - clip.rimPlane(sx, sy); n++;
    }
    offset = n ? offset / n : 0;
    const src = clip.rimPlane;
    let moved = 0, most = 0;
    for (const [v, d] of inside) {
      const [sx, sy] = toSource(T.x[v], T.y[v]);
      const hit = clip.locator.at(sx, sy);
      if (!hit) continue;
      const want = knobs.mode === 'absolute' ? hit.z + offset : tgt.at(T.x[v], T.y[v]) + (hit.z - src(sx, sy));
      const w = knobs.blend > 0 ? smooth(Math.min(1, d / knobs.blend)) : 1;
      const nz = T.z[v] + (want - T.z[v]) * w;
      if (Math.abs(nz - T.z[v]) < 0.002) continue;
      p.z.points.push(v); p.z.from.push(T.z[v]); p.z.to.push(nz);
      moved++; most = Math.max(most, Math.abs(nz - T.z[v]));
    }
    let painted = 0;
    if (knobs.ground === 'yes') {
      const isOrig = (t) => t < ctx.terrain.triangleCount;
      for (const t of trianglesInPolygon(T, outline)) {
        if (isOrig(t) && (ctx.isLaidStrip(t) || ctx.isWater(t))) continue;
        const i = T.indices;
        const mx = (T.x[i[3 * t]] + T.x[i[3 * t + 1]] + T.x[i[3 * t + 2]]) / 3, my = (T.y[i[3 * t]] + T.y[i[3 * t + 1]] + T.y[i[3 * t + 2]]) / 3;
        const [sx, sy] = toSource(mx, my);
        const hit = clip.locator.at(sx, sy);
        const g = hit && clip.ground[hit.t];
        if (!g || (T.material[t] === g[0] && T.mapping[t] === g[1])) continue;
        p.ground.tris.push(t); p.ground.from.push([T.material[t], T.mapping[t]]); p.ground.to.push(g);
        painted++;
      }
    }
    p.summary = `${moved.toLocaleString()} points moved (up to ${most.toFixed(1)} ft)` + (painted ? `, ${painted.toLocaleString()} triangles repainted` : '') + `.${notes}`;
    if (!parts.length) return p;
    parts.push(p);
    return groupPatch('Paste', p.summary, parts);
  },
};

function planeOf(pts) {
  if (pts.length < 3) { const z = pts.length ? pts.reduce((s, p) => s + p[2], 0) / pts.length : 0; return () => z; }
  const T = { x: pts.map((p) => p[0]), y: pts.map((p) => p[1]), z: pts.map((p) => p[2]) };
  const pl = fitPlane(T, pts.map((_, i) => i));
  return (x, y) => pl.at(x, y);
}
