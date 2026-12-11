// Refine mesh: split long edges inside a chosen area until none is longer
// than the target, then flip diagonals for rounder triangles where the ground
// is flat enough that a flip doesn't change its shape.
//
// Splitting puts a new point on the middle of an edge, at the edge's own
// height, so the ground keeps exactly its shape; only the triangles get
// smaller. Edges are split longest-first along each triangle's longest-edge
// path (Rivara's method), which keeps triangles well shaped.
//
// Left alone: triangles laid with strip or blend mappings (seam blends, cart
// paths: their texture corners are listed in Mappings), water triangles (the
// Water entry lists them by number), and edges with sharpness or a crease set,
// which are never flipped. Existing points and triangles keep their numbers;
// new ones are added at the end, so Mappings, Water and everything else that
// counts them stays right.

import { Terrain, BORDER } from '../crz/terrain.js';

/** Most triangles a mesh can hold: neighbours name them in 20 bits. */
export const MAX_TRIANGLES = 0xffffe;

const KEY = 4194304; // 2^22 points
const key = (a, b) => a * KEY + b;

/**
 * @param {Terrain} T
 * @param {Iterable<number>} area triangles to refine
 * @param {{ target: number, eligible: (t: number) => boolean, flip?: boolean }} o
 * @returns {{ terrain: Terrain|null, added: number, split: number, flipped: number, stuck: number, full: boolean, touchedTris: Set<number>, touchedPoints: Set<number>, touchedWords: Set<number> }}
 */
