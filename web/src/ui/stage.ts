// The card stage: one canvas in ID-1 proportions with three modes.
//
//   empty  - a drop target (content supplied by the caller)
//   frame  - the framing editor: drag to pan, wheel/pinch to zoom, keyboard too.
//            The card frame is inset so the surrounding photo stays visible, dimmed.
//   view   - shows a rendered bitmap (live preview or final export), optionally with
//            draggable, resizable cover boxes on top.

import { applyFrame, ID1_CORNER } from '../engine/frame';
import { clamp } from './math';
import { h } from './dom';
import { icon } from './icons';
import type { CoverBox, SideState } from './state';

type Mode = 'empty' | 'frame' | 'view';

/** Inset of the card frame in frame mode, as a fraction of the stage. */
const FRAME_INSET = 0.075;
const MIN_BOX = 0.03;

export interface StageHooks {
  /** The frame changed through direct manipulation. */
  onFrame(): void;
  /** Cover boxes moved, resized or were removed. `final` is true on release. */
  onBoxes(final: boolean): void;
}

export class Stage {
  readonly el: HTMLDivElement;
  private readonly canvas: HTMLCanvasElement;
  private readonly ctx: CanvasRenderingContext2D;
  private readonly overlay: HTMLDivElement;
  private readonly empty: HTMLDivElement;
  private readonly caption: HTMLDivElement;

  private mode: Mode = 'empty';
  private side: SideState | null = null;
  private bitmap: ImageBitmap | null = null;
  private editBoxes = false;
  private size = { w: 0, h: 0, dpr: 1 };
  private colors = { bg: '#2a2724', dim: 'rgba(18,16,14,0.62)', edge: 'rgba(255,255,255,0.92)' };
  private raf = 0;
  private readonly pointers = new Map<number, { x: number; y: number }>();

