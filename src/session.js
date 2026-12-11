// One open course: the archive, the editable terrain, the stack of applied
// patches, the selection and the clipboard. Shared by the page and the
// command-line check.

import { CrzArchive } from './crz/archive.js';
import { Terrain, parseMeshIds, meshIdBytes } from './crz/terrain.js';
import { parseTerrainTypes, parseHoles, parseMappingKinds, parseWaterRuns } from './crz/course.js';
import { applyPatch, isEmpty, validate } from './ops/patch.js';
import { allowedChanges, verifySave } from './verify.js';

export async function openCourse(bytes) {
  const archive = new CrzArchive(bytes);
  const terrain = Terrain.parse(await archive.read('vertex'));
  terrain.meshIds = parseMeshIds(await archive.read('MeshIDs'));
  const types = archive.has('TerrainTypes') ? parseTerrainTypes(await archive.read('TerrainTypes')) : [];
  const holes = archive.has('header') ? parseHoles(await archive.read('header')) : [];
  const mappingKinds = archive.has('Mappings') ? parseMappingKinds(await archive.read('Mappings')) : new Uint8Array(0);
  const water = archive.has('Water') ? parseWaterRuns(await archive.read('Water')) : [];
  return new Session(archive, terrain, { types, holes, mappingKinds, water });
}

export class Session {
  constructor(archive, terrain, { types, holes, mappingKinds, water }) {
    Object.assign(this, { archive, terrain, types, holes, mappingKinds, water });
    this.done = [];
    this.undone = [];
    this.selection = new Set(); // triangle numbers
    this.clipboard = null;
    this.typeCounts = new Uint32Array(Math.max(types.length, 1 + terrain.material.reduce((a, b) => (b > a ? b : a), 0)));
    for (const m of terrain.material) this.typeCounts[m]++;
    const waterTri = new Uint8Array(terrain.triangleCount);
    for (const [first, count] of water) waterTri.fill(1, first, Math.min(first + count, waterTri.length));
    this.waterTri = waterTri;
    const self = this;
    this.ctx = {
      get terrain() { return self.terrain; },
      types, holes,
      get selection() { return self.selection; },
      get clipboard() { return self.clipboard; },
      // own: only types whose own class is that ground (not blended edge types).
      typesOf: (ground, { own = false } = {}) => types
        .filter((t) => t.ground === ground && (!own || !t.blend.length) && self.typeCounts[t.index] > 0)
        .map((t) => t.index),
      /** Strip and blend mappings list their triangles; water runs too. */
      isLaidStrip: (t) => (self.mappingKinds[self.terrain.mapping[t] & 0xffff] ?? 0) >= 3,
      /** Laid path strips (their mapping lists the triangles by id). */
      isStrip: (t) => (self.mappingKinds[self.terrain.mapping[t] & 0xffff] ?? 0) === 3,
      isWater: (t) => t < waterTri.length && waterTri[t] === 1,
    };
  }

  plan(op, knobs, picks) { return op.plan(this.ctx, knobs, picks); }

  apply(patch) {
    if (isEmpty(patch)) return false;
    this.terrain = applyPatch(this.terrain, patch, 'do');
    this.done.push(patch);
    this.undone = [];
    return true;
  }

  undo() {
    const p = this.done.pop();
    if (!p) return null;
    this.terrain = applyPatch(this.terrain, p, 'undo');
    this.undone.push(p);
    return p;
  }

  redo() {
    const p = this.undone.pop();
    if (!p) return null;
    this.terrain = applyPatch(this.terrain, p, 'do');
    this.done.push(p);
    return p;
  }

  get dirty() { return this.done.length > 0; }
  get needsValidate() { return this.dirty && allowedChanges(this.done).moved && this.archive.has('RayEngine'); }

  /**
   * The edited file, checked: the mesh passes its checks, and reopened, the
   * file differs from the original only where the edits said it would.
   * @returns {Promise<{ bytes: Uint8Array, report: string }>}
   */
  async save() {
    const problems = validate(this.terrain);
    if (problems.length) throw new Error(`Not saved, the mesh failed its checks: ${problems.join('; ')}`);
    const allowed = allowedChanges(this.done);
    const changes = new Map();
    if (this.dirty) changes.set('vertex', this.terrain.toBytes());
    if (allowed.topology) changes.set('MeshIDs', meshIdBytes(this.terrain.meshIds));
    // RayEngine is APCD's collision index over the triangles. Moved ground or
    // new triangles make it stale, so it is left out: APCD rebuilds it on
    // Validate & Save.
    if (allowed.moved && this.archive.has('RayEngine')) changes.set('RayEngine', null);
    const bytes = await this.archive.write(changes);
    const check = await verifySave(this.archive, bytes, allowed);
    if (!check.ok) throw new Error(`Not saved, the file would differ from the original outside your edits: ${check.problems.join('; ')}`);
    return { bytes, report: check.report };
  }
}