export function refine(T, area, { target, eligible, flip = true }) {
  const region = new Set(area);
  // Working copies that can grow.
  const X = Array.from(T.x), Y = Array.from(T.y), Z = Array.from(T.z), extra = Array.from(T.extra);
  const I = Array.from(T.indices), M = Array.from(T.material), MP = Array.from(T.mapping), SP = Array.from(T.spare);
  const pid = Array.from(T.meshIds.points), tid = Array.from(T.meshIds.tris);
  let nextPid = 0;
  for (const v of pid) nextPid = Math.max(nextPid, v & 0x7fffffff);
  const nt0 = T.triangleCount;
  const ok = (t) => (t < nt0 ? eligible(t) : true); // new triangles came from eligible ones

  // Scope: the area and two rings of neighbours. Every directed edge in
  // scope -> word index; and each edge's high bits (sharpness, crease,
  // border) as the original words had them.
  const scope = new Set(region);
  for (let ring = 0; ring < 2; ring++) {
    for (const t of [...scope]) for (let k = 0; k < 3; k++) { const n = T.across(t, k); if (n >= 0) scope.add(n); }
  }
  const edge = new Map(), hi = new Map();
  const corner = (t, j) => I[3 * t + j];
  const dirOf = (t, k) => [corner(t, (k + 2) % 3), corner(t, k)];
  for (const t of scope) {
    for (let k = 0; k < 3; k++) {
      const [a, b] = dirOf(t, k);
      edge.set(key(a, b), 3 * t + k);
      const w = T.words[3 * t + k];
      hi.set(key(a, b), (w & BORDER) === BORDER ? w : w & 0xf0000000);
    }
  }
  const across = (t, k) => { const [a, b] = dirOf(t, k); const r = edge.get(key(b, a)); return r == null ? -1 : (r / 3) | 0; };
  const len = (a, b) => Math.hypot(X[a] - X[b], Y[a] - Y[b], Z[a] - Z[b]);
  const longest = (t) => {
    let best = 0, bk = 0;
    for (let k = 0; k < 3; k++) { const [a, b] = dirOf(t, k); const l = len(a, b); if (l > best) { best = l; bk = k; } }
    return [bk, best];
  };

  const touchedTris = new Set();
  const newPoint = (a, b) => {
    const m = X.length;
    X.push((X[a] + X[b]) / 2); Y.push((Y[a] + Y[b]) / 2); Z.push((Z[a] + Z[b]) / 2);
    extra.push((extra[2 * a] + extra[2 * b]) / 2, (extra[2 * a + 1] + extra[2 * b + 1]) / 2);
    pid.push((0x80000000 | ++nextPid) >>> 0);
    return m;
  };
  const unlink = (t) => { for (let k = 0; k < 3; k++) { const [a, b] = dirOf(t, k); if (edge.get(key(a, b)) === 3 * t + k) edge.delete(key(a, b)); } };
  const link = (t) => { for (let k = 0; k < 3; k++) { const [a, b] = dirOf(t, k); edge.set(key(a, b), 3 * t + k); } };
  // Split triangle t on word k at point m: t keeps the half with corner
  // k + 2 (a), a new triangle takes the half with corner k (b).
  const splitOne = (t, k, m) => {
    const [a, b] = dirOf(t, k);
    unlink(t);
    const n = M.length;
    I.push(I[3 * t], I[3 * t + 1], I[3 * t + 2]);
    M.push(M[t]); MP.push(MP[t]); SP.push(SP[t]);
    tid.push(tid[4 * t], tid[4 * t + 1], tid[4 * t + 2], tid[4 * t + 3]);
    I[3 * t + k] = m;             // t: a, m, o
    I[3 * n + (k + 2) % 3] = m;   // n: m, b, o
    link(t); link(n);
    const h = hi.get(key(a, b)) ?? 0;
    hi.set(key(a, m), h); hi.set(key(m, b), h);
    if (region.has(t)) region.add(n);
    touchedTris.add(t); touchedTris.add(n);
    recent.push(t, n);
    return n;
  };
  let split = 0, stuck = 0, full = false;
  let recent = [];
  const splitEdge = (t, k) => {
    const n = across(t, k);
    if (M.length + (n >= 0 ? 2 : 1) > MAX_TRIANGLES) { full = true; return false; }
    const [a, b] = dirOf(t, k);
    const m = newPoint(a, b);
    let kn = -1;
    if (n >= 0) kn = edge.get(key(b, a)) - 3 * n;
    splitOne(t, k, m);
    if (n >= 0) splitOne(n, kn, m);
    split++;
    return true;
  };

  const queue = [...region].filter((t) => ok(t));
  const tooLong = (t) => longest(t)[1] > target;
  while (queue.length && !full) {
    const t = queue.pop();
    if (!region.has(t) || !tooLong(t)) continue;
    // Walk the longest-edge path to an edge that is longest on both sides.
    let cur = t, done = false;
    recent = [];
    for (let step = 0; step < 64 && !done; step++) {
      const [k] = longest(cur);
      const n = across(cur, k);
      if (n < 0) { done = splitEdge(cur, k) || 'stop'; break; }
      if (!ok(n)) { done = 'stop'; break; }
      if (!region.has(n)) { done = splitEdge(cur, k) || 'stop'; break; }
      const [kn] = longest(n);
      if (across(n, kn) === cur) { done = splitEdge(cur, k) || 'stop'; break; }
      cur = n;
    }
    if (done === true) queue.push(t, ...recent.filter((x) => region.has(x)));
    else if (!full) stuck++;
  }

  // Diagonal flips toward Delaunay inside the area.
  let flipped = 0;
  if (flip) {
    const sameGround = (t, n) => M[t] === M[n] && MP[t] === MP[n] && SP[t] === SP[n];
    for (let pass = 0; pass < 6; pass++) {
      let any = false;
      for (const t of region) {
        if (!ok(t)) continue;
        for (let k = 0; k < 3; k++) {
          const n = across(t, k);
          if (n < 0 || n < t || !region.has(n) || !ok(n) || !sameGround(t, n)) continue;
          const [a, b] = dirOf(t, k);
          if ((hi.get(key(a, b)) ?? 0) || (hi.get(key(b, a)) ?? 0)) continue; // sharp or creased: keep
          const o = corner(t, (k + 1) % 3);
          const kn = edge.get(key(b, a)) - 3 * n;
          const p = corner(n, (kn + 1) % 3);
          if (!shouldFlip(X, Y, a, b, o, p)) continue;
          // The new diagonal o-p must sit on the same ground: heights at its
          // middle under both diagonals within 0.05 ft.
          if (Math.abs((Z[o] + Z[p]) / 2 - (Z[a] + Z[b]) / 2) > 0.05) continue;
          unlink(t); unlink(n);
          // t: a, p, o  (keeps edge o->a);  n: b, o, p  (keeps edge p->b)
          I[3 * t + k] = p;               // t was (o->a at k+2, a->b at k, b->o at k+1); b -> p
          I[3 * n + kn] = o;              // n was (p->b at kn+2, b->a at kn, a->p at kn+1); a -> o
          link(t); link(n);
          // Edges that changed owner keep their bits (keyed by points).
          touchedTris.add(t); touchedTris.add(n);
          flipped++; any = true;
          break;
        }
      }
      if (!any) break;
    }
  }

  const added = M.length - nt0;
  if (!added && !flipped) return { terrain: null, region, added, split, flipped, stuck, full, touchedTris, touchedPoints: new Set(), touchedWords: new Set() };

  // The new mesh.
  const nv = X.length, nt = M.length;
  const R = new Terrain({
    x: Float32Array.from(X), y: Float32Array.from(Y), z: Float32Array.from(Z), extra: Float32Array.from(extra),
    fan: new Uint32Array(nv), words: new Uint32Array(nt * 3), indices: Uint32Array.from(I),
    material: Uint16Array.from(M), mapping: Uint32Array.from(MP), spare: Uint16Array.from(SP),
    meshIds: { points: Uint32Array.from(pid), tris: Uint32Array.from(tid) },
  });
  R.fan.set(T.fan);
  R.words.set(T.words);

  // Words: every word of a touched triangle from the edge map; a neighbour's
  // word that faced a touched triangle is re-pointed, keeping its bits.
  const touchedWords = new Set();
  const wordFor = (t, k) => {
    const [a, b] = dirOf(t, k);
    const r = edge.get(key(b, a));
    const h = hi.get(key(a, b)) ?? 0;
    if (r == null) return (h & BORDER) === BORDER ? h : 0xcc0fffff | (h & 0x70000000);
    const n = (r / 3) | 0, kn = r - 3 * n;
    return ((h & 0xf0000000 & ~0x80000000) | (((kn + 2) % 3) << 26) | n) >>> 0;
  };
  for (const t of touchedTris) {
    for (let k = 0; k < 3; k++) {
      const w = wordFor(t, k);
      if (t >= nt0 || R.words[3 * t + k] !== w) touchedWords.add(3 * t + k);
      R.words[3 * t + k] = w;
      const n = R.across(t, k);
      if (n >= 0 && !touchedTris.has(n)) {
        const kn = edge.get(key(...dirOf(t, k).reverse())) - 3 * n;
        const w2 = ((R.words[3 * n + kn] & 0xf0000000) | (((k + 2) % 3) << 26) | t) >>> 0;
        if (R.words[3 * n + kn] !== w2) touchedWords.add(3 * n + kn);
        R.words[3 * n + kn] = w2;
      }
    }
  }

  // Fans for every point of a touched triangle.
  const touchedPoints = new Set();
  for (const t of touchedTris) for (let j = 0; j < 3; j++) touchedPoints.add(I[3 * t + j]);
  // A touched triangle holding each point, to start its fan walk from.
  const startAt = new Map();
  for (const t of touchedTris) for (let j = 0; j < 3; j++) startAt.set(I[3 * t + j], t);
  const changedFans = new Set();
  for (const v of touchedPoints) {
    const fan = fanField(R, v, fanOf(R, v, startAt.get(v), I), v < T.pointCount ? T.fan[v] : null);
    if (fan !== R.fan[v]) changedFans.add(v);
    R.fan[v] = fan;
  }
  return { terrain: R, region, added, split, flipped, stuck, full, touchedTris, touchedPoints: changedFans, touchedWords };
}

