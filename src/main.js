import { openCourse } from './session.js';
import { WORKFLOWS, paste } from './ops/index.js';
import { copyArea, placeOutline } from './ops/paste.js';
import { flatten } from './ops/patch.js';
import { trianglesInPolygon } from './mesh/locate.js';
import { LockedCourseError } from './crz/archive.js';
import { TopView, holeBox, POINTS_FROM } from './view/topView.js';
import { GREEN_TOOLS, planGreen } from './ops/greens.js';
import { pinPatch, pinReport, greenSlopes, slopeColor, SLOPE_BANDS } from './ops/pins.js';

const $ = (id) => document.getElementById(id);
let session = null;
let fileName = '';
let fileHandle = null;
let lassos = [];          // the outlines that made the selection (feet)
const picks = new Set();  // clicked triangles (for operations that use picks)
const pickSpots = [];
let pasteKnobs = null;    // () => knob values, while the copy panel exists
let showPanel = null;     // id -> show that workflow
let pinsUi = null;        // { refresh(), place(feet) } while the pins panel exists
let greensUi = null;      // { line(poly), point(feet) } while the green shaping panel exists

const view = new TopView($('map'), {
  onPick(t, spot) {
    if (picks.has(t)) return;
    picks.add(t); pickSpots.push(spot);
    view.picks = pickSpots; view.redrawOverlays();
    status();
  },
  onLasso(poly, add) {
    const tris = trianglesInPolygon(session.terrain, poly);
    if (!add) { session.selection = new Set(); lassos = []; }
    for (const t of tris) session.selection.add(t);
    lassos.push(poly);
    view.redraw();
    status(); render();
  },
  onHover(feet) {
    if (!session.clipboard || !pasteKnobs) return;
    view.ghost = placeOutline(session.clipboard, feet, pasteKnobs().turn);
    view.redrawOverlays();
  },
  onPlace(feet, tool) {
    if (tool === 'pin') { pinsUi?.place(feet); return; }
    if (tool === 'point') { greensUi?.point(feet); return; }
    const knobs = { ...pasteKnobs(), at: feet };
    runPatch(session.plan(paste, knobs), $('pasteResult'));
  },
  onLine(poly) { greensUi?.line(poly); },
  onView() { status(); },
});

// ---------------------------------------------------------------- open

async function open(file, handle = null) {
  $('file').textContent = `Opening ${file.name}…`;
  try {
    session = await openCourse(new Uint8Array(await file.arrayBuffer()));
    fileName = file.name; fileHandle = handle;
  } catch (err) {
    session = null;
    $('file').textContent = err instanceof LockedCourseError ? err.message : `Could not open ${file.name}: ${err.message}`;
    render(); buildPanels();
    return;
  }
  $('file').textContent = fileName;
  picks.clear(); pickSpots.length = 0; lassos = [];
  view.picks = []; view.marks = []; view.ghost = null;
  view.show(session);
  const hole = $('hole');
  hole.length = 1;
  for (const h of session.holes) hole.add(new Option(`Hole ${h.number}`, String(h.number - 1)));
  $('saved').hidden = true;
  render(); buildPanels(); setTool('pan');
}

$('open').onchange = (e) => { const f = e.target.files[0]; if (f) open(f); e.target.value = ''; };
document.addEventListener('dragover', (e) => { e.preventDefault(); document.body.classList.add('drop'); });
document.addEventListener('dragleave', () => document.body.classList.remove('drop'));
document.addEventListener('drop', async (e) => {
  e.preventDefault(); document.body.classList.remove('drop');
  const item = [...e.dataTransfer.items].find((i) => i.kind === 'file');
  if (!item) return;
  const handle = item.getAsFileSystemHandle ? await item.getAsFileSystemHandle().catch(() => null) : null;
  open(item.getAsFile(), handle);
});

// ---------------------------------------------------------------- map tools

function setTool(tool) {
  view.setTool(tool);
  for (const b of document.querySelectorAll('[data-tool]')) b.classList.toggle('on', b.dataset.tool === tool);
  status();
}
for (const b of document.querySelectorAll('[data-tool]')) b.onclick = () => setTool(b.dataset.tool);
$('clearSel').onclick = () => { session.selection = new Set(); lassos = []; view.redraw(); render(); status(); };
$('hole').onchange = (e) => {
  const h = session.holes[Number(e.target.value)];
  view.setFocus(e.target.value === '' || !h ? null : holeBox(h));
  pinsUi?.refresh();
};
$('points').onchange = (e) => { view.showPoints = e.target.checked; view.redraw(); };
document.addEventListener('keydown', (e) => {
  if (e.target.closest?.('input, select')) return;
  if (!session) return;
  if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') { e.preventDefault(); $('undo').click(); }
  else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'y') { e.preventDefault(); $('redo').click(); }
  else if (e.key === 'Escape') setTool('pan');
  else if (e.key.toLowerCase() === 'r' && view.tool === 'paste') {
    const input = $('panelBody').querySelector('[data-knob=turn]');
    if (input) { input.value = ((Number(input.value) + (e.shiftKey ? -15 : 15) + 540) % 360) - 180; view.ghost = null; }
  }
});

