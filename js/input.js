import { $, clamp, ctx2d } from './util.js';
import { Stroke, sampleCompositeColor } from './brush.js';
import { state, gestures, toast, closeSheet } from './appstate.js';
import { quickMenu } from './sheets.js';
import { doUndo, doRedo, setTool } from './studio.js';
import { commitTransform, cancelTransform, syncBrushSliders } from './studio2.js';
import { liquify } from './transform.js';
import * as sfx from './sfx.js';
import { bucketFill } from './bucket.js';
import { lineDown, lineMove, lineUp, lineCancel, lineActive } from './line.js';

// One multi-finger gesture, from the first finger down until the last finger up.
let gesture = null;
let holdTimer = 0;
let strokePointer = null; // { id, type, t } of the pointer that is drawing

const TAP_MS = 350;
const TAP_SLOP = 14;

const rectOf = (stage) => stage.getBoundingClientRect();

const toDoc = (e) => {
  const r = rectOf($('#stageWrap'));
  return state.view.toDoc(e.clientX - r.left, e.clientY - r.top);
};

const pressureOf = (e) => {
  if (e.pointerType === 'pen') return Math.max(0.02, e.pressure || 0.5);
  return 0.55;
};
const tiltOf = (e) => {
  if (e.pointerType !== 'pen') return 0;
  // Prefer altitudeAngle (Safari reports it for Apple Pencil); 0 = flat, π/2 = upright.
  if (typeof e.altitudeAngle === 'number') return clamp(1 - e.altitudeAngle / (Math.PI / 2));
  return clamp(Math.hypot(e.tiltX || 0, e.tiltY || 0) / 90);
};
// Relative to the artwork, so a tilted pencil still points the right way on a rotated canvas.
const azimuthOf = (e) => ((e.azimuthAngle ?? (Math.atan2(-(e.tiltY || 0), e.tiltX || 0))) - state.view.rot + Math.PI * 4) % (Math.PI * 2);

function clearHold() { clearTimeout(holdTimer); holdTimer = 0; }

