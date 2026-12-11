// Mesh splice: carry a copied piece of mesh somewhere else, exactly.
//
// Copy keeps the piece's own points, triangles, edge bits (sharpness,
// creases) and ground. Paste cuts a hole in the target under the piece plus
// a thin ring round it, drops the piece in unchanged (moved, turned, and
// lifted onto the ground there), and fills the ring between the piece's edge
// and the hole's edge with new triangles: the stitch.
//
// The rest of the file keeps its numbering: the hole's triangles and inner
// points are reused for the new ones (a disk with the same edge and the same
// number of inner points always has the same number of triangles), and only
// what is left over is added at the end. When the piece has fewer points
// than the hole had inside, the spare points go into the stitch as midpoints
// of its longest edges, which keeps every surface exactly where it was.

import { Terrain, BORDER } from '../crz/terrain.js';
import { fanOf, fanField, shouldFlip, MAX_TRIANGLES } from './refine.js';
import { Locator, cornersOf, insidePolygon, distanceToPolygon } from './locate.js';

const HI = 0x70000000; // sharpness and crease bits of a word
const KEY = 2 ** 23;
const key = (a, b) => a * KEY + b;

/** +1 when triangles run counter-clockwise seen from above, -1 when clockwise. */
export function windingOf(T) {
  const I = T.indices;
  for (let t = 0; t < T.triangleCount; t++) {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    const s = (T.x[b] - T.x[a]) * (T.y[c] - T.y[a]) - (T.y[b] - T.y[a]) * (T.x[c] - T.x[a]);
    if (Math.abs(s) > 1e-6) return Math.sign(s);
  }
  return 1;
}

/** Triangles round point v (walking the fan through the neighbour words). */
function trianglesAround(T, v) {
  const f = T.fan[v];
  const start = (f & 0xffff) | (((f >>> 16) & 15) << 16);
  if (start >= T.triangleCount) return [];
  return fanOf(T, v, start, T.indices);
}

/** Boundary edges of a triangle set: [a, b, t, k, n] with a -> b as in t. */
function boundaryOf(T, S) {
  const out = [];
  for (const t of S) {
    for (let k = 0; k < 3; k++) {
      const n = T.across(t, k);
      if (n < 0 || !S.has(n)) {
        const [a, b] = T.edgePoints(t, k);
        out.push([a, b, t, k, n]);
      }
    }
  }
  return out;
}

/**
 * Grow a triangle set into a disk: one edge loop, no islands, no pinches.
 * Only triangles `eligible` allows are added. Mutates S.
 * @returns {{ loop: number[], edges: Map<number, number[]> } | { error: string }}
 */
function makeDisk(T, S, eligible, what) {
  for (let round = 0; round < 60; round++) {
    if (!S.size) return { error: `nothing ${what}` };
    const edges = boundaryOf(T, S);
    // Islands: triangles outside S that S closes round.
    const seen = new Set();
    const limit = 4 * S.size + 500;
    let grew = false;
    for (const [, , , , n0] of edges) {
      if (n0 < 0 || seen.has(n0)) continue;
      const comp = [n0];
      seen.add(n0);
      let outside = false;
      for (let i = 0; i < comp.length; i++) {
        const t = comp[i];
        for (let k = 0; k < 3; k++) {
          const n = T.across(t, k);
          if (n < 0) { outside = true; continue; }
          if (S.has(n) || seen.has(n)) continue;
          seen.add(n); comp.push(n);
        }
        if (comp.length > limit) { outside = true; break; }
      }
      if (outside) continue;
      const bad = comp.find((t) => !eligible(t));
      if (bad != null) return { error: `${what} closes round ground this tool can't move (water or a laid path strip)` };
      for (const t of comp) S.add(t);
      grew = true;
    }
    if (grew) continue;
    // Pinches: a point the edge passes through twice.
    const out = new Map();
    for (const e of edges) (out.get(e[0]) ?? out.set(e[0], []).get(e[0])).push(e);
    let pinched = false;
    for (const [v, list] of out) {
      if (list.length < 2) continue;
      for (const t of trianglesAround(T, v)) {
        if (S.has(t)) continue;
        if (!eligible(t)) return { error: `${what} pinches at ground this tool can't move (water or a laid path strip)` };
        S.add(t); pinched = true;
      }
    }
    if (pinched) continue;
    // One loop?
    const next = new Map();
    for (const e of edges) next.set(e[0], e);
    const loop = [];
    let v = edges[0][0];
    for (let i = 0; i <= edges.length; i++) {
      loop.push(v);
      v = next.get(v)[1];
      if (v === edges[0][0]) break;
    }
    if (loop.length !== edges.length) return { error: `${what} is not one piece with one edge` };
    return { loop, edges: next };
  }
  return { error: `${what} has too ragged an edge` };
}

/** True when a closed loop of points never crosses itself seen from above. */
function loopIsSimple(xs, ys, loop) {
  const n = loop.length;
  const bx = (i) => { const a = loop[i], b = loop[(i + 1) % n]; return [Math.min(xs(a), xs(b)), Math.max(xs(a), xs(b)), Math.min(ys(a), ys(b)), Math.max(ys(a), ys(b))]; };
  const boxes = loop.map((_, i) => bx(i));
  for (let i = 0; i < n; i++) {
    const [ax0, ax1, ay0, ay1] = boxes[i];
    for (let j = i + 2; j < n; j++) {
      if (i === 0 && j === n - 1) continue;
      const [bx0, bx1, by0, by1] = boxes[j];
      if (bx0 > ax1 || bx1 < ax0 || by0 > ay1 || by1 < ay0) continue;
      const a = loop[i], b = loop[(i + 1) % n], c = loop[j], d = loop[(j + 1) % n];
      if (segmentsCross(xs(a), ys(a), xs(b), ys(b), xs(c), ys(c), xs(d), ys(d))) return false;
    }
  }
  return true;
}

