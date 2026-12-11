// Pins: move, add and remove a hole's pin positions, and read the green
// round each one.
//
// The course header (`header` v15) keeps 18 pin slots per hole: x, y, z
// feet and a u32 the tool leaves as it is. Moving a pin writes its three
// numbers; the height comes from the ground under the new spot (the green's
// own triangle where the mesh overlaps itself). Nothing else in the file
// changes, and the save check holds it to that.

import { makePatch } from './patch.js';

/** Is a triangle green ground? */
export function greenTest(session) {
  const green = new Set(session.types.filter((t) => t.ground === 'green').map((t) => t.index));
  return (t) => green.has(session.terrain.material[t]);
}

/** Steepest slope of a triangle, in percent. */
export function slopeOf(T, t) {
  const I = T.indices, a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
  const ux = T.x[b] - T.x[a], uy = T.y[b] - T.y[a], uz = T.z[b] - T.z[a];
  const vx = T.x[c] - T.x[a], vy = T.y[c] - T.y[a], vz = T.z[c] - T.z[a];
  const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
  return nz ? (100 * Math.hypot(nx, ny)) / Math.abs(nz) : Infinity;
}

/**
 * Green slopes as a golfer reads them: the plane through the green's points
 * within `radius` feet (a single triangle's tilt is too jumpy to read).
 * Cached per terrain and edit.
 * @returns {{ at(x, y): number|null, byTri: Map<number, number> }}
 */
export function greenSlopes(session, radius = 6) {
  const T = session.terrain;
  if (session._slopes?.terrain === T && session._slopes.stamp === session.stamp) return session._slopes.field;
  const isGreen = greenTest(session), I = T.indices;
  const pts = new Set(), tris = [];
  for (let t = 0; t < T.triangleCount; t++) if (isGreen(t)) { tris.push(t); for (let j = 0; j < 3; j++) pts.add(I[3 * t + j]); }
  const grid = new Map(), cell = radius;
  const keyOf = (x, y) => `${Math.floor(x / cell)},${Math.floor(y / cell)}`;
  for (const v of pts) { const k = keyOf(T.x[v], T.y[v]); (grid.get(k) ?? grid.set(k, []).get(k)).push(v); }
  const at = (x, y) => {
    const cx = Math.floor(x / cell), cy = Math.floor(y / cell);
    const near = [];
    for (let j = cy - 1; j <= cy + 1; j++) for (let i = cx - 1; i <= cx + 1; i++) {
      for (const v of grid.get(`${i},${j}`) ?? []) if (Math.hypot(T.x[v] - x, T.y[v] - y) <= radius) near.push(v);
    }
    if (near.length < 3) return null;
    let mx = 0, my = 0, mz = 0;
    for (const v of near) { mx += T.x[v]; my += T.y[v]; mz += T.z[v]; }
    mx /= near.length; my /= near.length; mz /= near.length;
    let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
    for (const v of near) {
      const dx = T.x[v] - mx, dy = T.y[v] - my, dz = T.z[v] - mz;
      xx += dx * dx; xy += dx * dy; yy += dy * dy; xz += dx * dz; yz += dy * dz;
    }
    const det = xx * yy - xy * xy;
    if (Math.abs(det) < 1e-9) return null;
    const a = (xz * yy - yz * xy) / det, b = (yz * xx - xz * xy) / det;
    return 100 * Math.hypot(a, b);
  };
  const byTri = new Map();
  for (const t of tris) {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    const sl = at((T.x[a] + T.x[b] + T.x[c]) / 3, (T.y[a] + T.y[b] + T.y[c]) / 3);
    byTri.set(t, sl ?? slopeOf(T, t));
  }
  const field = { at, byTri };
  session._slopes = { terrain: T, stamp: session.stamp, field };
  return field;
}

