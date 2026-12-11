// The `vertex` entry: the Course Designer's terrain mesh, version 6.
//
//   u32 version (6), u32 point count
//   per point, 24 bytes: f32 x, y, z (feet, z up, +y north), f32, f32,
//                        u16 + u16 flags (fan bookkeeping: leave alone)
//   u32 triangle count
//   per triangle, three u32 neighbour words, word k = the edge from corner
//     k + 2 to corner k: low 20 bits the triangle across it (0xFFFFF on the
//     mesh border), bits 26-27 which of its edges, bits 28-30 the edge's
//     sharpness (0 softest .. 4; the designer's -1 is stored as 4),
//     bit 31 the mesh border
//   per triangle: u16 terrain type, u32 mapping, u16, three point indices
//     (u16, or u32 when there are more than 65,535 points)
//
// The editor works on a copy of the entry's bytes and only ever rewrites
// heights and sharpness bits in place, so the layout (and everything APCD
// keeps about fans and ids) is untouched.

export const BORDER = 0xfffff;

export class Terrain {
  /** @param {Uint8Array} bytes unpacked `vertex` entry (kept, edited in place) */
  constructor(bytes) {
    this.bytes = bytes;
    const dv = (this.dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength));
    const version = dv.getUint32(0, true);
    if (version !== 6) throw new Error(`Terrain version ${version} is not one this tool knows (expected 6).`);
    const nv = (this.pointCount = dv.getUint32(4, true));
    this.pointOffset = 8;
    const ntAt = 8 + 24 * nv;
    const nt = (this.triangleCount = dv.getUint32(ntAt, true));
    this.neighbourOffset = ntAt + 4;
    this.triangleOffset = this.neighbourOffset + 12 * nt;
    this.wide = nv > 0xffff;
    this.triangleSize = this.wide ? 20 : 14;
    const expected = this.triangleOffset + nt * this.triangleSize;
    if (expected !== bytes.length) throw new Error(`Terrain entry is ${bytes.length} bytes, expected ${expected}.`);

    // Unpacked copies for fast reading (the bytes stay the source of truth).
    this.x = new Float32Array(nv); this.y = new Float32Array(nv); this.z = new Float32Array(nv);
    for (let i = 0, o = 8; i < nv; i++, o += 24) {
      this.x[i] = dv.getFloat32(o, true); this.y[i] = dv.getFloat32(o + 4, true); this.z[i] = dv.getFloat32(o + 8, true);
    }
    this.indices = new Uint32Array(nt * 3);
    this.material = new Uint16Array(nt);
    for (let t = 0, o = this.triangleOffset; t < nt; t++, o += this.triangleSize) {
      this.material[t] = dv.getUint16(o, true);
      for (let k = 0; k < 3; k++) {
        const v = this.wide ? dv.getUint32(o + 8 + 4 * k, true) : dv.getUint16(o + 8 + 2 * k, true);
        if (v >= nv) throw new Error('Terrain has a triangle that points past the last point.');
        this.indices[3 * t + k] = v;
      }
    }
    this.words = new Uint32Array(nt * 3);
    for (let i = 0, o = this.neighbourOffset; i < nt * 3; i++, o += 4) this.words[i] = dv.getUint32(o, true);
  }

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
    this.dv.setFloat32(this.pointOffset + 24 * v + 8, z, true);
  }

  setWord(i, w) {
    this.words[i] = w >>> 0;
    this.dv.setUint32(this.neighbourOffset + 4 * i, w >>> 0, true);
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
}
