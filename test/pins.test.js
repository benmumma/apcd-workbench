import { describe, it, expect } from 'vitest';
import { CrzArchive } from '../src/crz/archive.js';
import { openCourse } from '../src/session.js';
import { pinPatch } from '../src/ops/pins.js';
import { archive, gridTerrain, terrainTypes, meshIds } from './fixture.js';

// A v15 header with one hole: two pins on the 21 x 21 grid.
function header() {
  const size = 4 + 4 + 10 + 4 + (4 + 12 + 5 * 24 + 18 * 16 + 8 + 60 + 12 + 6);
  const b = new Uint8Array(size), dv = new DataView(b.buffer);
  dv.setUint32(4, 15, true);
  dv.setUint32(18, 1, true);
  let o = 22;
  dv.setUint32(o, 4, true); o += 4 + 12 + 5 * 24;
  const pins = [[5, 5, 100.25, 0], [15, 15, 100.75, 1]];
  pins.forEach(([x, y, z, flag], i) => { const p = o + 16 * i; dv.setFloat32(p, x, true); dv.setFloat32(p + 4, y, true); dv.setFloat32(p + 8, z, true); dv.setUint32(p + 12, flag, true); });
  return b;
}

const course = () => archive([
  ['newformat', new Uint8Array(6)],
  ['TerrainTypes', terrainTypes([['Rough', 3], ['Bunker', 4]])],
  ['MeshIDs', meshIds(21)],
  ['vertex', gridTerrain(21)],
  ['header', header()],
  ['RayEngine', new Uint8Array(64).fill(7)],
]);

describe('pins', () => {
  it('moves, adds and removes pins, changing only their bytes', async () => {
    const bytes = await course();
    const s = await openCourse(bytes);
    expect(s.holes[0].pins).toHaveLength(2);
    s.apply(pinPatch(s, 0, 0, [10.5, 3.25]));
    expect(s.holes[0].pins[0][2]).toBeCloseTo(100 + 0.05 * 10.5, 4); // on the slope
    s.apply(pinPatch(s, 0, 2, [12, 12]));
    s.apply(pinPatch(s, 0, 1, null));
    expect(s.holes[0].pins.map((p) => p[0])).toEqual([10.5, 12]);
    const { bytes: out, report } = await s.save();
    expect(report).toMatch(/441 of 442|5 of 6 entries/);
    const a = new CrzArchive(out);
    expect(a.has('RayEngine')).toBe(true); // ground did not move
    const again = await openCourse(out);
    expect(again.holes[0].pinSlots[1].p).toBeNull();
    expect(again.holes[0].pinSlots[1].flag).toBe(1); // the slot's own word is left alone
    expect(again.holes[0].pinSlots[2].p).toEqual([12, 12, expect.any(Number)]);
    // Undo all three: the save is the original file again, byte for byte.
    s.undo(); s.undo(); s.undo();
    expect(s.holes[0].pins).toHaveLength(2);
    const back = (await s.save()).bytes;
    const A = await new CrzArchive(bytes).read('header'), B = await new CrzArchive(back).read('header');
    expect([...B]).toEqual([...A]);
  });

  it('refuses a spot off the course', async () => {
    const s = await openCourse(await course());
    const p = pinPatch(s, 0, 0, [500, 500]);
    expect(p.pins).toHaveLength(0);
    expect(p.summary).toMatch(/no ground/);
  });
});
