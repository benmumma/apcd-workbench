// The `vertex` entry: the Course Designer's terrain mesh, version 6.
//
//   u32 version (6), u32 point count
//   per point, 24 bytes: f32 x, y, z (feet, z up, +y north), f32, f32,
//     u16 + u16 "fan" fields: the u16 and the low 4 bits of the second name
//     one triangle using the point; bits 4-9 the fan size (triangles round the
//     point, +1 on the mesh border); bits 10-11 the point's corner in that
//     triangle; bit 15 a border point (its triangle is then the one whose
//     border edge starts at it); bits 12-14 unknown (0 works). Wrong fan
//     fields hang the Designer at "Loading Triangles".
//   u32 triangle count
//   per triangle, three u32 neighbour words, word k = the edge from corner
//     k + 2 to corner k: low 20 bits the triangle across it (0xFFFFF on the
//     mesh border), bits 26-27 = (that triangle's word for the edge + 2) % 3,
//     bits 28-30 the edge's sharpness (0 softest .. 4; -1 is stored as 4),
//     bit 30 also marks some ground changes, bit 31 the mesh border
//   per triangle: u16 terrain type, u32 mapping, u16, three point indices
//     (u16, or u32 when there are more than 65,535 points)
//
// Value edits (heights, sharpness, ground type) write straight into the
// original bytes, so an unedited or value-edited mesh keeps every other byte.
// A mesh whose triangles changed (refine) is written fresh by toBytes(), with
// neighbours and fans rebuilt from the triangles.

export const BORDER = 0xfffff;

