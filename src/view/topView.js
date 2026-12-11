// Top view of the mesh: every triangle filled with its ground class's colour,
// shaded by its slope so dug bunkers and mounds show. A buffer of the
// triangle under each pixel lets a click pick ground.
//
// Tools: 'pan' (drag pans, click picks), 'lasso' (drag draws an area to
// select), 'paste' (the copied outline follows the pointer, click places it),
// 'pin' and 'point' (click places), 'line' (drag draws an open line).
// The wheel zooms in every tool. Overlays: selected triangles, points and
// edges (when zoomed in), the hole in focus, moved points, the paste outline.

const PALETTE = {
  none: [150, 150, 150], green: [70, 170, 70], fairway: [110, 175, 80], rough: [70, 120, 50], sand: [225, 210, 160],
  water: [60, 110, 190], path: [170, 170, 170], dirt: [150, 110, 70], bushes: [50, 90, 40], rocks: [130, 125, 120], deepRough: [60, 95, 45],
};

/** Zoom (pixels per foot) from which points and edges are drawn. */
export const POINTS_FROM = 1.5;

export class TopView {
  constructor(canvas, handlers = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.on = handlers; // onPick(t, feet), onLasso(poly, add), onHover(feet), onPlace(feet, tool), onLine(poly), onView()
    this.session = null;
    this.tool = 'pan';
    this.marks = [];      // [x, y] feet: points an edit moved
    this.picks = [];      // [x, y] feet: clicked spots
    this.ghost = null;    // paste outline, feet
    this.shade = null;    // (t) => [r, g, b] | null: a color that wins over the ground's
    this.pinMarks = [];   // { x, y, label, on }
    this.lasso = null;    // outline being drawn, feet
    this.line = null;     // open line being drawn, feet
    this.sketch = null;   // { line?: [x, y][], point?: [x, y] }: a green tool's line or spot
    this.focus = null;    // { x0, y0, x1, y1 } hole box, feet
    this.showPoints = false;
    this.pending = false;
    this.bindInput();
    new ResizeObserver(() => this.redraw()).observe(canvas);
  }

  show(session) {
    this.session = session;
    this.world = session.terrain.bounds();
    // By ground class: designers' own map colours are often arbitrary.
    this.colors = session.types.map((ty) => PALETTE[ty.ground] ?? PALETTE.none);
    this.focus = null;
    this.fit();
  }

  setTool(tool) {
    this.tool = tool;
    this.canvas.style.cursor = tool === 'pan' ? 'grab' : 'crosshair';
    if (tool !== 'paste') this.ghost = null;
    this.redraw();
  }

  /** Fit the view to a box (feet), or the whole course. */
  fit(box = this.focus ?? this.world) {
    const { x0, y0, x1, y1 } = box;
    const w = this.canvas.clientWidth || 800, h = this.canvas.clientHeight || 600;
    this.scale = Math.min(w / Math.max(1, x1 - x0), h / Math.max(1, y1 - y0)) * 0.94;
    this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    this.redraw();
  }

  setFocus(box) { this.focus = box; this.fit(); }

  toPx(x, y) {
    const w = this.canvas.width, h = this.canvas.height;
    return [w / 2 + (x - this.cx) * this.scale, h / 2 - (y - this.cy) * this.scale];
  }

  toFeet(px, py) {
    const w = this.canvas.width, h = this.canvas.height;
    return [this.cx + (px - w / 2) / this.scale, this.cy - (py - h / 2) / this.scale];
  }

  redraw() {
    if (this.pending) return;
    this.pending = true;
    requestAnimationFrame(() => { this.pending = false; this.draw(); this.on.onView?.(); });
  }

  /** Only the overlays changed (ghost, lasso): skip the triangle raster. */
  redrawOverlays() {
    if (!this.base) return this.redraw();
    if (this.pendingOverlay) return;
    this.pendingOverlay = true;
    requestAnimationFrame(() => { this.pendingOverlay = false; this.ctx.putImageData(this.base, 0, 0); this.drawOverlays(); });
  }

