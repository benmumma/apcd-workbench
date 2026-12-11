// Edge sharpness in bulk: every edge between two chosen sets of ground types
// gets one sharpness, both sides of the edge alike. The Course Designer's
// sharpness runs 0 (softest) to 4; its -1 (an upright wall) is stored as 4.

import { makePatch } from './patch.js';

export default {
  id: 'sharpness',
  label: 'Edge sharpness',
  help: 'Set the sharpness of every edge where the first ground meets the second, in one step.',
  knobs: [
    { key: 'from', label: 'Edges of', type: 'types', default: (ctx) => ctx.typesOf('fairway') },
    { key: 'to', label: 'Where they meet (none = any other ground)', type: 'types', default: (ctx) => ctx.typesOf('rough') },
    { key: 'value', label: 'Sharpness', type: 'select', options: [['0', '0 (softest)'], ['1', '1'], ['2', '2'], ['3', '3'], ['4', '4 / -1 (sharpest)']], default: () => '0' },
  ],
  usesPicks: false,

  plan(ctx, knobs) {
    const { terrain } = ctx;
    const from = new Set(knobs.from), to = new Set(knobs.to);
    const value = Number(knobs.value) & 7;
    const p = makePatch(this.label, '');
    if (!from.size) { p.summary = 'Pick at least one ground for "Edges of".'; return p; }
    const done = new Set();
    let edges = 0, changed = 0;
    const want = (i) => ((terrain.words[i] & ~(7 << 28)) | (value << 28)) >>> 0;
    const M = terrain.material;
    for (let t = 0; t < terrain.triangleCount; t++) {
      if (!from.has(M[t])) continue;
      for (let k = 0; k < 3; k++) {
        const n = terrain.across(t, k);
        if (n < 0 || M[n] === M[t] || from.has(M[n]) && !to.has(M[n])) continue;
        if (to.size && !to.has(M[n])) continue;
        const i = 3 * t + k, m = terrain.mirror(t, k);
        if (m < 0 || done.has(i)) continue;
        done.add(i); done.add(m);
        edges++;
        let any = false;
        for (const j of [i, m]) {
          const w = terrain.words[j], next = want(j);
          if (next !== w) { p.words.index.push(j); p.words.from.push(w); p.words.to.push(next); any = true; }
        }
        if (any) changed++;
      }
    }
    p.summary = `${edges.toLocaleString()} edges found, ${changed.toLocaleString()} changed to sharpness ${value}.`;
    return p;
  },
};
