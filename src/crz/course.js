// Small read-only entries: the terrain types (`TerrainTypes`) and the holes
// (`header`). Layouts after OpenLinks2003's docs/formats/crz.md (MIT).

export const GROUND_CLASSES = ['none', 'green', 'fairway', 'rough', 'sand', 'water', 'path', 'dirt', 'bushes', 'rocks', 'deepRough'];

const utf16 = new TextDecoder('utf-16le');

function wide(bytes, o, max) {
  let e = o;
  while (e < o + max && (bytes[e] | bytes[e + 1])) e += 2;
  return utf16.decode(bytes.subarray(o, e));
}

/** `TerrainTypes` v4: 243-byte records. */
export function parseTerrainTypes(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = dv.getUint32(0, true);
  if (version !== 4) throw new Error(`TerrainTypes version ${version} is not supported.`);
  const count = dv.getUint32(4, true);
  const out = [];
  for (let i = 0; i < count; i++) {
    const o = 8 + i * 243;
    const cls = dv.getUint32(o + 0x54, true);
    const blendA = dv.getUint32(o + 0xe7 + 4, true), blendB = dv.getUint32(o + 0xe7 + 8, true);
    out.push({
      index: i,
      groundClass: cls,
      ground: GROUND_CLASSES[cls] ?? 'unknown',
      color: [bytes[o + 0x60], bytes[o + 0x61], bytes[o + 0x62]],
      name: wide(bytes, o + 0x67, 64) || wide(bytes, o + 0xa7, 64) || `Type ${i}`,
      typeName: wide(bytes, o + 0xa7, 64),
      blend: [blendA, blendB].filter((b) => b && b !== i),
    });
  }
  // A designer's blended edge type has no class of its own: give it the class
  // of the first type it blends from, for display and default picks.
  for (const t of out) if (!t.groundClass && t.blend.length && out[t.blend[0]]) t.ground = out[t.blend[0]].ground;
  return out;
}

/** `header` v15: per hole tees, pins, aim points and the green's centre (feet). */
export function parseHoles(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let o = 0;
  const f = () => { const v = dv.getFloat32(o, true); o += 4; return v; };
  const u = () => { const v = dv.getUint32(o, true); o += 4; return v; };
  o = 4;
  const version = u();
  if (version !== 15) return [];
  o += 10;
  const count = u();
  if (count > 18) return [];
  const holes = [];
  for (let n = 0; n < count; n++) {
    const h = { number: n + 1, par: u(), tees: [], pins: [], pinSlots: [], aim: [] };
    o += 12;
    for (let i = 0; i < 5; i++) { const p = [f(), f(), f()]; f(); u(); if (u()) h.tees.push(p); }
    // 18 pin slots: x, y, z feet and a u32 (kept as it is). An empty slot is all zeros.
    for (let i = 0; i < 18; i++) {
      const at = o, p = [f(), f(), f()], flag = u();
      const used = !!(p[0] || p[1] || p[2]);
      h.pinSlots.push({ at, p: used ? p : null, flag });
      if (used) h.pins.push(p);
    }
    o += 8;
    for (let i = 0; i < 5; i++) { const p = [f(), f(), f()]; if (p[0] || p[1] || p[2]) h.aim.push(p); }
    h.green = [f(), f(), f()];
    o += 6;
    holes.push(h);
  }
  return holes;
}

/**
 * `Mappings` v5: just each record's kind (0 planar, 1 cylindrical,
 * 2 spherical, 3 strip, 4 blend). Triangles name a record by position in the
 * low 16 bits of their mapping field.
 */
export function parseMappingKinds(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (dv.getUint32(0, true) !== 5) throw new Error('Mappings version is not supported.');
  const count = dv.getUint32(4, true);
  const kinds = new Uint8Array(count);
  let o = 48;
  for (let i = 0; i < count; i++) {
    const kind = dv.getUint32(o, true);
    const nameLength = dv.getUint32(o + 8, true);
    o += 12 + nameLength;
    kinds[i] = kind;
    if (kind === 4) o += 20;
    else if (kind <= 2) o += 8 + 64;
    else if (kind === 3) {
      o += 8;
      const nt = dv.getUint32(o, true); o += 4 + 20 * nt;
      const nc = dv.getUint32(o, true); o += 4 + 16 * nc;
    } else throw new Error(`Unknown mapping kind ${kind}.`);
  }
  return kinds;
}

/** `Water`: the still-water triangles, as (first, count) runs. */
export function parseWaterRuns(bytes) {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const runs = dv.getUint32(4, true);
  const out = [];
  for (let i = 0; i < runs; i++) out.push([dv.getUint32(8 + 8 * i, true), dv.getUint32(12 + 8 * i, true)]);
  return out;
}
