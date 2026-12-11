// Read-only views over a Terrain: connected patches of chosen triangles,
// their rim points, a plane through them, and distance from the rim.

/**
 * Connected patches of the triangles `inSet` accepts, joined across shared
 * edges. Returns arrays of triangle ids.
 */
export function patches(terrain, inSet) {
  const nt = terrain.triangleCount;
  const seen = new Uint8Array(nt);
  const out = [];
  const stack = [];
  for (let t0 = 0; t0 < nt; t0++) {
    if (seen[t0] || !inSet(t0)) continue;
    const tris = [];
    seen[t0] = 1; stack.push(t0);
    while (stack.length) {
      const t = stack.pop();
      tris.push(t);
      for (let k = 0; k < 3; k++) {
        const n = terrain.across(t, k);
        if (n >= 0 && !seen[n] && inSet(n)) { seen[n] = 1; stack.push(n); }
      }
    }
    out.push(tris);
  }
  return out;
}

/**
 * A patch's points, split into rim (on an edge the patch shares with other
 * ground or the mesh border) and inner points.
 */
export function patchPoints(terrain, tris, inSet) {
  const all = new Set(), rim = new Set();
  for (const t of tris) {
    for (let k = 0; k < 3; k++) {
      all.add(terrain.indices[3 * t + k]);
      const n = terrain.across(t, k);
      if (n < 0 || !inSet(n)) for (const v of terrain.edgePoints(t, k)) rim.add(v);
    }
  }
  const inner = [...all].filter((v) => !rim.has(v));
  return { all: [...all], rim: [...rim], inner };
}

/** Least-squares plane z = a x + b y + c through some points (feet). */
export function fitPlane(terrain, pts) {
  let sx = 0, sy = 0, sz = 0;
  for (const v of pts) { sx += terrain.x[v]; sy += terrain.y[v]; sz += terrain.z[v]; }
  const n = pts.length, mx = sx / n, my = sy / n, mz = sz / n;
  let xx = 0, xy = 0, yy = 0, xz = 0, yz = 0;
  for (const v of pts) {
    const dx = terrain.x[v] - mx, dy = terrain.y[v] - my, dz = terrain.z[v] - mz;
    xx += dx * dx; xy += dx * dy; yy += dy * dy; xz += dx * dz; yz += dy * dz;
  }
  const det = xx * yy - xy * xy;
  const a = Math.abs(det) > 1e-9 ? (xz * yy - yz * xy) / det : 0;
  const b = Math.abs(det) > 1e-9 ? (yz * xx - xz * xy) / det : 0;
  return { a, b, mx, my, mz, at: (x, y) => mz + a * (x - mx) + b * (y - my) };
}

/** Distance (feet, along mesh edges seen from above) from the rim to each point of a patch. */
export function distanceFromRim(terrain, tris, rim, inner) {
  const dist = new Map();
  const nbrs = new Map();
  const link = (a, b) => { (nbrs.get(a) ?? nbrs.set(a, []).get(a)).push(b); };
  for (const t of tris) for (let k = 0; k < 3; k++) { const [a, b] = terrain.edgePoints(t, k); link(a, b); link(b, a); }
  const heap = new MinHeap();
  for (const v of rim) { dist.set(v, 0); heap.push(0, v); }
  for (const v of inner) dist.set(v, Infinity);
  while (heap.size) {
    const [d, v] = heap.pop();
    if (d > dist.get(v)) continue;
    for (const w of nbrs.get(v) ?? []) {
      const nd = d + Math.hypot(terrain.x[w] - terrain.x[v], terrain.y[w] - terrain.y[v]);
      if (nd < dist.get(w)) { dist.set(w, nd); heap.push(nd, w); }
    }
  }
  return dist;
}

class MinHeap {
  constructor() { this.k = []; this.v = []; }
  get size() { return this.k.length; }
  push(key, val) {
    const k = this.k, v = this.v;
    let i = k.length; k.push(key); v.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= key) break;
      k[i] = k[p]; v[i] = v[p]; i = p;
    }
    k[i] = key; v[i] = val;
  }
  pop() {
    const k = this.k, v = this.v;
    const top = [k[0], v[0]];
    const lk = k.pop(), lv = v.pop();
    if (k.length) {
      let i = 0;
      for (;;) {
        let c = 2 * i + 1;
        if (c >= k.length) break;
        if (c + 1 < k.length && k[c + 1] < k[c]) c++;
        if (k[c] >= lk) break;
        k[i] = k[c]; v[i] = v[c]; i = c;
      }
      k[i] = lk; v[i] = lv;
    }
    return top;
  }
}
