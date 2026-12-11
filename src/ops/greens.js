// Green shaping: the designer's green tools for an APCD course.
//
// Every tool works inside the lassoed area and moves point heights only.
// Its effect fades to nothing at the area's edge (over "Blend at the edge"),
// so the ground round the area, and every seam along it, stays put. Greens
// in a Course Designer save are often coarse (3 to 6 ft between points), so
// by default the area is refined first, to "Refine first to", which splits
// long edges at their midpoints and leaves the ground's shape as it was.
//
// Tools:
//   tier         draw a line; the ground on its left (as drawn) rises by
//                Height, over a ramp Width wide centred on the line
//   ridge        draw a line; a ridge (Height > 0) or swale (< 0) along it
//   mound        click a spot; a round bump (or hollow) Radius wide
//   flatten      pull the area towards the plane through its edge
//   slant        tilt the area to one slope, falling towards a direction
//   naturalize   smooth out bumps and creases, keeping the overall shape

import { makePatch, groupPatch } from './patch.js';
import { refinePatch } from './refineMesh.js';
import { patchPoints, distanceFromRim, fitPlane } from '../mesh/topology.js';

const smooth = (t) => { const u = Math.max(0, Math.min(1, t)); return u * u * (3 - 2 * u); };
const num = (key, label, def, min, max, step, hint) => ({ key, label, type: 'number', default: () => def, min, max, step, hint });

const common = [
  num('fade', 'Blend at the edge (ft)', 6, 0, 60, 1, 'The edit fades to nothing over this far in from the area\'s edge.'),
  num('refine', 'Refine first to (ft, 0 = no)', 2, 0, 20, 0.5, 'Splits long edges in the area first so the shape has points to hold it.'),
];

/** Signed distance from (x, y) to an open polyline: left of the line as drawn is positive. */
function lineDistance(line, x, y) {
  let best = Infinity, sign = 1;
  for (let i = 0; i + 1 < line.length; i++) {
    const [ax, ay] = line[i], [bx, by] = line[i + 1];
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
    const d = Math.hypot(x - ax - t * dx, y - ay - t * dy);
    if (d < best) { best = d; sign = dx * (y - ay) - dy * (x - ax) >= 0 ? 1 : -1; }
  }
  return best * sign;
}

export const GREEN_TOOLS = [
  {
    id: 'tier', icon: '▤', label: 'Tier', input: 'line',
    help: 'Draw a line across the green. The ground on the left of the line (as you drew it) rises by Height, over a ramp Width wide; a negative Height drops it.',
    knobs: [num('height', 'Height (ft)', 1, -6, 6, 0.1), num('width', 'Ramp width (ft)', 4, 0.5, 30, 0.5), ...common],
    shape: ({ T, v, line, k }) => T.z[v] + k.height * smooth(lineDistance(line, T.x[v], T.y[v]) / k.width + 0.5),
  },
  {
    id: 'ridge', icon: '⌒', label: 'Ridge / swale', input: 'line',
    help: 'Draw a line. A ridge rises along it (or a swale sinks, with a negative Height), falling away over Width on each side.',
    knobs: [num('height', 'Height (ft)', 0.6, -4, 4, 0.1), num('width', 'Width each side (ft)', 6, 1, 40, 0.5), ...common],
    shape: ({ T, v, line, k }) => {
      const d = Math.abs(lineDistance(line, T.x[v], T.y[v])) / k.width;
      return T.z[v] + (d < 1 ? k.height * Math.cos((d * Math.PI) / 2) ** 2 : 0);
    },
  },
  {
    id: 'mound', icon: '◠', label: 'Mound / hollow', input: 'point',
    help: 'Click a spot. A round mound rises there (or a hollow, with a negative Height).',
    knobs: [num('height', 'Height (ft)', 1, -6, 6, 0.1), num('radius', 'Radius (ft)', 8, 1, 60, 0.5), ...common],
    shape: ({ T, v, point, k }) => {
      const d = Math.hypot(T.x[v] - point[0], T.y[v] - point[1]) / k.radius;
      return T.z[v] + (d < 1 ? k.height * Math.cos((d * Math.PI) / 2) ** 2 : 0);
    },
  },
  {
    id: 'flatten', icon: '▭', label: 'Flatten', input: 'area',
    help: 'Pulls the area towards the plane through its edge, by Strength.',
    knobs: [num('strength', 'Strength (0 to 1)', 1, 0, 1, 0.05), ...common],
    prepare: ({ T, rim }) => ({ plane: fitPlane(T, rim) }),
    shape: ({ T, v, k, prep }) => T.z[v] + (prep.plane.at(T.x[v], T.y[v]) - T.z[v]) * k.strength,
  },
  {
    id: 'slant', icon: '◿', label: 'Slant', input: 'area',
    help: 'Tilts the area to one even slope, falling towards a direction (0 = up the map, 90 = right), keeping its middle height.',
    knobs: [num('slope', 'Slope (%)', 2, 0, 10, 0.1), num('toward', 'Falls towards (degrees)', 180, 0, 359, 5), num('strength', 'Strength (0 to 1)', 1, 0, 1, 0.05), ...common],
    prepare: ({ T, all }) => {
      let mx = 0, my = 0, mz = 0;
      for (const v of all) { mx += T.x[v]; my += T.y[v]; mz += T.z[v]; }
      return { mx: mx / all.length, my: my / all.length, mz: mz / all.length };
    },
    shape: ({ T, v, k, prep }) => {
      const a = (k.toward * Math.PI) / 180, dx = Math.sin(a), dy = Math.cos(a);
      const want = prep.mz - (k.slope / 100) * ((T.x[v] - prep.mx) * dx + (T.y[v] - prep.my) * dy);
      return T.z[v] + (want - T.z[v]) * k.strength;
    },
  },
  {
    id: 'naturalize', icon: '≈', label: 'Naturalize', input: 'area',
    help: 'Smooths out bumps, creases and steps inside the area, keeping its overall shape.',
    knobs: [num('passes', 'Passes', 4, 1, 30, 1), num('strength', 'Strength (0 to 1)', 0.5, 0, 1, 0.05), ...common],
    prepare: ({ T, tris, all, k }) => {
      const nb = new Map();
      for (const t of tris) for (let i = 0; i < 3; i++) {
        const a = T.indices[3 * t + i], b = T.indices[3 * t + (i + 1) % 3];
        (nb.get(a) ?? nb.set(a, new Set()).get(a)).add(b);
        (nb.get(b) ?? nb.set(b, new Set()).get(b)).add(a);
      }
      let z = new Map(all.map((v) => [v, T.z[v]]));
      for (let p = 0; p < k.passes; p++) {
        const next = new Map(z);
        for (const v of all) {
          const n = nb.get(v); if (!n?.size) continue;
          let s = 0; for (const w of n) s += z.get(w) ?? T.z[w];
          next.set(v, z.get(v) + (s / n.size - z.get(v)) * k.strength);
        }
        z = next;
      }
      return { z };
    },
    shape: ({ v, prep }) => prep.z.get(v),
  },
];

