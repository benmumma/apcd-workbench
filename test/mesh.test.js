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
  it('moves only points under the pasted outline', async () => {
    const s = await openCourse(await sampleCourse());
    s.apply(s.plan(slopeBunkers, { ...defaults(slopeBunkers, s), depth: 2 }));
    const T = s.terrain;
    s.selection = new Set([...all(T.triangleCount)].filter((t) => T.material[t] === 1));
    s.clipboard = copyArea(s.ctx, [[7, 7], [13, 7], [13, 13], [7, 13]]);
    const z0 = s.terrain.z.slice();
    const p = s.plan(paste, { mode: 'relief', blend: 0, turn: 0, ground: 'yes', refine: 'no', at: [16, 4] });
    expect(p.z.points.length).toBeGreaterThan(0);
    for (const v of p.z.points) {
      const x = s.terrain.x[v], y = s.terrain.y[v];
      expect(x >= 13 && x <= 19 && y >= 1 && y <= 7).toBe(true);
    }
    expect(p.ground.tris.length).toBeGreaterThan(0);
    s.apply(p);
    for (const v of p.z.points) {
      const x = s.terrain.x[v], y = s.terrain.y[v];
      const edge = x === 13 || x === 19 || y === 1 || y === 7;
      if (edge) expect(Math.abs(s.terrain.z[v] - z0[v])).toBeLessThan(0.05); // the rim meets the ground
      else expect(s.terrain.z[v]).toBeLessThan(z0[v]);
    }
    expect(validate(s.terrain)).toEqual([]);
    const { report } = await s.save();
    expect(report).toMatch(/byte-for-byte identical/);
  });

  it('refines the target first when asked, as one undo step', async () => {
    const s = await openCourse(await sampleCourse());
    const T = s.terrain;
    s.selection = new Set([...all(T.triangleCount)].filter((t) => T.material[t] === 1));
    s.clipboard = copyArea(s.ctx, [[7, 7], [13, 7], [13, 13], [7, 13]]);
    s.clipboard.spacing = 0.5;
    const p = s.plan(paste, { mode: 'absolute', blend: 2, turn: 30, ground: 'no', refine: 'yes', at: [15, 5] });
    expect(p.group?.length).toBe(2);
    s.apply(p);
    expect(s.terrain.triangleCount).toBeGreaterThan(T.triangleCount);
    expect(validate(s.terrain)).toEqual([]);
    await s.save();
    s.undo();
    expect(s.terrain.triangleCount).toBe(T.triangleCount);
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