  draw() {
    const cv = this.canvas;
    const w = (cv.width = cv.clientWidth), h = (cv.height = cv.clientHeight);
    const ctx = this.ctx;
    if (!this.session || !w || !h) { ctx.clearRect(0, 0, w, h); this.base = null; return; }
    const T = this.session.terrain;
    const sel = this.session.selection;
    const img = ctx.createImageData(w, h);
    const px = new Uint32Array(img.data.buffer);
    px.fill(0xff2a2a2a);
    const owner = (this.owner = new Int32Array(w * h).fill(-1));
    const X = T.x, Y = T.y, Z = T.z, I = T.indices, M = T.material;
    const s = this.scale, ox = w / 2 - this.cx * s, oy = h / 2 + this.cy * s;
    const F = this.focus;
    const lx = -0.5, ly = 0.5, lz = 0.7;
    for (let t = 0; t < T.triangleCount; t++) {
      const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
      const ax = ox + X[a] * s, ay = oy - Y[a] * s, bx = ox + X[b] * s, by = oy - Y[b] * s, cx = ox + X[c] * s, cy = oy - Y[c] * s;
      let minx = Math.floor(Math.min(ax, bx, cx)), maxx = Math.ceil(Math.max(ax, bx, cx));
      let miny = Math.floor(Math.min(ay, by, cy)), maxy = Math.ceil(Math.max(ay, by, cy));
      if (maxx < 0 || maxy < 0 || minx >= w || miny >= h) continue;
      const ux = X[b] - X[a], uy = Y[b] - Y[a], uz = Z[b] - Z[a], vx = X[c] - X[a], vy = Y[c] - Y[a], vz = Z[c] - Z[a];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const nl = Math.hypot(nx, ny, nz) || 1;
      let lit = 0.55 + 0.6 * Math.max(0, (nx * lx + ny * ly + nz * lz) / nl);
      if (F) {
        const mx = (X[a] + X[b] + X[c]) / 3, my = (Y[a] + Y[b] + Y[c]) / 3;
        if (mx < F.x0 || mx > F.x1 || my < F.y0 || my > F.y1) lit *= 0.3;
      }
      const col = (this.shade && this.shade(t)) || this.colors[M[t]] || PALETTE.none;
      let r = col[0] * lit, g = col[1] * lit, bl = col[2] * lit;
      if (sel.has(t)) { r = r * 0.55 + 255 * 0.45; g = g * 0.55 + 215 * 0.45; bl = bl * 0.55; }
      const rgb = (0xff000000 | (Math.min(255, bl) << 16) | (Math.min(255, g) << 8) | Math.min(255, r)) >>> 0;
      if (maxx - minx <= 1 && maxy - miny <= 1) {
        const x = Math.round((ax + bx + cx) / 3), y = Math.round((ay + by + cy) / 3);
        if (x >= 0 && y >= 0 && x < w && y < h) { px[y * w + x] = rgb; owner[y * w + x] = t; }
        continue;
      }
      minx = Math.max(0, minx); miny = Math.max(0, miny); maxx = Math.min(w - 1, maxx); maxy = Math.min(h - 1, maxy);
      const area = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
      if (area === 0) continue;
      const sg = area > 0 ? 1 : -1;
      for (let y = miny; y <= maxy; y++) {
        const py = y + 0.5;
        for (let x = minx; x <= maxx; x++) {
          const qx = x + 0.5;
          const e0 = ((bx - ax) * (py - ay) - (by - ay) * (qx - ax)) * sg;
          const e1 = ((cx - bx) * (py - by) - (cy - by) * (qx - bx)) * sg;
          const e2 = ((ax - cx) * (py - cy) - (ay - cy) * (qx - cx)) * sg;
          if (e0 >= 0 && e1 >= 0 && e2 >= 0) { px[y * w + x] = rgb; owner[y * w + x] = t; }
        }
      }
    }
    ctx.putImageData(img, 0, 0);
    if (this.showPoints && s >= POINTS_FROM) this.drawMesh(T, w, h, ox, oy, s);
    this.base = ctx.getImageData(0, 0, w, h);
    this.drawOverlays();
  }

