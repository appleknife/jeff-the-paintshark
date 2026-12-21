import { ctx2d, clamp, makeCanvas } from './util.js';

export class Viewport {
  constructor(stage, viewCanvas, overlay) {
    this.stage = stage;
    this.canvas = viewCanvas;
    this.overlay = overlay;
    // desynchronized: lets browsers that support it show strokes with less delay.
    this.ctx = ctx2d(viewCanvas, { alpha: false, desynchronized: true });
    this.octx = ctx2d(overlay);
    this.doc = null;
    this.zoom = 1;
    this.panX = 0;
    this.panY = 0;
    this.rot = 0; // canvas rotation in radians (view only; the artwork is never changed)
    this.onRotate = null;
    this.minZoom = 0.05;
    this.maxZoom = 12;
    this.hud = null;
    this.hudSize = 0;
    this.activeStroke = null;
    this.selPreview = null;
    this.showAnts = true;
    this._raf = null;
    this._checker = null;
    this._dpr = Math.min(2.5, window.devicePixelRatio || 1);
    this.onPointer = null;
    this.onWheelZoom = null;
    this._ro = new ResizeObserver(() => this.resize());
    this._ro.observe(stage);
    this.resize();
  }

  resize() {
    const r = this.stage.getBoundingClientRect();
    const wasHidden = !(this.w > 1 && this.h > 1);
    const ow = this.w, oh = this.h;
    this.w = Math.max(1, r.width);
    this.h = Math.max(1, r.height);
    for (const c of [this.canvas, this.overlay]) {
      c.width = Math.round(this.w * this._dpr);
      c.height = Math.round(this.h * this._dpr);
    }
    this.ctx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    this.octx.setTransform(this._dpr, 0, 0, this._dpr, 0, 0);
    this._checker = null;
    // Coming back from the gallery the studio was hidden (0×0); fit once it has a real size.
    if (wasHidden && this.doc && this.w > 1 && this.h > 1) this.fit();
    else if (this.doc && !wasHidden) {
      // Rotating the iPad: refit. Smaller changes (keyboard, panels): keep the canvas centred.
      const rotated = (ow > oh) !== (this.w > this.h);
      if (rotated) this.fit();
      else { this.panX += (this.w - ow) / 2; this.panY += (this.h - oh) / 2; }
    }
    this.request();
  }

  checker() {
    if (this._checker) return this._checker;
    const c = makeCanvas(16, 16);
    const g = ctx2d(c);
    g.fillStyle = '#c9ced8';
    g.fillRect(0, 0, 16, 16);
    g.fillStyle = '#eef0f4';
    g.fillRect(0, 0, 8, 8);
    g.fillRect(8, 8, 8, 8);
    this._checker = this.ctx.createPattern(c, 'repeat');
    return this._checker;
  }

  setDoc(doc) {
    this.doc = doc;
    this.activeStroke = null;
    this.selPreview = null;
    this.hud = null;
    this.rot = 0;
    this.onRotate?.(0);
    this.resize(); // the stage may have just been un-hidden; measure it now, not later
    this.fit();
  }

  fit() {
    if (!this.doc) return;
    // Leave room for the floating toolbars (top pills, left rail, bottom dock).
    const narrow = this.w <= 900;
    const padX = this.w > 700 ? 84 : 16, padTop = 70, padBottom = narrow ? 150 : 96;
    const availW = Math.max(40, this.w - padX * 2), availH = Math.max(40, this.h - padTop - padBottom);
    // Size of the canvas's bounding box once it is rotated.
    const { width: dw, height: dh } = this.doc;
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    const bw = Math.abs(c) * dw + Math.abs(s) * dh, bh = Math.abs(s) * dw + Math.abs(c) * dh;
    this.zoom = clamp(Math.min(availW / bw, availH / bh), 0.02, 1);
    this._pin(dw / 2, dh / 2, this.w / 2, padTop + availH / 2);
    this.request();
  }

  toDoc(sx, sy) {
    const x = (sx - this.panX) / this.zoom, y = (sy - this.panY) / this.zoom;
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    return { x: x * c + y * s, y: y * c - x * s };
  }
  toScreen(dx, dy) {
    const x = dx * this.zoom, y = dy * this.zoom;
    const c = Math.cos(this.rot), s = Math.sin(this.rot);
    return { x: x * c - y * s + this.panX, y: x * s + y * c + this.panY };
  }

  /** Pan so that document point (dx, dy) sits at screen point (sx, sy). */
  _pin(dx, dy, sx, sy) {
    const p = this.toScreen(dx, dy);
    this.panX += sx - p.x;
    this.panY += sy - p.y;
  }

  zoomAt(sx, sy, factor) {
    const before = this.toDoc(sx, sy);
    this.zoom = clamp(this.zoom * factor, this.minZoom, this.maxZoom);
    this._pin(before.x, before.y, sx, sy);
    this.request('view');
  }