/**
 * Seams in a Course Designer mesh are laid as strips folded over the ground
 * (seen from above their triangles overlap). An edge loop through them
 * crosses itself, so a copy or a hole takes in every fold its edge touches.
 * A fold that runs on and on (a fairway's edge seam) is 'long'.
 * @returns 'same' | 'grew' | 'blocked' | 'long'
 */
function swallowFolds(T, S, eligible, cap = Infinity) {
  const W = windingOf(T), I = T.indices;
  const folded = (t) => {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    return W * ((T.x[b] - T.x[a]) * (T.y[c] - T.y[a]) - (T.y[b] - T.y[a]) * (T.x[c] - T.x[a])) <= 1e-4;
  };
  let grew = false, long = false;
  const skip = new Set();
  for (const [, , t, , n0] of boundaryOf(T, S)) {
    if (n0 < 0 || S.has(n0) || skip.has(n0) || !(folded(t) || folded(n0))) continue;
    // The fold this edge touches, taken whole, unless it runs on and on.
    const comp = new Set([n0]);
    const stack = [n0];
    let ok = eligible(n0);
    while (stack.length && ok && comp.size <= cap) {
      const u = stack.pop();
      for (let k = 0; k < 3; k++) {
        const n = T.across(u, k);
        if (n < 0 || S.has(n) || comp.has(n) || !folded(n)) continue;
        if (!eligible(n)) { ok = false; break; }
        comp.add(n); stack.push(n);
      }
    }
    if (!ok || comp.size > cap) { long = true; for (const u of comp) skip.add(u); continue; }
    for (const u of comp) S.add(u);
    grew = true;
  }
  return grew ? 'grew' : long ? 'long' : 'same';
}

/** Add one ring of neighbouring triangles (those `eligible` allows). */
function growRing(T, S, eligible) {
  for (const e of boundaryOf(T, S)) if (e[4] >= 0 && eligible(e[4])) S.add(e[4]);
}

/** Folded seen from above (a seam laid over the ground). */
function isFolded(T, t, W) {
  const I = T.indices, a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
  return W * ((T.x[b] - T.x[a]) * (T.y[c] - T.y[a]) - (T.y[b] - T.y[a]) * (T.x[c] - T.x[a])) <= 1e-4;
}

/** The largest piece of a triangle set joined edge to edge without crossing a fold. */
function largestPiece(T, S) {
  const W = windingOf(T);
  const seen = new Set();
  let best = [];
  for (const t0 of S) {
    if (seen.has(t0) || isFolded(T, t0, W)) continue;
    const comp = [t0];
    seen.add(t0);
    for (let i = 0; i < comp.length; i++) {
      for (let k = 0; k < 3; k++) {
        const n = T.across(comp[i], k);
        if (n >= 0 && S.has(n) && !seen.has(n) && !isFolded(T, n, W)) { seen.add(n); comp.push(n); }
      }
    }
    if (comp.length > best.length) best = comp;
  }
  return new Set(best);
}

function planeThrough(xs, ys, zs) {
  const n = xs.length;
  let mx = 0, my = 0, mz = 0;
  for (let i = 0; i < n; i++) { mx += xs[i]; my += ys[i]; mz += zs[i]; }
  mx /= n; my /= n; mz /= n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (let i = 0; i < n; i++) {
    const dx = xs[i] - mx, dy = ys[i] - my, dz = zs[i] - mz;
    xx += dx * dx; xy += dx * dy; yy += dy * dy; xz += dx * dz; yz += dy * dz;
  }
  const det = xx * yy - xy * xy;
  const a = Math.abs(det) > 1e-9 ? (xz * yy - yz * xy) / det : 0;
  const b = Math.abs(det) > 1e-9 ? (yz * xx - xz * xy) / det : 0;
  return (x, y) => mz + a * (x - mx) + b * (y - my);
}

/**
 * Copy a piece of mesh.
 * @param tris the selected triangles
 * @param eligible triangles that can be copied (not water, not laid path strips)
 * @returns the clipboard, or { error }
 */
