// Curves editor for the Adjustments sheet: tap the graph to add a point, drag to bend the
// curve, drag a point off the graph (or double-tap it) to remove it.
import { el, clamp, makeCanvas, ctx2d } from './util.js';
import { curveLut, curveLuts } from './adjust.js';

const CHANNELS = [['rgb', 'All', '#eef1f7'], ['r', 'Red', '#ff6b6b'], ['g', 'Green', '#4fd08a'], ['b', 'Blue', '#5b9bff']];
const SIZE = 240, PAD = 12, GRAB = 22;

/** Builds the editor; it edits `params` ({ rgb, r, g, b } point lists) in place. */
export function curvesEditor(doc, layer, selection, params) {
  const dpr = Math.min(3, window.devicePixelRatio || 1);
  const graph = el('canvas', { class: 'curve-graph', 'aria-label': 'Curve graph' });
  graph.width = graph.height = SIZE * dpr;
  const chips = el('div', { class: 'layer-toggles' });
  let channel = 'rgb', drag = -1, lastTap = { i: -1, t: 0 };

  // Small copy of the layer for the preview and the histogram.
  const k = Math.min(1, 240 / Math.max(doc.width, doc.height));
  const pw = Math.max(1, Math.round(doc.width * k)), ph = Math.max(1, Math.round(doc.height * k));
  const shrink = (src) => {
    const c = makeCanvas(pw, ph), g = ctx2d(c);
    g.imageSmoothingQuality = 'high';
    g.drawImage(src, 0, 0, pw, ph);
    return g.getImageData(0, 0, pw, ph);
  };
  const orig = shrink(layer.canvas);
  const mask = selection ? shrink(selection.canvas).data : null;
  const preview = makeCanvas(pw, ph);
  preview.className = 'curve-preview';

  const hist = { rgb: new Float32Array(64), r: new Float32Array(64), g: new Float32Array(64), b: new Float32Array(64) };
  for (let i = 0; i < orig.data.length; i += 4) {
    if (orig.data[i + 3] < 8) continue;
    ['r', 'g', 'b'].forEach((c, j) => { const bin = orig.data[i + j] >> 2; hist[c][bin]++; hist.rgb[bin]++; });
  }

  const span = SIZE - PAD * 2;
  const toXY = (p) => [PAD + p.x * span, PAD + (1 - p.y) * span];

  function drawGraph() {
    const g = ctx2d(graph);
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, SIZE, SIZE);
    const h = hist[channel], top = Math.sqrt(Math.max(1, ...h));
    g.fillStyle = 'rgba(255,255,255,.09)';
    h.forEach((n, i) => { const bh = (Math.sqrt(n) / top) * span; g.fillRect(PAD + (i / 64) * span, PAD + span - bh, span / 64 + 0.5, bh); });
    g.lineWidth = 1;
    g.strokeStyle = 'rgba(255,255,255,.12)';
    g.beginPath();
    for (let i = 0; i <= 4; i++) { const a = PAD + (i / 4) * span; g.moveTo(a, PAD); g.lineTo(a, PAD + span); g.moveTo(PAD, a); g.lineTo(PAD + span, a); }
    g.moveTo(PAD, PAD + span); g.lineTo(PAD + span, PAD);
    g.stroke();
    const line = (id, color, width, alpha) => {
      const lut = curveLut(params[id]);
      g.globalAlpha = alpha; g.strokeStyle = color; g.lineWidth = width;
      g.beginPath();
      for (let i = 0; i < 256; i++) { const [x, y] = toXY({ x: i / 255, y: lut[i] / 255 }); if (i) g.lineTo(x, y); else g.moveTo(x, y); }
      g.stroke();
      g.globalAlpha = 1;
    };
    for (const [id, , color] of CHANNELS) {
      const bent = params[id].length > 2 || params[id].some((p) => p.x !== p.y);
      if (id !== channel && bent) line(id, color, 1.5, 0.45);
    }
    const color = CHANNELS.find((c) => c[0] === channel)[2];
    line(channel, color, 2.5, 1);
    params[channel].forEach((p, i) => {
      const [x, y] = toXY(p);
      g.beginPath(); g.arc(x, y, i === drag ? 8 : 6, 0, Math.PI * 2);
      g.fillStyle = color; g.fill();
      g.lineWidth = 2; g.strokeStyle = '#121826'; g.stroke();
    });
  }

  function drawPreview() {
    const luts = curveLuts(params), S = orig.data, out = new ImageData(pw, ph), D = out.data;
    for (let i = 0; i < S.length; i += 4) {
      const m = mask ? mask[i + 3] / 255 : 1;
      for (let c = 0; c < 3; c++) D[i + c] = S[i + c] + (luts[c][S[i + c]] - S[i + c]) * m;
      D[i + 3] = S[i + 3];
    }
    ctx2d(preview).putImageData(out, 0, 0);
  }

  let raf = 0;
  const refresh = () => { if (!raf) raf = requestAnimationFrame(() => { raf = 0; drawGraph(); drawPreview(); }); };

  const at = (e) => {
    const r = graph.getBoundingClientRect(), s = SIZE / r.width;
    return { px: (e.clientX - r.left) * s, py: (e.clientY - r.top) * s };
  };
  const norm = ({ px, py }) => ({ x: clamp((px - PAD) / span), y: clamp(1 - (py - PAD) / span) });
  const isEnd = (i) => i === 0 || i === params[channel].length - 1;

  graph.onpointerdown = (e) => {
    e.preventDefault();
    graph.setPointerCapture(e.pointerId);
    const pts = params[channel], m = at(e);
    let best = GRAB;
    drag = -1;
    pts.forEach((p, i) => { const [x, y] = toXY(p), d = Math.hypot(x - m.px, y - m.py); if (d < best) { best = d; drag = i; } });
    const now = performance.now();
    if (drag >= 0 && drag === lastTap.i && now - lastTap.t < 350 && !isEnd(drag)) {
      pts.splice(drag, 1);
      drag = -1;
      lastTap = { i: -1, t: 0 };
    } else {
      if (drag < 0) {
        const p = norm(m);
        const i = pts.findIndex((q) => q.x > p.x);
        const near = pts.some((q) => Math.abs(q.x - p.x) < 0.02);
        if (i > 0 && !near && pts.length < 12) { pts.splice(i, 0, p); drag = i; }
      }
      lastTap = { i: drag, t: now };
    }
    refresh();
  };
  graph.onpointermove = (e) => {
    if (drag < 0) return;
    const pts = params[channel], m = at(e), p = norm(m);
    const off = Math.max(-m.px, -m.py, m.px - SIZE, m.py - SIZE);
    if (off > 24 && !isEnd(drag)) { pts.splice(drag, 1); drag = -1; refresh(); return; }
    const lo = drag > 0 ? pts[drag - 1].x + 0.02 : 0, hi = drag < pts.length - 1 ? pts[drag + 1].x - 0.02 : 1;
    pts[drag].x = clamp(p.x, lo, hi);
    pts[drag].y = p.y;
    refresh();
  };
  graph.onpointerup = graph.onpointercancel = () => { drag = -1; refresh(); };

  for (const [id, label, color] of CHANNELS) {
    const b = el('button', { class: 'chip' + (id === channel ? ' on' : ''), type: 'button' }, el('i', { class: 'curve-dot', style: { background: color } }), label);
    b.onclick = () => { channel = id; for (const c of chips.children) c.classList.toggle('on', c === b); refresh(); };
    chips.append(b);
  }
  const reset = el('button', { class: 'chip', type: 'button' }, 'Reset');
  reset.onclick = () => { for (const [id] of CHANNELS) params[id] = [{ x: 0, y: 0 }, { x: 1, y: 1 }]; refresh(); };

  drawGraph(); drawPreview();
  return el('div', { class: 'curves' },
    el('div', { class: 'layer-toggles curve-bar' }, chips, reset),
    el('div', { class: 'curve-row' }, graph, preview),
    el('p', { class: 'hint' }, 'Up is brighter, down is darker. The left side is shadows, the right side is highlights. Tap to add a point; drag it off the graph to remove it.'));
}
