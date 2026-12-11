# APCD Workbench

A web page that does the tedious parts of building a Links 2003 course in the
Arnold Palmer Course Designer (APCD). Open your own course save (`.crz`), run an
operation, save a new `.crz`, and keep working in APCD.

Everything runs in your browser. The course file never leaves your computer,
and your original file is never changed: every save is a new file.

## Workflows

The sidebar starts as a row of icons, one per workflow. Click one for its
options; **Back** returns to the list. Above the map: **Move**, **Lasso select**
(drag round an area; Shift adds), a hole picker that frames one hole at a time
and dims the rest, and **Points & edges** to see the mesh itself once zoomed in.

| Workflow | What it does |
| --- | --- |
| Copy & paste ground | Lasso an area and copy it: its own points, triangles, edge sharpness and ground come along exactly (a bunker's folded lip seams are taken whole). Click where it goes (R turns it 15°). The target's mesh is cut out under the copy plus a stitch ring, the copy is dropped in unchanged, and the ring is re-triangulated to join it to the ground round it. Heights either follow the ground there (the copy's shape laid on the local slope) or keep the copy's own heights. The cut reuses the removed points' and triangles' slots, so the rest of the file keeps its numbering. Laid path strips and water never move, and a paste whose ring would cross a long seam (a fairway or green edge, which the Designer lays folded over the ground) is refused with a note to move it. |
| Green shaping | The Course Designer-style green tools, on the lassoed area: Tier (draw a line; the left side as drawn rises or drops over a ramp), Ridge / swale (along a line), Mound / hollow (click a spot), Flatten (towards the plane through the area's edge), Slant (one even slope towards a direction) and Naturalize (smooth bumps and creases). Every edit fades to nothing over "Blend at the edge", so the ground round the area and its seams stay put; seam strips and water inside the area never move. By default the area is refined to 2 ft edges first so the shape has points to hold it, and refine plus shaping undo as one step. Slopes are shaded as in the Pins tool. |
| Pins & green slopes | Pick a hole, then move, add or remove its pins (18 slots per hole in the course header). The height comes from the green under the new spot. The green is shaded by slope, read over 6 ft as a golfer reads it, and each pin's slope and distance from the green's edge are listed; a pin past 4% or within 5 ft of the edge is flagged. Only the pins' bytes in the header change, and the mesh and `RayEngine` stay as they are. |
| Refine mesh | Splits long edges in the selected area (longest-edge bisection) until none is longer than the target, then flips diagonals on flat, same-ground pairs for rounder triangles. Points are only added on existing edges, so the ground keeps its exact shape. Seam strips, cart paths and water are left alone. |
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
`plan(ctx, knobs, picks)`, list it in `src/ops/index.js`, and give it a tile in
`WORKFLOWS` there. `plan` returns a patch (old and new heights, neighbour
words, ground, or a new mesh; see `src/ops/patch.js`) and changes nothing
itself. Whatever the patch lists is all the save check will let change. The page applies it, keeps it
for undo, and saves. `ctx` has the terrain (`src/crz/terrain.js`), the ground
types and the holes.

## How saving works

The rule: everything in the file stays identical except what you edited.

The file is an `ARC0` archive of zlib entries. Saving rewrites only the entries
an edit changed and copies every other entry's packed bytes and checksum
unchanged. Opening and saving with no edits gives back the identical file.

- Height and sharpness edits rewrite `vertex` in place.
- Refine adds points and triangles at the end, so every existing point and
  triangle keeps its number. Paste reuses the slots of what it cut out and adds
  only the extra at the end. Split triangles are rewritten in
  place, and the fans and neighbour words around them are fixed up. `MeshIDs`
  gets one fresh id per new point, and split triangles copy their parent's
  four ids. A course holds at most 1,048,574 triangles (neighbours use 20
  bits); refine stops there.

**Every save is checked.** Before a file is written, it is reopened and
compared with the one you opened. Every other entry must be byte-for-byte
the same. In the mesh, no point may move sideways, and no height, triangle,
ground or edge may differ unless an applied edit said it would change it. The
mesh's own links (neighbours, fans) are validated too. If anything fails, the
save is refused with the reason. The page shows what the check found, for
example "439 of 442 entries byte-for-byte identical… only 517 heights …
changed, all inside your edits".

### What is known about the format

- `vertex` v6: points (24 bytes: x, y, z feet, two floats, two u16 fan
  fields), triangle neighbour words (low 20 bits the triangle across, bits
  26-27 its edge, bits 28-30 sharpness, bit 31 border; word k is the edge from
  corner k + 2 to corner k), then triangles (u16 type, u32 mapping, u16, three
  point indices, u32 past 65,535 points).
- `TerrainTypes` v4 (243-byte records), `header` v15 (holes), `Mappings` v5
  (planar, strip and blend records), `Water`, `2DPlant` are read the same way as
  OpenLinks2003 documents them.
- Point fan field (the u32 after the floats): low 20 bits a triangle at the
  point (for a border point, the one whose border edge starts there), bits
  20-25 the fan size (+1 on the border), bits 26-27 the point's corner in
  that triangle, bit 31 border point.
- `MeshIDs`: one id per point (`0x8000xxxx`), four per triangle.
- Not decoded: `RayEngine`'s node layout (left for APCD to rebuild), what
  the four `MeshIDs` per triangle mean, `ObjectCull.dat`.

Next on the list: seam blends (new strip triangles along every boundary
between two grounds).

## Credits

The `.crz` layout follows [OpenLinks2003](https://github.com/crspytopgn/openlinks2003)
(MIT), `docs/formats/crz.md`. Links 2003 and the Course Designer belong to
Microsoft; nothing of theirs is in this repository.
