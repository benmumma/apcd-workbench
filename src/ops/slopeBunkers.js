// Sloping bunkers: dig each bunker into a pit with a tilted floor and steep
// faces, like real ones, instead of a flat sheet at lip height.
//
// A bunker is a connected patch of the chosen sand types. Its rim points
// (shared with the lip or the surrounding grass) never move, so the lip and
// every edge APCD drew stay exactly where they were. Inner points move down:
//   floor  = the plane through the rim, minus the depth, rising away from
//            the nearest green by "floor rise" percent (a greenside bunker
//            is deep under its green-side face and shallow at the back,
//            where a player walks in);
//   face   = from the rim to the floor over the face width; the face that
//            looks at the green is narrower, so it stands steeper.
// No point drops more than twice the depth, and sand areas bigger than the
// size limit (waste areas) are left alone unless clicked on the map.
// A point already below the floor stays where it is. Running it again
// steepens the faces a little more, never below the floor. Only points that already exist move: a bunker drawn
// with no inner points is reported, not changed.

import { makePatch } from './patch.js';
import { patches, patchPoints, fitPlane, distanceFromRim } from '../mesh/topology.js';

const smooth = (t) => t * t * (3 - 2 * t);

function areaOf(terrain, tris) {
  const { x, y, indices: I } = terrain;
  let a = 0;
  for (const t of tris) {
    const p = I[3 * t], q = I[3 * t + 1], r = I[3 * t + 2];
    a += Math.abs((x[q] - x[p]) * (y[r] - y[p]) - (x[r] - x[p]) * (y[q] - y[p])) / 2;
  }
  return a;
}

export default {
  id: 'slope-bunkers',
  label: 'Sloping bunkers',
  help: 'Dig bunkers into pits: tilted floor, steep face toward the green, lip untouched. Click bunkers on the map to do only those.',
  knobs: [
    { key: 'sand', label: 'Bunker sand types', type: 'types', default: (ctx) => ctx.typesOf('sand', { own: true }) },
    { key: 'depth', label: 'Depth below the lip (ft)', type: 'number', min: 0, max: 8, step: 0.25, default: () => 1.5 },
    { key: 'rise', label: 'Floor rise away from the green (%)', type: 'number', min: 0, max: 30, step: 1, default: () => 6 },
    { key: 'maxArea', label: 'Skip sand areas bigger than (sq ft)', type: 'number', min: 500, max: 200000, step: 500, default: () => 8000 },
    { key: 'face', label: 'Face width, back (ft)', type: 'number', min: 0.5, max: 20, step: 0.5, default: () => 4 },
    { key: 'front', label: 'Face width, green side (ft)', type: 'number', min: 0.25, max: 20, step: 0.25, default: () => 1.5 },
  ],
  usesPicks: true,

  plan(ctx, knobs, picks = new Set()) {
    const { terrain, holes } = ctx;
    const sand = new Set(knobs.sand);
    const p = makePatch(this.label, '');
    if (!sand.size) { p.summary = 'Pick at least one sand type.'; return p; }
    const inSet = (t) => sand.has(terrain.material[t]);
    const greens = holes.map((h) => h.green).filter((g) => g && (g[0] || g[1]));
    let dug = 0, coarse = 0, big = 0, deepest = 0;

    for (const tris of patches(terrain, inSet)) {
      const picked = picks.size && tris.some((t) => picks.has(t));
      if (picks.size && !picked) continue;
      if (!picked && areaOf(terrain, tris) > knobs.maxArea) { big++; continue; }
      const { rim, inner } = patchPoints(terrain, tris, inSet);
      if (!inner.length || rim.length < 3) { coarse++; continue; }
      const plane = fitPlane(terrain, rim);
      // Toward the nearest green, seen from the bunker's middle.
      let gx = 0, gy = 0;
      if (greens.length) {
        let best = Infinity;
        for (const g of greens) {
          const d = Math.hypot(g[0] - plane.mx, g[1] - plane.my);
          if (d < best) { best = d; gx = g[0] - plane.mx; gy = g[1] - plane.my; }
        }
        const l = Math.hypot(gx, gy) || 1; gx /= l; gy /= l;
      }
      const dist = distanceFromRim(terrain, tris, rim, inner);
      const rise = knobs.rise / 100;
      let moved = false;
      for (const v of inner) {
        const x = terrain.x[v], y = terrain.y[v], z = terrain.z[v];
        const dx = x - plane.mx, dy = y - plane.my;
        const along = dx * gx + dy * gy;
        const floor = plane.at(x, y) - knobs.depth - rise * along;
        const r = Math.hypot(dx, dy) || 1;
        const facing = Math.max(0, along / r); // 1 on the green side
        const width = knobs.face + (knobs.front - knobs.face) * facing;
        const t = smooth(Math.min(1, dist.get(v) / Math.max(0.1, width)));
        const target = Math.max(z - 2 * knobs.depth, Math.min(z, floor));
        const nz = z + (target - z) * t;
        if (Math.abs(nz - z) < 0.005) continue;
        p.z.points.push(v); p.z.from.push(z); p.z.to.push(nz);
        deepest = Math.max(deepest, z - nz);
        moved = true;
      }
      if (moved) dug++;
    }
    p.summary = `${dug} bunker${dug === 1 ? '' : 's'} shaped, ${p.z.points.length.toLocaleString()} points moved (up to ${deepest.toFixed(1)} ft).`
      + (big ? ` ${big} sand area${big === 1 ? '' : 's'} over ${knobs.maxArea.toLocaleString()} sq ft left alone (click one on the map to shape it anyway).` : '')
      + (coarse ? ` ${coarse} too coarse to shape (no inner points): add points inside them in APCD first.` : '');
    return p;
  },
};