function status() {
  if (!session) { $('status').textContent = ''; return; }
  const bits = [];
  if (session.selection.size) bits.push(`${session.selection.size.toLocaleString()} triangles selected`);
  if (picks.size) bits.push(`${picks.size} spot${picks.size === 1 ? '' : 's'} picked (sloping bunkers does only these)`);
  if (view.tool === 'lasso') bits.push('Drag round an area to select it; Shift adds to the selection');
  if (view.tool === 'paste') bits.push('Click to paste · R turns 15° · Esc stops');
  if (view.tool === 'pin') bits.push('Click the pin\'s new spot · Esc stops');
  if (view.tool === 'line') bits.push('Drag to draw the line; the tick marks its left side · Esc stops');
  if (view.tool === 'point') bits.push('Click the spot · Esc stops');
  if (view.showPoints && view.scale < POINTS_FROM) bits.push('Zoom in to see points and edges');
  $('status').textContent = bits.join(' · ');
  $('clearSel').disabled = !session.selection.size;
}

// ---------------------------------------------------------------- sidebar

function render() {
  const has = !!session;
  $('save').disabled = !has;
  $('undo').disabled = !session?.done.length;
  $('redo').disabled = !session?.undone.length;
  $('about').hidden = has;
  $('course').hidden = !has;
  $('toolbar').hidden = !has;
  if (has) {
    const t = session.terrain;
    $('course').innerHTML = `<h2>${esc(fileName)}</h2>
      <div class="muted">${t.pointCount.toLocaleString()} points · ${t.triangleCount.toLocaleString()} triangles ·
      ${session.types.length} ground types · ${session.holes.length} holes</div>
      ${session.done.length ? `<div class="result">${session.done.length} edit${session.done.length === 1 ? '' : 's'} not saved yet.</div>` : ''}`;
  }
  pinsUi?.refresh();
  greensUi?.refresh();
  $('notice').hidden = !session?.needsValidate;
  $('notice').innerHTML = 'After saving, open the file in the Course Designer and run <b>Validate &amp; Save</b> before playing it in Links: that rebuilds the collision data this tool leaves out when ground or triangles change.';
}

function goHome() {
  $('home').hidden = false; $('panel').hidden = true;
  if (view.pinMarks.length || view.shade || view.sketch) { view.pinMarks = []; view.shade = null; view.sketch = null; view.redraw(); }
  if (['paste', 'pin', 'line', 'point'].includes(view.tool)) setTool('pan');
}
$('back').onclick = goHome;

function buildPanels() {
  const tiles = $('tiles'), body = $('panelBody');
  tiles.innerHTML = ''; body.innerHTML = '';
  goHome();
  if (!session) return;
  const panels = new Map();
  for (const wf of WORKFLOWS) {
    const tile = document.createElement('button');
    tile.className = 'tile';
    tile.innerHTML = `<span class="icon">${wf.icon}</span><span>${esc(wf.label)}</span>`;
    tile.onclick = () => showPanel(wf.id);
    tiles.append(tile);
    const el = document.createElement('div');
    el.hidden = true;
    el.append(wf.kind === 'copy' ? copyPanel() : wf.kind === 'pins' ? pinsPanel() : wf.kind === 'greens' ? greensPanel() : opPanel(wf.op));
    body.append(el);
    panels.set(wf.id, el);
  }
  showPanel = (id) => {
    $('home').hidden = true; $('panel').hidden = false;
    for (const [k, el] of panels) el.hidden = k !== id;
    if (id !== 'pins') view.pinMarks = [];
    view.shade = null;
    if (id !== 'greens') view.sketch = null;
    view.redraw();
    pinsUi?.refresh();
    greensUi?.refresh();
  };
}