/** The triangle under a spot and the ground height there (greens first, then the highest). */
export function groundAt(session, x, y) {
  const T = session.terrain, I = T.indices, isGreen = greenTest(session);
  let best = null;
  for (let t = 0; t < T.triangleCount; t++) {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    const ax = T.x[a], ay = T.y[a], bx = T.x[b], by = T.y[b], cx = T.x[c], cy = T.y[c];
    if (x < Math.min(ax, bx, cx) || x > Math.max(ax, bx, cx) || y < Math.min(ay, by, cy) || y > Math.max(ay, by, cy)) continue;
    const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
    if (Math.abs(d) < 1e-9) continue;
    const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d, l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d, l3 = 1 - l1 - l2;
    if (l1 < -1e-6 || l2 < -1e-6 || l3 < -1e-6) continue;
    const z = l1 * T.z[a] + l2 * T.z[b] + l3 * T.z[c];
    const green = isGreen(t);
    if (!best || (green && !best.green) || (green === best.green && z > best.z)) best = { t, z, green };
  }
  return best;
}

/** Slope under a pin and how far it is from the green's edge. */
export function pinReport(session, p) {
  const hit = groundAt(session, p[0], p[1]);
  if (!hit) return { slope: null, edge: null, green: false };
  const T = session.terrain, isGreen = greenTest(session);
  const slope = hit.green ? greenSlopes(session).at(p[0], p[1]) ?? slopeOf(T, hit.t) : slopeOf(T, hit.t);
  if (!hit.green) return { slope, edge: null, green: false };
  // The green's triangles joined to this one, and its edge.
  const seen = new Set([hit.t]), list = [hit.t];
  let edge = Infinity;
  for (let i = 0; i < list.length && list.length < 40000; i++) {
    const t = list[i];
    for (let k = 0; k < 3; k++) {
      const n = T.across(t, k);
      if (n >= 0 && isGreen(n)) { if (!seen.has(n)) { seen.add(n); list.push(n); } continue; }
      const [a, b] = T.edgePoints(t, k);
      const ax = T.x[a], ay = T.y[a], dx = T.x[b] - ax, dy = T.y[b] - ay, l = dx * dx + dy * dy;
      const u = l ? Math.max(0, Math.min(1, ((p[0] - ax) * dx + (p[1] - ay) * dy) / l)) : 0;
      edge = Math.min(edge, Math.hypot(p[0] - ax - u * dx, p[1] - ay - u * dy));
    }
  }
  return { slope, edge: Number.isFinite(edge) ? edge : null, green: true };
}

/** A patch that puts pin `slot` of hole `hole` (0-based) at a spot, or clears it (at = null). */
export function pinPatch(session, hole, slot, at) {
  const h = session.holes[hole];
  const s = h?.pinSlots?.[slot];
  if (!s || !session.header) return makePatch('Pin', 'This course has no pin slots the tool can edit.');
  let to = null;
  if (at) {
    const hit = groundAt(session, at[0], at[1]);
    if (!hit) return makePatch('Pin', 'There is no ground there.');
    to = [Math.fround(at[0]), Math.fround(at[1]), Math.fround(hit.z)];
  }
  const p = makePatch('Pin', '');
  p.pins.push({ hole, slot, at: s.at, from: s.p ? [...s.p] : null, to });
  const name = `Hole ${h.number}, pin ${slot + 1}`;
  p.summary = !to ? `${name} removed.` : s.p ? `${name} moved ${Math.hypot(to[0] - s.p[0], to[1] - s.p[1]).toFixed(1)} ft.` : `${name} added.`;
  if (to) {
    const r = pinReport(session, to);
    if (!r.green) p.summary += ' It is not on a green.';
  }
  return p;
}

/** Green slope bands for the shader: [upper limit %, color, label]. */
export const SLOPE_BANDS = [
  [2, [40, 90, 200], 'under 2%'],
  [3, [40, 170, 160], '2–3%'],
  [4, [120, 200, 60], '3–4%'],
  [5, [240, 200, 40], '4–5%'],
  [7, [240, 120, 30], '5–7%'],
  [Infinity, [210, 40, 40], 'over 7%'],
];

export function slopeColor(slope) {
  for (const [limit, color] of SLOPE_BANDS) if (slope < limit) return color;
  return SLOPE_BANDS[SLOPE_BANDS.length - 1][1];
}
