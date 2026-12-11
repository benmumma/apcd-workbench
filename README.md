# APCD Workbench

A web page that does the tedious parts of building a Links 2003 course in the
Arnold Palmer Course Designer (APCD). Open your own course save (`.crz`), run an
operation, save a new `.crz`, and keep working in APCD.

Everything runs in your browser. The course file never leaves your computer,
and your original file is never changed: every save is a new file.

## Operations

| Operation | What it does |
| --- | --- |
| Sloping bunkers | Digs bunkers into pits: a floor tilted to the lip's own slope, deeper under the green-side face, a steep face toward the green and a gentler one at the back. The lip and every edge you drew stay exactly where they were. Click bunkers on the map to shape only those; sand areas over a size limit (waste areas) are skipped unless clicked. |
| Edge sharpness | Sets the sharpness (0 softest to 4, APCD's -1) of every edge where one set of grounds meets another, such as all fairway/rough edges, in one step. |

After an operation that moves ground, open the saved file in APCD and run
**Validate & Save** before playing it in Links: that rebuilds APCD's collision
data (`RayEngine`), which this tool leaves out when ground moves.

## Locked courses

Only Course Designer saves you can edit in APCD can be opened. A course locked
for play only (no `MeshIDs` entry, or encrypted) is refused, and this tool
never decrypts anything.

## Running it

It's a static page: no server, no account.

```
npm install
npm run dev        # http://localhost:5173
npm run build      # static files in dist/, for any web host (GitHub Pages: see .github/workflows)
npm test           # unit tests on a small built-in course
npm run check -- "My Course.crz" [out.crz]   # real-file check: byte-identical no-op save, every operation, reopen
```

Chrome and Edge save straight into a folder you pick; other browsers download
the file.

## Adding an operation

Write a module in `src/ops/` with an `id`, `label`, `help`, `knobs` and
`plan(ctx, knobs, picks)`, and list it in `src/ops/index.js`. `plan` returns a
patch (old and new heights, old and new neighbour words; see
`src/ops/patch.js`) and changes nothing itself. The page applies it, keeps it
for undo, and saves. `ctx` has the terrain (`src/crz/terrain.js`), the ground
types and the holes.

## How saving works

The file is an `ARC0` archive of zlib entries. Saving rewrites only the entries
an edit changed (today: `vertex`, the terrain mesh, edited in place: heights and
sharpness bits only, so point and triangle order, fans and `MeshIDs` stay
valid) and copies every other entry's packed bytes and checksum unchanged.
Opening and saving with no edits gives back the identical file.

### What is known about the format

- `vertex` v6: points (24 bytes: x, y, z feet, two floats, two u16 fan
  fields), triangle neighbour words (low 20 bits the triangle across, bits
  26-27 its edge, bits 28-30 sharpness, bit 31 border; word k is the edge from
  corner k + 2 to corner k), then triangles (u16 type, u32 mapping, u16, three
  point indices, u32 past 65,535 points).
- `TerrainTypes` v4 (243-byte records), `header` v15 (holes), `Mappings` v5
  (planar, strip and blend records), `Water`, `2DPlant` are read the same way as
  OpenLinks2003 documents them.
- Not decoded: `RayEngine`'s node layout (left for APCD to rebuild), what
  `MeshIDs` holds per triangle (fine while triangles are not added),
  `ObjectCull.dat`.

Next on the list: seam blends (new strip triangles along every boundary
between two grounds) and copy/paste of terrain. Both add triangles, so they wait
on tests of how APCD treats new `MeshIDs`.

## Credits

The `.crz` layout follows [OpenLinks2003](https://github.com/crspytopgn/openlinks2003)
(MIT), `docs/formats/crz.md`. Links 2003 and the Course Designer belong to
Microsoft; nothing of theirs is in this repository.