function opPanel(op) {
  const el = document.createElement('div');
  el.className = 'op';
  el.innerHTML = `<h2>${esc(op.label)}</h2><p class="help">${esc(op.help)}</p>`;
  if (op.usesSelection) {
    const row = document.createElement('div'); row.className = 'row';
    row.append(button('◌ Lasso an area', () => setTool('lasso')));
    el.append(row);
  }
  const knobs = {};
  for (const k of op.knobs) el.append(knobInput(k, knobs));
  const out = document.createElement('div');
  out.className = 'result';
  const run = button(op.usesSelection ? 'Apply to the selection' : op.usesPicks ? 'Apply' : 'Apply to the whole course', () => {
    const values = Object.fromEntries(Object.entries(knobs).map(([k, get]) => [k, get()]));
    runPatch(session.plan(op, values, op.usesPicks ? picks : new Set()), out);
  }, 'primary');
  el.append(run, out);
  return el;
}

function copyPanel() {
  const el = document.createElement('div');
  el.className = 'op';
  el.innerHTML = `<h2>Copy &amp; paste ground</h2>
    <ol class="steps"><li>Lasso the area to copy, with a little plain ground round it (Shift adds).</li><li>Copy it. Its own points, triangles, edges and ground come along exactly; a bunker's lip seams come whole.</li><li>Click on the map where its middle goes. The ground there is cut out under it and a ring round it, and the ring is re-stitched. Paste as often as you like.</li></ol>`;
  const info = document.createElement('div'); info.className = 'muted';
  const row = document.createElement('div'); row.className = 'row';
  const pasteBtn = button('Paste on the map…', () => setTool('paste'), 'primary');
  pasteBtn.disabled = true;
  const copyBtn = button('Copy selection', () => {
    const clip = session.selection.size ? copyArea(session.ctx) : null;
    session.clipboard = clip && !clip.error ? clip : null;
    info.textContent = !clip ? 'Select an area first.' : clip.error ? clip.error
      : `Copied ${clip.tris.toLocaleString()} triangles and ${clip.points.toLocaleString()} points (about ${Math.round(clip.area).toLocaleString()} sq ft).`;
    pasteBtn.disabled = !session.clipboard;
  });
  row.append(button('◌ Lasso an area', () => setTool('lasso')), copyBtn);
  el.append(row, info);
  const knobs = {};
  for (const k of paste.knobs) el.append(knobInput(k, knobs));
  pasteKnobs = () => Object.fromEntries(Object.entries(knobs).map(([k, get]) => [k, get()]));
  const out = document.createElement('div'); out.className = 'result'; out.id = 'pasteResult';
  el.append(pasteBtn, out);
  return el;
}

function pinsPanel() {
  const el = document.createElement('div');
  el.className = 'op';
  el.innerHTML = `<h2>Pins</h2><p class="help">Move, add or remove a hole's pin positions. The height comes from the green under the new spot. Only the pins change in the file. Slopes are read over 6 ft round each spot, as a golfer reads them; a pin is flagged past 4% or within 5 ft of the edge.</p>`;
  const holeSel = document.createElement('select');
  for (const h of session.holes) holeSel.add(new Option(`Hole ${h.number} (par ${h.par})`, String(h.number - 1)));
  holeSel.onchange = () => { $('hole').value = holeSel.value; view.setFocus(holeBox(session.holes[Number(holeSel.value)])); refresh(); };
  const shadeBox = document.createElement('label'); shadeBox.className = 'check';
  shadeBox.innerHTML = '<input type="checkbox" checked> Shade green slopes';
  const legend = document.createElement('div'); legend.className = 'legend';
  legend.innerHTML = SLOPE_BANDS.map(([, c, label]) => `<span><i style="background:rgb(${c.join(',')})"></i>${label}</span>`).join('');
  const list = document.createElement('div'); list.className = 'pins';
  const out = document.createElement('div'); out.className = 'result';
  const addBtn = button('+ Add a pin', () => startMove(session.holes[Number(holeSel.value)].pinSlots.findIndex((s) => !s.p)));
  el.append(holeSel, shadeBox, legend, list, addBtn, out);
  let moving = null; // slot being placed
  const shade = (t) => {
    const sl = greenSlopes(session).byTri.get(t);
    return sl == null ? null : slopeColor(sl);
  };
  shadeBox.querySelector('input').onchange = (e) => { view.shade = e.target.checked ? shade : null; view.redraw(); };
  const startMove = (slot) => {
    if (slot < 0) { out.className = 'result warn'; out.textContent = 'All 18 pin slots on this hole are used.'; return; }
    moving = slot; setTool('pin'); refresh();
  };
  const refresh = () => {
    if ($('panel').hidden || el.parentElement?.hidden) return;
    if ($('hole').value !== '' && $('hole').value !== holeSel.value) holeSel.value = $('hole').value;
    const hi = Number(holeSel.value), h = session.holes[hi];
    if ($('hole').value !== holeSel.value) { $('hole').value = holeSel.value; view.setFocus(holeBox(h)); }
    view.shade = shadeBox.querySelector('input').checked ? shade : null;
    list.innerHTML = '';
    h.pinSlots.forEach((s, i) => {
      if (!s.p) return;
      const r = pinReport(session, s.p);
      const row = document.createElement('div'); row.className = `pin${moving === i ? ' on' : ''}`;
      const info = r.green ? `${r.slope.toFixed(1)}% slope · ${r.edge != null ? `${Math.round(r.edge)} ft from the edge` : ''}` : 'not on a green';
      row.innerHTML = `<b>Pin ${i + 1}</b><span class="${r.green && r.slope <= 4 && (r.edge ?? 99) >= 5 ? '' : 'warnText'}">${info}</span>`;
      row.append(button('Move', () => startMove(i)), button('Remove', () => runPatch(pinPatch(session, hi, i, null), out)));
      list.append(row);
    });
    addBtn.disabled = !h.pinSlots.some((s) => !s.p);
    view.pinMarks = h.pinSlots.flatMap((s, i) => (s.p ? [{ x: s.p[0], y: s.p[1], label: String(i + 1), on: moving === i }] : []));
    view.redraw();
  };
  pinsUi = {
    refresh,
    place(feet) {
      if (moving == null) return;
      const slot = moving; moving = null; setTool('pan');
      runPatch(pinPatch(session, Number(holeSel.value), slot, feet), out);
    },
  };
  return el;
}