export function extractCopy(T, tris, eligible) {
  let S = new Set([...tris].filter(eligible));
  if (!S.size) return { error: 'Nothing that can be copied is selected (water and laid path strips stay put).' };
  S = largestPiece(T, S);
  // The edge must not fold over itself seen from above (steep bunker faces
  // can): grow the area a ring at a time until it doesn't.
  // Seams are taken whole where the edge touches them (a bunker's lip
  // comes along with its bunker); long ones (a fairway's edge) are cut.
  let disk, grown = 0;
  const selStart = S.size;
  for (;;) {
    disk = makeDisk(T, S, eligible, 'The selection');
    if (disk.error) return { error: `${disk.error}. Lasso a simpler area.` };
    if (swallowFolds(T, S, eligible, 2 * selStart + 3000) !== 'grew' || ++grown > 30) break;
  }
  disk = makeDisk(T, S, eligible, 'The selection');
  if (disk.error) return { error: `${disk.error}. Lasso a simpler area.` };
  if (!loopIsSimple((v) => T.x[v], (v) => T.y[v], disk.loop)) {
    return { error: "The selection's edge crosses a long seam (a fairway, green or tee edge), which the Designer lays folded over the ground. Lasso round the whole feature, or keep the edge on one kind of ground." };
  }
  const list = [...S].sort((a, b) => a - b);
  const local = new Map();
  const px = [], py = [], pz = [], pe = [];
  const at = (v) => {
    let i = local.get(v);
    if (i == null) {
      i = px.length; local.set(v, i);
      px.push(T.x[v]); py.push(T.y[v]); pz.push(T.z[v]); pe.push(T.extra[2 * v], T.extra[2 * v + 1]);
    }
    return i;
  };
  const nt = list.length;
  const I = new Int32Array(3 * nt), hi = new Uint32Array(3 * nt);
  const mat = new Uint16Array(nt), map = new Uint32Array(nt), spare = new Uint16Array(nt), ids = new Uint32Array(4 * nt);
  list.forEach((t, i) => {
    for (let j = 0; j < 3; j++) I[3 * i + j] = at(T.indices[3 * t + j]);
    for (let k = 0; k < 3; k++) hi[3 * i + k] = T.words[3 * t + k] & HI;
    mat[i] = T.material[t]; map[i] = T.mapping[t]; spare[i] = T.spare[t];
    if (T.meshIds) for (let j = 0; j < 4; j++) ids[4 * i + j] = T.meshIds.tris[4 * t + j];
  });
  const loop = disk.loop.map((v) => local.get(v));
  let cx = 0, cy = 0;
  for (let i = 0; i < px.length; i++) { cx += px[i]; cy += py[i]; }
  cx /= px.length; cy /= px.length;
  const lens = [];
  for (let i = 0; i < Math.min(nt, 5000); i++) {
    const a = I[3 * i], b = I[3 * i + 1];
    lens.push(Math.hypot(px[a] - px[b], py[a] - py[b]));
  }
  lens.sort((a, b) => a - b);
  const rimPlane = planeThrough(loop.map((i) => px[i]), loop.map((i) => py[i]), loop.map((i) => pz[i]));
  return {
    kind: 'mesh', winding: windingOf(T), grown,
    tris: nt, points: px.length, px, py, pz, pe, I, hi, mat, map, spare, ids, loop,
    outline: loop.map((i) => [px[i], py[i]]), center: [cx, cy],
    spacing: lens[lens.length >> 1] || 4, rimPlane,
    area: Math.abs(loop.reduce((s, i, j) => { const n = loop[(j + 1) % loop.length]; return s + px[i] * py[n] - px[n] * py[i]; }, 0)) / 2,
  };
}

/** The copy's points moved to a spot and turned. */
export function placePoints(clip, at, turn) {
  const a = (turn * Math.PI) / 180, c = Math.cos(a), s = Math.sin(a);
  const n = clip.px.length, X = new Float64Array(n), Y = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dx = clip.px[i] - clip.center[0], dy = clip.py[i] - clip.center[1];
    X[i] = at[0] + c * dx - s * dy; Y[i] = at[1] + s * dx + c * dy;
  }
  return { X, Y };
}

const cross = (ax, ay, bx, by, cx, cy) => (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);

function segmentsCross(ax, ay, bx, by, cx, cy, dx, dy) {
  const d1 = cross(cx, cy, dx, dy, ax, ay), d2 = cross(cx, cy, dx, dy, bx, by);
  const d3 = cross(ax, ay, bx, by, cx, cy), d4 = cross(ax, ay, bx, by, dx, dy);
  return ((d1 > 0 && d2 < 0) || (d1 < 0 && d2 > 0)) && ((d3 > 0 && d4 < 0) || (d3 < 0 && d4 > 0));
}

function triangleTouchesPolygon(tx, ty, poly) {
  // A polygon corner inside the triangle, or an edge crossing.
  const inTri = (x, y) => {
    const s1 = cross(tx[0], ty[0], tx[1], ty[1], x, y), s2 = cross(tx[1], ty[1], tx[2], ty[2], x, y), s3 = cross(tx[2], ty[2], tx[0], ty[0], x, y);
    return (s1 >= 0 && s2 >= 0 && s3 >= 0) || (s1 <= 0 && s2 <= 0 && s3 <= 0);
  };
  for (const [x, y] of poly) if (inTri(x, y)) return true;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    for (let k = 0; k < 3; k++) {
      const k2 = (k + 1) % 3;
      if (segmentsCross(tx[k], ty[k], tx[k2], ty[k2], poly[j][0], poly[j][1], poly[i][0], poly[i][1])) return true;
    }
  }
  return false;
}

/**
 * Triangulate the ring between an outer loop and an inner loop (both point
 * index arrays into X, Y; outer counter-clockwise, inner clockwise). Joins
 * the inner loop to the outer one with a bridge, then clips ears.
 * @returns {number[][]|null} counter-clockwise triangles
 */
