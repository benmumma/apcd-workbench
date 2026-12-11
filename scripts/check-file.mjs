#!/usr/bin/env node
// Checks the workbench against a real Course Designer save:
//   npm run check -- "My Course.crz" [out.crz]
// 1. open and save with no edits: must give back the same bytes;
// 2. run every operation with its defaults, report what it did, save, reopen;
// 3. with out.crz, write that edited file (for a test in APCD).
import { readFileSync, writeFileSync } from 'node:fs';
import { openCourse } from '../src/session.js';
import { OPERATIONS } from '../src/ops/index.js';

const [, , input, output] = process.argv;
if (!input) { console.error('usage: npm run check -- <course.crz> [out.crz]'); process.exit(2); }
const bytes = new Uint8Array(readFileSync(input));
let t = performance.now();
const s = await openCourse(bytes);
const ms = () => `${Math.round(performance.now() - t)} ms`;
console.log(`opened in ${ms()}: ${s.terrain.pointCount.toLocaleString()} points, ${s.terrain.triangleCount.toLocaleString()} triangles, ${s.types.length} types, ${s.holes.length} holes`);

t = performance.now();
const { bytes: same } = await s.save();
const identical = same.length === bytes.length && same.every((b, i) => b === bytes[i]);
console.log(`no-op save in ${ms()}: ${identical ? 'byte-identical' : 'DIFFERENT'}`);
if (!identical) process.exit(1);

for (const op of OPERATIONS) {
  const knobs = Object.fromEntries(op.knobs.map((k) => [k.key, k.default(s.ctx)]));
  t = performance.now();
  if (op.usesSelection) continue;
  const p = s.plan(op, knobs);
  console.log(`${op.label} (${ms()}): ${p.summary}`);
  s.apply(p);
}

t = performance.now();
const { bytes: out, report } = await s.save();
console.log(`edited save in ${ms()}: ${(out.length / 1e6).toFixed(1)} MB. ${report}`);
const again = await openCourse(out);
const z = s.terrain.z, z2 = again.terrain.z;
let diff = 0;
for (let i = 0; i < z.length; i++) if (z[i] !== z2[i]) diff++;
console.log(`reopened: ${diff ? `${diff} heights differ` : 'heights match'}; entries ${again.archive.entries.length} (was ${s.archive.entries.length})`);
if (output) { writeFileSync(output, out); console.log(`wrote ${output}`); }