export function setupInput() {
  const stage = $('#stageWrap');

  const stageXY = (p) => { const r = rectOf(stage); return { x: p.x - r.left, y: p.y - r.top }; };
  const twoFinger = () => {
    const [a, b] = [...state.pointers.values()];
    if (!a || !b) return null;
    const c = stageXY({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });
    return { d: Math.hypot(a.x - b.x, a.y - b.y), cx: c.x, cy: c.y };
  };

  // Moving the canvas. With a mouse, holding right + left together spins it instead.
  const bothButtons = (e) => e.pointerType === 'mouse' && (e.buttons & 3) === 3;
  const startPan = (e) => {
    const c = state.view.canvas;
    state.panning = { mode: '', held: e.buttons, cursor: c.style.cursor };
    c.style.cursor = 'grabbing';
    movePan(e);
  };
  const endPan = () => {
    if (!state.panning) return;
    state.view.canvas.style.cursor = state.panning.cursor;
    state.panning = null;
  };
  const endLiquify = () => {
    state.liquifyDrawing = false;
    state.liquifyLast = null;
    state.doc?.emit('strokeEnd', { layer: state.liquifyLayer }); // marks the layer as needing a save
  };
  const movePan = (e) => {
    const p = state.panning, v = state.view;
    // Letting go of one of the two buttons: only keep panning if it's the one that started it.
    const mode = bothButtons(e) ? 'spin' : e.pointerType !== 'mouse' || (e.buttons & p.held) ? 'pan' : 'idle';
    if (mode !== p.mode) Object.assign(p, { mode, x: e.clientX, y: e.clientY, px: v.panX, py: v.panY, raw: v.rot, last: null });
    if (mode === 'pan') {
      v.panX = p.px + (e.clientX - p.x);
      v.panY = p.py + (e.clientY - p.y);
      v.request('view');
    } else if (mode === 'spin') {
      // Follow the mouse around the middle of the screen, like turning a sheet of paper.
      const s = stageXY({ x: e.clientX, y: e.clientY });
      const dx = s.x - v.w / 2, dy = s.y - v.h / 2;
      if (Math.hypot(dx, dy) < 24) { p.last = null; return; } // too close to the pivot to be steady
      const a = Math.atan2(dy, dx);
      if (p.last !== null) p.raw += Math.atan2(Math.sin(a - p.last), Math.cos(a - p.last));
      p.last = a;
      // Settle on upright / sideways when close; Shift snaps to every 15°.
      const step = e.shiftKey ? Math.PI / 12 : Math.PI / 2;
      const snapped = Math.round(p.raw / step) * step;
      v.hud = null;
      v.rotateTo(e.shiftKey || Math.abs(p.raw - snapped) < 0.045 ? snapped : p.raw);
    }
  };

  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('.ref-pane, #transformBar, #textWrap, #brushHud, button, input')) return;
    if (!state.doc || state.closing) return;
    // Leave the name / size box, so the next key press is a shortcut and not typed into it.
    if (document.activeElement !== document.body) document.activeElement?.blur?.();
    // Palm rejection: while the Pencil is drawing, ignore touches.
    if (strokePointer?.type === 'pen' && e.pointerType === 'touch') return;
    e.preventDefault();
    try { stage.setPointerCapture?.(e.pointerId); } catch { /* synthetic */ }
    const now = performance.now();
    state.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, t: now });
    const count = state.pointers.size;

    if (count === 1) {
      gesture = { start: now, max: 1, moved: false };
      // Drag the canvas: Hand tool, Space + drag, middle button, or right button.
      if (state.space || e.button === 1 || e.button === 2 || state.tool === 'hand') {
        startPan(e);
        return;
      }
      onDown(e);
      return;
    }

    gesture = gesture || { start: now, max: 0, moved: false };
    gesture.max = Math.max(gesture.max, count);
    clearHold();
    if (lineActive()) {
      if (now - strokePointer.t < 300) lineCancel(); else lineUp();
      strokePointer = null;
    }
    if (state.stroke) {
      // A second finger right after the first one means a gesture, not a dab of paint.
      if (now - strokePointer.t < 300) state.stroke.cancel();
      else state.stroke.end();
      state.stroke = null;
      strokePointer = null;
      state.view.activeStroke = null;
      state.view.prediction = null;
    }
    // A second finger also ends whatever else the first one was doing.
    state.selDrawing = false;
    state.view.selPreview = null;
    if (state.liquifyDrawing) endLiquify();
    state.transformDrag = null;
    endPan();
    if (count === 2) {
      const tf = twoFinger();
      state.pinch = { d: tf.d, cx: tf.cx, cy: tf.cy };
    } else {
      state.pinch = null;
    }
    state.view.request();
  });

  stage.addEventListener('pointermove', (e) => {
    if (!state.doc) return;
    const ptr = state.pointers.get(e.pointerId);
    if (ptr) {
      ptr.x = e.clientX; ptr.y = e.clientY;
      if (gesture && Math.hypot(ptr.x - ptr.sx, ptr.y - ptr.sy) > TAP_SLOP) gesture.moved = true;
    }

    // Left button went down a moment before the right one: that's a spin, not a dab of paint.
    if (!state.panning && bothButtons(e) && strokePointer && performance.now() - strokePointer.t < 300) {
      clearHold();
      if (lineActive()) lineCancel();
      state.stroke?.cancel();
      state.stroke = null;
      strokePointer = null;
      state.view.activeStroke = null;
      state.view.prediction = null;
      startPan(e);
      state.view.request();
    }
    if (state.panning) { movePan(e); return; }
    if (state.pointers.size >= 2) {
      if (state.pointers.size === 2 && state.pinch && ptr) {
        const tf = twoFinger();
        // Two-finger pan + pinch zoom around the fingers' midpoint.
        state.view.panX += tf.cx - state.pinch.cx;
        state.view.panY += tf.cy - state.pinch.cy;
        if (state.pinch.d > 8 && tf.d > 8) state.view.zoomAt(tf.cx, tf.cy, tf.d / state.pinch.d);
        state.pinch = tf;
        state.view.request('view');
      }
      return;
    }
    const pt = toDoc(e);
    if (holdTimer && gesture?.moved) clearHold();
    if (state.tool === 'eyedropper' && e.buttons) { pickColor(pt.x, pt.y); return; }
    if (state.tool === 'transform' && state.transform && e.buttons) { onTransformMove(pt); return; }
    if (lineActive() && e.buttons && (!strokePointer || strokePointer.id === e.pointerId)) {
      lineMove(pt, { pressure: pressureOf(e), tilt: tiltOf(e), azimuth: azimuthOf(e) }, e.shiftKey);
      updateHud(pt.x, pt.y);
      return;
    }
    if (state.stroke && e.buttons && (!strokePointer || strokePointer.id === e.pointerId)) {
      let events = e.getCoalescedEvents ? e.getCoalescedEvents() : [];
      // Safari's coalesced events are new (iOS 18.2) and some lack fields; ignore any sample
      // that isn't close to the real event rather than painting it somewhere else.
      events = events.filter((ev) => Number.isFinite(ev.clientX) && Math.abs(ev.clientX - e.clientX) < 80 && Math.abs(ev.clientY - e.clientY) < 80);
      for (const ev of events.length ? events : [e]) {
        const p = toDoc(ev);
        state.stroke.move({ x: p.x, y: p.y, pressure: pressureOf(ev), tilt: tiltOf(ev), azimuth: azimuthOf(ev) });
      }
      predictAhead(e);
      updateHud(pt.x, pt.y);
      state.view.request();
      return;
    }
    if (state.tool === 'select' && state.selDrawing && e.buttons) {
      state.selectPoints.push(pt);
      state.view.selPreview = { mode: state.sel.mode, points: state.selectPoints };
      state.view.requestOverlay();
      return;
    }
    if (state.tool === 'liquify' && state.liquifyDrawing && e.buttons) {
      const lastPt = state.liquifyLast || pt;
      const mx = pt.x - lastPt.x, my = pt.y - lastPt.y;
      if (Math.hypot(mx, my) >= 1 || state.liquifyMode !== 'push') {
        liquify(state.liquifyLayer, pt.x, pt.y, state.liquifyRadius, state.liquifyAmount, state.liquifyMode, mx, my);
        state.liquifyLast = pt;
        state.view.request();
      }
      return;
    }
    updateHud(pt.x, pt.y);
  }, { passive: true });

  const onUp = (e) => {
    if (!state.doc) return;
    if (!state.pointers.has(e.pointerId)) return;
    const was = state.pointers.size;
    state.pointers.delete(e.pointerId);
    if (strokePointer?.id === e.pointerId || was === 1) clearHold();
    // The tool was switched mid-stroke: forget the pencil, or touches stay ignored as a resting palm.
    if (strokePointer?.id === e.pointerId && !state.stroke && !lineActive()) strokePointer = null;

    if (state.panning) {
      if (was === 1) endPan();
    }
    else if (was === 1) {
      if (lineActive()) { lineUp(); strokePointer = null; }
      else if (state.stroke) {
        state.stroke.end();
        state.stroke = null;
        strokePointer = null;
        state.view.activeStroke = null;
        state.view.prediction = null;
      } else if (state.tool === 'select' && state.selDrawing) finishSelection();
      else if (state.liquifyDrawing) endLiquify();
      state.transformDrag = null;
      state.view.request();
    }
    if (state.pointers.size < 2) state.pinch = null;

    if (state.pointers.size === 0 && gesture) {
      const g = gesture;
      gesture = null;
      const quick = performance.now() - g.start < TAP_MS;
      if (quick && !g.moved) {
        if (g.max === 2) runGesture('twoFingerTap');
        else if (g.max === 3) runGesture('threeFingerTap');
        else if (g.max >= 4) runGesture('fourFingerTap');
      } else if (g.max === 3 && g.swipeDown) runGesture('threeFingerSwipeDown');
    }
  };

  // Track the average vertical travel of three-finger gestures for swipe-down.
  stage.addEventListener('pointermove', () => {
    if (!gesture || gesture.max !== 3 || state.pointers.size !== 3) return;
    const pts = [...state.pointers.values()];
    const dy = pts.reduce((a, p) => a + (p.y - p.sy), 0) / pts.length;
    const dx = pts.reduce((a, p) => a + (p.x - p.sx), 0) / pts.length;
    if (dy > 60 && dy > Math.abs(dx)) gesture.swipeDown = true;
  }, { passive: true });

  stage.addEventListener('pointerup', onUp);
  // Right-drag pans the canvas, so don't pop up the browser's menu over the artwork.
  stage.addEventListener('contextmenu', (e) => { if (!e.target.closest('input, textarea, #textWrap')) e.preventDefault(); });

  stage.addEventListener('pointercancel', (e) => {
    state.pointers.delete(e.pointerId);
    clearHold();
    if (lineActive() && (!strokePointer || strokePointer.id === e.pointerId)) { lineUp(); strokePointer = null; }
    if (state.stroke && (!strokePointer || strokePointer.id === e.pointerId)) {
      // iPadOS cancels the pointer for Scribble/system gestures; keep what was drawn.
      state.stroke.end();
      state.stroke = null;
      strokePointer = null;
      state.view.activeStroke = null;
      state.view.prediction = null;
    }
    if (state.pointers.size === 0) {
      gesture = null;
      state.pinch = null;
      endPan();
      state.selDrawing = false;
      if (state.view) state.view.selPreview = null;
      if (state.liquifyDrawing) endLiquify();
    }
    state.view?.request();
  });

  stage.addEventListener('wheel', (e) => {
    if (!state.view?.doc) return;
    e.preventDefault();
    const r = rectOf(stage);
    state.view.zoomAt(e.clientX - r.left, e.clientY - r.top, Math.exp(-e.deltaY * 0.0022));
  }, { passive: false });

  function runGesture(name) {
    const action = gestures[name];
    if (!action || action === 'none') return;
    if (action === 'undo') doUndo();
    else if (action === 'redo') doRedo();
    else if (action === 'quickmenu') quickMenu();
    else if (action === 'fullscreen') state.toggleFullscreen?.();
    else if (action === 'eyedropper') setTool('eyedropper');
  }

  function onDown(e) {
    const pt = toDoc(e);
    const doc = state.doc;
    const isPaintTool = state.tool === 'brush' || state.tool === 'smudge' || state.tool === 'erase';

    if (state.tool === 'eyedropper') { pickColor(pt.x, pt.y); return; }
    if (state.tool === 'fill') { bucketFill(pt.x, pt.y); return; }
    if (state.tool === 'line') {
      if (lineDown(pt, { pressure: pressureOf(e), tilt: tiltOf(e), azimuth: azimuthOf(e) }, hexToRgbLocal(state.primary, state.alpha))) {
        strokePointer = { id: e.pointerId, type: e.pointerType, t: performance.now() };
        updateHud(pt.x, pt.y);
      }
      return;
    }

    if (isPaintTool) {
      const layer = doc.paintable;
      if (!layer) { toast(doc.active?.children ? 'That’s a group — pick a layer inside it' : 'No layer'); return; }
      if (!layer.visible) toast('This layer is hidden');
      state.stroke = new Stroke({
        brush: state.brush, doc, layer,
        selection: state.sel.active ? state.sel : null,
        mode: state.tool === 'erase' ? 'erase' : state.tool === 'smudge' ? 'smudge' : 'paint',
        symmetry: doc.symmetry,
        color: hexToRgbLocal(state.primary, state.alpha),
        zoom: state.view.zoom,
      });
      strokePointer = { id: e.pointerId, type: e.pointerType, t: performance.now() };
      state.stroke.begin({ x: pt.x, y: pt.y, pressure: pressureOf(e), tilt: tiltOf(e), azimuth: azimuthOf(e) });
      state.view.activeStroke = state.stroke;
      updateHud(pt.x, pt.y);

      // Touch and hold the Pencil still to pick a color (the stroke is discarded).
      if (e.pointerType === 'pen' && gestures.holdPencil === 'eyedropper') {
        const stroke = state.stroke;
        holdTimer = setTimeout(() => {
          holdTimer = 0;
          if (state.stroke !== stroke || gesture?.moved) return;
          stroke.cancel();
          state.stroke = null;
          strokePointer = null;
          state.view.activeStroke = null;
          pickColor(pt.x, pt.y);
          state.view.request();
        }, 550);
      }
      return;
    }

    if (state.tool === 'select') {
      if (state.sel.mode === 'auto') { state.sel.autoSelect(pt.x, pt.y); state.selDrawing = false; return; }
      state.selDrawing = true;
      state.selectPoints = [{ x: pt.x, y: pt.y }];
      state.view.selPreview = { mode: state.sel.mode, points: state.selectPoints };
      return;
    }

    if (state.tool === 'transform' && state.transform) {
      state.transformDrag = { px: pt.x, py: pt.y, mode: 'move' };
      return;
    }

    if (state.tool === 'liquify') {
      const layer = doc.paintable;
      if (!layer) return;
      state.doc.pushUndo(layer);
      state.liquifyDrawing = true;
      state.liquifyLayer = layer;
      state.liquifyLast = pt;
      if (state.liquifyMode !== 'push') liquify(layer, pt.x, pt.y, state.liquifyRadius, state.liquifyAmount, state.liquifyMode);
      state.view.request();
    }
  }

  function onTransformMove(pt) {
    const drag = state.transformDrag;
    if (!drag) return;
    const t = state.transform;
    if (t.warp) t.dragWarp(pt.x, pt.y, pt.x - drag.px, pt.y - drag.py);
    else {
      t.tx += pt.x - drag.px;
      t.ty += pt.y - drag.py;
    }
    drag.px = pt.x; drag.py = pt.y;
    state.view.request();
  }

  function finishSelection() {
    state.sel.begin(state.selectPoints);
    state.sel.commit(state.selectPoints);
    state.selDrawing = false;
    state.selectPoints = [];
    state.view.selPreview = null;
    state.view.request();
  }

  function pickColor(dx, dy) {
    if (dx < 0 || dy < 0 || dx >= state.doc.width || dy >= state.doc.height) return;
    const [r, g, b, a] = sampleCompositeColor(state.doc, Math.floor(dx), Math.floor(dy));
    if (a === 0) { toast('Nothing painted there'); return; }
    state.primary = '#' + [r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('');
    state.syncColorUI?.();
    state.prefs.primary = state.primary;
    sfx.play('pick');
    toast(`Picked ${state.primary.toUpperCase()}`);
  }

  // Predicted pencil positions (Safari and Chrome provide these), drawn as a temporary line.
  function predictAhead(e) {
    const s = state.stroke;
    // Only for the Apple Pencil: mouse/finger predictions jitter and look like a flailing line.
    const preds = e.pointerType === 'pen' && e.getPredictedEvents ? e.getPredictedEvents() : [];
    if (!s || s.mode !== 'paint' || !preds.length || !s.last) { state.view.prediction = null; return; }
    const pts = [];
    for (const ev of preds) {
      if (!Number.isFinite(ev.clientX) || Math.abs(ev.clientX - e.clientX) > 120 || Math.abs(ev.clientY - e.clientY) > 120) continue;
      pts.push(toDoc(ev));
    }
    if (!pts.length) { state.view.prediction = null; return; }
    const b = state.brush;
    const size = Math.max(1, b.size * state.doc.width * (0.4 + 0.6 * pressureOf(e))) * 0.7;
    state.view.prediction = {
      from: { x: s.last.x, y: s.last.y }, points: pts,
      color: state.primary, alpha: Math.min(0.85, b.opacity * state.alpha), width: Math.max(1, size * state.view.zoom),
    };
  }

  function updateHud(dx, dy) {
    const size = Math.max(2, state.brush.size * state.doc.width);
    state.view.hud = { x: dx, y: dy };
    state.view.hudSize = size;
    state.view.requestOverlay(); // just the cursor ring, not the whole artwork
  }

  stage.addEventListener('pointerleave', (e) => {
    if (e.pointerType === 'touch') return;
    state.view.hud = null;
    state.view.requestOverlay();
  });
}

