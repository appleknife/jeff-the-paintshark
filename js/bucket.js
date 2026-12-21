// Paint Bucket: tap an area to fill it with the current colour.
// Scanline flood fill into a mask, grown by a few pixels so anti-aliased line edges
// don't leave a pale halo, then painted onto the layer through that mask.
import { el, $$, makeCanvas, ctx2d, releaseCanvas } from './util.js';
import { state, toast } from './appstate.js';
import * as store from './store.js';

const DEFAULTS = { tolerance: 25, expand: 1, allLayers: true };

export function bucketOpts() {
  const saved = state.prefs?.bucket || {};
  return { ...DEFAULTS, ...saved };
}

function saveOpts(o) {
  state.prefs.bucket = o;
  store.savePrefs(state.prefs);
}

export function bucketFill(dx, dy) {
  const doc = state.doc;
  const layer = doc?.paintable;
  if (!layer || !layer.canvas) { toast(doc?.active?.children ? 'That’s a group — pick a layer inside it' : 'No layer'); return false; }
  if (!layer.visible) toast('This layer is hidden');
  const w = doc.width, h = doc.height;
  if (dx < 0 || dy < 0 || dx >= w || dy >= h) return false;
  const x0 = Math.floor(dx), y0 = Math.floor(dy);
  const opts = bucketOpts();

  const selData = state.sel?.active ? ctx2d(state.sel.canvas).getImageData(0, 0, w, h).data : null;
  if (selData && selData[(y0 * w + x0) * 4 + 3] < 8) return false;

  // What decides the region's edges: just this layer, or everything you can see.
  const src = opts.allLayers ? doc.compositeCanvas() : layer.canvas;
  const d = ctx2d(src).getImageData(0, 0, w, h).data;

  const i0 = (y0 * w + x0) * 4;
  const tr = d[i0], tg = d[i0 + 1], tb = d[i0 + 2], ta = d[i0 + 3];
  const tol = Math.round((opts.tolerance / 100) * 255);
  const match = (p) => {
    const o = p * 4;
    return Math.abs(d[o] - tr) <= tol && Math.abs(d[o + 1] - tg) <= tol &&
      Math.abs(d[o + 2] - tb) <= tol && Math.abs(d[o + 3] - ta) <= tol;
  };

  // Scanline flood fill.
  const mask = new Uint8Array(w * h);
  let minX = x0, maxX = x0, minY = y0, maxY = y0;
  const stack = [x0, y0];
  while (stack.length) {
    const y = stack.pop(), x = stack.pop();
    const row = y * w;
    if (mask[row + x] || !match(row + x)) continue;
    let l = x, r = x;
    while (l > 0 && !mask[row + l - 1] && match(row + l - 1)) l--;
    while (r < w - 1 && !mask[row + r + 1] && match(row + r + 1)) r++;
    for (let i = l; i <= r; i++) mask[row + i] = 1;
    if (l < minX) minX = l;
    if (r > maxX) maxX = r;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    for (const ny of [y - 1, y + 1]) {
      if (ny < 0 || ny >= h) continue;
      const nrow = ny * w;
      let inRun = false;
      for (let i = l; i <= r; i++) {
        const ok = !mask[nrow + i] && match(nrow + i);
        if (ok && !inRun) { stack.push(i, ny); inRun = true; } else if (!ok) inRun = false;
      }
    }
  }

  // Grow the region so it tucks under the soft edges of the line art.
  const g = Math.max(0, Math.min(8, opts.expand | 0));
  minX = Math.max(0, minX - g); minY = Math.max(0, minY - g);
  maxX = Math.min(w - 1, maxX + g); maxY = Math.min(h - 1, maxY + g);
  const bw = maxX - minX + 1, bh = maxY - minY + 1;
  let m = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) {
    const srcRow = (y + minY) * w + minX, dstRow = y * bw;
    for (let x = 0; x < bw; x++) m[dstRow + x] = mask[srcRow + x];
  }
  if (g > 0) m = dilate(m, bw, bh, g);

  // Mask image → coloured fill, clipped to the selection, then painted on the layer.
  const fill = makeCanvas(bw, bh);
  const fg = ctx2d(fill);
  const img = fg.createImageData(bw, bh);
  const n = parseInt(state.primary.slice(1), 16);
  const cr = (n >> 16) & 255, cg = (n >> 8) & 255, cb = n & 255;
  const ca = Math.round(255 * (state.alpha ?? 1));
  for (let i = 0, o = 0; i < m.length; i++, o += 4) {
    if (!m[i]) continue;
    let a = ca;
    if (selData) a = (a * selData[(((i / bw) | 0) + minY) * w * 4 + ((i % bw) + minX) * 4 + 3]) / 255;
    img.data[o] = cr; img.data[o + 1] = cg; img.data[o + 2] = cb; img.data[o + 3] = a;
  }
  fg.putImageData(img, 0, 0);

  const rect = { x: minX, y: minY, w: bw, h: bh };
  doc.pushUndo(layer, rect);
  const lg = ctx2d(layer.canvas);
  lg.save();
  lg.globalCompositeOperation = layer.alphaLock ? 'source-atop' : 'source-over';
  lg.drawImage(fill, minX, minY);
  lg.restore();
  releaseCanvas(fill);
  doc.emit('strokeEnd', { layer, rect, painted: true });
  return true;
}

