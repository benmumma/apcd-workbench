import { describe, it, expect } from 'vitest';
import { openCourse } from '../src/session.js';
import { validate } from '../src/ops/patch.js';
import { GREEN_TOOLS, planGreen } from '../src/ops/greens.js';
import { sampleCourse } from './fixture.js';

// A 41 x 41 grid, 1 ft apart, ground z = 100 + 0.05 x. The "green" is the
// 20 x 20 square at 10..30.
const ground = (x) => 100 + 0.05 * x;
const tool = (id) => GREEN_TOOLS.find((g) => g.id === id);
const knobs = (g, more = {}) => ({ ...Object.fromEntries(g.knobs.map((k) => [k.key, k.default()])), ...more });

async function setup() {
  const bytes = await sampleCourse({ n: 41 });
  const s = await openCourse(bytes);
  const T = s.terrain;
  const inBox = (t) => [0, 1, 2].every((j) => { const v = T.indices[3 * t + j]; return T.x[v] >= 10 && T.x[v] <= 30 && T.y[v] >= 10 && T.y[v] <= 30; });
  s.selection = new Set(Array.from({ length: T.triangleCount }, (_, t) => t).filter(inBox));
  return { s, bytes };
}
const onEdge = (x, y) => x <= 10 || x >= 30 || y <= 10 || y >= 30;

describe('green shaping', () => {
  it('tier raises the left of the line, fades to nothing at the edge, saves only heights', async () => {
    const { s } = await setup();
    const g = tool('tier');
    // Drawn up the map at x = 20: the left is the low-x side.
    const p = planGreen(s.ctx, g, knobs(g, { height: 1, width: 2, fade: 4, refine: 0 }), { line: [[20, 5], [20, 35]] });
    expect(p.mesh).toBeNull();
    const z0 = s.terrain.z.slice();
    s.apply(p);
    const T = s.terrain;
    let left = 0, right = 0;
    for (let v = 0; v < T.pointCount; v++) {
      const d = T.z[v] - z0[v];
      if (onEdge(T.x[v], T.y[v])) { expect(d).toBe(0); continue; }
      if (T.x[v] <= 18 && T.x[v] >= 15 && T.y[v] >= 15 && T.y[v] <= 25) left = Math.max(left, d);
      if (T.x[v] >= 22) right = Math.max(right, Math.abs(d));
    }
    expect(left).toBeCloseTo(1, 5);
    expect(right).toBeLessThan(1e-6);
    const { report } = await s.save();
    expect(report).toMatch(/identical/);
  });

  it('mound rises at the spot; ridge along the line; negative height sinks', async () => {
    const { s } = await setup();
    const m = planGreen(s.ctx, tool('mound'), knobs(tool('mound'), { height: 0.8, radius: 4, fade: 2, refine: 0 }), { point: [20, 20] });
    s.apply(m);
    const T = s.terrain, at = (x, y) => T.z[y * 41 + x] - ground(x);
    expect(at(20, 20)).toBeCloseTo(0.8, 5);
    expect(at(25, 20)).toBeCloseTo(0, 6);
    s.undo();
    s.apply(planGreen(s.ctx, tool('ridge'), knobs(tool('ridge'), { height: -0.5, width: 3, fade: 2, refine: 0 }), { line: [[12, 20], [28, 20]] }));
    expect(at(20, 20)).toBeCloseTo(-0.5, 5);
    expect(at(20, 24)).toBeCloseTo(0, 6);
  });

  it('flatten, slant and naturalize move only inside the area', async () => {
    const { s } = await setup();
    const T = s.terrain;
    // A bump to flatten and smooth.
    for (let v = 0; v < T.pointCount; v++) if (Math.hypot(T.x[v] - 20, T.y[v] - 20) < 3) T.setZ(v, T.z[v] + 1);
    const before = T.z.slice();
    s.apply(planGreen(s.ctx, tool('flatten'), knobs(tool('flatten'), { fade: 0, refine: 0 })));
    expect(T.z[20 * 41 + 20]).toBeCloseTo(ground(20), 5);
    s.undo();
    expect([...T.z]).toEqual([...before]);
    s.apply(planGreen(s.ctx, tool('naturalize'), knobs(tool('naturalize'), { refine: 0, fade: 0 })));
    expect(T.z[20 * 41 + 20] - ground(20)).toBeLessThan(1);
    s.undo();
    // 3% falling to the right (90 degrees): z drops as x grows.
    s.apply(planGreen(s.ctx, tool('slant'), knobs(tool('slant'), { slope: 3, toward: 90, fade: 0, refine: 0 })));
    const row = 15 * 41;
    expect(T.z[row + 15] - T.z[row + 25]).toBeCloseTo(0.3, 5);
    for (let v = 0; v < T.pointCount; v++) if (onEdge(T.x[v], T.y[v])) expect(T.z[v]).toBe(before[v]);
  });

  it('refines first, then shapes, as one undo step that saves and reopens clean', async () => {
    const { s, bytes } = await setup();
    const T0 = s.terrain;
    const p = planGreen(s.ctx, tool('mound'), knobs(tool('mound'), { height: 1, radius: 5, refine: 0.6 }), { point: [20, 20] });
    expect(p.group?.length).toBe(2);
    s.apply(p);
    const T = s.terrain;
    expect(T.triangleCount).toBeGreaterThan(T0.triangleCount);
    expect(validate(T)).toEqual([]);
    const { bytes: out } = await s.save();
    const back = await openCourse(out);
    expect(back.terrain.pointCount).toBe(T.pointCount);
    expect([...back.terrain.z]).toEqual([...T.z]);
    expect(s.done.length).toBe(1);
    s.undo();
    expect(s.terrain.triangleCount).toBe(T0.triangleCount);
    const same = (await s.save()).bytes;
    expect(same.length === bytes.length && same.every((b, i) => b === bytes[i])).toBe(true);
  });

  it('asks for an area, a line or a spot first', async () => {
    const { s } = await setup();
    expect(planGreen(s.ctx, tool('tier'), knobs(tool('tier')), {}).summary).toMatch(/Draw a line/);
    expect(planGreen(s.ctx, tool('mound'), knobs(tool('mound')), {}).summary).toMatch(/Click a spot/);
    s.selection = new Set();
    expect(planGreen(s.ctx, tool('flatten'), knobs(tool('flatten'))).summary).toMatch(/Lasso/);
  });
});
