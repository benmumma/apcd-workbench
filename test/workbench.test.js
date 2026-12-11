import { describe, it, expect } from 'vitest';
import { CrzArchive, LockedCourseError } from '../src/crz/archive.js';
import { adler32 } from '../src/crz/zlib.js';
import { openCourse } from '../src/session.js';
import { validate } from '../src/ops/patch.js';
import sharpness from '../src/ops/sharpness.js';
import slopeBunkers from '../src/ops/slopeBunkers.js';
import { archive, sampleCourse, gridTerrain } from './fixture.js';

const defaults = (op, s) => Object.fromEntries(op.knobs.map((k) => [k.key, k.default(s.ctx)]));
const same = (a, b) => a.length === b.length && a.every((x, i) => x === b[i]);

describe('archive', () => {
  it('saves an unedited course byte for byte', async () => {
    const bytes = await sampleCourse();
    const s = await openCourse(bytes);
    expect(same((await s.save()).bytes, bytes)).toBe(true);
  });

  it('replaces and drops entries, keeping the rest exactly', async () => {
    const bytes = await sampleCourse();
    const a = new CrzArchive(bytes);
    const next = new Uint8Array([1, 2, 3]);
    const out = new CrzArchive(await a.write(new Map([['Shapes', next], ['RayEngine', null]])));
    expect([...(await out.read('Shapes'))]).toEqual([1, 2, 3]);
    expect(out.find('Shapes').checksum).toBe(adler32(next));
    expect(out.has('RayEngine')).toBe(false);
    expect(out.entries.map((e) => e.name)).toEqual(['newformat', 'TerrainTypes', 'MeshIDs', 'vertex', 'Shapes']);
    const v = a.find('vertex'), v2 = out.find('vertex');
    expect(same(out.data.subarray(v2.offset, v2.offset + v2.packed), a.data.subarray(v.offset, v.offset + v.packed))).toBe(true);
  });

  it('refuses play-only courses', async () => {
    const noIds = await archive([['vertex', gridTerrain(3)]]);
    await expect(openCourse(noIds)).rejects.toThrow(LockedCourseError);
    const flagged = await archive([['MeshIDs', new Uint8Array(4)], ['vertex', gridTerrain(3), { flags: 1 }]]);
    await expect(openCourse(flagged)).rejects.toThrow(LockedCourseError);
    const scrambled = await sampleCourse();
    scrambled[0] = 0x13;
    await expect(openCourse(scrambled)).rejects.toThrow(LockedCourseError);
  });
});

describe('terrain', () => {
  it('reads points, triangles and neighbours that point back', async () => {
    const s = await openCourse(await sampleCourse());
    const t = s.terrain;
    expect(t.pointCount).toBe(441);
    expect(t.triangleCount).toBe(800);
    expect(validate(t)).toEqual([]);
    expect(t.across(0, 1)).toBe(-1); // bottom edge of the grid: border
    expect(s.ctx.typesOf('sand')).toEqual([1]);
  });
});

describe('edge sharpness', () => {
  it('sets both sides of every edge between the two grounds, and undoes', async () => {
    const s = await openCourse(await sampleCourse());
    const before = s.terrain.words.slice();
    const p = s.plan(sharpness, { from: [1], to: [0], value: '3' });
    expect(p.summary).toMatch(/^24 edges found, 24 changed/); // 6 cells a side, 4 sides
    s.apply(p);
    expect(validate(s.terrain)).toEqual([]);
    let three = 0;
    for (let i = 0; i < s.terrain.words.length; i++) if (((s.terrain.words[i] >>> 28) & 7) === 3) three++;
    expect(three).toBe(48);
    // Low bits (neighbour, edge) untouched.
    for (let i = 0; i < before.length; i++) expect(s.terrain.words[i] & 0x0fffffff).toBe(before[i] & 0x0fffffff);
    s.undo();
    expect(same(s.terrain.words, before)).toBe(true);
    // The bytes follow the edit and the undo.
    const reopened = await openCourse((await s.save()).bytes);
    expect(same(reopened.terrain.words, before)).toBe(true);
  });
});

describe('sloping bunkers', () => {
  it('digs the inside, leaves the rim and keeps RayEngine out of the save', async () => {
    const s = await openCourse(await sampleCourse());
    const z0 = s.terrain.z.slice();
    const knobs = { ...defaults(slopeBunkers, s), depth: 2 };
    const p = s.plan(slopeBunkers, knobs);
    expect(p.summary).toMatch(/^1 bunker shaped/);
    s.apply(p);
    const moved = new Set(p.z.points);
    // Rim of the 6x6 sand square: grid x or y 7 or 13 inside 7..13.
    for (let j = 7; j <= 13; j++) for (let i = 7; i <= 13; i++) {
      const v = j * 21 + i, rim = i === 7 || i === 13 || j === 7 || j === 13;
      if (rim) expect(moved.has(v)).toBe(false);
    }
    expect(moved.size).toBeGreaterThan(0);
    for (const v of moved) {
      expect(s.terrain.z[v]).toBeLessThan(z0[v]);
      expect(z0[v] - s.terrain.z[v]).toBeLessThanOrEqual(4 + 1e-4);
    }
    // Outside the sand nothing moves.
    expect([...moved].every((v) => { const i = v % 21, j = (v / 21) | 0; return i > 7 && i < 13 && j > 7 && j < 13; })).toBe(true);
    // Running it again steepens the faces but never digs past the limit.
    for (let r = 0; r < 3; r++) s.apply(s.plan(slopeBunkers, knobs));
    for (const v of moved) expect(z0[v] - s.terrain.z[v]).toBeLessThanOrEqual(4 + 1e-4);
    const out = new CrzArchive((await s.save()).bytes);
    expect(out.has('RayEngine')).toBe(false);
    expect(out.has('MeshIDs')).toBe(true);
  });

  it('skips big sand areas unless picked, and only does picked bunkers', async () => {
    const s = await openCourse(await sampleCourse());
    const knobs = { ...defaults(slopeBunkers, s), maxArea: 10 };
    expect(s.plan(slopeBunkers, knobs).z.points.length).toBe(0);
    const sandTri = s.terrain.material.indexOf(1);
    expect(s.plan(slopeBunkers, knobs, new Set([sandTri])).z.points.length).toBeGreaterThan(0);
    const roughTri = s.terrain.material.indexOf(0);
    expect(s.plan(slopeBunkers, defaults(slopeBunkers, s), new Set([roughTri])).z.points.length).toBe(0);
  });

  it('reports bunkers with no inner points', async () => {
    const s = await openCourse(await sampleCourse({ sand: [9, 10] }));
    const p = s.plan(slopeBunkers, defaults(slopeBunkers, s));
    expect(p.z.points.length).toBe(0);
    expect(p.summary).toMatch(/1 too coarse/);
  });
});