  /** Turn the canvas to an angle (radians) around the middle of the screen. */
  rotateTo(angle) {
    const cx = this.w / 2, cy = this.h / 2;
    const mid = this.toDoc(cx, cy);
    this.rot = Math.atan2(Math.sin(angle), Math.cos(angle)); // keep within ±180°
    if (Math.abs(this.rot) < 1e-6) this.rot = 0;
    this._pin(mid.x, mid.y, cx, cy);
    this.onRotate?.(this.rot);
    this.request('view');
  }

  /**
   * Schedule a redraw. 'view' means only pan/zoom changed, so the last composite of the
   * artwork can be reused; 'overlay' means only the cursor/guides changed. Anything else
   * re-composites the layers.
   */
  request(kind = 'full') {
    if (kind === 'full') this._needFull = true;
    else if (kind === 'view') this._needView = true;
    if (this._raf) return;
    this._raf = requestAnimationFrame(() => {
      this._raf = null;
      const full = this._needFull, view = this._needView;
      this._needFull = this._needView = false;
      if (full || view) this.draw(!full);
      else this.drawOverlay();
    });
  }

  requestOverlay() { this.request('overlay'); }

  draw(reuse = false) {
    const g = this.ctx;
    g.clearRect(0, 0, this.w, this.h);
    g.fillStyle = '#0d1320';
    g.fillRect(0, 0, this.w, this.h);
    if (!this.doc) return;
    const d = this.doc;
    const w = d.width * this.zoom, h = d.height * this.zoom;
    // Soft drop shadow so the canvas sits on the table like a sheet of paper. Drawn as a few
    // translucent rings: Canvas shadowBlur over a canvas-sized rect is slow on iPad.
    g.save();
    g.translate(this.panX, this.panY);
    g.rotate(this.rot);
    const shX = 10 * Math.sin(this.rot), shY = 10 * Math.cos(this.rot); // shadow always falls down-screen
    for (let i = 8; i >= 1; i--) {
      g.fillStyle = `rgba(0, 0, 0, ${0.05})`;
      const r = i * 4;
      g.fillRect(shX - r * 0.6, shY - r * 0.6, w + r * 1.2, h + r * 1.2);
    }
    g.restore();

    g.save();
    g.translate(this.panX, this.panY);
    g.rotate(this.rot);
    g.scale(this.zoom, this.zoom);
    g.fillStyle = this.checker();
    g.fillRect(0, 0, d.width, d.height);
    if (d.bgAlpha > 0) {
      g.globalAlpha = d.bgAlpha;
      g.fillStyle = d.bgColor;
      g.fillRect(0, 0, d.width, d.height);
      g.globalAlpha = 1;
    }
    // The document reuses one composite buffer (saves a full-size canvas on iPad).
    const stroking = this.activeStroke && this.activeStroke.enabled ? this.activeStroke : null;
    // Pan/zoom only: the artwork itself hasn't changed, so reuse the last composite.
    const canReuse = reuse && !stroking && !d.liveTransform && this._compVersion === d.version && this._compDoc === d;
    const comp = canReuse ? d._comp : d.renderView(stroking);
    this._compVersion = stroking || d.liveTransform ? -1 : d.version;
    this._compDoc = d;
    g.imageSmoothingQuality = 'high';
    g.drawImage(comp, 0, 0);
    if (this.showAnts && d.selection && d.selection.active) {
      const ants = d.selection.antsPath();
      g.lineWidth = 1.5 / this.zoom;
      g.strokeStyle = 'rgba(0,0,0,.8)';
      g.stroke(ants);
      g.setLineDash([5 / this.zoom, 5 / this.zoom]);
      g.strokeStyle = 'rgba(255,255,255,.95)';
      g.stroke(ants);
      g.setLineDash([]);
    }
    g.restore();

    d.zoom = this.zoom;


    this.drawOverlay();
  }

  /** Guides, selection-in-progress and brush cursor, on the overlay canvas only. */
  drawOverlay() {
    this.octx.clearRect(0, 0, this.w, this.h);
    if (!this.doc) return;
    this._drawGuides();
    this._drawSelPreview();
    this._drawPrediction();
    this._drawHud();
  }

  /**
   * "Draw ahead": a short, temporary line from the end of the stroke to where the system
   * predicts the pencil is going. It is replaced by the real stroke on the next frame, so the
   * ink appears to keep up with the pencil tip.
   */
  _drawPrediction() {
    const p = this.prediction;
    if (!p || !p.points.length) return;
    const o = this.octx;
    o.save();
    o.globalAlpha = p.alpha;
    o.strokeStyle = p.color;
    o.lineWidth = p.width;
    o.lineCap = 'round';
    o.lineJoin = 'round';
    o.beginPath();
    const a = this.toScreen(p.from.x, p.from.y);
    o.moveTo(a.x, a.y);
    for (const q of p.points) { const s = this.toScreen(q.x, q.y); o.lineTo(s.x, s.y); }
    o.stroke();
    o.restore();
  }

