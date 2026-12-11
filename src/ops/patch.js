// A patch is one operation's result: old and new values for the heights and
// neighbour words it touches. Applying and undoing are the same walk, so the
// session keeps a stack of patches and nothing else.

export function makePatch(label, summary) {
  return { label, summary, z: { points: [], from: [], to: [] }, words: { index: [], from: [], to: [] } };
}

export function isEmpty(p) { return p.z.points.length === 0 && p.words.index.length === 0; }

/** @param dir 'do' or 'undo' */
export function applyPatch(terrain, p, dir = 'do') {
  const zs = dir === 'do' ? p.z.to : p.z.from;
  for (let i = 0; i < p.z.points.length; i++) terrain.setZ(p.z.points[i], zs[i]);
  const ws = dir === 'do' ? p.words.to : p.words.from;
  for (let i = 0; i < p.words.index.length; i++) terrain.setWord(p.words.index[i], ws[i]);
}

/** Checks before a save: finite heights, and both sides of every edge agree. */
export function validate(terrain) {
  const problems = [];
  for (let v = 0; v < terrain.pointCount; v++) {
    if (!Number.isFinite(terrain.z[v])) { problems.push(`point ${v} has no usable height`); break; }
  }
  let bad = 0;
  for (let t = 0; t < terrain.triangleCount && bad < 5; t++) {
    for (let k = 0; k < 3; k++) {
      const m = terrain.mirror(t, k);
      if (terrain.across(t, k) >= 0 && m < 0) { problems.push(`triangle ${t} edge ${k}: neighbour does not point back`); bad++; continue; }
      if (m >= 0 && terrain.sharpness(t, k) !== Math.min(4, (terrain.words[m] >>> 28) & 7)) {
        problems.push(`triangle ${t} edge ${k}: sharpness differs on the two sides`); bad++;
      }
    }
  }
  return problems;
}