  drawMesh(T, w, h, ox, oy, s) {
    const ctx = this.ctx, I = T.indices, X = T.x, Y = T.y;
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.35)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let t = 0; t < T.triangleCount; t++) {
      for (let k = 0; k < 3; k++) {
        const a = I[3 * t + k], b = I[3 * t + (k + 1) % 3];
        if (a > b && T.across(t, (k + 1) % 3) >= 0) continue; // each inner edge once
        const ax = ox + X[a] * s, ay = oy - Y[a] * s, bx = ox + X[b] * s, by = oy - Y[b] * s;
        if ((ax < 0 && bx < 0) || (ay < 0 && by < 0) || (ax > w && bx > w) || (ay > h && by > h)) continue;
        ctx.moveTo(ax, ay); ctx.lineTo(bx, by);
      }
    }
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
    const r = s >= 6 ? 2 : 1;
    for (let v = 0; v < T.pointCount; v++) {
      const x = ox + X[v] * s, y = oy - Y[v] * s;
      if (x < 0 || y < 0 || x > w || y > h) continue;
      ctx.fillRect(x - r / 2, y - r / 2, r, r);
    }
  }

  drawOverlays() {
    const ctx = this.ctx, s = this.scale;
    ctx.fillStyle = 'rgba(255, 80, 40, 0.85)';
    const r = Math.max(1, Math.min(3, s * 0.6));
    for (const [x, y] of this.marks) { const [qx, qy] = this.toPx(x, y); ctx.fillRect(qx - r / 2, qy - r / 2, r, r); }
    ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2;
    for (const [x, y] of this.picks) { const [qx, qy] = this.toPx(x, y); ctx.beginPath(); ctx.arc(qx, qy, 7, 0, Math.PI * 2); ctx.stroke(); }
    const outline = (poly, color, dash) => {
      if (!poly || poly.length < 2) return;
      ctx.strokeStyle = color; ctx.lineWidth = 2; ctx.setLineDash(dash);
      ctx.beginPath();
      poly.forEach(([x, y], i) => { const [qx, qy] = this.toPx(x, y); i ? ctx.lineTo(qx, qy) : ctx.moveTo(qx, qy); });
      ctx.closePath(); ctx.stroke(); ctx.setLineDash([]);
    };
    for (const pin of this.pinMarks) {
      const [qx, qy] = this.toPx(pin.x, pin.y);
      ctx.fillStyle = pin.on ? '#ffeb3b' : '#ffffff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(qx, qy, pin.on ? 6 : 4.5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
      ctx.font = 'bold 11px system-ui, sans-serif'; ctx.fillStyle = '#fff'; ctx.strokeStyle = '#000'; ctx.lineWidth = 3;
      ctx.strokeText(pin.label, qx + 7, qy - 6); ctx.fillText(pin.label, qx + 7, qy - 6);
    }
    outline(this.lasso, '#ffeb3b', [6, 4]);
    const open = (poly, color) => {
      if (!poly || poly.length < 2) return;
      ctx.strokeStyle = '#000'; ctx.lineWidth = 5; ctx.setLineDash([]);
      for (const [w, c] of [[5, '#000'], [2.5, color]]) {
        ctx.lineWidth = w; ctx.strokeStyle = c; ctx.beginPath();
        poly.forEach(([x, y], i) => { const [qx, qy] = this.toPx(x, y); i ? ctx.lineTo(qx, qy) : ctx.moveTo(qx, qy); });
        ctx.stroke();
      }
      // A tick on the left of the start (as drawn): the side a tier raises.
      const [ax, ay] = this.toPx(...poly[0]), [bx, by] = this.toPx(...poly[Math.min(poly.length - 1, 3)]);
      const l = Math.hypot(bx - ax, by - ay) || 1;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + ((by - ay) / l) * 12, ay - ((bx - ax) / l) * 12); ctx.stroke();
    };
    open(this.line, '#ffeb3b');
    open(this.sketch?.line, '#ff9800');
    if (this.sketch?.point) {
      const [qx, qy] = this.toPx(...this.sketch.point);
      ctx.fillStyle = '#ff9800'; ctx.strokeStyle = '#000'; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(qx, qy, 5, 0, Math.PI * 2); ctx.fill(); ctx.stroke();
    }
    outline(this.ghost, '#4fc3f7', [8, 4]);
    if (this.focus) {
      const { x0, y0, x1, y1 } = this.focus;
      outline([[x0, y0], [x1, y0], [x1, y1], [x0, y1]], 'rgba(255,255,255,0.5)', [2, 6]);
    }
  }

  bindInput() {
    const cv = this.canvas;
    let drag = null;
    const at = (e) => { const r = cv.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; };
    cv.addEventListener('wheel', (e) => {
      if (!this.session) return;
      e.preventDefault();
      const [px, py] = at(e);
      const [fx, fy] = this.toFeet(px, py);
      const k = Math.exp(-Math.max(-200, Math.min(200, e.deltaY)) * 0.0015);
      this.scale *= k;
      this.cx = fx - (fx - this.cx) / k; this.cy = fy - (fy - this.cy) / k;
      this.redraw();
    }, { passive: false });
    cv.addEventListener('pointerdown', (e) => {
      if (!this.session) return;
      const [px, py] = at(e);
      // Middle or right button always pans.
      const tool = e.button === 0 ? this.tool : 'pan';
      drag = { tool, x: e.clientX, y: e.clientY, cx: this.cx, cy: this.cy, moved: false, add: e.shiftKey };
      if (tool === 'lasso') this.lasso = [this.toFeet(px, py)];
      if (tool === 'line') this.line = [this.toFeet(px, py)];
      cv.setPointerCapture(e.pointerId);
    });
    cv.addEventListener('contextmenu', (e) => e.preventDefault());
    cv.addEventListener('pointermove', (e) => {
      if (!this.session) return;
      const [px, py] = at(e);
      if (!drag) { if (this.tool === 'paste') this.on.onHover?.(this.toFeet(px, py)); return; }
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (drag.tool === 'lasso') { this.lasso.push(this.toFeet(px, py)); this.redrawOverlays(); return; }
      if (drag.tool === 'line') { this.line.push(this.toFeet(px, py)); this.redrawOverlays(); return; }
      if (drag.tool === 'paste' || drag.tool === 'pin' || drag.tool === 'point' || !drag.moved) return;
      this.cx = drag.cx - dx / this.scale; this.cy = drag.cy + dy / this.scale;
      this.redraw();
    });
    cv.addEventListener('pointerup', (e) => {
      const d = drag; drag = null;
      if (!d || !this.session) return;
      const [px, py] = at(e);
      if (d.tool === 'lasso') {
        const poly = this.lasso; this.lasso = null;
        if (poly.length >= 3) this.on.onLasso?.(poly, d.add);
        this.redrawOverlays();
        return;
      }
      if (d.tool === 'line') {
        const poly = this.line; this.line = null;
        const len = poly.reduce((s, p, i) => s + (i ? Math.hypot(p[0] - poly[i - 1][0], p[1] - poly[i - 1][1]) : 0), 0);
        if (len > 0) this.on.onLine?.(poly);
        this.redrawOverlays();
        return;
      }
      if (d.moved) return;
      if (d.tool === 'paste' || d.tool === 'pin' || d.tool === 'point') { this.on.onPlace?.(this.toFeet(px, py), d.tool); return; }
      const t = this.owner?.[Math.floor(py) * cv.width + Math.floor(px)] ?? -1;
      if (t >= 0) this.on.onPick?.(t, this.toFeet(px, py));
    });
  }
}

/** A hole's box (feet): tees, pins, aim points and green, with some room round them. */
export function holeBox(hole, pad = 90) {
  const pts = [...hole.tees, ...hole.pins, ...hole.aim, hole.green].filter((p) => p && (p[0] || p[1]));
  if (!pts.length) return null;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  return { x0: Math.min(...xs) - pad, y0: Math.min(...ys) - pad, x1: Math.max(...xs) + pad, y1: Math.max(...ys) + pad };
}