/** Flip a-b to o-p if the angles opposite a-b sum past 180 degrees and the quad is convex. */
export function shouldFlip(X, Y, a, b, o, p) {
  const ang = (c, u, v) => {
    const ux = X[u] - X[c], uy = Y[u] - Y[c], vx = X[v] - X[c], vy = Y[v] - Y[c];
    return Math.atan2(Math.abs(ux * vy - uy * vx), ux * vx + uy * vy);
  };
  if (ang(o, a, b) + ang(p, a, b) <= Math.PI + 1e-9) return false;
  const side = (u, v, w) => (X[v] - X[u]) * (Y[w] - Y[u]) - (Y[v] - Y[u]) * (X[w] - X[u]);
  // a and b on opposite sides of o-p, o and p on opposite sides of a-b.
  return side(o, p, a) * side(o, p, b) < 0 && side(a, b, o) * side(a, b, p) < 0;
}

/** All triangles round point v, walking its fan through the neighbour words. */
export function fanOf(R, v, start, I) {
  const out = [start];
  const seen = new Set(out);
  // Walk both ways round v.
  for (const dir of [0, 1]) {
    let t = start;
    for (let guard = 0; guard < 200; guard++) {
      const c = [0, 1, 2].find((j) => I[3 * t + j] === v);
      // Edges at v: word c is (corner c+2 -> v), word c+1 is (v -> corner c+1).
      const k = dir === 0 ? (c + 1) % 3 : c;
      const n = R.across(t, k);
      if (n < 0 || seen.has(n)) break;
      seen.add(n); out.push(n); t = n;
    }
  }
  return out;
}

/** The 32-bit fan field for point v given the triangles round it. */
export function fanField(R, v, tris, old) {
  const I = R.indices;
  let border = -1;
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      if (R.across(t, k) < 0 && I[3 * t + (k + 2) % 3] === v) border = t;
    }
  }
  const size = tris.length + (border >= 0 ? 1 : 0);
  if (old != null) {
    const ot = (old & 0xffff) | (((old >>> 16) & 15) << 16), oc = (old >>> 26) & 3;
    const osize = (old >>> 20) & 63, ob = (old >>> 31) & 1;
    const okTri = ot < R.triangleCount && I[3 * ot + oc] === v && tris.includes(ot);
    if (okTri && osize === size && ob === (border >= 0 ? 1 : 0) && (border < 0 || ot === border)) return old;
  }
  const t = border >= 0 ? border : tris[0];
  const c = [0, 1, 2].find((j) => I[3 * t + j] === v);
  const hiWord = (t >>> 16) & 15 | (Math.min(63, size) << 4) | (c << 10) | (border >= 0 ? 0x8000 : 0);
  return ((hiWord << 16) | (t & 0xffff)) >>> 0;
}