function triangulateRing(X, Y, outer, inner) {
  // Bridge from the inner point furthest right to the nearest outer point it can see.
  let iM = 0;
  for (let i = 1; i < inner.length; i++) if (X[inner[i]] > X[inner[iM]] || (X[inner[i]] === X[inner[iM]] && Y[inner[i]] < Y[inner[iM]])) iM = i;
  const M = inner[iM];
  const order = outer.map((v, i) => [Math.hypot(X[v] - X[M], Y[v] - Y[M]), i]).sort((a, b) => a[0] - b[0]);
  const clear = (P) => {
    for (const ring of [outer, inner]) {
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        const a = ring[j], b = ring[i];
        if (a === P || b === P || a === M || b === M) continue;
        if (segmentsCross(X[M], Y[M], X[P], Y[P], X[a], Y[a], X[b], Y[b])) return false;
      }
    }
    const mx = X[M] + (X[P] - X[M]) * 0.5, my = Y[M] + (Y[P] - Y[M]) * 0.5;
    const poly = (ring) => ring.map((v) => [X[v], Y[v]]);
    return insidePolygon(poly(outer), mx, my) && !insidePolygon(poly(inner), mx, my);
  };
  let iP = -1;
  for (const [, i] of order) if (clear(outer[i])) { iP = i; break; }
  if (iP < 0) return null;
  const poly = [...outer.slice(0, iP + 1), ...inner.slice(iM), ...inner.slice(0, iM + 1), outer[iP], ...outer.slice(iP + 1)];
  return earClip(X, Y, poly);
}

/**
 * Zip two loops (both counter-clockwise) into a strip of triangles, each
 * taking one edge of either loop, always along the shorter diagonal.
 * Works whatever the loops look like from above.
 */
function zipRings(X, Y, outer, piece) {
  const n = outer.length, m = piece.length;
  const d = (a, b) => Math.hypot(X[a] - X[b], Y[a] - Y[b]);
  let j0 = 0;
  for (let j = 1; j < m; j++) if (d(outer[0], piece[j]) < d(outer[0], piece[j0])) j0 = j;
  // Walk both loops by the share of their length gone round, so neither
  // side's points pile into fans.
  const share = (loop, start) => {
    const L = loop.length, cum = new Float64Array(L + 1);
    for (let i = 0; i < L; i++) cum[i + 1] = cum[i] + d(loop[(start + i) % L], loop[(start + i + 1) % L]);
    const total = cum[L] || 1;
    return cum.map((c) => c / total);
  };
  const so = share(outer, 0), sp = share(piece, j0);
  const out = [];
  let ci = 0, cj = 0;
  while (ci < n || cj < m) {
    const oa = outer[ci % n], ob = outer[(ci + 1) % n], pa = piece[(j0 + cj) % m], pb = piece[(j0 + cj + 1) % m];
    const takeOuter = cj >= m || (ci < n && so[ci + 1] <= sp[cj + 1]);
    if (takeOuter) { out.push([oa, ob, pa]); ci++; } else { out.push([oa, pb, pa]); cj++; }
  }
  out.zipped = true;
  return out;
}

function earClip(X, Y, poly) {
  const n = poly.length;
  const prev = new Int32Array(n), next = new Int32Array(n);
  for (let i = 0; i < n; i++) { prev[i] = (i + n - 1) % n; next[i] = (i + 1) % n; }
  const alive = new Uint8Array(n).fill(1);
  const out = [];
  const area = (a, b, c) => cross(X[poly[a]], Y[poly[a]], X[poly[b]], Y[poly[b]], X[poly[c]], Y[poly[c]]);
  let strict = false;
  const isEar = (p) => {
    const a = prev[p], c = next[p];
    if (area(a, p, c) <= 1e-9) return false;
    const va = poly[a], vb = poly[p], vc = poly[c];
    const ax = X[va], ay = Y[va], bx = X[vb], by = Y[vb], cx = X[vc], cy = Y[vc];
    for (let q = next[c]; q !== a; q = next[q]) {
      const v = poly[q];
      if (v === va || v === vb || v === vc) continue;
      const x = X[v], y = Y[v];
      const e = strict ? 1e-9 : 0;
      if (cross(ax, ay, bx, by, x, y) >= e && cross(bx, by, cx, cy, x, y) >= e && cross(cx, cy, ax, ay, x, y) >= e) return false;
    }
    return true;
  };
  let count = n, p = 0, miss = 0;
  while (count > 3) {
    if (isEar(p)) {
      const a = prev[p], c = next[p];
      out.push([poly[a], poly[p], poly[c]]);
      next[a] = c; prev[c] = a; alive[p] = 0; count--;
      p = c; miss = 0;
    } else {
      p = next[p];
      if (++miss > count) {
        // A point sitting exactly on a would-be ear's edge (the bridge's
        // two sides) blocks every ear: try again ignoring edge contacts.
        if (!strict) { strict = true; miss = 0; continue; }
        return null;
      }
    }
  }
  const a = prev[p], c = next[p];
  if (area(a, p, c) <= 1e-9) return null;
  out.push([poly[a], poly[p], poly[c]]);
  return out;
}

/**
 * Paste a copied piece of mesh.
 * @param {Terrain} T the course now
 * @param clip from extractCopy
 * @param o { at: [x, y], turn: degrees, mode: 'relief'|'absolute', margin: ft, ground: bool, eligible(t) }
 * @returns {{ terrain, touchedTris, touchedPoints, touchedWords, movedPoints, region, stats } | { error }}
 */
