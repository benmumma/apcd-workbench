import { openCourse } from './session.js';
import { OPERATIONS } from './ops/index.js';
import { LockedCourseError } from './crz/archive.js';
import { TopView } from './view/topView.js';

const $ = (id) => document.getElementById(id);
let session = null;
let fileName = '';
let fileHandle = null;
const picks = new Set();
const pickSpots = [];

const view = new TopView($('map'), {
  onPick(t, spot) {
    if (!session) return;
    if (picks.has(t)) return;
    picks.add(t); pickSpots.push(spot);
    view.picks = pickSpots; view.redraw();
    const type = session.types[session.terrain.material[t]];
    showPicks(type ? `Picked ${type.name}` : 'Picked');
  },
});

function showPicks(text) {
  $('picks').hidden = picks.size === 0;
  $('pickText').textContent = `${text} · ${picks.size} spot${picks.size === 1 ? '' : 's'}: operations that use picks only change ground you clicked.`;
}
$('clearPicks').onclick = () => { picks.clear(); pickSpots.length = 0; view.picks = []; view.redraw(); showPicks(''); };

// ---------------------------------------------------------------- open

async function open(file, handle = null) {
  $('file').textContent = `Opening ${file.name}…`;
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    session = await openCourse(bytes);
    fileName = file.name; fileHandle = handle;
  } catch (err) {
    session = null;
    $('file').textContent = err instanceof LockedCourseError ? err.message : `Could not open ${file.name}: ${err.message}`;
    render();
    renderOps();
    return;
  }
  $('file').textContent = fileName;
  picks.clear(); pickSpots.length = 0; view.picks = []; view.marks = [];
  view.show(session);
  render();
  renderOps();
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

// ---------------------------------------------------------------- panels

function render() {
  const has = !!session;
  $('save').disabled = !has;
  $('undo').disabled = !session?.done.length;
  $('redo').disabled = !session?.undone.length;
  $('about').hidden = has;
  $('course').hidden = !has;
  if (has) {
    const t = session.terrain;
    $('course').innerHTML = `<h2>${esc(fileName)}</h2>
      <div class="muted">${t.pointCount.toLocaleString()} points · ${t.triangleCount.toLocaleString()} triangles ·
      ${session.types.length} ground types · ${session.holes.length} holes</div>
      ${session.done.length ? `<div class="result">${session.done.length} edit${session.done.length === 1 ? '' : 's'} not saved yet.</div>` : ''}`;
  }
  $('notice').hidden = !session?.needsValidate;
  $('notice').innerHTML = 'Ground has moved. After saving, open the file in the Course Designer and run <b>Validate &amp; Save</b> before playing it in Links: that rebuilds the collision data this tool leaves out.';
}

function renderOps() {
  const box = $('ops');
  box.innerHTML = '';
  if (!session) return;
  for (const op of OPERATIONS) {
    const el = document.createElement('div');
    el.className = 'op';
    el.innerHTML = `<h2>${esc(op.label)}</h2><p class="help">${esc(op.help)}</p>`;
    const knobs = {};
    for (const k of op.knobs) el.append(knobInput(k, knobs));
    const run = document.createElement('button');
    run.className = 'primary';
    run.textContent = `Apply${op.usesPicks ? '' : ' to the whole course'}`;
    const out = document.createElement('div');
    out.className = 'result';
    run.onclick = () => {
      const values = Object.fromEntries(Object.entries(knobs).map(([k, get]) => [k, get()]));
      const patch = session.plan(op, values, op.usesPicks ? picks : new Set());
      const changed = session.apply(patch);
      out.className = changed ? 'result' : 'result warn';
      out.textContent = changed ? patch.summary : `Nothing changed. ${patch.summary}`;
      markPatch(changed ? patch : null);
      render();
    };
    el.append(run, out);
    box.append(el);
  }
}

function knobInput(k, knobs) {
  const wrap = document.createElement('label');
  wrap.className = 'knob';
  wrap.innerHTML = `<span>${esc(k.label)}</span>`;
  const value = k.default(session.ctx);
  if (k.type === 'number') {
    const i = Object.assign(document.createElement('input'), { type: 'number', min: k.min, max: k.max, step: k.step, value });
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
  view.marks = patch ? patch.z.points.map((v) => [t.x[v], t.y[v]]) : [];
  if (patch && !patch.z.points.length) {
    // Edge edits: mark each changed edge's middle.
    const seen = new Set();
    for (const i of patch.words.index) {
      const tri = (i / 3) | 0, k = i % 3;
      const [a, b] = t.edgePoints(tri, k);
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      if (seen.has(key)) continue;
      seen.add(key);
      view.marks.push([(t.x[a] + t.x[b]) / 2, (t.y[a] + t.y[b]) / 2]);
    }
  }
  view.redraw();
}

$('undo').onclick = () => { if (session.undo()) { markPatch(null); render(); } };
$('redo').onclick = () => { const p = session.redo(); if (p) { markPatch(p); render(); } };

// ---------------------------------------------------------------- save

$('save').onclick = async () => {
  let bytes;
  try { bytes = await session.save(); } catch (err) { alertBox(err.message); return; }
  const suggested = fileName.replace(/(\.crz)?$/i, (m) => ` (workbench)${m || '.crz'}`);
  if (window.showSaveFilePicker) {
    try {
      const h = await window.showSaveFilePicker({
        suggestedName: suggested,
        startIn: fileHandle ?? 'documents',
        types: [{ description: 'Links 2003 course', accept: { 'application/octet-stream': ['.crz'] } }],
      });
      const w = await h.createWritable();
      await w.write(bytes); await w.close();
      $('file').textContent = `${fileName}: saved as ${h.name}`;
      return;
    } catch (err) {
      if (err.name === 'AbortError') return;
    }
  }
  const a = Object.assign(document.createElement('a'), { href: URL.createObjectURL(new Blob([bytes])), download: suggested });
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10_000);
  $('file').textContent = `${fileName}: saved as ${suggested} in your downloads`;
};

function alertBox(text) { $('notice').hidden = false; $('notice').textContent = text; }
function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]); }

render();
