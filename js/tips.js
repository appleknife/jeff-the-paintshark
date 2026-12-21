// Hover descriptions for the icon buttons (mouse only; touch has no hover).
import { el } from './util.js';

// key: data-tool or id -> [name, what it does, shortcut]
const TIPS = {
  brush: ['Paint', 'Draw with the current brush and color.', 'B'],
  smudge: ['Smudge', 'Drag to blend and smear paint that’s already there.', 'S'],
  erase: ['Erase', 'Rub out paint on the selected layer.', 'E'],
  line: ['Straight Line', 'Press, drag and let go for a perfectly straight line. Hold Shift to snap the angle.', 'U'],
  select: ['Selection', 'Mark an area so painting, filling and adjustments only affect that part.', 'L'],
  transform: ['Transform', 'Move or warp the selected area, or the whole layer.', 'T'],
  liquify: ['Liquify', 'Push, twirl, pinch or bloat the paint like it’s wet.'],
  adjust: ['Adjustments', 'Change colors, blur, sharpen and more, including Curves.'],
  text: ['Text', 'Type words and place them on a new layer.'],
  hand: ['Move Canvas', 'Drag to move around. With any tool: right-drag moves, right + left drag spins.', 'H'],
  eyedropper: ['Eyedropper', 'Click your artwork to pick up a color from it.', 'I'],
  fill: ['Paint Bucket', 'Click an enclosed area to fill it with your color.', 'G'],
  studioBtn: ['Brush Studio', 'Customize the current brush: shape, texture, taper and smoothing.'],

  backBtn: ['Gallery', 'Save and go back to all your artwork.'],
  undoBtn: ['Undo', 'Take back the last change.', 'Ctrl Z'],
  redoBtn: ['Redo', 'Bring back what you just undid.', 'Ctrl Y'],
  rotReset: ['Reset rotation', 'Turn the canvas upright again.', 'R'],
  guideBtn: ['Drawing guide', 'Show a grid or perspective lines, or turn on symmetry.'],
  timeBtn: ['Time-lapse', 'Replay how you made this, or export it as a video.'],
  refBtn: ['Reference', 'Show a small view of the whole artwork while you’re zoomed in.'],
  shareBtn: ['Export', 'Save as a PNG, JPEG or WebP picture, or as a PaintShark file.'],
  layersBtn: ['Layers', 'Show or hide the Layers panel.'],
  openSettings: ['Settings', 'Sounds, time-lapse recording and touch gestures.'],

  layerAdd: ['Add layer', 'Put a new empty layer above this one.'],
  layerDup: ['Duplicate layer', 'Make a copy of the selected layer.'],
  layerMerge: ['Merge down', 'Combine this layer with the one below it.'],
  layerDel: ['Delete layer', 'Remove the selected layer. You can undo this.'],
  layerGroup: ['Group', 'Put this layer and the one below it into a group.'],
  alphaLock: ['Alpha Lock', 'Paint only where this layer already has paint.'],
  clipMask: ['Clip', 'Show this layer only where the layer below has paint.'],
  layerUp: ['Move up', 'Bring this layer one step closer to the front.'],
  layerDown: ['Move down', 'Send this layer one step further back.'],
  layerRename: ['Rename', 'Give this layer a new name. You can also double-click its name.'],

  primaryWell: ['Color', 'The color you’re painting with. Click to change it.'],
  secondaryWell: ['Second color', 'Click to switch to it and open the color picker.'],
  swapColor: ['Swap colors', 'Switch your two colors and see the ones you used recently.'],
  sizeVal: ['Brush size', 'Click to type an exact size.', '[  ]'],
  quickMenuBtn: ['QuickMenu', 'Shortcuts such as clear layer, flip and fit canvas.'],
  presetsBtn: ['Brushes', 'Choose a different brush.'],
};

const DELAY = 350; // first tip; moving on to the next icon shows its tip right away
const GAP = 10;

export function setupTips() {
  const box = el('div', { id: 'tip', class: 'tip hidden', role: 'tooltip' });
  document.body.append(box);
  let target = null, timer = 0, hiddenAt = -Infinity;

  const hide = () => {
    clearTimeout(timer);
    if (!box.classList.contains('hidden')) hiddenAt = performance.now();
    box.classList.add('hidden');
    target = null;
  };

  const show = () => {
    if (!target?.isConnected) { hide(); return; }
    const [name, text, key] = TIPS[target.dataset.tool || target.id] || [target.dataset.tip];
    box.replaceChildren(el('div', { class: 'tip-head' }, el('b', {}, name), key ? el('kbd', {}, key) : null));
    if (text) box.append(el('span', {}, text));
    box.classList.remove('hidden');
    // Beside the tool rail, above the bottom bar, below everything else; always kept on screen.
    const r = target.getBoundingClientRect(), w = box.offsetWidth, h = box.offsetHeight;
    let x = r.left + r.width / 2 - w / 2, y = r.bottom + GAP;
    if (target.closest('.rail')) { x = target.closest('.rail').getBoundingClientRect().right + GAP; y = r.top + r.height / 2 - h / 2; }
    else if (target.closest('.bottombar') || y + h > innerHeight - 8) y = r.top - h - GAP;
    box.style.left = `${Math.max(8, Math.min(innerWidth - w - 8, x))}px`;
    box.style.top = `${Math.max(8, Math.min(innerHeight - h - 8, y))}px`;
  };

  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse') return;
    const t = e.target.closest?.('[title], [data-tip], [data-tool], button[id]');
    if (t === target) return;
    hide();
    if (!t || e.buttons) return;
    // Take over the browser's own plain tooltip so the two don't show together.
    if (t.title) {
      t.dataset.tip = t.title;
      if (!t.getAttribute('aria-label') && !t.textContent.trim()) t.setAttribute('aria-label', t.title);
      t.removeAttribute('title');
    }
    if (!TIPS[t.dataset.tool || t.id] && !t.dataset.tip) return;
    target = t;
    timer = setTimeout(show, performance.now() - hiddenAt < 300 ? 0 : DELAY);
  });
  document.documentElement.addEventListener('pointerleave', hide);
  // Once you click, type or scroll, the tip is only in the way (it returns on the next hover).
  document.addEventListener('pointerdown', () => { const t = target; hide(); target = t; hiddenAt = -Infinity; }, true);
  document.addEventListener('keydown', hide, true);
  document.addEventListener('wheel', hide, { capture: true, passive: true });
}