export function splice(T, clip, { at, turn, mode, margin, ground, eligible }) {
  const W = windingOf(T);
  if (W !== clip.winding) return { error: 'The copy came from a course whose triangles run the other way.' };
  const nv0 = T.pointCount, nt0 = T.triangleCount;
  const { X: CX, Y: CY } = placePoints(clip, at, turn);
  const foot = clip.loop.map((i) => [CX[i], CY[i]]);
  margin = Math.max(1, margin);

  // 1. The hole: every triangle that reaches under the piece, or comes
  // within the ring.
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of foot) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const pad = margin + 1;
  const H = new Set();
  const I = T.indices;
  const tx = [0, 0, 0], ty = [0, 0, 0];
  for (let t = 0; t < nt0; t++) {
    let bx0 = Infinity, by0 = Infinity, bx1 = -Infinity, by1 = -Infinity;
    for (let j = 0; j < 3; j++) {
      const v = I[3 * t + j];
      tx[j] = T.x[v]; ty[j] = T.y[v];
      bx0 = Math.min(bx0, tx[j]); bx1 = Math.max(bx1, tx[j]); by0 = Math.min(by0, ty[j]); by1 = Math.max(by1, ty[j]);
    }
    if (bx1 < x0 - pad || bx0 > x1 + pad || by1 < y0 - pad || by0 > y1 + pad) continue;
    const mx = (tx[0] + tx[1] + tx[2]) / 3, my = (ty[0] + ty[1] + ty[2]) / 3;
    let take = insidePolygon(foot, mx, my) || distanceToPolygon(foot, mx, my) <= margin;
    for (let j = 0; j < 3 && !take; j++) take = insidePolygon(foot, tx[j], ty[j]) || distanceToPolygon(foot, tx[j], ty[j]) <= Math.min(margin, 0.5);
    if (!take) take = triangleTouchesPolygon(tx, ty, foot);
    if (take) H.add(t);
  }
  if (!H.size) return { error: 'There is no ground here.' };
  // The Designer's mesh is one surface, but seen from above its sheets
  // overlap (seams fold over the ground). Keep only the sheet under the
  // paste's middle: the candidates joined to it edge to edge.
  {
    let seed = -1, best = Infinity;
    for (const t of H) {
      const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
      if (W * cross(T.x[a], T.y[a], T.x[b], T.y[b], T.x[c], T.y[c]) <= 1e-4) continue;
      const d = Math.hypot((T.x[a] + T.x[b] + T.x[c]) / 3 - at[0], (T.y[a] + T.y[b] + T.y[c]) / 3 - at[1]);
      if (d < best) { best = d; seed = t; }
    }
    if (seed < 0) return { error: 'There is no ground here.' };
    const sheet = new Set([seed]), stack = [seed];
    while (stack.length) {
      const u = stack.pop();
      for (let k = 0; k < 3; k++) {
        const n = T.across(u, k);
        if (n < 0 || !H.has(n) || sheet.has(n)) continue;
        const a = I[3 * n], b = I[3 * n + 1], c = I[3 * n + 2];
        if (W * cross(T.x[a], T.y[a], T.x[b], T.y[b], T.x[c], T.y[c]) <= 1e-4) continue; // a fold: the edge of this sheet
        sheet.add(n); stack.push(n);
      }
    }
    H.clear();
    for (const t of sheet) H.add(t);
  }
  const okHole = (t) => eligible(t) && T.across(t, 0) >= 0 && T.across(t, 1) >= 0 && T.across(t, 2) >= 0;
  for (const t of H) if (!okHole(t)) return { error: 'The paste would cover water, a laid path strip or the edge of the course. Move it or make the ring narrower.' };
  const pieceLoop = clip.loop.map((i) => [CX[i], CY[i]]);
  const holeStart = H.size;
  let disk;
  for (let grown = 0; ; grown++) {
    disk = makeDisk(T, H, okHole, 'The ground under the paste');
    if (disk.error) return { error: `${disk.error}. Move the paste a little.` };
    if (grown > 12 || swallowFolds(T, H, okHole, 2 * holeStart + 2000) !== 'grew') break;
  }
  const O = disk.loop;
  const onRing = new Set(O);
  const holeList = [...H].sort((a, b) => a - b);
  const freed = [];
  { const s = new Set(); for (const t of holeList) for (let j = 0; j < 3; j++) { const v = I[3 * t + j]; if (!onRing.has(v) && !s.has(v)) { s.add(v); freed.push(v); } } }
  freed.sort((a, b) => a - b);

  // What lies outside each ring edge.
  const outside = new Map(); // key(a, b) -> [n, kn]
  for (const [a, [, b, , , n]] of disk.edges) {
    let kn = -1;
    for (let k = 0; k < 3; k++) { const [p, q] = T.edgePoints(n, k); if (p === b && q === a) kn = k; }
    if (kn < 0) return { error: 'The mesh round the paste is not consistent.' };
    outside.set(key(a, b), [n, kn]);
  }

  // The old surface under the hole, for heights and ground.
  const holeCorners = cornersOf(T, holeList);
  const under = new Locator(holeCorners);
  const groundAt = (x, y, fallback) => {
    const hit = under.at(x, y);
    const t = hit ? holeList[hit.t] : fallback;
    return { mat: T.material[t], map: T.mapping[t], spare: T.spare[t], ids: T.meshIds ? Array.from(T.meshIds.tris.subarray(4 * t, 4 * t + 4)) : [0, 0, 0, 0], z: hit?.z };
  };

  // 2. Heights of the piece.
  const nO = O.length, nc = clip.px.length;
  const CZ = new Float64Array(nc);
  if (mode === 'absolute') {
    let off = 0, n = 0;
    for (const i of clip.loop) { const g = under.at(CX[i], CY[i]); if (g) { off += g.z - clip.pz[i]; n++; } }
    off = n ? off / n : 0;
    for (let i = 0; i < nc; i++) CZ[i] = clip.pz[i] + off;
  } else {
    const tgt = planeThrough(O.map((v) => T.x[v]), O.map((v) => T.y[v]), O.map((v) => T.z[v]));
    for (let i = 0; i < nc; i++) CZ[i] = tgt(CX[i], CY[i]) + (clip.pz[i] - clip.rimPlane(clip.px[i], clip.py[i]));
  }

  // 3. The local mesh: ring points 0..nO-1, piece points after.
  const LX = [], LY = [], LZ = [], LE = [];
  for (const v of O) { LX.push(T.x[v]); LY.push(T.y[v]); LZ.push(T.z[v]); LE.push(T.extra[2 * v], T.extra[2 * v + 1]); }
  for (let i = 0; i < nc; i++) { LX.push(CX[i]); LY.push(CY[i]); LZ.push(CZ[i]); LE.push(clip.pe[2 * i], clip.pe[2 * i + 1]); }
  const LI = [];          // corners, 3 per triangle
  const kind = [];        // 0 piece, 1 stitch
  const attr = [];        // piece: index into the clip; stitch: null until the end
  const edge = new Map(); // key(a, b) -> 3t + k  (word k = corner k+2 -> corner k)
  const hi = new Map();   // key(a, b) -> sharpness/crease bits
  const link = (t) => { for (let k = 0; k < 3; k++) edge.set(key(LI[3 * t + (k + 2) % 3], LI[3 * t + k]), 3 * t + k); };
  const unlink = (t) => { for (let k = 0; k < 3; k++) { const kk = key(LI[3 * t + (k + 2) % 3], LI[3 * t + k]); if (edge.get(kk) === 3 * t + k) edge.delete(kk); } };
  const addTri = (a, b, c, kd, at2) => { const t = kind.length; LI.push(a, b, c); kind.push(kd); attr.push(at2); link(t); return t; };
  const setTri = (t, a, b, c) => { unlink(t); LI[3 * t] = a; LI[3 * t + 1] = b; LI[3 * t + 2] = c; link(t); };
  for (let i = 0; i < clip.tris; i++) {
    const a = nO + clip.I[3 * i], b = nO + clip.I[3 * i + 1], c = nO + clip.I[3 * i + 2];
    const t = addTri(a, b, c, 0, i);
    for (let k = 0; k < 3; k++) hi.set(key(LI[3 * t + (k + 2) % 3], LI[3 * t + k]), clip.hi[3 * i + k]);
  }

  // 4. The stitch: the ring between the hole's edge and the piece's edge,
  // triangulated in counter-clockwise terms (y flipped for clockwise meshes).
  const NY = LY.map((y) => y * W);
  const inner = clip.loop.map((i) => nO + i).reverse();
  const outerIdx = O.map((_, i) => i);
  // A clean ring (neither edge folds, no crossing): clip ears. Otherwise
  // (the ring crosses a seam, which the Designer lays folded over the
  // ground) zip the two edges together, as a seam strip would be.
  const pieceIdx = clip.loop.map((i) => nO + i);
  const clean = loopIsSimple((i) => LX[i], (i) => NY[i], outerIdx) && loopIsSimple((i) => LX[i], (i) => NY[i], pieceIdx)
    && pieceIdx.every((i) => insidePolygon(outerIdx.map((j) => [LX[j], NY[j]]), LX[i], NY[i]));
  if (!clean) return { error: "The paste or its ring crosses a seam here (a fairway, green or tee edge), which the Designer lays folded over the ground. Move it so the copy and its ring sit on one kind of ground, or make the ring narrower." };
  const ring = triangulateRing(LX, NY, outerIdx, inner) || zipRings(LX, NY, outerIdx, pieceIdx);
  const zipped = !!ring.zipped;
  if (!ring) return { error: 'Could not stitch the paste into the ground here. Try a wider ring or another spot.' };
  for (const [a, b, c] of ring) addTri(a, b, c, 1, null);
  // Ring edges: bits from the ground outside; piece edges: the piece's own, both sides.
  for (let i = 0; i < nO; i++) {
    const a = i, b = (i + 1) % nO;
    const [n, kn] = outside.get(key(O[a], O[b]));
    hi.set(key(a, b), T.words[3 * n + kn] & HI);
  }
  for (let i = 0; i < clip.loop.length; i++) {
    const a = nO + clip.loop[i], b = nO + clip.loop[(i + 1) % clip.loop.length];
    hi.set(key(b, a), hi.get(key(a, b)) ?? 0);
  }

  const stitchEdges = () => {
    const out = [];
    for (let t = 0; t < kind.length; t++) {
      if (kind[t] !== 1) continue;
      for (let k = 0; k < 3; k++) {
        const a = LI[3 * t + (k + 2) % 3], b = LI[3 * t + k];
        if (a > b) continue;
        const r = edge.get(key(b, a));
        if (r == null || kind[(r / 3) | 0] !== 1) continue;
        out.push([a, b, Math.hypot(LX[a] - LX[b], LY[a] - LY[b])]);
      }
    }
    return out;
  };
  const flipAll = () => {
    let flipped = 0;
    for (let pass = 0; pass < 8; pass++) {
      let any = false;
      for (const [a, b] of stitchEdges()) {
        const r1 = edge.get(key(a, b)), r2 = edge.get(key(b, a));
        if (r1 == null || r2 == null) continue;
        const t1 = (r1 / 3) | 0, t2 = (r2 / 3) | 0;
        const c = LI[3 * t1 + (((r1 % 3) + 1) % 3)], d = LI[3 * t2 + (((r2 % 3) + 1) % 3)];
        const pos = (p, q, r) => cross(LX[p], NY[p], LX[q], NY[q], LX[r], NY[r]) > 0;
        if (!pos(a, b, c) || !pos(b, a, d) || !shouldFlip(LX, NY, a, b, c, d)) continue;
        // t1 = (a, b, c), t2 = (b, a, d) -> (c, a, d) and (d, b, c)
        setTri(t1, c, a, d); setTri(t2, d, b, c);
        hi.delete(key(a, b)); hi.delete(key(b, a));
        any = true; flipped++;
      }
      if (!any) break;
    }
    return flipped;
  };
  const splitEdge = (a, b) => {
    const r1 = edge.get(key(a, b)), r2 = edge.get(key(b, a));
    const t1 = (r1 / 3) | 0, t2 = (r2 / 3) | 0;
    const c = LI[3 * t1 + (((r1 % 3) + 1) % 3)], d = LI[3 * t2 + (((r2 % 3) + 1) % 3)];
    const m = LX.length;
    LX.push((LX[a] + LX[b]) / 2); LY.push((LY[a] + LY[b]) / 2); NY.push((NY[a] + NY[b]) / 2); LZ.push((LZ[a] + LZ[b]) / 2);
    LE.push((LE[2 * a] + LE[2 * b]) / 2, (LE[2 * a + 1] + LE[2 * b + 1]) / 2);
    const hab = hi.get(key(a, b)) ?? 0, hba = hi.get(key(b, a)) ?? 0;
    // t1 = (a, b, c) -> (a, m, c) + (m, b, c); t2 = (b, a, d) -> (b, m, d) + (m, a, d)
    setTri(t1, a, m, c); addTri(m, b, c, kind[t1], attr[t1]);
    setTri(t2, b, m, d); addTri(m, a, d, kind[t2], attr[t2]);
    hi.delete(key(a, b)); hi.delete(key(b, a));
    hi.set(key(a, m), hab); hi.set(key(m, b), hab); hi.set(key(b, m), hba); hi.set(key(m, a), hba);
  };

  let flipped = flipAll();
  // 5. Points: use every freed slot. Spare slots become midpoints of the
  // stitch's longest edges; long stitch edges are split too.
  let pointsNow = LX.length - nO;
  let extraSplits = 0;
  const longest = () => { let best = null; for (const e of stitchEdges()) if (!best || e[2] > best[2]) best = e; return best; };
  for (let guard = 0; guard < 20000; guard++) {
    const e = longest();
    const short = pointsNow < freed.length;
    const tooLong = !zipped && e && e[2] > 2.5 * clip.spacing && extraSplits < 2 * (nO + clip.loop.length);
    if (!short && !tooLong) break;
    if (!e) break;
    splitEdge(e[0], e[1]);
    pointsNow++; if (!short) extraSplits++;
    if (guard % 32 === 31) flipped += flipAll();
  }
  flipped += flipAll();
  if (pointsNow < freed.length) return { error: 'The paste is too small for the ground it covers here. Make the ring narrower.' };

  // 6. Check the local mesh before touching anything.
  const nl = kind.length;
  for (let t = 0; t < nl; t++) {
    const a = LI[3 * t], b = LI[3 * t + 1], c = LI[3 * t + 2];
    if (kind[t] === 1 && !zipped && cross(LX[a], NY[a], LX[b], NY[b], LX[c], NY[c]) <= 0) return { error: 'The stitch came out folded here. Try a wider ring or another spot.' };
  }
  for (let i = 0; i < nO; i++) {
    if (edge.get(key(i, (i + 1) % nO)) == null || edge.get(key((i + 1) % nO, i)) != null) return { error: 'The stitch does not meet the ground round it. Try another spot.' };
  }
  // A point's fan size has 6 bits: at most 63 triangles round a point.
  { const val = new Map(); for (const v of LI) val.set(v, (val.get(v) ?? 0) + 1);
    for (let i = 0; i < nO; i++) { const v = O[i]; val.set(i, (val.get(i) ?? 0) + trianglesAround(T, v).filter((t) => !H.has(t)).length); }
    for (const [, c] of val) if (c > 60) return { error: 'The stitch would crowd too many triangles round one point. Try a wider ring or another spot.' }; }
  const total = nt0 + Math.max(0, nl - holeList.length);
  if (nl < holeList.length) return { error: 'The stitch has fewer triangles than the hole (the hole was not one piece).' };
  if (total > MAX_TRIANGLES) return { error: `The course would pass the ${MAX_TRIANGLES.toLocaleString()}-triangle limit.` };

  // 7. Slots.
  const pslot = new Int32Array(LX.length);
  for (let i = 0; i < nO; i++) pslot[i] = O[i];
  let fi = 0, nv = nv0;
  for (let i = nO; i < LX.length; i++) pslot[i] = fi < freed.length ? freed[fi++] : nv++;
  const tslot = new Int32Array(nl);
  let nt = nt0;
  for (let t = 0; t < nl; t++) tslot[t] = t < holeList.length ? holeList[t] : nt++;

  // 8. The new mesh.
  const grow = (Arr, src, n, per = 1) => { const a = new Arr(n * per); a.set(src); return a; };
  const R = new Terrain({
    x: grow(Float32Array, T.x, nv), y: grow(Float32Array, T.y, nv), z: grow(Float32Array, T.z, nv),
    extra: grow(Float32Array, T.extra, nv, 2), fan: grow(Uint32Array, T.fan, nv),
    words: grow(Uint32Array, T.words, nt, 3), indices: grow(Uint32Array, T.indices, nt, 3),
    material: grow(Uint16Array, T.material, nt), mapping: grow(Uint32Array, T.mapping, nt), spare: grow(Uint16Array, T.spare, nt),
    meshIds: T.meshIds ? { points: grow(Uint32Array, T.meshIds.points, nv), tris: grow(Uint32Array, T.meshIds.tris, nt, 4) } : null,
  });
  let nextPid = 0;
  if (T.meshIds) for (const v of T.meshIds.points) nextPid = Math.max(nextPid, v & 0x7fffffff);
  const movedPoints = new Set();
  for (let i = nO; i < LX.length; i++) {
    const v = pslot[i];
    R.x[v] = LX[i]; R.y[v] = LY[i]; R.z[v] = LZ[i]; R.extra[2 * v] = LE[2 * i]; R.extra[2 * v + 1] = LE[2 * i + 1];
    if (v < nv0) movedPoints.add(v);
    else if (R.meshIds) R.meshIds.points[v] = (0x80000000 | ++nextPid) >>> 0;
  }
  const useGround = ground !== false;
  for (let t = 0; t < nl; t++) {
    const s = tslot[t];
    for (let j = 0; j < 3; j++) R.indices[3 * s + j] = pslot[LI[3 * t + j]];
    let g;
    const a = LI[3 * t], b = LI[3 * t + 1], c = LI[3 * t + 2];
    const mx = (LX[a] + LX[b] + LX[c]) / 3, my = (LY[a] + LY[b] + LY[c]) / 3;
    if (kind[t] === 0 && useGround) {
      const i = attr[t];
      g = { mat: clip.mat[i], map: clip.map[i], spare: clip.spare[i], ids: clip.ids.subarray(4 * i, 4 * i + 4) };
    } else {
      g = groundAt(mx, my, holeList[0]);
      if (kind[t] === 0) g.ids = clip.ids.subarray(4 * attr[t], 4 * attr[t] + 4);
    }
    R.material[s] = g.mat; R.mapping[s] = g.map; R.spare[s] = g.spare;
    if (R.meshIds) R.meshIds.tris.set(g.ids, 4 * s);
  }
  // Words.
  const touchedWords = new Set();
  for (let t = 0; t < nl; t++) {
    const s = tslot[t];
    for (let k = 0; k < 3; k++) {
      const a = LI[3 * t + (k + 2) % 3], b = LI[3 * t + k];
      const h = hi.get(key(a, b)) ?? 0;
      const r = edge.get(key(b, a));
      let w;
      if (r != null) {
        const n = (r / 3) | 0, kn = r % 3;
        w = (h | (((kn + 2) % 3) << 26) | tslot[n]) >>> 0;
      } else {
        const [n, kn] = outside.get(key(O[a], O[b]));
        w = (h | (((kn + 2) % 3) << 26) | n) >>> 0;
        const old = T.words[3 * n + kn];
        const w2 = ((old & 0xf0000000) | (((k + 2) % 3) << 26) | s) >>> 0;
        if (w2 !== old) touchedWords.add(3 * n + kn);
        R.words[3 * n + kn] = w2;
      }
      if (s >= nt0 || R.words[3 * s + k] !== w) touchedWords.add(3 * s + k);
      R.words[3 * s + k] = w;
    }
  }
  // Fans for every point of the new triangles.
  const startAt = new Map();
  for (let t = 0; t < nl; t++) for (let j = 0; j < 3; j++) startAt.set(pslot[LI[3 * t + j]], tslot[t]);
  const touchedPoints = new Set();
  for (const [v, s] of startAt) {
    const fan = fanField(R, v, fanOf(R, v, s, R.indices), v < nv0 && !movedPoints.has(v) ? T.fan[v] : null);
    if (v >= nv0 || fan !== T.fan[v]) touchedPoints.add(v);
    R.fan[v] = fan;
  }
  const touchedTris = new Set(tslot);
  return {
    terrain: R, touchedTris, touchedPoints, touchedWords, movedPoints,
    region: [...tslot],
    stats: {
      pieceTris: clip.tris, stitchTris: nl - clip.tris - 0, holeTris: holeList.length,
      addedTris: nt - nt0, addedPoints: nv - nv0, reused: movedPoints.size, flipped, ring: nO, extraSplits,
    },
  };
}