// Square dilation by r pixels, done as two separable sliding-window passes.
function dilate(m, w, h, r) {
  const tmp = new Uint8Array(m.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    let count = 0;
    for (let x = 0; x < Math.min(r, w); x++) count += m[row + x];
    for (let x = 0; x < w; x++) {
      if (x + r < w) count += m[row + x + r];
      if (x - r - 1 >= 0) count -= m[row + x - r - 1];
      tmp[row + x] = count > 0 ? 1 : 0;
    }
  }
  const out = new Uint8Array(m.length);
  for (let x = 0; x < w; x++) {
    let count = 0;
    for (let y = 0; y < Math.min(r, h); y++) count += tmp[y * w + x];
    for (let y = 0; y < h; y++) {
      if (y + r < h) count += tmp[(y + r) * w + x];
      if (y - r - 1 >= 0) count -= tmp[(y - r - 1) * w + x];
      out[y * w + x] = count > 0 ? 1 : 0;
    }
  }
  return out;
}

export function bucketPanelEl() {
  const o = bucketOpts();
  const wrap = el('div', { id: 'bucketPanel', class: 'layer-opts sel-panel' });
  wrap.append(el('b', { class: 'sel-title' }, 'Paint Bucket'));

  const tolVal = el('span', { class: 'bucket-val' }, `${o.tolerance}%`);
  const tol = el('input', { type: 'range', min: 0, max: 100, value: o.tolerance });
  tol.oninput = () => { o.tolerance = +tol.value; tolVal.textContent = `${o.tolerance}%`; saveOpts(o); };

  const expVal = el('span', { class: 'bucket-val' }, `${o.expand} px`);
  const exp = el('input', { type: 'range', min: 0, max: 8, value: o.expand });
  exp.oninput = () => { o.expand = +exp.value; expVal.textContent = `${o.expand} px`; saveOpts(o); };

  const src = el('div', { class: 'layer-toggles' });
  for (const [label, val] of [['All layers', true], ['This layer', false]]) {
    const b = el('button', { class: 'chip' + (o.allLayers === val ? ' on' : '') }, label);
    b.onclick = () => {
      o.allLayers = val; saveOpts(o);
      $$('.chip', src).forEach((c) => c.classList.remove('on')); b.classList.add('on');
    };
    src.append(b);
  }

  wrap.append(
    el('label', {}, 'Tolerance ', tolVal, tol),
    el('label', {}, 'Expand into edges ', expVal, exp),
    el('span', { class: 'bucket-hint' }, 'Look at'),
    src,
    el('span', { class: 'bucket-hint' }, 'Tap an area to fill it with your colour.'));
  return wrap;
}
