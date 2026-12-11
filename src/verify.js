// The save check: reopen the file about to be written and compare it with the
// file that was opened. Anything that differs must be something an applied
// edit said it would change; otherwise the save is refused.

import { CrzArchive } from './crz/archive.js';
import { Terrain, parseMeshIds } from './crz/terrain.js';
import { flatten } from './ops/patch.js';

/** What the applied patches may change, gathered from session.done. */
export function allowedChanges(done) {
  const a = { mesh: false, pins: new Set(), xy: new Set(), z: new Set(), words: new Set(), ground: new Set(), tris: new Set(), fans: new Set(), topology: false, moved: false };
  for (const p of done.flatMap(flatten)) {
    for (const e of p.pins ?? []) for (let i = 0; i < 12; i++) a.pins.add(e.at + i);
    if (p.mesh || p.z.points.length || p.words.index.length || p.ground.tris.length) a.mesh = true;
    for (const v of p.z.points) a.z.add(v);
    for (const i of p.words.index) a.words.add(i);
    for (const t of p.ground.tris) a.ground.add(t);
    if (p.mesh) {
      a.topology = true;
      for (const t of p.mesh.touchedTris) a.tris.add(t);
      for (const v of p.mesh.touchedPoints) a.fans.add(v);
      for (const i of p.mesh.touchedWords) a.words.add(i);
      // Paste reuses the slots of the points it cut out.
      for (const v of p.mesh.movedPoints ?? []) { a.xy.add(v); a.z.add(v); a.fans.add(v); }
      for (const t of p.mesh.touchedTris) a.ground.add(t);
    }
    if (p.z.points.length || p.mesh) a.moved = true;
  }
  return a;
}

const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);
const bits = (f) => new Uint32Array(f.buffer, f.byteOffset, f.length);

/**
 * @param {CrzArchive} input the opened file
 * @param {Uint8Array} output the bytes about to be saved
 * @param allowed from allowedChanges()
 * @returns {Promise<{ ok: boolean, problems: string[], report: string }>}
 */
