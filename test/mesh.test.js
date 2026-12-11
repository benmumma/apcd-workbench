import { describe, it, expect } from 'vitest';
import { CrzArchive } from '../src/crz/archive.js';
import { Terrain, parseMeshIds } from '../src/crz/terrain.js';
import { openCourse } from '../src/session.js';
import { validate } from '../src/ops/patch.js';
import { verifySave, allowedChanges } from '../src/verify.js';
import refineMesh from '../src/ops/refineMesh.js';
import paste, { copyArea } from '../src/ops/paste.js';
import slopeBunkers from '../src/ops/slopeBunkers.js';
import { sampleCourse } from './fixture.js';

const defaults = (op, s) => Object.fromEntries(op.knobs.map((k) => [k.key, k.default(s.ctx)]));
const all = (n) => new Set(Array.from({ length: n }, (_, i) => i));

describe('refine mesh', () => {
  it('splits long edges, keeps the ground shape, and saves only what changed', async () => {
    const bytes = await sampleCourse();
    const s = await openCourse(bytes);
    const T0 = s.terrain, z0 = T0.z.slice();
    // A patch in the middle of the grid.
    s.selection = new Set([...all(T0.triangleCount)].filter((t) => { const c = (t >> 1) % 20, r = (t >> 1) / 20 | 0; return c >= 3 && c < 9 && r >= 3 && r < 9; }));
    const p = s.plan(refineMesh, { target: 0.8, flip: 'yes' });
    expect(p.mesh).toBeTruthy();
    s.apply(p);
    const T = s.terrain;
    expect(validate(T)).toEqual([]);
    expect(T.triangleCount).toBeGreaterThan(T0.triangleCount);
    // Old points keep their heights; new ones sit on the (planar) ground.
    for (let v = 0; v < T0.pointCount; v++) expect(T.z[v]).toBe(z0[v]);
    for (let v = T0.pointCount; v < T.pointCount; v++) expect(T.z[v]).toBeCloseTo(100 + 0.05 * T.x[v], 4);
    // Every edge inside the area is now short enough... except at its edge.
    const out = (await s.save()).bytes;
    const back = await openCourse(out);
    expect(validate(back.terrain)).toEqual([]);
    expect(back.terrain.triangleCount).toBe(T.triangleCount);
    const ids0 = parseMeshIds(await new CrzArchive(bytes).read('MeshIDs'));
    const ids1 = parseMeshIds(await new CrzArchive(out).read('MeshIDs'));
    expect([...ids1.points.subarray(0, ids0.points.length)]).toEqual([...ids0.points]);
    expect(ids1.points.length).toBe(T.pointCount);
    expect(ids1.tris.length).toBe(4 * T.triangleCount);
    expect(new Set(ids1.points).size).toBe(ids1.points.length);
    s.undo();
    expect(s.terrain.triangleCount).toBe(T0.triangleCount);
    const same = (await s.save()).bytes;
    expect(same.length === bytes.length && same.every((b, i) => b === bytes[i])).toBe(true);
  });
});

describe('copy and paste', () => {
  // A 41 x 41 grid with a 6 x 6 bunker dug at 7..13; copy the bunker and a
  // ring of rough, paste it on open ground.
  const setup = async () => {
    const bytes = await sampleCourse({ n: 41 });
    const s = await openCourse(bytes);
    s.apply(s.plan(slopeBunkers, { ...defaults(slopeBunkers, s), depth: 2 }));
    const T = s.terrain;
    const inBox = (t, lo, hi) => [0, 1, 2].every((j) => { const v = T.indices[3 * t + j]; return T.x[v] >= lo && T.x[v] <= hi && T.y[v] >= lo && T.y[v] <= hi; });
    s.selection = new Set([...all(T.triangleCount)].filter((t) => inBox(t, 6, 14)));
    s.clipboard = copyArea(s.ctx);
    return { s, bytes };
  };
  const depthBelowGround = (T, v) => (100 + 0.05 * T.x[v]) - T.z[v];

  it('carries the copied mesh exactly and stitches only its edge', async () => {
    const { s } = await setup();
    const clip = s.clipboard;
    expect(clip.error).toBeUndefined();
    expect(clip.tris).toBe(128); // 8 x 8 cells
    const T0 = s.terrain;
    const p = s.plan(paste, { mode: 'relief', margin: 2, turn: 0, ground: 'yes', at: [28, 28] });
    expect(p.mesh).toBeTruthy();
    s.apply(p);
    const T = s.terrain;
    expect(validate(T)).toEqual([]);
    // Every copied triangle is there: same shape (depth below the slope),
    // same ground, same edges.
    const srcDepth = [...clip.pz].map((z, i) => (100 + 0.05 * clip.px[i]) - z).sort((a, b) => a - b);
    const placed = new Set();
    for (const t of p.selectAfter) for (let j = 0; j < 3; j++) placed.add(T.indices[3 * t + j]);
    const inPiece = [...placed].filter((v) => T.x[v] >= 24 - 1e-3 && T.x[v] <= 32 + 1e-3 && T.y[v] >= 24 - 1e-3 && T.y[v] <= 32 + 1e-3);
    expect(inPiece.length).toBe(81);
    const depth = inPiece.map((v) => depthBelowGround(T, v)).sort((a, b) => a - b);
    depth.forEach((d, i) => expect(d).toBeCloseTo(srcDepth[i], 3));
    let sand = 0;
    for (const t of p.selectAfter) if (T.material[t] === 1) sand++;
    expect(sand).toBe(72);
    // Nothing outside the cut moved.
    for (let v = 0; v < T0.pointCount; v++) {
      if (p.mesh.movedPoints.has(v)) continue;
      expect(T.x[v]).toBe(T0.x[v]); expect(T.z[v]).toBe(T0.z[v]);
    }
    const { report } = await s.save();
    expect(report).toMatch(/byte-for-byte identical/);
    expect(report).toMatch(/reused points/);
  });

  it('turns, undoes, and refuses spots off the course', async () => {
    const { s } = await setup();
    const T0 = s.terrain;
    const p = s.plan(paste, { mode: 'absolute', margin: 3, turn: 30, ground: 'no', at: [27, 26] });
    expect(p.mesh).toBeTruthy();
    s.apply(p);
    expect(validate(s.terrain)).toEqual([]);
    const back = await openCourse((await s.save()).bytes);
    expect(validate(back.terrain)).toEqual([]);
    s.undo();
    expect(s.terrain).toBe(T0);
    const off = s.plan(paste, { mode: 'relief', margin: 2, turn: 0, ground: 'yes', at: [38, 38] });
    expect(off.mesh).toBeNull();
    expect(off.summary).toMatch(/edge of the course/);
  });
});

describe('save check', () => {
  it('refuses a file that changed outside the edit', async () => {
    const s = await openCourse(await sampleCourse());
    const nothing = allowedChanges([]);
    // Another entry changed.
    const shapes = await s.archive.write(new Map([['Shapes', new Uint8Array([9])]]));
    expect((await verifySave(s.archive, shapes, nothing)).ok).toBe(false);
    // A height nobody asked for.
    const T = Terrain.parse(await s.archive.read('vertex'));
    T.setZ(5, T.z[5] + 1);
    const moved = await s.archive.write(new Map([['vertex', T.toBytes()]]));
    const r = await verifySave(s.archive, moved, nothing);
    expect(r.ok).toBe(false);
    expect(r.problems.join()).toMatch(/point 5 changed height outside the edit/);
    // The untouched file passes.
    expect((await verifySave(s.archive, await s.archive.write(new Map()), nothing)).ok).toBe(true);
  });
});