function greensPanel() {
  const el = document.createElement('div');
  el.className = 'op';
  el.innerHTML = `<h2>Green shaping</h2><ol class="steps"><li>Lasso the green, or the part of it to shape.</li><li>Pick a tool; draw its line or click its spot if it needs one.</li><li>Apply. The edit fades out towards the area's edge, so the ground round it and its seams stay put. Undo takes it back in one step.</li></ol>`;
  const toolRow = document.createElement('div'); toolRow.className = 'row tools';
  const shadeBox = document.createElement('label'); shadeBox.className = 'check';
  shadeBox.innerHTML = '<input type="checkbox" checked> Shade green slopes';
  const legend = document.createElement('div'); legend.className = 'legend';
  legend.innerHTML = SLOPE_BANDS.map(([, c, label]) => `<span><i style="background:rgb(${c.join(',')})"></i>${label}</span>`).join('');
  const body = document.createElement('div');
  const out = document.createElement('div'); out.className = 'result';
  el.append(toolRow, shadeBox, legend, body, out);
  const shade = (t) => { const sl = greenSlopes(session).byTri.get(t); return sl == null ? null : slopeColor(sl); };
  shadeBox.querySelector('input').onchange = () => refresh();
  let tool = GREEN_TOOLS[0], knobs = {}, sketch = { line: null, point: null };
  const buttons = new Map();
  for (const g of GREEN_TOOLS) {
    const b = button(`${g.icon} ${g.label}`, () => pick(g));
    b.title = g.help;
    buttons.set(g.id, b); toolRow.append(b);
  }
  const draw = () => { view.sketch = { line: tool.input === 'line' ? sketch.line : null, point: tool.input === 'point' ? sketch.point : null }; view.redrawOverlays(); };
  const pick = (g) => {
    tool = g; knobs = {};
    for (const [id, b] of buttons) b.classList.toggle('on', id === g.id);
    body.innerHTML = `<p class="help">${esc(g.help)}</p>`;
    const row = document.createElement('div'); row.className = 'row';
    row.append(button('◌ Lasso the area', () => setTool('lasso')));
    if (g.input === 'line') row.append(button('✎ Draw the line', () => setTool('line')));
    if (g.input === 'point') row.append(button('◎ Click the spot', () => setTool('point')));
    body.append(row);
    for (const k of g.knobs) body.append(knobInput(k, knobs));
    body.append(button('Apply to the selection', () => {
      const values = Object.fromEntries(Object.entries(knobs).map(([k, get]) => [k, get()]));
      runPatch(planGreen(session.ctx, tool, values, sketch), out);
      refresh();
    }, 'primary'));
    if (['line', 'point'].includes(view.tool)) setTool('pan');
    draw();
  };
  const refresh = () => {
    if ($('panel').hidden || el.parentElement?.hidden) return;
    view.shade = shadeBox.querySelector('input').checked ? shade : null;
    view.redraw();
    draw();
  };
  greensUi = {
    refresh,
    line(poly) { sketch.line = poly; setTool('pan'); draw(); },
    point(feet) { sketch.point = feet; setTool('pan'); draw(); },
  };
  pick(tool);
  return el;
}