  constructor(private readonly hooks: StageHooks) {
    this.canvas = h('canvas', { class: 'stage-canvas', tabindex: '-1' });
    const ctx = this.canvas.getContext('2d');
    if (!ctx) throw new Error('canvas unavailable');
    this.ctx = ctx;
    this.overlay = h('div', { class: 'stage-overlay' });
    this.empty = h('div', { class: 'stage-empty' });
    this.caption = h('div', { class: 'stage-caption', hidden: true });
    this.el = h('div', { class: 'stage', 'data-mode': 'empty' }, this.canvas, this.overlay, this.empty, this.caption, h('div', { class: 'stage-busy' }));

    new ResizeObserver(() => this.resize()).observe(this.el);
    matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => this.readColors());
    this.bindFrameGestures();
  }

  // ───────────── public API ─────────────

  showEmpty(content: Node): void {
    this.setMode('empty');
    this.empty.replaceChildren(content);
  }

  showFrame(side: SideState): void {
    this.side = side;
    this.bitmap = null;
    this.setMode('frame');
    this.canvas.tabIndex = 0;
    this.canvas.setAttribute('aria-label', 'Encuadre del DNI. Arrastra o usa las flechas para mover, más y menos para acercar o alejar.');
    this.overlay.replaceChildren();
    this.draw();
  }

  /** Shows a rendered bitmap; until one exists, the plain framed photo stands in. */
  showView(side: SideState, bitmap: ImageBitmap | null, editBoxes: boolean): void {
    this.side = side;
    this.bitmap = bitmap;
    this.editBoxes = editBoxes;
    this.setMode('view');
    this.canvas.tabIndex = -1;
    this.canvas.removeAttribute('aria-label');
    this.renderBoxes();
    this.draw();
  }

  setBitmap(bitmap: ImageBitmap | null): void {
    this.bitmap = bitmap;
    this.draw();
  }

  setCaption(text: string | null): void {
    this.caption.hidden = !text;
    this.caption.textContent = text ?? '';
  }

  setBusy(busy: boolean): void {
    this.el.toggleAttribute('data-busy', busy);
  }

  setDragging(on: boolean): void {
    this.el.toggleAttribute('data-dragging', on);
  }

  renderBoxes(): void {
    if (this.mode !== 'view' || !this.editBoxes || !this.side) {
      this.overlay.replaceChildren();
      return;
    }
    this.overlay.replaceChildren(...this.side.boxes.filter((b) => b.on).map((b) => this.boxElement(b)));
  }

  // Frame manipulation, also used by the toolbar buttons.

  zoomBy(factor: number, sx = 0, sy = 0): void {
    const s = this.side;
    if (!s) return;
    const f = s.frame;
    const k = this.cardWidth() / f.width;
    const [c, n] = [Math.cos(f.angle), Math.sin(f.angle)];
    // Keep the source point under (sx, sy) — relative to the card centre — fixed.
    const px = f.cx + (sx * c - sy * n) / k;
    const py = f.cy + (sx * n + sy * c) / k;
    const maxW = Math.hypot(s.width, s.height) * 1.5;
    f.width = clamp(f.width / factor, 48, maxW);
    const k2 = this.cardWidth() / f.width;
    f.cx = px - (sx * c - sy * n) / k2;
    f.cy = py - (sx * n + sy * c) / k2;
    this.changed();
  }

  panBy(dx: number, dy: number): void {
    const s = this.side;
    if (!s) return;
    const f = s.frame;
    const k = this.cardWidth() / f.width;
    const [c, n] = [Math.cos(f.angle), Math.sin(f.angle)];
    f.cx = clamp(f.cx - (dx * c - dy * n) / k, 0, s.width);
    f.cy = clamp(f.cy - (dx * n + dy * c) / k, 0, s.height);
    this.changed();
  }

  draw(): void {
    cancelAnimationFrame(this.raf);
    this.raf = requestAnimationFrame(() => this.paint());
  }

  // ───────────── internals ─────────────

  private setMode(mode: Mode): void {
    this.mode = mode;
    this.el.dataset.mode = mode;
    this.empty.hidden = mode !== 'empty';
  }

  private changed(): void {
    this.draw();
    this.hooks.onFrame();
  }

  private cardWidth(): number {
    return this.mode === 'frame' ? this.size.w * (1 - 2 * FRAME_INSET) : this.size.w;
  }

  private readColors(): void {
    const cs = getComputedStyle(this.el);
    this.colors.bg = cs.getPropertyValue('--stage-bg').trim() || this.colors.bg;
    this.colors.dim = cs.getPropertyValue('--stage-dim').trim() || this.colors.dim;
    this.draw();
  }

  private resize(): void {
    const r = this.el.getBoundingClientRect();
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);
    this.size = { w: r.width, h: r.height, dpr };
    this.canvas.width = Math.max(1, Math.round(r.width * dpr));
    this.canvas.height = Math.max(1, Math.round(r.height * dpr));
    this.readColors();
  }

  private paint(): void {
    const { ctx } = this;
    const { w, h: H, dpr } = this.size;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = this.colors.bg;
    ctx.fillRect(0, 0, w, H);
    const s = this.side;
    if (this.mode === 'empty' || !s) return;
    ctx.imageSmoothingEnabled = true;
    ctx.imageSmoothingQuality = 'high';

    if (this.mode === 'view' && this.bitmap) {
      ctx.drawImage(this.bitmap, 0, 0, w, H);
      return;
    }

    const cardW = this.cardWidth();
    ctx.save();
    if (this.mode === 'view') ctx.fillStyle = '#fff';
    if (this.mode === 'view') ctx.fillRect(0, 0, w, H);
    applyFrame(ctx, s.frame, cardW, w / 2, H / 2, s.display.width / s.width);
    ctx.drawImage(s.display, 0, 0);
    ctx.restore();

    if (this.mode === 'frame') {
      const x0 = w * FRAME_INSET;
      const y0 = H * FRAME_INSET;
      const cardH = H * (1 - 2 * FRAME_INSET);
      const r = cardW * ID1_CORNER;
      ctx.beginPath();
      ctx.rect(0, 0, w, H);
      ctx.roundRect(x0, y0, cardW, cardH, r);
      ctx.fillStyle = this.colors.dim;
      ctx.fill('evenodd');
      ctx.beginPath();
      ctx.roundRect(x0 + 0.5, y0 + 0.5, cardW - 1, cardH - 1, r);
      ctx.strokeStyle = this.colors.edge;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      // Corner ticks help line up card corners precisely.
      const t = Math.min(cardW, cardH) * 0.06;
      ctx.lineWidth = 3;
      ctx.lineCap = 'round';
      for (const [cx, cy, sx, sy] of [
        [x0, y0, 1, 1],
        [x0 + cardW, y0, -1, 1],
        [x0, y0 + cardH, 1, -1],
        [x0 + cardW, y0 + cardH, -1, -1],
      ] as const) {
        ctx.beginPath();
        ctx.moveTo(cx + sx * (r + t), cy);
        ctx.lineTo(cx + sx * r, cy);
        ctx.moveTo(cx, cy + sy * (r + t));
        ctx.lineTo(cx, cy + sy * r);
        ctx.stroke();
      }
    }
  }

  private local(e: PointerEvent | WheelEvent): { x: number; y: number } {
    const r = this.canvas.getBoundingClientRect();
    return { x: e.clientX - r.left - r.width / 2, y: e.clientY - r.top - r.height / 2 };
  }

  private bindFrameGestures(): void {
    const c = this.canvas;
    c.addEventListener('pointerdown', (e) => {
      if (this.mode !== 'frame') return;
      c.setPointerCapture(e.pointerId);
      this.pointers.set(e.pointerId, this.local(e));
      this.el.setAttribute('data-grabbing', '');
    });
    c.addEventListener('pointermove', (e) => {
      const prev = this.pointers.get(e.pointerId);
      if (this.mode !== 'frame' || !prev) return;
      const next = this.local(e);
      if (this.pointers.size === 1) {
        this.pointers.set(e.pointerId, next);
        this.panBy(next.x - prev.x, next.y - prev.y);
        return;
      }
      // Two fingers: pan by the midpoint, zoom by the distance ratio.
      const [a, b] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const before = { mx: (a.x + b.x) / 2, my: (a.y + b.y) / 2, d: Math.hypot(a.x - b.x, a.y - b.y) };
      this.pointers.set(e.pointerId, next);
      const [a2, b2] = [...this.pointers.values()] as [{ x: number; y: number }, { x: number; y: number }];
      const after = { mx: (a2.x + b2.x) / 2, my: (a2.y + b2.y) / 2, d: Math.hypot(a2.x - b2.x, a2.y - b2.y) };
      this.panBy(after.mx - before.mx, after.my - before.my);
      if (before.d > 4) this.zoomBy(after.d / before.d, after.mx, after.my);
    });
    const release = (e: PointerEvent) => {
      this.pointers.delete(e.pointerId);
      if (this.pointers.size === 0) this.el.removeAttribute('data-grabbing');
    };
    c.addEventListener('pointerup', release);
    c.addEventListener('pointercancel', release);
    c.addEventListener(
      'wheel',
      (e) => {
        if (this.mode !== 'frame') return;
        e.preventDefault();
        const p = this.local(e);
        // Trackpad pinch arrives as ctrl+wheel with small deltas.
        this.zoomBy(Math.exp(-e.deltaY * (e.ctrlKey ? 0.012 : 0.0016)), p.x, p.y);
      },
      { passive: false },
    );
    c.addEventListener('keydown', (e) => {
      if (this.mode !== 'frame') return;
      const step = e.shiftKey ? 40 : 8;
      const moves: Record<string, [number, number]> = {
        ArrowLeft: [-step, 0],
        ArrowRight: [step, 0],
        ArrowUp: [0, -step],
        ArrowDown: [0, step],
      };
      const m = moves[e.key];
      if (m) this.panBy(m[0], m[1]);
      else if (e.key === '+' || e.key === '=') this.zoomBy(1.1);
      else if (e.key === '-' || e.key === '_') this.zoomBy(1 / 1.1);
      else return;
      e.preventDefault();
    });
  }

  private boxElement(b: CoverBox): HTMLElement {
    const handle = h('span', { class: 'cover-handle', 'aria-hidden': 'true' });
    const remove =
      b.kind === 'custom'
        ? h('button', { type: 'button', class: 'cover-remove', 'aria-label': `Quitar ${b.label}` }, icon('x'))
        : null;
    const el = h(
      'div',
      {
        class: 'cover',
        tabindex: '0',
        role: 'group',
        'aria-label': `${b.label}. Arrastra para mover. Las flechas mueven; mayúsculas y flechas cambian el tamaño.`,
      },
      h('span', { class: 'cover-label' }, b.label),
      remove,
      handle,
    );
    const place = () => {
      const [x, y, w, hh] = b.rect;
      el.style.left = `${x * 100}%`;
      el.style.top = `${y * 100}%`;
      el.style.width = `${w * 100}%`;
      el.style.height = `${hh * 100}%`;
      el.classList.toggle('cover-small', w < 0.16 || hh < 0.09);
    };
    place();

    remove?.addEventListener('click', () => {
      if (!this.side) return;
      this.side.boxes = this.side.boxes.filter((x) => x !== b);
      this.renderBoxes();
      this.hooks.onBoxes(true);
    });

    let start: { x: number; y: number; rect: [number, number, number, number]; resize: boolean } | null = null;
    el.addEventListener('pointerdown', (e) => {
      if (remove?.contains(e.target as Node)) return;
      e.preventDefault();
      el.setPointerCapture(e.pointerId);
      el.focus({ preventScroll: true });
      el.classList.add('active');
      start = { x: e.clientX, y: e.clientY, rect: [...b.rect], resize: e.target === handle };
    });
    el.addEventListener('pointermove', (e) => {
      if (!start) return;
      const r = this.overlay.getBoundingClientRect();
      const dx = (e.clientX - start.x) / r.width;
      const dy = (e.clientY - start.y) / r.height;
      const [x, y, w, hh] = start.rect;
      b.rect = start.resize
        ? [x, y, clamp(w + dx, MIN_BOX, 1 - x), clamp(hh + dy, MIN_BOX, 1 - y)]
        : [clamp(x + dx, 0, 1 - w), clamp(y + dy, 0, 1 - hh), w, hh];
      place();
      this.hooks.onBoxes(false);
    });
    const end = () => {
      if (!start) return;
      start = null;
      el.classList.remove('active');
      this.hooks.onBoxes(true);
    };
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
    el.addEventListener('keydown', (e) => {
      const d = 0.005 * (e.altKey ? 4 : 1);
      const delta: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, -d], ArrowDown: [0, d] };
      const m = delta[e.key];
      if (!m) {
        if ((e.key === 'Delete' || e.key === 'Backspace') && remove) remove.click();
        return;
      }
      e.preventDefault();
      const [x, y, w, hh] = b.rect;
      b.rect = e.shiftKey
        ? [x, y, clamp(w + m[0], MIN_BOX, 1 - x), clamp(hh + m[1], MIN_BOX, 1 - y)]
        : [clamp(x + m[0], 0, 1 - w), clamp(y + m[1], 0, 1 - hh), w, hh];
      place();
      this.hooks.onBoxes(true);
    });
    return el;
  }
}
