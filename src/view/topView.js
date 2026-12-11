// Top view of the mesh: every triangle filled with its ground type's map
// colour, shaded by its slope so dug bunkers and mounds show. A buffer of the
// triangle under each pixel lets a click pick ground. Wheel zooms, drag pans.

const PALETTE = {
  none: [150, 150, 150], green: [70, 170, 70], fairway: [110, 175, 80], rough: [70, 120, 50], sand: [225, 210, 160],
  water: [60, 110, 190], path: [170, 170, 170], dirt: [150, 110, 70], bushes: [50, 90, 40], rocks: [130, 125, 120], deepRough: [60, 95, 45],
};

export class TopView {
  constructor(canvas, { onPick } = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onPick = onPick;
    this.session = null;
    this.marks = [];   // [x, y] feet: points a patch moved
    this.picks = [];   // [x, y] feet: clicked spots
    this.pending = false;
    this.bindInput();
    new ResizeObserver(() => this.redraw()).observe(canvas);
  }

  show(session) {
    this.session = session;
    const t = session.terrain;
    const b = t.bounds();
    this.world = b;
    // By ground class: designers' own map colours are often arbitrary.
    this.colors = session.types.map((ty) => PALETTE[ty.ground] ?? PALETTE.none);
    this.fit();
  }

  fit() {
    const { x0, y0, x1, y1 } = this.world;
    const w = this.canvas.clientWidth || 800, h = this.canvas.clientHeight || 600;
    this.scale = Math.min(w / (x1 - x0), h / (y1 - y0)) * 0.96; // px per foot
    this.cx = (x0 + x1) / 2; this.cy = (y0 + y1) / 2;
    this.redraw();
  }

  /** Feet to canvas pixels (north up). */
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
    requestAnimationFrame(() => { this.pending = false; this.draw(); });
  }

  draw() {
    const cv = this.canvas;
    const w = (cv.width = cv.clientWidth), h = (cv.height = cv.clientHeight);
    const ctx = this.ctx;
    if (!this.session || !w || !h) { ctx.clearRect(0, 0, w, h); return; }
    const T = this.session.terrain;
    const img = ctx.createImageData(w, h);
    const px = new Uint32Array(img.data.buffer);
    px.fill(0xff2a2a2a);
    const owner = (this.owner = new Int32Array(w * h).fill(-1));
    const X = T.x, Y = T.y, Z = T.z, I = T.indices, M = T.material;
    const s = this.scale, ox = w / 2 - this.cx * s, oy = h / 2 + this.cy * s;
    // Light from the north-west, high.
    const lx = -0.5, ly = 0.5, lz = 0.7;
    for (let t = 0; t < T.triangleCount; t++) {
      const a = I[3 * t], b = I[3 * t + 1], c = I[3 * t + 2];
      const ax = ox + X[a] * s, ay = oy - Y[a] * s, bx = ox + X[b] * s, by = oy - Y[b] * s, cx = ox + X[c] * s, cy = oy - Y[c] * s;
      let minx = Math.floor(Math.min(ax, bx, cx)), maxx = Math.ceil(Math.max(ax, bx, cx));
      let miny = Math.floor(Math.min(ay, by, cy)), maxy = Math.ceil(Math.max(ay, by, cy));
      if (maxx < 0 || maxy < 0 || minx >= w || miny >= h) continue;
      // Colour, shaded by the triangle's normal.
      const ux = X[b] - X[a], uy = Y[b] - Y[a], uz = Z[b] - Z[a], vx = X[c] - X[a], vy = Y[c] - Y[a], vz = Z[c] - Z[a];
      let nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
      if (nz < 0) { nx = -nx; ny = -ny; nz = -nz; }
      const nl = Math.hypot(nx, ny, nz) || 1;
      const lit = 0.55 + 0.6 * Math.max(0, (nx * lx + ny * ly + nz * lz) / nl);
      const col = this.colors[M[t]] ?? PALETTE.none;
      const rgb = 0xff000000 | (Math.min(255, col[2] * lit) << 16) | (Math.min(255, col[1] * lit) << 8) | Math.min(255, col[0] * lit);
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
    ctx.fillStyle = 'rgba(255, 80, 40, 0.85)';
    const r = Math.max(1, Math.min(3, s * 0.6));
    for (const [x, y] of this.marks) { const [qx, qy] = this.toPx(x, y); ctx.fillRect(qx - r / 2, qy - r / 2, r, r); }
    ctx.strokeStyle = '#ffeb3b'; ctx.lineWidth = 2;
    for (const [x, y] of this.picks) { const [qx, qy] = this.toPx(x, y); ctx.beginPath(); ctx.arc(qx, qy, 7, 0, Math.PI * 2); ctx.stroke(); }
  }

  bindInput() {
    const cv = this.canvas;
    let drag = null;
    cv.addEventListener('wheel', (e) => {
      if (!this.session) return;
      e.preventDefault();
      const r = cv.getBoundingClientRect();
      const [fx, fy] = this.toFeet(e.clientX - r.left, e.clientY - r.top);
      const k = Math.exp(-e.deltaY * 0.0015);
      this.scale *= k;
      this.cx = fx - (fx - this.cx) / k; this.cy = fy - (fy - this.cy) / k;
      this.redraw();
    }, { passive: false });
    cv.addEventListener('pointerdown', (e) => { drag = { x: e.clientX, y: e.clientY, cx: this.cx, cy: this.cy, moved: false }; cv.setPointerCapture(e.pointerId); });
    cv.addEventListener('pointermove', (e) => {
      if (!drag) return;
      const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
      if (Math.abs(dx) + Math.abs(dy) > 3) drag.moved = true;
      if (!drag.moved) return;
      this.cx = drag.cx - dx / this.scale; this.cy = drag.cy + dy / this.scale;
      this.redraw();
    });
    cv.addEventListener('pointerup', (e) => {
      const d = drag; drag = null;
      if (!d || d.moved || !this.session || !this.owner) return;
      const r = cv.getBoundingClientRect();
      const x = Math.floor(e.clientX - r.left), y = Math.floor(e.clientY - r.top);
      const t = this.owner[y * cv.width + x];
      if (t >= 0) this.onPick?.(t, this.toFeet(x, y));
    });
  }
}