function runPatch(patch, out) {
  const changed = session.apply(patch);
  out.className = changed ? 'result' : 'result warn';
  out.textContent = changed ? patch.summary : `Nothing changed. ${patch.summary}`;
  if (changed) {
    const withSel = flatten(patch).find((p) => p.selectAfter);
    if (withSel) session.selection = new Set(withSel.selectAfter);
    markPatch(patch);
  }
  $('saved').hidden = true;
  render(); status();
}

function knobInput(k, knobs) {
  const wrap = document.createElement('label');
  wrap.className = 'knob';
  wrap.innerHTML = `<span>${esc(k.label)}</span>`;
  const value = k.default(session.ctx);
  if (k.type === 'number') {
    const i = Object.assign(document.createElement('input'), { type: 'number', min: k.min, max: k.max, step: k.step, value });
    i.dataset.knob = k.key;
    knobs[k.key] = () => Number(i.value);
    wrap.append(i);
  } else if (k.type === 'select') {
    const s = document.createElement('select');
    for (const [v, label] of k.options) s.append(new Option(label, v, false, v === String(value)));
    knobs[k.key] = () => s.value;
    wrap.append(s);
  } else if (k.type === 'types') {
    const list = document.createElement('div');
    list.className = 'types';
    const chosen = new Set(value);
    const used = session.types.filter((t) => session.typeCounts[t.index] > 0)
      .sort((a, b) => (chosen.has(b.index) - chosen.has(a.index)) || a.ground.localeCompare(b.ground) || a.name.localeCompare(b.name));
    for (const t of used) {
      const row = document.createElement('label');
      const box = Object.assign(document.createElement('input'), { type: 'checkbox', checked: chosen.has(t.index) });
      box.onchange = () => (box.checked ? chosen.add(t.index) : chosen.delete(t.index));
      const c = view.colors?.[t.index] ?? [128, 128, 128];
      row.append(box, Object.assign(document.createElement('span'), { className: 'swatch', style: `background: rgb(${c.join(',')})` }),
        `${t.name} `, Object.assign(document.createElement('span'), { className: 'muted', textContent: `${t.ground} · ${session.typeCounts[t.index].toLocaleString()}` }));
      list.append(row);
    }
    knobs[k.key] = () => [...chosen];
    wrap.append(list);
  }
  return wrap;
}

function markPatch(patch) {
  const t = session.terrain;
  view.marks = [];
  for (const p of patch ? flatten(patch) : []) {
    for (const v of p.z.points) view.marks.push([t.x[v], t.y[v]]);
    const seen = new Set();
    for (const i of p.words.index) {
      const [a, b] = t.edgePoints((i / 3) | 0, i % 3);
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      view.marks.push([(t.x[a] + t.x[b]) / 2, (t.y[a] + t.y[b]) / 2]);
    }
  }
  if (view.marks.length > 200000) view.marks = [];
  view.redraw();
}

$('undo').onclick = () => {
  if (!session.undo()) return;
  const nt = session.terrain.triangleCount;
  session.selection = new Set([...session.selection].filter((t) => t < nt));
  markPatch(null); render(); status();
};
$('redo').onclick = () => { const p = session.redo(); if (p) { markPatch(p); render(); status(); } };

// ---------------------------------------------------------------- save

$('save').onclick = async () => {
  $('save').disabled = true;
  let result;
  try { result = await session.save(); } catch (err) { $('notice').hidden = false; $('notice').textContent = err.message; $('save').disabled = false; return; }
  $('save').disabled = false;
  const { bytes, report } = result;
  const suggested = fileName.replace(/(\.crz)?$/i, (m) => ` (workbench)${m || '.crz'}`);
  let where = null;
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({
        suggestedName: suggested,
        startIn: fileHandle ?? 'documents',
        types: [{ description: 'Links 2003 course', accept: { 'application/octet-stream': ['.crz'] } }],
      });
      const w = await h.createWritable();
      await w.write(bytes); await w.close();
      where = h.name;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  if (!where) {
    const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes])), download: suggested });
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
    where = `${suggested} in your downloads`;
  }
  $('saved').hidden = false;
  $('saved').textContent = `Saved as ${where}. ${report}`;
};

// ---------------------------------------------------------------- helpers

function button(text, onclick, cls = '') {
  return Object.assign(document.createElement('button'), { textContent: text, onclick, className: cls });
}
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }
render();
