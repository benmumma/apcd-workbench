// Find the triangle under a point, among a chosen set of triangles, with a
// grid of buckets. Works on plain corner arrays so a copy keeps its own.

export class Locator {
  /** @param tri Float64Array, 9 numbers per triangle: x, y, z of each corner */
  constructor(tri, cell = 16) {
    this.tri = tri;
    this.n = tri.length / 9;
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < tri.length; i += 3) {
      x0 = Math.min(x0, tri[i]); x1 = Math.max(x1, tri[i]); y0 = Math.min(y0, tri[i + 1]); y1 = Math.max(y1, tri[i + 1]);
    }
    this.x0 = x0; this.y0 = y0; this.cell = cell;
    this.w = Math.max(1, Math.ceil((x1 - x0) / cell) + 1); this.h = Math.max(1, Math.ceil((y1 - y0) / cell) + 1);
    this.buckets = new Map();
    for (let t = 0; t < this.n; t++) {
      const o = 9 * t;
      const cx0 = this.cx(Math.min(tri[o], tri[o + 3], tri[o + 6])), cx1 = this.cx(Math.max(tri[o], tri[o + 3], tri[o + 6]));
      const cy0 = this.cy(Math.min(tri[o + 1], tri[o + 4], tri[o + 7])), cy1 = this.cy(Math.max(tri[o + 1], tri[o + 4], tri[o + 7]));
      for (let j = cy0; j <= cy1; j++) for (let i = cx0; i <= cx1; i++) {
        const k = j * this.w + i;
        (this.buckets.get(k) ?? this.buckets.set(k, []).get(k)).push(t);
      }
    }
  }
  cx(x) { return Math.max(0, Math.min(this.w - 1, Math.floor((x - this.x0) / this.cell))); }
  cy(y) { return Math.max(0, Math.min(this.h - 1, Math.floor((y - this.y0) / this.cell))); }

  /** { t, z } of the triangle under (x, y), or null. */
  at(x, y) {
    const list = this.buckets.get(this.cy(y) * this.w + this.cx(x));
    if (!list) return null;
    const T = this.tri;
    for (const t of list) {
      const o = 9 * t;
      const ax = T[o], ay = T[o + 1], bx = T[o + 3], by = T[o + 4], cx = T[o + 6], cy = T[o + 7];
      const d = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy);
      if (!d) continue;
      const l1 = ((by - cy) * (x - cx) + (cx - bx) * (y - cy)) / d;
      const l2 = ((cy - ay) * (x - cx) + (ax - cx) * (y - cy)) / d;
      const l3 = 1 - l1 - l2;
      if (l1 >= -1e-6 && l2 >= -1e-6 && l3 >= -1e-6) return { t, z: l1 * T[o + 2] + l2 * T[o + 5] + l3 * T[o + 8] };
    }
    return null;
  }
}

/** Corner arrays for some triangles of a terrain. */
export function cornersOf(T, tris) {
  const out = new Float64Array(tris.length * 9);
  tris.forEach((t, i) => {
    for (let j = 0; j < 3; j++) {
      const v = T.indices[3 * t + j];
      out[9 * i + 3 * j] = T.x[v]; out[9 * i + 3 * j + 1] = T.y[v]; out[9 * i + 3 * j + 2] = T.z[v];
    }
  });
  return out;
}

export function insidePolygon(poly, x, y) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [xi, yi] = poly[i], [xj, yj] = poly[j];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function distanceToPolygon(poly, x, y) {
  let best = Infinity;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const [ax, ay] = poly[j], [bx, by] = poly[i];
    const dx = bx - ax, dy = by - ay, l = dx * dx + dy * dy;
    const t = l ? Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / l)) : 0;
    best = Math.min(best, Math.hypot(x - ax - t * dx, y - ay - t * dy));
  }
  return best;
}

/** Triangles whose middle lies inside a polygon (feet). */
export function trianglesInPolygon(T, poly) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  for (const [x, y] of poly) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
  const out = [];
  const I = T.indices, X = T.x, Y = T.y;
  for (let t = 0; t < T.triangleCount; t++) {
    const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
    const x = (X[a] + X[b] + X[c]) / 3, y = (Y[a] + Y[b] + Y[c]) / 3;
    if (x < x0 || x > x1 || y < y0 || y > y1) continue;
    if (insidePolygon(poly, x, y)) out.push(t);
  }
  return out;
}
