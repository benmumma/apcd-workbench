// A tiny Course Designer save built in memory: an n x n grid of points 1 ft
// apart on a gentle slope, rough everywhere, with sand in a square in the
// middle. Enough for the archive, the terrain and the operations.
import { deflate, adler32 } from '../src/crz/zlib.js';

export function gridTerrain(n = 21, { sand = [7, 13], slope = 0.05 } = {}) {
  const nv = n * n;
  const pts = [];
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) pts.push([i, j, 100 + slope * i]);
  const tris = [], mats = [];
  const inSand = (i, j) => i >= sand[0] && i < sand[1] && j >= sand[0] && j < sand[1];
  for (let j = 0; j < n - 1; j++) {
    for (let i = 0; i < n - 1; i++) {
      const a = j * n + i, b = a + 1, c = a + n, d = c + 1;
      const m = inSand(i, j) ? 1 : 0;
      tris.push([a, b, d], [a, d, c]); mats.push(m, m);
    }
  }
  const nt = tris.length;
  // word k of t = edge from corner (k + 2) % 3 to corner k.
  const edgeOwner = new Map();
  tris.forEach((t, ti) => { for (let k = 0; k < 3; k++) edgeOwner.set(`${t[(k + 2) % 3]},${t[k]}`, [ti, k]); });
  const words = new Uint32Array(nt * 3);
  tris.forEach((t, ti) => {
    for (let k = 0; k < 3; k++) {
      const other = edgeOwner.get(`${t[k]},${t[(k + 2) % 3]}`);
      words[3 * ti + k] = other ? (other[0] | (((other[1] + 2) % 3) << 26)) >>> 0 : 0x800fffff;
    }
  });
  // Fan fields: a triangle at each point (the border one where the point starts a border edge).
  const count = new Array(nv).fill(0), any = new Array(nv).fill(-1), border = new Array(nv).fill(-1);
  tris.forEach((t, ti) => { for (let k = 0; k < 3; k++) { count[t[k]]++; if (any[t[k]] < 0) any[t[k]] = ti; if (!edgeOwner.get(`${t[k]},${t[(k + 2) % 3]}`)) border[t[(k + 2) % 3]] = ti; } });
  const fans = pts.map((_, v) => {
    const t = border[v] >= 0 ? border[v] : any[v];
    const c = tris[t].indexOf(v);
    const hi = ((t >>> 16) & 15) | ((count[v] + (border[v] >= 0 ? 1 : 0)) << 4) | (c << 10) | (border[v] >= 0 ? 0x8000 : 0);
    return ((hi << 16) | (t & 0xffff)) >>> 0;
  });
  const wide = nv > 0xffff, ts = wide ? 20 : 14;
  const bytes = new Uint8Array(8 + 24 * nv + 4 + 12 * nt + ts * nt);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, 6, true); dv.setUint32(4, nv, true);
  pts.forEach((p, v) => { const o = 8 + 24 * v; dv.setFloat32(o, p[0], true); dv.setFloat32(o + 4, p[1], true); dv.setFloat32(o + 8, p[2], true); dv.setUint32(o + 20, fans[v], true); });
  let o = 8 + 24 * nv;
  dv.setUint32(o, nt, true); o += 4;
  for (const w of words) { dv.setUint32(o, w, true); o += 4; }
  tris.forEach((t, ti) => {
    dv.setUint16(o, mats[ti], true); dv.setUint32(o + 2, 0, true);
    t.forEach((v, k) => (wide ? dv.setUint32(o + 8 + 4 * k, v, true) : dv.setUint16(o + 8 + 2 * k, v, true)));
    o += ts;
  });
  return bytes;
}

/** TerrainTypes v4 with one record per [name, class]. */
export function terrainTypes(list) {
  const bytes = new Uint8Array(8 + 243 * list.length);
  const dv = new DataView(bytes.buffer);
  dv.setUint32(0, 4, true); dv.setUint32(4, list.length, true);
  list.forEach(([name, cls], i) => {
    const o = 8 + 243 * i;
    dv.setUint32(o + 0x54, cls, true);
    for (let c = 0; c < name.length; c++) dv.setUint16(o + 0x67 + 2 * c, name.charCodeAt(c), true);
  });
  return bytes;
}

/** An ARC0 archive. entries: [name, bytes, { flags }?] */
export async function archive(entries) {
  const packed = [];
  for (const [name, data, opt] of entries) packed.push({ name, data, z: await deflate(data), flags: opt?.flags ?? 0 });
  let size = 16 + packed.reduce((s, p) => s + p.z.length, 0);
  const dir = size;
  size += 64 * packed.length;
  const out = new Uint8Array(size);
  const dv = new DataView(out.buffer);
  out.set([0x41, 0x52, 0x43, 0x30]);
  dv.setUint32(4, size, true); dv.setUint32(8, packed.length, true); dv.setUint32(12, dir, true);
  let o = 16;
  packed.forEach((p, i) => {
    out.set(p.z, o);
    const r = dir + 64 * i;
    for (let c = 0; c < p.name.length; c++) out[r + 4 + c] = p.name.charCodeAt(c);
    dv.setUint32(r + 36, o, true); dv.setUint32(r + 40, p.z.length, true); dv.setUint32(r + 44, p.data.length, true);
    dv.setUint32(r + 48, 2, true); dv.setUint32(r + 52, adler32(p.data), true); dv.setUint32(r + 56, p.flags, true);
    o += p.z.length;
  });
  return out;
}

export async function sampleCourse(opts) {
  return archive([
    ['newformat', new Uint8Array(6)],
    ['TerrainTypes', terrainTypes([['Rough', 3], ['Bunker', 4]])],
    ['MeshIDs', meshIds(opts?.n ?? 21)],
    ['vertex', gridTerrain(opts?.n, opts)],
    ['RayEngine', new Uint8Array(64).fill(7)],
    ['Shapes', new Uint8Array(16)],
  ]);
}

/** MeshIDs for an n x n grid: an id per point, four per triangle. */
export function meshIds(n = 21) {
  const nv = n * n, nt = 2 * (n - 1) * (n - 1);
  const out = new Uint8Array(8 + 4 * nv + 16 * nt);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, nv, true);
  for (let i = 0; i < nv; i++) dv.setUint32(4 + 4 * i, (0x80000000 | (1000 + i)) >>> 0, true);
  dv.setUint32(4 + 4 * nv, nt, true);
  for (let i = 0; i < 4 * nt; i++) dv.setUint32(8 + 4 * nv + 4 * i, (0x80000000 | (5000 + i)) >>> 0, true);
  return out;
}
