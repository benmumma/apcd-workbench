// A patch is one operation's result. Small edits carry old and new values
// (heights, neighbour words, ground per triangle); applying and undoing are
// the same walk. An edit that changes the triangles (refine) carries the mesh
// before and after instead.
//
// Every patch also says what it was allowed to change (`touches`), which the
// save check holds the written file to.

export function makePatch(label, summary) {
  return {
    label, summary,
    z: { points: [], from: [], to: [] },
    words: { index: [], from: [], to: [] },
    ground: { tris: [], from: [], to: [] }, // [material, mapping] pairs
    mesh: null, // { before: Terrain, after: Terrain, touchedTris, touchedPoints, touchedWords }
    pins: [],   // { hole, slot, at (header byte offset), from: [x, y, z] | null, to: [x, y, z] | null }
  };
}

/** Several patches applied and undone as one step. */
export function groupPatch(label, summary, parts) {
  return { ...makePatch(label, summary), group: parts.filter((p) => !isEmpty(p)) };
}

/** The patch and every patch inside it, in order. */
export function flatten(p) { return p.group ? p.group.flatMap(flatten) : [p]; }

export function isEmpty(p) {
  if (p.group) return p.group.length === 0;
  return !p.mesh && !(p.pins?.length) && p.z.points.length === 0 && p.words.index.length === 0 && p.ground.tris.length === 0;
}

/** @returns the terrain to use from now on */
export function applyPatch(terrain, p, dir = 'do') {
  if (p.group) {
    const parts = dir === 'do' ? p.group : [...p.group].reverse();
    for (const q of parts) terrain = applyPatch(terrain, q, dir);
    return terrain;
  }
  if (p.mesh) return dir === 'do' ? p.mesh.after : p.mesh.before;
  const zs = dir === 'do' ? p.z.to : p.z.from;
  for (let i = 0; i < p.z.points.length; i++) terrain.setZ(p.z.points[i], zs[i]);
  const ws = dir === 'do' ? p.words.to : p.words.from;
  for (let i = 0; i < p.words.index.length; i++) terrain.setWord(p.words.index[i], ws[i]);
  const gs = dir === 'do' ? p.ground.to : p.ground.from;
  for (let i = 0; i < p.ground.tris.length; i++) terrain.setGround(p.ground.tris[i], gs[i][0], gs[i][1]);
  return terrain;
}

/**
 * Checks before a save: finite heights; both sides of every edge agree;
 * every point's fan fields match its triangles (the fields that hang the
 * Course Designer when wrong); limits on counts.
 */
export function validate(T) {
  const problems = [];
  const say = (s) => { if (problems.length < 8) problems.push(s); };
  if (T.triangleCount > 0xffffe) say(`${T.triangleCount} triangles is more than a course can hold (1,048,574)`);
  for (let v = 0; v < T.pointCount; v++) if (!Number.isFinite(T.z[v])) { say(`point ${v} has no usable height`); break; }
  const count = new Uint16Array(T.pointCount), borderTri = new Int32Array(T.pointCount).fill(-1);
  for (let t = 0; t < T.triangleCount; t++) {
    for (let k = 0; k < 3; k++) {
      count[T.indices[3 * t + k]]++;
      const n = T.across(t, k);
      if (n < 0) { borderTri[T.indices[3 * t + (k + 2) % 3]] = t; continue; }
      const m = T.mirror(t, k);
      if (m < 0) { say(`triangle ${t} edge ${k}: neighbour does not point back`); continue; }
      const [a, b] = T.edgePoints(t, k), [c, d] = T.edgePoints(n, m - 3 * n);
      if (a !== d || b !== c) say(`triangle ${t} edge ${k}: neighbour has a different edge`);
      if (((T.words[3 * t + k] >>> 26) & 3) !== ((m - 3 * n) + 2) % 3) say(`triangle ${t} edge ${k}: neighbour edge number is wrong`);
      if (T.sharpness(t, k) !== Math.min(4, (T.words[m] >>> 28) & 7)) say(`triangle ${t} edge ${k}: sharpness differs on the two sides`);
    }
  }
  for (let v = 0; v < T.pointCount && problems.length < 8; v++) {
    const f = T.fan[v];
    const tri = (f & 0xffff) | (((f >>> 16) & 15) << 16), size = (f >>> 20) & 63, corner = (f >>> 26) & 3, border = f >>> 31;
    const isBorder = borderTri[v] >= 0;
    if (!count[v]) continue; // a point no triangle uses
    if (tri >= T.triangleCount || T.indices[3 * tri + corner] !== v) say(`point ${v}: its fan names the wrong triangle`);
    else if (size !== count[v] + (isBorder ? 1 : 0)) say(`point ${v}: fan size ${size}, has ${count[v]} triangles`);
    else if (border !== (isBorder ? 1 : 0)) say(`point ${v}: border flag is wrong`);
    else if (isBorder && tri !== borderTri[v]) say(`point ${v}: border fan should start at its border triangle`);
  }
  return problems;
}