  _drawSelPreview() {
    const sp = this.selPreview;
    if (!sp || !sp.points.length) return;
    const o = this.octx;
    const pts = sp.points.map((p) => ({ x: p.x * this.zoom, y: p.y * this.zoom }));
    o.save();
    o.translate(this.panX, this.panY);
    o.rotate(this.rot);
    o.beginPath();
    if (sp.mode === 'rect' || sp.mode === 'ellipse') {
      const xs = pts.map((p) => p.x), ys = pts.map((p) => p.y);
      const x0 = Math.min(...xs), y0 = Math.min(...ys), x1 = Math.max(...xs), y1 = Math.max(...ys);
      if (sp.mode === 'rect') o.rect(x0, y0, x1 - x0, y1 - y0);
      else o.ellipse((x0 + x1) / 2, (y0 + y1) / 2, (x1 - x0) / 2, (y1 - y0) / 2, 0, 0, Math.PI * 2);
    } else {
      o.moveTo(pts[0].x, pts[0].y);
      for (const p of pts.slice(1)) o.lineTo(p.x, p.y);
    }
    o.fillStyle = 'rgba(61,139,253,.12)';
    o.fill();
    o.lineWidth = 1.5;
    o.strokeStyle = 'rgba(0,0,0,.7)';
    o.stroke();
    o.setLineDash([5, 5]);
    o.strokeStyle = '#fff';
    o.stroke();
    o.restore();
  }

  _drawHud() {
    const o = this.octx;
    if (!this.hud || !this.hudSize) return;
    const p = this.toScreen(this.hud.x, this.hud.y);
    const r = Math.max(2, (this.hudSize * this.zoom) / 2);
    o.strokeStyle = 'rgba(255,255,255,.92)';
    o.lineWidth = 1.4;
    o.beginPath();
    o.arc(p.x, p.y, r, 0, Math.PI * 2);
    o.stroke();
    o.strokeStyle = 'rgba(0,0,0,.55)';
    o.lineWidth = 1;
    o.beginPath();
    o.arc(p.x, p.y, r + 1.2, 0, Math.PI * 2);
    o.stroke();
  }

  _drawGuides() {
    const o = this.octx;
    const d = this.doc;
    if (!d || d.guide.type === 'off') return;
    const g0 = { x: 0, y: 0 }, g1 = { x: d.width * this.zoom, y: d.height * this.zoom };
    o.save();
    o.translate(this.panX, this.panY);
    o.rotate(this.rot);
    o.globalAlpha = d.guide.opacity;
    o.strokeStyle = d.guide.color;
    o.lineWidth = d.guide.size;
    o.beginPath();
    const step = 64 * this.zoom;
    if (d.guide.type === 'grid' || d.guide.type === 'isometric') {
      if (d.guide.type === 'grid') {
        for (let x = g0.x; x < g1.x; x += step) { o.moveTo(x, g0.y); o.lineTo(x, g1.y); }
        for (let y = g0.y; y < g1.y; y += step) { o.moveTo(g0.x, y); o.lineTo(g1.x, y); }
      } else {
        const s = step * 1.15;
        for (let x = g0.x - (g1.y - g0.y); x < g1.x; x += s * 2) {
          o.moveTo(x, g1.y); o.lineTo(x + (g1.y - g0.y), g0.y);
          o.moveTo(x, g1.y); o.lineTo(x - (g1.y - g0.y), g0.y);
        }
      }
    }
    if (d.guide.type === 'perspective') {
      const vx = g0.x + (g1.x - g0.x) * 0.5, vy = g0.y + (g1.y - g0.y) * 0.32;
      for (let i = 0; i <= 10; i++) {
        const bx = g0.x + ((g1.x - g0.x) * i) / 10;
        o.moveTo(vx, vy); o.lineTo(bx, g1.y);
      }
      o.moveTo(g0.x, vy); o.lineTo(g1.x, vy);
    }
    if (d.guide.type === 'symmetry') {
      if (d.symmetry === 'x' || d.symmetry === 'quad') { const m = (g0.x + g1.x) / 2; o.moveTo(m, g0.y); o.lineTo(m, g1.y); }
      if (d.symmetry === 'y' || d.symmetry === 'quad') { const m = (g0.y + g1.y) / 2; o.moveTo(g0.x, m); o.lineTo(g1.x, m); }
      if (d.symmetry === 'radial' || d.symmetry === 'rotational') {
        const cx = (g0.x + g1.x) / 2, cy = (g0.y + g1.y) / 2, r = Math.hypot(g1.x - g0.x, g1.y - g0.y);
        for (let i = 0; i < 6; i++) {
          const a = (i * Math.PI) / 3;
          o.moveTo(cx, cy); o.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
        }
      }
    }
    o.stroke();
    o.restore();
  }
}