export async function verifySave(input, output, allowed) {
  const problems = [];
  const say = (s) => { if (problems.length < 12) problems.push(s); };
  const out = new CrzArchive(output);

  // Entries: same names in the same order, RayEngine alone may go.
  const expected = input.entries.filter((e) => !(allowed.moved && e.name === 'RayEngine')).map((e) => e.name);
  const got = out.entries.map((e) => e.name);
  if (!same(expected, got)) say(`entries differ: expected ${expected.length}, got ${got.length}`);

  let identical = 0;
  for (const e of input.entries) {
    const o = out.find(e.name);
    if (!o) continue;
    if ((e.name === 'vertex' && allowed.mesh) || (e.name === 'MeshIDs' && allowed.topology)) continue;
    if (e.name === 'header' && allowed.pins.size) {
      // Only the bytes of the moved pins may differ.
      const A = await input.read('header'), B = await out.read('header');
      let pins = 0; // bytes changed inside the pins
      if (A.length !== B.length) say("the course header's size changed");
      else for (let i = 0; i < A.length; i++) if (A[i] !== B[i]) { if (allowed.pins.has(i)) pins++; else { say(`course header byte ${i} changed outside the pins`); break; } }
      continue;
    }
    const a = input.data.subarray(e.offset, e.offset + e.packed), b = out.data.subarray(o.offset, o.offset + o.packed);
    if (o.size !== e.size || o.checksum !== e.checksum || o.flags !== e.flags || o.method !== e.method || !same(a, b)) say(`entry '${e.name}' changed`);
    else identical++;
  }

  const A = Terrain.parse(await input.read('vertex')), B = Terrain.parse(await out.read('vertex'));
  const nv0 = A.pointCount, nt0 = A.triangleCount;
  if (!allowed.topology && (B.pointCount !== nv0 || B.triangleCount !== nt0)) say('the number of points or triangles changed');
  if (B.pointCount < nv0 || B.triangleCount < nt0) say('points or triangles were removed');

  const ax = bits(A.x), bx = bits(B.x), ay = bits(A.y), by = bits(B.y), az = bits(A.z), bz = bits(B.z);
  const ae = bits(A.extra), be = bits(B.extra);
  let heights = 0, fans = 0, moved = 0;
  for (let v = 0; v < nv0; v++) {
    if (ax[v] !== bx[v] || ay[v] !== by[v] || ae[2 * v] !== be[2 * v] || ae[2 * v + 1] !== be[2 * v + 1]) {
      if (!allowed.xy.has(v)) { say(`point ${v} moved sideways`); continue; }
      moved++;
    }
    if (az[v] !== bz[v]) { heights++; if (!allowed.z.has(v)) say(`point ${v} changed height outside the edit`); }
    if (A.fan[v] !== B.fan[v]) { fans++; if (!allowed.fans.has(v)) say(`point ${v}: fan fields changed outside the edit`); }
  }
  let tris = 0, grounds = 0, words = 0;
  for (let t = 0; t < nt0; t++) {
    const corners = A.indices[3 * t] !== B.indices[3 * t] || A.indices[3 * t + 1] !== B.indices[3 * t + 1] || A.indices[3 * t + 2] !== B.indices[3 * t + 2];
    if (corners) { tris++; if (!allowed.tris.has(t)) say(`triangle ${t} changed corners outside the edit`); }
    if (A.material[t] !== B.material[t] || A.mapping[t] !== B.mapping[t]) { grounds++; if (!allowed.ground.has(t)) say(`triangle ${t} changed ground outside the edit`); }
    if (A.spare[t] !== B.spare[t] && !allowed.tris.has(t)) say(`triangle ${t} changed a field outside the edit`);
    for (let k = 0; k < 3; k++) {
      if (A.words[3 * t + k] !== B.words[3 * t + k]) { words++; if (!allowed.words.has(3 * t + k)) say(`triangle ${t} edge ${k} changed outside the edit`); }
    }
  }

  if (allowed.topology) {
    const ia = parseMeshIds(await input.read('MeshIDs')), ib = parseMeshIds(await out.read('MeshIDs'));
    if (ib.points.length !== B.pointCount || ib.tris.length !== 4 * B.triangleCount) say('MeshIDs does not match the mesh');
    if (!same(ia.points, ib.points.subarray(0, nv0))) say("existing points' MeshIDs changed");
    for (let t = 0; t < nt0; t++) {
      if (allowed.tris.has(t)) continue;
      for (let j = 0; j < 4; j++) if (ia.tris[4 * t + j] !== ib.tris[4 * t + j]) { say(`triangle ${t}'s MeshIDs changed outside the edit`); break; }
    }
  }

  const parts = [];
  if (allowed.pins.size) parts.push(`${allowed.pins.size / 12} pin slot${allowed.pins.size === 12 ? '' : 's'} in the course header`);
  if (heights) parts.push(`${heights.toLocaleString()} heights`);
  if (words) parts.push(`${words.toLocaleString()} edge words`);
  if (grounds) parts.push(`${grounds.toLocaleString()} triangles' ground`);
  if (moved) parts.push(`${moved.toLocaleString()} reused points`);
  if (tris) parts.push(`${tris.toLocaleString()} replaced, split or flipped triangles`);
  if (B.triangleCount > nt0) parts.push(`${(B.triangleCount - nt0).toLocaleString()} new triangles and ${(B.pointCount - nv0).toLocaleString()} new points`);
  const report = `Checked against the original: ${identical} of ${input.entries.length} entries byte-for-byte identical`
    + (input.entries.length - got.length ? ', RayEngine left out for APCD to rebuild' : '')
    + `. Only ${parts.join(', ') || 'nothing'} changed, all inside your edits.`;
  return { ok: problems.length === 0, problems, report };
}