/**
 * Plan one green tool on the selection.
 * @param input { line?: [x, y][], point?: [x, y] }
 */
export function planGreen(ctx, tool, k, input = {}) {
  if (!ctx.selection.size) return makePatch(tool.label, 'Lasso the green (or the part to shape) first.');
  if (tool.input === 'line' && !(input.line?.length >= 2)) return makePatch(tool.label, 'Draw a line on the map first.');
  if (tool.input === 'point' && !input.point) return makePatch(tool.label, 'Click a spot on the map first.');
  const parts = [];
  let T = ctx.terrain;
  let tris = [...ctx.selection];
  let note = '';
  if (k.refine > 0) {
    const { patch, result } = refinePatch(ctx, tris, { target: k.refine, flip: true });
    if (patch.mesh) {
      parts.push(patch);
      T = patch.mesh.after;
      tris = [...result.region];
      note = ` Refined first: ${patch.summary.split('.')[0].toLowerCase()}.`;
    }
  }
  // Seam strips and water stay as they are: their points count as the edge.
  // (Water and strips are told apart on the course as opened; refine only
  // appends triangles, so old ids still mean the same triangles.)
  const keep = (t) => t < ctx.terrain.triangleCount && (ctx.isLaidStrip(t) || ctx.isWater(t));
  const selected = tris;
  tris = tris.filter((t) => !keep(t));
  const inSet = new Set(tris);
  const { all, rim, inner } = patchPoints(T, tris, (t) => inSet.has(t));
  if (!inner.length) return makePatch(tool.label, 'The area has no points inside its edge to move. Lasso a bigger area or refine it.');
  const dist = distanceFromRim(T, tris, rim, inner);
  const prep = tool.prepare?.({ T, tris, all, rim, k }) ?? null;
  const p = makePatch(tool.label, '');
  let most = 0;
  for (const v of inner) {
    const w = k.fade > 0 ? smooth((dist.get(v) ?? 0) / k.fade) : 1;
    if (!w) continue;
    const want = tool.shape({ T, v, k, prep, line: input.line, point: input.point });
    const nz = T.z[v] + (want - T.z[v]) * w;
    if (!Number.isFinite(nz) || Math.abs(nz - T.z[v]) < 0.002) continue;
    p.z.points.push(v); p.z.from.push(T.z[v]); p.z.to.push(nz);
    most = Math.max(most, Math.abs(nz - T.z[v]));
  }
  p.summary = p.z.points.length
    ? `${tool.label}: ${p.z.points.length.toLocaleString()} points moved (up to ${most.toFixed(2)} ft), fading out at the area's edge.${note}`
    : `${tool.label}: nothing to move here.${note}`;
  p.selectAfter = selected;
  if (!parts.length) return p;
  parts.push(p);
  return groupPatch(tool.label, p.summary, parts);
}
