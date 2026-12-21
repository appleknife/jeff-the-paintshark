// Line tool: press, drag, lift. The line is drawn with the current brush and colour, and is
// redrawn live while you drag so you see exactly what you'll get. Angles snap to every 15°
// when you're close (hold Shift on a keyboard to always snap).
import { Stroke } from './brush.js';
import { state, toast } from './appstate.js';

const SNAP_STEP = Math.PI / 12; // 15°
const SNAP_NEAR = (3 * Math.PI) / 180; // within 3°

let line = null; // { a, b, pressure, tilt, azimuth, brush, layer, stroke, raf, color }

export const lineActive = () => !!line;

export function lineDown(pt, input, color) {
  const doc = state.doc;
  const layer = doc?.paintable;
  if (!layer) { toast(doc?.active?.children ? 'That’s a group — pick a layer inside it' : 'No layer'); return false; }
  if (!layer.visible) toast('This layer is hidden');
  // A copy of the brush with smoothing and speed effects off: the line is replayed in one go,
  // so those would only bend it or make it thinner.
  const brush = { ...state.brush, streamline: 0, motionFilter: 0, speedSize: 0, speedOpacity: 0, mode: 'paint' };
  line = {
    a: { x: pt.x, y: pt.y }, b: { x: pt.x, y: pt.y },
    pressure: input.pressure, tilt: input.tilt, azimuth: input.azimuth,
    brush, layer, color, stroke: null, raf: 0, shift: false,
  };
  rebuild();
  return true;
}

export function lineMove(pt, input, shift) {
  if (!line) return;
  line.b = { x: pt.x, y: pt.y };
  line.shift = shift;
  // Pencil: the line keeps the firmest pressure used while drawing it.
  line.pressure = Math.max(line.pressure, input.pressure);
  line.tilt = input.tilt;
  line.azimuth = input.azimuth;
  if (!line.raf) line.raf = requestAnimationFrame(() => { if (line) { line.raf = 0; rebuild(); } });
}

export function lineUp() {
  if (!line) return;
  cancelAnimationFrame(line.raf);
  rebuild();
  line.stroke?.end();
  line = null;
  state.view.activeStroke = null;
  state.view.request();
}

export function lineCancel() {
  if (!line) return;
  cancelAnimationFrame(line.raf);
  line.stroke?.cancel();
  line = null;
  state.view.activeStroke = null;
  state.view.request();
}

function endPoint() {
  const { a, b } = line;
  const dx = b.x - a.x, dy = b.y - a.y;
  const len = Math.hypot(dx, dy);
  if (len < 1) return b;
  const ang = Math.atan2(dy, dx);
  const snapped = Math.round(ang / SNAP_STEP) * SNAP_STEP;
  if (line.shift || Math.abs(ang - snapped) < SNAP_NEAR) {
    return { x: a.x + Math.cos(snapped) * len, y: a.y + Math.sin(snapped) * len };
  }
  return b;
}

function rebuild() {
  const doc = state.doc;
  line.stroke?.cancel();
  const s = new Stroke({
    brush: line.brush, doc, layer: line.layer,
    selection: state.sel?.active ? state.sel : null,
    mode: 'paint',
    symmetry: doc.symmetry,
    color: line.color,
    zoom: state.view.zoom,
  });
  const at = (p) => ({ x: p.x, y: p.y, pressure: line.pressure, tilt: line.tilt, azimuth: line.azimuth });
  s.cacheKey = line; // same line, new preview: keep the cached layers below and above
  s.begin(at(line.a));
  const e = endPoint();
  if (Math.hypot(e.x - line.a.x, e.y - line.a.y) >= 1) s.move(at(e));
  line.stroke = s;
  state.view.activeStroke = s;
  state.view.request();
}