export class Terrain {
  /** @param {Uint8Array} bytes unpacked `vertex` entry (kept, edited in place) */
  static parse(bytes) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const version = dv.getUint32(0, true);
    if (version !== 6) throw new Error(`Terrain version ${version} is not one this tool knows (expected 6).`);
    const nv = dv.getUint32(4, true);
    const ntAt = 8 + 24 * nv;
    const nt = dv.getUint32(ntAt, true);
    const wide = nv > 0xffff, ts = wide ? 20 : 14;
    const triAt = ntAt + 4 + 12 * nt;
    if (triAt + nt * ts !== bytes.length) throw new Error(`Terrain entry is ${bytes.length} bytes, expected ${triAt + nt * ts}.`);
    const m = {
      x: new Float32Array(nv), y: new Float32Array(nv), z: new Float32Array(nv),
      extra: new Float32Array(nv * 2), fan: new Uint32Array(nv),
      words: new Uint32Array(nt * 3), indices: new Uint32Array(nt * 3),
      material: new Uint16Array(nt), mapping: new Uint32Array(nt), spare: new Uint16Array(nt),
    };
    for (let i = 0, o = 8; i < nv; i++, o += 24) {
      m.x[i] = dv.getFloat32(o, true); m.y[i] = dv.getFloat32(o + 4, true); m.z[i] = dv.getFloat32(o + 8, true);
      m.extra[2 * i] = dv.getFloat32(o + 12, true); m.extra[2 * i + 1] = dv.getFloat32(o + 16, true);
      m.fan[i] = dv.getUint32(o + 20, true);
    }
    for (let i = 0, o = ntAt + 4; i < nt * 3; i++, o += 4) m.words[i] = dv.getUint32(o, true);
    for (let t = 0, o = triAt; t < nt; t++, o += ts) {
      m.material[t] = dv.getUint16(o, true);
      m.mapping[t] = dv.getUint32(o + 2, true);
      m.spare[t] = dv.getUint16(o + 6, true);
      for (let k = 0; k < 3; k++) {
        const v = wide ? dv.getUint32(o + 8 + 4 * k, true) : dv.getUint16(o + 8 + 2 * k, true);
        if (v >= nv) throw new Error('Terrain has a triangle that points past the last point.');
        m.indices[3 * t + k] = v;
      }
    }
    const t = new Terrain(m);
    t.bytes = bytes;
    t.layout = { ntAt, triAt, ts };
    return t;
  }

  /** @param m arrays as parse() makes them (owned from here on) */
  constructor(m) {
    Object.assign(this, m);
    this.pointCount = m.x.length;
    this.triangleCount = m.material.length;
    this.bytes = null; // null = triangles changed: toBytes() writes fresh
    this.meshIds = m.meshIds ?? null;
  }

  get topologyChanged() { return this.bytes == null; }

  /** Triangle across word k of triangle t, or -1 on the border. */
  across(t, k) {
    const n = this.words[3 * t + k] & BORDER;
    return n === BORDER ? -1 : n;
  }

  /** The two points of word k: corner k + 2 and corner k. */
  edgePoints(t, k) {
    return [this.indices[3 * t + (k + 2) % 3], this.indices[3 * t + k]];
  }

  sharpness(t, k) { return Math.min(4, (this.words[3 * t + k] >>> 28) & 7); }

  setZ(v, z) {
    this.z[v] = z;
    if (this.bytes) new DataView(this.bytes.buffer, this.bytes.byteOffset).setFloat32(8 + 24 * v + 8, z, true);
  }

  setWord(i, w) {
    this.words[i] = w >>> 0;
    if (this.bytes) new DataView(this.bytes.buffer, this.bytes.byteOffset).setUint32(this.layout.ntAt + 4 + 4 * i, w >>> 0, true);
  }

  /** Ground type and texture mapping of a triangle. */
  setGround(t, material, mapping) {
    this.material[t] = material; this.mapping[t] = mapping;
    if (this.bytes) {
      const dv = new DataView(this.bytes.buffer, this.bytes.byteOffset);
      const o = this.layout.triAt + t * this.layout.ts;
      dv.setUint16(o, material, true); dv.setUint32(o + 2, mapping, true);
    }
  }

  /** The word on the far side of word k of t (the same edge seen from there), or -1. */
  mirror(t, k) {
    const n = this.across(t, k);
    if (n < 0) return -1;
    for (let j = 0; j < 3; j++) if ((this.words[3 * n + j] & BORDER) === t) return 3 * n + j;
    return -1;
  }

  bounds() {
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (let i = 0; i < this.pointCount; i++) {
      const x = this.x[i], y = this.y[i];
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
    }
    return { x0, y0, x1, y1 };
  }

  /** The `vertex` entry's bytes. */
  toBytes() {
    if (this.bytes) return this.bytes;
    const nv = this.pointCount, nt = this.triangleCount;
    const wide = nv > 0xffff, ts = wide ? 20 : 14;
    const ntAt = 8 + 24 * nv, triAt = ntAt + 4 + 12 * nt;
    const out = new Uint8Array(triAt + ts * nt);
    const dv = new DataView(out.buffer);
    dv.setUint32(0, 6, true); dv.setUint32(4, nv, true);
    for (let i = 0, o = 8; i < nv; i++, o += 24) {
      dv.setFloat32(o, this.x[i], true); dv.setFloat32(o + 4, this.y[i], true); dv.setFloat32(o + 8, this.z[i], true);
      dv.setFloat32(o + 12, this.extra[2 * i], true); dv.setFloat32(o + 16, this.extra[2 * i + 1], true);
      dv.setUint32(o + 20, this.fan[i], true);
    }
    dv.setUint32(ntAt, nt, true);
    for (let i = 0, o = ntAt + 4; i < nt * 3; i++, o += 4) dv.setUint32(o, this.words[i], true);
    for (let t = 0, o = triAt; t < nt; t++, o += ts) {
      dv.setUint16(o, this.material[t], true); dv.setUint32(o + 2, this.mapping[t], true); dv.setUint16(o + 6, this.spare[t], true);
      for (let k = 0; k < 3; k++) {
        if (wide) dv.setUint32(o + 8 + 4 * k, this.indices[3 * t + k], true);
        else dv.setUint16(o + 8 + 2 * k, this.indices[3 * t + k], true);
      }
    }
    return out;
  }
}

/**
 * `MeshIDs`: u32 point count, an id per point, u32 triangle count, four ids
 * per triangle. Their meaning is not decoded; the Course Designer leaves the
 * entry out of a course it locks. New points get fresh ids above the largest;
 * a split triangle's halves both keep the ids of the triangle they came from.
 */
export function parseMeshIds(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const nv = dv.getUint32(0, true);
  const points = new Uint32Array(nv);
  for (let i = 0; i < nv; i++) points[i] = dv.getUint32(4 + 4 * i, true);
  const nt = dv.getUint32(4 + 4 * nv, true);
  const tris = new Uint32Array(nt * 4);
  for (let i = 0; i < nt * 4; i++) tris[i] = dv.getUint32(8 + 4 * nv + 4 * i, true);
  if (8 + 4 * nv + 16 * nt !== bytes.length) throw new Error('MeshIDs entry has an unexpected size.');
  return { points, tris };
}

export function meshIdBytes({ points, tris }) {
  const nv = points.length, nt = tris.length / 4;
  const out = new Uint8Array(8 + 4 * nv + 16 * nt);
  const dv = new DataView(out.buffer);
  dv.setUint32(0, nv, true);
  for (let i = 0; i < nv; i++) dv.setUint32(4 + 4 * i, points[i], true);
  dv.setUint32(4 + 4 * nv, nt, true);
  for (let i = 0; i < nt * 4; i++) dv.setUint32(8 + 4 * nv + 4 * i, tris[i], true);
  return out;
}
