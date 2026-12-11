// The .crz container: "ARC0", total size, entry count, directory offset; zlib
// entries; a directory of 64-byte records at the end:
//   u32 0, name[32], offset, packed size, size, method (2 = zlib, 0 = stored),
//   checksum (Adler-32 of the unpacked bytes), flags (bit 0 = encrypted), u32.
// Layout after OpenLinks2003's docs/formats/crz.md (MIT).
//
// Only Course Designer saves are opened. A course locked for play only has
// its directory encrypted, or lacks the MeshIDs entry (the mesh's editing
// ids). Those are refused: they may be played in Links, never edited, and this
// tool never decrypts anything.

import { inflate, deflate, adler32 } from './zlib.js';

const HEADER = 16, RECORD = 64;
const td = new TextDecoder('latin1');

export class LockedCourseError extends Error {}

const u32 = (b, o) => (b[o] | (b[o + 1] << 8) | (b[o + 2] << 16) | (b[o + 3] << 24)) >>> 0;
const put32 = (b, o, v) => { b[o] = v; b[o + 1] = v >>> 8; b[o + 2] = v >>> 16; b[o + 3] = v >>> 24; };

export class CrzArchive {
  /** @param {Uint8Array} data the whole file */
  constructor(data) {
    this.data = data;
    if (data.length < HEADER || td.decode(data.subarray(0, 4)) !== 'ARC0') {
      throw new LockedCourseError('This course is locked for play only (or is not a course file). Only your own Course Designer saves can be edited.');
    }
    const count = u32(data, 8), dir = u32(data, 12);
    if (u32(data, 4) !== data.length || dir + count * RECORD > data.length) {
      throw new Error('Course file is damaged: its directory runs past the end of the file.');
    }
    this.dirOffset = dir;
    this.entries = [];
    for (let i = 0; i < count; i++) {
      const o = dir + i * RECORD;
      let e = o + 4;
      while (e < o + 36 && data[e]) e++;
      const entry = {
        index: i,
        name: td.decode(data.subarray(o + 4, e)),
        offset: u32(data, o + 36), packed: u32(data, o + 40), size: u32(data, o + 44),
        method: u32(data, o + 48), checksum: u32(data, o + 52), flags: u32(data, o + 56),
        record: data.subarray(o, o + RECORD),
      };
      if (entry.offset + entry.packed > data.length) throw new Error(`Course file is damaged: entry '${entry.name}' runs past the end.`);
      this.entries.push(entry);
    }
    if (this.entries.some((x) => x.flags & 1)) {
      throw new LockedCourseError('This course has encrypted entries: it is locked for play only and cannot be edited.');
    }
    if (!this.has('MeshIDs')) {
      throw new LockedCourseError('This course was locked in the Course Designer (it has no MeshIDs), so it is play-only and cannot be edited.');
    }
    if (!this.has('vertex')) throw new Error('This file has no terrain mesh (no vertex entry).');
  }

  find(name) {
    const n = name.toLowerCase();
    return this.entries.find((e) => e.name.toLowerCase() === n) ?? null;
  }

  has(name) { return this.find(name) != null; }

  /** The unpacked bytes of one entry. */
  async read(name) {
    const e = this.find(name);
    if (!e) throw new Error(`Course file has no '${name}' entry.`);
    const packed = this.data.subarray(e.offset, e.offset + e.packed);
    const out = e.method === 2 ? await inflate(packed) : e.method === 0 ? packed.slice() : null;
    if (!out) throw new Error(`Entry '${e.name}' uses unknown packing ${e.method}.`);
    if (out.length !== e.size) throw new Error(`Entry '${e.name}' unpacked to the wrong size.`);
    return out;
  }

  /**
   * A new file with some entries replaced or dropped. Every other entry keeps
   * its packed bytes, checksum and directory record exactly; entries keep
   * their order in the file and in the directory.
   * @param {Map<string, Uint8Array|null>} changes unpacked bytes, or null to drop
   */
  async write(changes = new Map()) {
    const byName = new Map([...changes].map(([k, v]) => [k.toLowerCase(), v]));
    const keep = this.entries.filter((e) => byName.get(e.name.toLowerCase()) !== null);
    const packedOf = new Map();
    for (const e of keep) {
      const next = byName.get(e.name.toLowerCase());
      if (next === undefined) packedOf.set(e, null);
      else packedOf.set(e, { bytes: await deflate(next), size: next.length, checksum: adler32(next) });
    }
    // Data in the file's own order (by offset), then the directory.
    const inFileOrder = [...keep].sort((a, b) => a.offset - b.offset);
    // Bytes between the header and the first entry, or between entries, are
    // kept with the entry that follows them (real saves have none, but a
    // byte-for-byte copy should not depend on that).
    let size = HEADER;
    const gapBefore = new Map();
    let prevEnd = HEADER;
    for (const e of [...this.entries].sort((a, b) => a.offset - b.offset)) {
      if (packedOf.has(e)) gapBefore.set(e, this.data.subarray(prevEnd, Math.max(prevEnd, e.offset)));
      prevEnd = Math.max(prevEnd, e.offset + e.packed);
    }
    const tail = this.data.subarray(prevEnd, this.dirOffset);
    for (const e of inFileOrder) size += gapBefore.get(e).length + (packedOf.get(e)?.bytes.length ?? e.packed);
    size += tail.length + keep.length * RECORD;

    const out = new Uint8Array(size);
    out.set(this.data.subarray(0, HEADER));
    let o = HEADER;
    const placed = new Map();
    for (const e of inFileOrder) {
      const gap = gapBefore.get(e);
      out.set(gap, o); o += gap.length;
      const p = packedOf.get(e);
      const bytes = p ? p.bytes : this.data.subarray(e.offset, e.offset + e.packed);
      out.set(bytes, o);
      placed.set(e, o);
      o += bytes.length;
    }
    out.set(tail, o); o += tail.length;
    const dir = o;
    for (const e of keep) {
      const rec = e.record.slice();
      const p = packedOf.get(e);
      put32(rec, 36, placed.get(e));
      if (p) { put32(rec, 40, p.bytes.length); put32(rec, 44, p.size); put32(rec, 48, 2); put32(rec, 52, p.checksum); }
      out.set(rec, o); o += RECORD;
    }
    put32(out, 4, size); put32(out, 8, keep.length); put32(out, 12, dir);
    return out;
  }
}
