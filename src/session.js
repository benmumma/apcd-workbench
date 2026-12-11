// One open course: the archive, the editable terrain, and the stack of
// applied patches. Shared by the page and the command-line check.

import { CrzArchive } from './crz/archive.js';
import { Terrain } from './crz/terrain.js';
import { parseTerrainTypes, parseHoles } from './crz/course.js';
import { applyPatch, isEmpty, validate } from './ops/patch.js';

export async function openCourse(bytes) {
  const archive = new CrzArchive(bytes);
  const terrain = new Terrain(await archive.read('vertex'));
  const types = archive.has('TerrainTypes') ? parseTerrainTypes(await archive.read('TerrainTypes')) : [];
  const holes = archive.has('header') ? parseHoles(await archive.read('header')) : [];
  return new Session(archive, terrain, types, holes);
}

export class Session {
  constructor(archive, terrain, types, holes) {
    Object.assign(this, { archive, terrain, types, holes });
    this.done = [];
    this.undone = [];
    // Triangles per type, so pickers can list only types in use.
    this.typeCounts = new Uint32Array(Math.max(types.length, 1 + terrain.material.reduce((a, b) => (b > a ? b : a), 0)));
    for (const m of terrain.material) this.typeCounts[m]++;
    const self = this;
    this.ctx = {
      terrain, types, holes,
      // own: only types whose own class is that ground (not blended edge types).
      typesOf: (ground, { own = false } = {}) => types
        .filter((t) => t.ground === ground && (!own || !t.blend.length) && self.typeCounts[t.index] > 0)
        .map((t) => t.index),
    };
  }

  plan(op, knobs, picks) { return op.plan(this.ctx, knobs, picks); }

  apply(patch) {
    if (isEmpty(patch)) return false;
    applyPatch(this.terrain, patch, 'do');
    this.done.push(patch);
    this.undone = [];
    return true;
  }

  undo() {
    const p = this.done.pop();
    if (!p) return null;
    applyPatch(this.terrain, p, 'undo');
    this.undone.push(p);
    return p;
  }

  redo() {
    const p = this.undone.pop();
    if (!p) return null;
    applyPatch(this.terrain, p, 'do');
    this.done.push(p);
    return p;
  }

  get dirty() { return this.done.length > 0; }

  /** The edited file. Throws with the validator's findings if the mesh is off. */
  async save() {
    const problems = validate(this.terrain);
    if (problems.length) throw new Error(`Not saved, the mesh failed its checks: ${problems.join('; ')}`);
    if (!this.dirty) return this.archive.write();
    const changes = new Map([['vertex', this.terrain.bytes]]);
    // RayEngine is APCD's collision index over triangle heights. Moved ground
    // makes it stale, so it is left out: APCD rebuilds it on Validate & Save.
    if (this.done.some((p) => p.z.points.length) && this.archive.has('RayEngine')) changes.set('RayEngine', null);
    return this.archive.write(changes);
  }

  get needsValidate() { return this.done.some((p) => p.z.points.length) && this.archive.has('RayEngine'); }
}