const ctx = (c) => ctx2d(c);

function hexToRgbLocal(hex, alpha) {
  const n = parseInt(hex.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255, alpha];
}

function setBrushSize(size) {
  state.brush.size = clamp(size, 0.0001, 1);
  syncBrushSliders();
  state.view.request();
}

export function setupKeys() {
  window.addEventListener('keydown', (e) => {
    if (!$('#sheet').classList.contains('hidden')) { if (e.key === 'Escape') closeSheet(); return; }
    if (!state.doc || state.closing) return;
    if (e.target.matches('input:not([type=range]):not([type=checkbox]), textarea, select')) return;
    const k = e.key.toLowerCase();
    if ((e.metaKey || e.ctrlKey) && k === 'z') { e.preventDefault(); e.shiftKey ? doRedo() : doUndo(); return; }
    if ((e.metaKey || e.ctrlKey) && k === 'y') { e.preventDefault(); doRedo(); return; }
    if (e.metaKey || e.ctrlKey || e.altKey) return; // browser shortcuts (Ctrl+S, Ctrl+F…) aren't tools
    if (k === 'b') setTool('brush');
    else if (k === 'e') setTool('erase');
    else if (k === 's') setTool('smudge');
    else if (k === 'l') setTool('select');
    else if (k === 't') setTool('transform');
    else if (k === 'i') setTool('eyedropper');
    else if (k === 'g') setTool('fill');
    else if (k === 'u') setTool('line');
    else if (k === 'h') setTool('hand');
    else if (k === 'r') state.view.rotateTo(0);
    else if (k === ']') setBrushSize(state.brush.size * 1.15);
    else if (k === '[') setBrushSize(state.brush.size / 1.15);
    else if (k === ' ') { state.space = true; e.preventDefault(); }
    else if (k === 'enter' && state.transform) commitTransform();
    else if (k === 'escape') { if (state.transform) cancelTransform(); else state.sel?.clear(); }
    else if (k === 'f') state.toggleFullscreen?.();
  });
  window.addEventListener('blur', () => { state.space = false; }); // key-up never arrives after Alt-Tab
  window.addEventListener('keyup', (e) => { if (e.key === ' ') state.space = false; });
}
