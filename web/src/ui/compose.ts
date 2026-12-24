// "Nueva copia": DNI → Destinatario → Copia.

import { isMemoryError } from '../engine/errors';
import { applyFrame, coverFrame, type Frame } from '../engine/frame';
import { NOT_LOADED, type IdentityResult, type PdfPage, type ProcessResult, type RenderParams, type Side } from '../engine/protocol';
import { DNI_MODELS, flatten, MODEL_ORDER, type DniModel } from '../presets';
import { clearDraft, loadDraft, saveDraft } from '../storage/draft';
import type { LedgerEntry } from '../storage/vault';
import { cameraAvailable, capturePhoto, closeCamera, type GuideFrame } from './camera';
import { copyIdButton } from './copy';
import { clear, coarsePointer, download, errorMessage, explain, h, nextId, pickFile, revokeAllUrls, type Child } from './dom';
import { icon, modelArt, type IconName } from './icons';
import { LatestOnly } from './scheduler';
import { specimenFile } from './specimen';
import { Stage } from './stage';
import {
  currentSide,
  defaultBoxes,
  emit,
  engine,
  formatDate,
  markText,
  newBoxId,
  on,
  preset,
  salt,
  setModel,
  wipeSession,
  state,
  STRENGTH,
  type CoverBox,
  type Format,
  type SideState,
  type Step,
  type Strength,
} from './state';
import { toast } from './toast';
import { downloadBackupNow, openVaultDialog, unbackedCount } from './vault-ui';

const SIDES: readonly Side[] = ['front', 'back'];
const SIDE_LABEL: Record<Side, string> = { front: 'Anverso', back: 'Reverso' };

interface SavedMeta {
  width: number;
  height: number;
  frame: Frame;
  quarter: number;
  fine: number;
  boxes: CoverBox[];
  model?: DniModel;
}

/** What a reloaded tab gets back (see storage/draft.ts). Photos travel separately. */
interface DraftInfo {
  v: 1;
  step: Step;
  side: Side;
  model: DniModel;
  entity: string;
  date: string;
  strength: Strength;
  grayscale: boolean;
  microLines: boolean;
  grain: boolean;
  invisibleId: boolean;
  format: Format;
  sides: Partial<Record<Side, SavedMeta>>;
}

/**
 * Saved framing for a photo of `width × height`. Framing saved against another
 * resolution of the same photo (an older build decoded it larger) is scaled to fit.
 */
export function fitMeta(meta: SavedMeta, width: number, height: number): SavedMeta | null {
  if (!meta || !(meta.width > 0 && meta.height > 0) || !meta.frame) return null;
  if (meta.width === width && meta.height === height) return meta;
  if (Math.abs(meta.width / meta.height - width / height) > 0.01) return null;
  const k = width / meta.width;
  const f = meta.frame;
  return { ...meta, width, height, frame: { cx: f.cx * k, cy: f.cy * k, width: f.width * k, angle: f.angle } };
}

export function createCompose(): HTMLElement {
  const stage = new Stage({
    onFrame: () => {
      renderSideTabs();
      scheduleDraft();
    },
    onBoxes: (final) => {
      requestPreview(final ? 0 : 40);
      if (final) renderTools();
    },
  });
  const previews = new LatestOnly((busy) => stage.setBusy(busy));
  const resultBitmaps: Partial<Record<Side, ImageBitmap>> = {};
  let keySeq = 0;

  const stepper = h('ol', { class: 'stepper', 'aria-label': 'Progreso' });
  const sideTabs = h('div', { class: 'side-tabs', role: 'tablist', 'aria-label': 'Cara del DNI' });
  const tools = h('div', { class: 'stage-tools' });
  const panel = h('div', { class: 'panel' });
  const root = h(
    'div',
    { class: 'compose' },
    h('div', { class: 'compose-stage' }, sideTabs, stage.el, tools),
    h('div', { class: 'compose-panel' }, stepper, panel),
  );

  // ───────────── navigation ─────────────

  const canReach = (n: Step): boolean =>
    n === 1 || (n === 2 && !!state.sides.front) || (n === 3 && !!state.sides.front && state.entity.trim().length > 0);

  function go(step: Step): void {
    if (!canReach(step)) return;
    if (step < 3 && state.result) clearResult();
    state.step = step;
    emit('step');
    panel.querySelector<HTMLElement>('h2')?.focus({ preventScroll: true });
  }

  function selectSide(side: Side): void {
    state.side = side;
    emit('sides');
  }

  // ───────────── sources ─────────────

  function releaseSide(side: Side): void {
    const s = state.sides[side];
    if (!s) return;
    s.display.close();
    s.preview?.close();
    engine.call('unload', { key: s.key }).catch(() => {});
    delete state.sides[side];
  }

  /**
   * The camera's guide box as a frame on the decoded photo, so step 1 opens with the card
   * already lined up. Ignored if it doesn't land on the photo.
   */
  function guideFrame(g: GuideFrame, width: number, height: number): Frame | null {
    const f = { cx: g.cx * width, cy: g.cy * height, width: g.width * width, angle: 0 };
    const inside = f.cx > 0 && f.cx < width && f.cy > 0 && f.cy < height && f.width >= 48 && f.width <= Math.hypot(width, height) * 1.5;
    return inside ? f : null;
  }

  async function loadSide(side: Side, file: Blob, meta?: SavedMeta, guide?: GuideFrame | null): Promise<boolean> {
    if (file.type && !file.type.startsWith('image/')) {
      toast('Ese archivo no es una imagen.', 'error');
      return false;
    }
    stage.setBusy(true);
    try {
      const key = `${side}-${++keySeq}`;
      const r = await engine.call('load', { key, file });
      releaseSide(side);
      const s: SideState = {
        side,
        key,
        file,
        width: r.width,
        height: r.height,
        display: r.display,
        frame: coverFrame(r.width, r.height),
        quarter: 0,
        fine: 0,
        boxes: defaultBoxes(side),
        preview: null,
      };
      const fitted = meta ? fitMeta(meta, r.width, r.height) : null;
      const guided = !meta && guide ? guideFrame(guide, r.width, r.height) : null;
      if (guided) s.frame = guided;
      if (fitted) {
        if (fitted.model && fitted.model in DNI_MODELS) state.model = fitted.model;
        Object.assign(s, { frame: fitted.frame, quarter: fitted.quarter, fine: fitted.fine, boxes: fitted.boxes });
      }
      state.sides[side] = s;
      state.side = side;
      if (state.result) clearResult();
      if (!meta && state.step !== 1) state.step = 1;
      emit('sides', 'step');
      return true;
    } catch (err) {
      const name = file instanceof File ? file.name : '';
      const heic = /\.hei[cf]$/i.test(name) || /hei[cf]/i.test(file.type);
      toast(
        isMemoryError(err)
          ? `No se ha podido abrir la imagen: ${explain(err)}.`
          : heic
            ? 'Este navegador no abre fotos HEIC. Prueba con Safari o guarda la foto como JPEG.'
            : 'No se ha podido abrir la imagen. Prueba con un JPEG o un PNG.',
        'error',
      );
      return false;
    } finally {
      stage.setBusy(false);
    }
  }

  async function choose(side: Side, camera = false): Promise<void> {
    // A camera (in the page or the camera app) or a picker needs memory, and a phone may
    // kill this tab to get it. Hand back the engine's memory first, and make sure the
    // photos already added are in the draft, so a reload brings them back.
    void persistDraft();
    if (!state.busy) {
      previews.cancel();
      engine.release();
    }
    // The camera inside the page keeps this tab in front, so the phone has no reason to
    // kill it. The camera app stays one tap away, and is used where there is no camera API.
    if (camera && cameraAvailable()) {
      const session = state.session;
      const r = await capturePhoto(side === 'front' ? 'Anverso' : 'Reverso', `${side === 'front' ? 'anverso' : 'reverso'}.jpg`);
      if (session !== state.session) return; // locked or finished meanwhile
      if (r.kind === 'photo') {
        await loadSide(side, r.file, undefined, r.guide);
        return;
      }
      if (r.kind === 'cancel') return;
      camera = r.kind === 'native';
    }
    const file = await pickFile('image/*', camera ? 'environment' : undefined);
    if (file) await loadSide(side, file);
  }

  /** Drop and paste fill the side on screen if it's empty, then the missing side, then replace. */
  async function acceptFile(file: File): Promise<void> {
    const shown = state.side;
    const target: Side = !state.sides[shown] ? shown : !state.sides.front ? 'front' : !state.sides.back ? 'back' : shown;
    if ((await loadSide(target, file)) && target !== shown) toast(`Añadida como ${SIDE_LABEL[target].toLowerCase()}.`);
  }

  function removeSide(side: Side): void {
    releaseSide(side);
    state.side = side;
    emit('sides');
    toast(`${SIDE_LABEL[side]} quitado.`);
  }

  async function useSavedCard(): Promise<void> {
    const vault = state.vault;
    if (!vault) return openVaultDialog();
    let loaded = false;
    for (const side of SIDES) {
      const rec = await vault.getSourceImage(side);
      if (rec) loaded = (await loadSide(side, rec.blob, rec.meta as SavedMeta)) || loaded;
    }
    if (loaded) {
      state.side = 'front';
      go(2);
    }
  }

  /** Loads a fictional DNI 4.0 (both sides) so the whole flow can be tried without a real card. */
  async function loadSample(): Promise<void> {
    setModel('dni4');
    const [front, back] = await Promise.all([specimenFile('front'), specimenFile('back')]);
    if ((await loadSide('back', back)) && (await loadSide('front', front))) {
      state.side = 'front';
      emit('sides');
    }
  }

  /** Runs a worker call that needs the source; reloads it once if the worker restarted. */
  async function withSource<T>(s: SideState, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (err) {
      if (errorMessage(err) !== NOT_LOADED || state.sides[s.side] !== s) throw err;
      (await engine.call('load', { key: s.key, file: s.file })).display.close();
      return run();
    }
  }

  // Window-level drop and paste while on this view.
  addEventListener('dragover', (e) => {
    if (state.view !== 'new' || !e.dataTransfer?.types.includes('Files')) return;
    e.preventDefault();
    stage.setDragging(true);
  });
  addEventListener('dragleave', (e) => {
    if (!e.relatedTarget) stage.setDragging(false);
  });
  addEventListener('drop', (e) => {
    if (state.view !== 'new') return;
    e.preventDefault();
    stage.setDragging(false);
    const file = e.dataTransfer?.files[0];
    if (file) void acceptFile(file);
  });
  document.addEventListener('paste', (e) => {
    if (state.view !== 'new') return;
    const file = [...(e.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!file) return;
    e.preventDefault();
    void acceptFile(file);
  });

  // ───────────── framing ─────────────

  function applyAngle(s: SideState): void {
    s.frame.angle = (s.quarter * Math.PI) / 2 + (s.fine * Math.PI) / 180;
  }

  function fit(s: SideState): void {
    s.frame = coverFrame(s.width, s.height, (s.quarter * Math.PI) / 2);
    applyAngle(s);
    stage.draw();
    renderSideTabs();
    scheduleDraft();
  }

  function rotate(s: SideState, dir: 1 | -1): void {
    s.quarter = (s.quarter + dir + 4) % 4;
    fit(s);
  }

  // ───────────── rendering params ─────────────

  function params(s: SideState, text: string, id: IdentityResult, embed: boolean): RenderParams {
    return {
      key: s.key,
      frame: { ...s.frame },
      text,
      seedHex: id.seedHex,
      payloadHex: id.payloadHex,
      redactions: s.boxes.filter((b) => b.on).flatMap((b) => b.rect),
      anchors: flatten(preset().anchors[s.side]),
      settings: {
        grayscale: state.grayscale,
        normalize: true,
        intensity: STRENGTH[state.strength],
        textScale: 1,
        microLines: state.microLines,
        grain: state.grain,
        embedPayload: embed,
      },
    };
  }

  function previewText(): string {
    return markText(state.entity.trim() || 'Destinatario', state.date, state.previewId?.shortId ?? '');
  }

  function requestPreview(delay = 60): void {
    const s = currentSide();
    const id = state.previewId;
    if (!s || !id || state.step === 1 || state.result) return;
    const p = params(s, previewText(), id, false);
    p.maxSide = Math.round(Math.min(1400, Math.max(480, stage.el.clientWidth * Math.min(devicePixelRatio || 1, 2))));
    scheduleDraft();
    const session = state.session;
    previews.request(async () => {
      const live = () => state.sides[s.side] === s;
      if (!live()) return;
      try {
        const bmp = await withSource(s, () => engine.call('preview', p));
        if (!live()) return bmp.close();
        s.preview?.close();
        s.preview = bmp;
        if (currentSide() === s && state.step !== 1 && !state.result) stage.setBitmap(bmp);
      } catch (err) {
        if (live() && session === state.session) toast(`No se ha podido generar la vista previa: ${explain(err)}`, 'error');
      }
    }, delay);
  }

  // ───────────── export ─────────────

  function clearResult(): void {
    for (const side of SIDES) {
      resultBitmaps[side]?.close();
      delete resultBitmaps[side];
    }
    state.result = null;
  }

  function slug(s: string): string {
    return s.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^\w-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'copia';
  }

  function downloadResult(): void {
    for (const f of state.result?.files ?? []) download(f.blob, f.name);
  }

  /** Unlocks the registro, then creates the copy and records it. */
  function unlockAndCreate(): void {
    const session = state.session;
    openVaultDialog(() => {
      if (session !== state.session || state.step !== 3 || state.result) return;
      state.saveRecord = true;
      void createCopy();
    });
  }

  async function createCopy(): Promise<void> {
    if (state.busy) return;
    state.busy = true;
    emit('busy');
    // Pin the vault and session now: the identity is derived from this vault's secret, so the
    // record must go to the same vault, and a wipe mid-export must not resurrect the copy.
    const session = state.session;
    const vault = state.vault;
    const record = !!vault && state.saveRecord;
    const remember = !!vault && state.rememberCard;
    try {
      const entity = state.entity.trim();
      const createdAt = Date.now();
      const id = await engine.call('identity', { entity, timestampMs: createdAt, salt: salt() });
      const text = markText(entity, state.date, id.shortId);

      const results: [Side, ProcessResult][] = [];
      for (const side of SIDES) {
        const s = state.sides[side];
        if (!s) continue;
        // With a vault the hidden code uses its secret layout, so only that vault can read
        // or surgically strip it. Without one there's no record to protect: keep the
        // public layout so the code stays readable after this session's salt is gone.
        const p = { ...params(s, text, id, state.invisibleId), layoutHex: vault ? id.layoutHex : undefined, maxSide: 2000 };
        results.push([side, await withSource(s, () => engine.call('process', p))]);
      }

      const base = `DNI_${slug(entity)}_${state.date}_${id.shortId}`;
      let files: { name: string; blob: Blob }[];
      if (state.format === 'jpeg') {
        files = results.map(([side, r]) => ({ name: `${base}_${side === 'front' ? 'anverso' : 'reverso'}.jpg`, blob: r.jpeg }));
      } else {
        const pages: PdfPage[] = results.map(([, r]) => ({ jpeg: r.jpeg, width: r.width, height: r.height }));
        const pdf = await engine.call('pdf', { pages, layout: state.format === 'pdf-a4' ? 'a4' : 'card' });
        files = [{ name: `${base}.pdf`, blob: pdf }];
      }

      if (session !== state.session) return;
      if ((record || remember) && !vault?.unlocked) {
        throw new Error('el registro se bloqueó mientras se creaba la copia, así que no se ha anotado. Desbloquéalo y vuelve a crearla');
      }
      let logged = false;
      if (vault && record) {
        const entry: LedgerEntry = {
          id: crypto.randomUUID(),
          entity,
          date: state.date,
          createdAt,
          shortId: id.shortId,
          seedHex: id.seedHex,
          payloadHex: id.payloadHex,
          format: state.format,
          images: results.map(([side, r]) => ({ side, phashHex: r.phashHex, dhashHex: r.dhashHex, width: r.width, height: r.height })),
        };
        await vault.addEntry(entry);
        logged = true;
      }
      if (vault && remember) {
        // Replace the saved card as a whole: a back left over from a previous card must not
        // be paired with this front next time.
        await vault.replaceSourceImages(
          SIDES.flatMap((side) => {
            const s = state.sides[side];
            if (!s) return [];
            const meta: SavedMeta = { width: s.width, height: s.height, frame: s.frame, quarter: s.quarter, fine: s.fine, boxes: s.boxes, model: state.model };
            return [{ side, file: s.file, meta }];
          }),
        );
        state.savedCard = true;
      }
      if (session !== state.session) return;

      clearResult();
      for (const [side, r] of results) resultBitmaps[side] = await createImageBitmap(r.jpeg);
      state.result = {
        shortId: id.shortId,
        entity,
        date: state.date,
        format: state.format,
        files,
        front: results[0]?.[1].jpeg ?? null,
        logged,
        downloaded: false,
      };
      // On a computer the file is saved right away; the button below then offers it again.
      if (!coarsePointer()) {
        downloadResult();
        state.result.downloaded = true;
      }
      emit('result');
    } catch (err) {
      if (session === state.session) toast(`No se ha podido crear la copia: ${explain(err)}`, 'error');
    } finally {
      state.busy = false;
      emit('busy');
    }
  }

  function anotherCopy(): void {
    clearResult();
    state.entity = '';
    go(2);
    queueMicrotask(() => panel.querySelector<HTMLInputElement>('input[data-entity]')?.focus());
  }

  function finish(): void {
    wipeSession();
    toast('Listo. Tus fotos ya no están en memoria.');
  }

  // Every wipe (finish, lock, idle lock, erase) drops the photos, previews and exports.
  on('wipe', () => {
    clearTimeout(draftTimer);
    closeCamera();
    void clearDraft().catch(() => {});
    previews.cancel();
    clearResult();
    for (const side of SIDES) releaseSide(side);
    revokeAllUrls();
  });

  // ───────────── draft (survives a reload of this tab) ─────────────

  let draftTimer: ReturnType<typeof setTimeout> | undefined;

  function scheduleDraft(delay = 400): void {
    clearTimeout(draftTimer);
    draftTimer = setTimeout(() => void persistDraft(), delay);
  }

  function persistDraft(): Promise<void> {
    clearTimeout(draftTimer);
    const images: Record<string, Blob> = {};
    const sides: Partial<Record<Side, SavedMeta>> = {};
    for (const side of SIDES) {
      const s = state.sides[side];
      if (!s) continue;
      images[side] = s.file;
      sides[side] = { width: s.width, height: s.height, frame: { ...s.frame }, quarter: s.quarter, fine: s.fine, boxes: s.boxes, model: state.model };
    }
    if (!sides.front && !sides.back) return clearDraft().catch(() => {});
    const info: DraftInfo = {
      v: 1,
      step: state.step,
      side: state.side,
      model: state.model,
      entity: state.entity,
      date: state.date,
      strength: state.strength,
      grayscale: state.grayscale,
      microLines: state.microLines,
      grain: state.grain,
      invisibleId: state.invisibleId,
      format: state.format,
      sides,
    };
    return saveDraft(info, images).catch(() => {});
  }

  /** Brings back the photos and settings of this tab after the browser reloaded it. */
  async function restoreDraft(): Promise<void> {
    const session = state.session;
    const d = await loadDraft<DraftInfo>().catch(() => null);
    if (!d || d.info?.v !== 1 || session !== state.session || state.sides.front || state.sides.back) return;
    const i = d.info;
    let restored = 0;
    for (const side of SIDES) {
      const blob = d.images[side];
      const meta = i.sides?.[side];
      if (blob && meta && session === state.session && !state.sides[side] && (await loadSide(side, blob, meta))) restored++;
    }
    if (!restored || session !== state.session) return;
    const pick = <T>(v: unknown, ok: readonly T[], fallback: T): T => (ok.includes(v as T) ? (v as T) : fallback);
    if (typeof i.entity === 'string') state.entity = i.entity.slice(0, 60);
    if (typeof i.date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(i.date)) state.date = i.date;
    state.strength = pick(i.strength, ['light', 'standard', 'strong'] as const, state.strength);
    state.format = pick(i.format, ['pdf-a4', 'pdf-card', 'jpeg'] as const, state.format);
    for (const k of ['grayscale', 'microLines', 'grain', 'invisibleId'] as const) if (typeof i[k] === 'boolean') state[k] = i[k];
    state.side = state.sides[i.side] ? i.side : 'front';
    const step = pick(i.step, [1, 2, 3] as const, 1);
    state.step = canReach(step) ? step : 1;
    emit('sides', 'step');
    toast('Hemos recuperado las fotos que habías añadido.');
  }

  // A hidden page is the one a phone kills first: save the draft, free the engine.
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState !== 'hidden') return;
    if (state.sides.front || state.sides.back) void persistDraft();
    if (!state.busy) {
      previews.cancel();
      engine.release();
    }
  });
  addEventListener('pagehide', () => {
    if (state.sides.front || state.sides.back) void persistDraft();
  });

  // ───────────── small components ─────────────

  function iconButton(name: IconName, label: string, onclick: () => void): HTMLButtonElement {
    return h('button', { type: 'button', class: 'icon-btn', 'aria-label': label, title: label, onclick }, icon(name));
  }

  function segmented<T extends string>(label: string, options: [T, string][], value: T, onchange: (v: T) => void): HTMLElement {
    const group = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label });
    const buttons = options.map(([v, text]) =>
      h(
        'button',
        {
          type: 'button',
          role: 'radio',
          'aria-checked': String(v === value),
          onclick: () => {
            buttons.forEach((b, i) => b.setAttribute('aria-checked', String(options[i]![0] === v)));
            onchange(v);
          },
        },
        text,
      ),
    );
    group.append(...buttons);
    return group;
  }

  function toggle(label: string, description: string | null, checked: boolean, onchange: (v: boolean) => void, disabled = false): HTMLElement {
    const id = nextId('sw');
    const input = h('input', { id, type: 'checkbox', role: 'switch', class: 'switch', checked, disabled });
    input.addEventListener('change', () => onchange(input.checked));
    return h(
      'div',
      { class: 'toggle-row' },
      h('label', { for: id, class: 'toggle-text' }, h('span', { class: 'toggle-label' }, label), description ? h('span', { class: 'toggle-desc' }, description) : null),
      input,
    );
  }

  function thumb(s: SideState): HTMLCanvasElement {
    const c = h('canvas', { class: 'side-thumb', width: '72', height: '45', 'aria-hidden': 'true' });
    const ctx = c.getContext('2d');
    if (ctx) {
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, 72, 45);
      ctx.save();
      applyFrame(ctx, s.frame, 72, 36, 22.5, s.display.width / s.width);
      ctx.drawImage(s.display, 0, 0);
      ctx.restore();
    }
    return c;
  }

  // ───────────── renderers ─────────────

  function renderStepper(): void {
    const steps: [Step, string][] = [
      [1, 'DNI'],
      [2, 'Destinatario'],
      [3, 'Copia'],
    ];
    clear(
      stepper,
      steps.map(([n, label]) => {
        const current = n === state.step;
        const done = n < state.step || (n === 3 && !!state.result);
        return h(
          'li',
          { class: 'step', 'data-state': current ? 'current' : done ? 'done' : 'todo' },
          h(
            'button',
            { type: 'button', disabled: current || !canReach(n), 'aria-current': current ? 'step' : false, onclick: () => go(n) },
            h('span', { class: 'step-n' }, done && !current ? icon('check') : String(n)),
            h('span', { class: 'step-label' }, label),
          ),
        );
      }),
    );
  }

  function renderSideTabs(): void {
    clear(
      sideTabs,
      SIDES.map((side) => {
        const s = state.sides[side];
        const selected = state.side === side;
        return h(
          'button',
          { type: 'button', role: 'tab', class: 'side-tab', 'aria-selected': String(selected), onclick: () => selectSide(side) },
          s ? thumb(s) : h('span', { class: 'side-thumb side-thumb-empty' }, icon('plus')),
          h('span', { class: 'side-tab-text' }, SIDE_LABEL[side], !s && side === 'back' ? h('span', { class: 'side-tab-hint' }, 'Opcional') : null),
        );
      }),
    );
  }

  function dropContent(side: Side): HTMLElement {
    const coarse = coarsePointer();
    // A tablet with a trackpad reports a fine primary pointer but still has its touch
    // screen and rear camera: offer the camera there too, just not as the main button.
    const touch = coarse || matchMedia('(any-pointer: coarse)').matches;
    const saved =
      side === 'front' && state.savedCard
        ? state.vault
          ? h('button', { type: 'button', class: 'btn', onclick: () => void useSavedCard() }, icon('card'), 'Usar mi DNI guardado')
          : h('button', { type: 'button', class: 'btn', onclick: openVaultDialog }, icon('lock'), 'Desbloquear DNI guardado')
        : null;
    return h(
      'div',
      { class: 'drop' },
      h('div', { class: 'drop-art', 'aria-hidden': 'true' }, h('span', { class: 'drop-card' })),
      h('p', { class: 'drop-title' }, side === 'front' ? 'Añade una foto del anverso de tu DNI' : 'Añade el reverso de tu DNI'),
      h(
        'p',
        { class: 'drop-hint' },
        side === 'back' ? 'Casi siempre piden las dos caras. ' : '',
        coarse ? 'Haz una foto o elige una de tu galería.' : 'Arrastra una imagen aquí, pégala o elige un archivo.',
      ),
      h(
        'div',
        { class: 'drop-actions' },
        touch ? h('button', { type: 'button', class: coarse ? 'btn btn-primary' : 'btn', onclick: () => void choose(side, true) }, icon('camera'), 'Hacer foto') : null,
        h('button', { type: 'button', class: coarse ? 'btn' : 'btn btn-primary', onclick: () => void choose(side) }, icon('upload'), 'Elegir imagen'),
        saved,
      ),
      side === 'front' && !state.sides.back
        ? h('button', { type: 'button', class: 'link drop-sample', onclick: () => void loadSample() }, 'Probar con un DNI de ejemplo')
        : null,
    );
  }

  function renderStage(): void {
    const s = currentSide();
    if (!s) {
      stage.showEmpty(dropContent(state.side));
      stage.setCaption(null);
      return;
    }
    if (state.step === 1) {
      stage.showFrame(s);
      stage.setCaption(null);
    } else if (state.result) {
      stage.showView(s, resultBitmaps[s.side] ?? null, false);
      stage.setCaption(null);
    } else {
      stage.showView(s, s.preview, state.step === 2);
      stage.setCaption(state.step === 2 ? 'Vista previa. Cada copia lleva su propio trazado e ID.' : null);
      requestPreview(0);
    }
  }

  function renderTools(): void {
    const s = currentSide();
    if (!s || state.step === 3) return clear(tools);
    if (state.step === 1) {
      const out = h('output', { class: 'tool-value' }, `${s.fine.toFixed(1)}°`);
      const slider = h('input', { type: 'range', class: 'range', min: '-15', max: '15', step: '0.25', value: String(s.fine), 'aria-label': 'Enderezar' });
      slider.addEventListener('input', () => {
        s.fine = Number(slider.value);
        out.textContent = `${s.fine.toFixed(1)}°`;
        applyAngle(s);
        stage.draw();
      });
      slider.addEventListener('change', () => {
        renderSideTabs();
        scheduleDraft();
      });
      slider.addEventListener('dblclick', () => {
        slider.value = '0';
        slider.dispatchEvent(new Event('input'));
      });
      clear(
        tools,
        h('div', { class: 'tool-group' }, iconButton('rotateLeft', 'Girar a la izquierda', () => rotate(s, -1)), iconButton('rotateRight', 'Girar a la derecha', () => rotate(s, 1))),
        h('label', { class: 'tool-range' }, h('span', null, 'Enderezar'), slider, out),
        h(
          'div',
          { class: 'tool-group' },
          iconButton('zoomOut', 'Alejar', () => stage.zoomBy(1 / 1.15)),
          iconButton('zoomIn', 'Acercar', () => stage.zoomBy(1.15)),
          iconButton('fit', 'Ajustar al marco', () => fit(s)),
        ),
        h(
          'div',
          { class: 'tool-group tool-push' },
          h('button', { type: 'button', class: 'btn btn-quiet btn-sm', onclick: () => void choose(s.side) }, 'Cambiar foto'),
          h('button', { type: 'button', class: 'btn btn-quiet btn-sm', onclick: () => removeSide(s.side) }, `Quitar el ${SIDE_LABEL[s.side].toLowerCase()}`),
        ),
      );
      return;
    }
    const add = h(
      'button',
      {
        type: 'button',
        class: 'chip chip-add',
        onclick: () => {
          const n = s.boxes.filter((b) => b.kind === 'custom').length + 1;
          s.boxes.push({ id: newBoxId(), kind: 'custom', label: `Recuadro ${n}`, rect: [0.4, 0.42, 0.22, 0.14], on: true });
          stage.renderBoxes();
          renderTools();
          requestPreview(0);
          stage.el.querySelector<HTMLElement>('.cover:last-child')?.focus();
        },
      },
      icon('plus'),
      'Tapar otra zona',
    );
    // Both sides' boxes are listed, so what the reverso shows is decided on screen even by
    // someone who never opens its tab.
    const present = SIDES.filter((side) => state.sides[side]);
    clear(
      tools,
      present.map((side) => {
        const ss = state.sides[side]!;
        const chips = ss.boxes.map((b) =>
          h(
            'button',
            {
              type: 'button',
              class: 'chip',
              'aria-pressed': String(b.on),
              onclick: () => {
                b.on = !b.on;
                if (ss !== currentSide()) return selectSide(side);
                stage.renderBoxes();
                renderTools();
                requestPreview(0);
              },
            },
            icon(b.on ? 'check' : 'plus'),
            b.label,
          ),
        );
        return h(
          'div',
          { class: 'tools-group', 'data-side': side, role: 'group', 'aria-label': `Tapado del ${SIDE_LABEL[side].toLowerCase()}` },
          h('span', { class: 'tools-label' }, present.length > 1 ? `Tapado · ${SIDE_LABEL[side]}` : 'Tapado'),
          h('div', { class: 'chips' }, chips, ss === s ? add : null),
        );
      }),
    );
    updateBackNote();
  }

  let backNote: HTMLElement | null = null;

  /** "Zona MRZ completa" → "zona MRZ completa": acronyms keep their capitals. */
  const lowerFirst = (s: string) => (/^\p{Lu}\p{Ll}/u.test(s) ? s[0]!.toLowerCase() + s.slice(1) : s);

  /** Step 2: names what stays readable on the reverso, wherever the person is looking. */
  function updateBackNote(): void {
    if (!backNote) return;
    const shown = (state.sides.back?.boxes ?? []).filter((b) => b.kind !== 'custom' && !b.on).map((b) => lowerFirst(b.label));
    backNote.hidden = shown.length === 0;
    if (!shown.length) return clear(backNote);
    const list = shown.length > 1 ? `${shown.slice(0, -1).join(', ')} y ${shown.at(-1)}` : shown[0];
    clear(
      backNote,
      icon('card'),
      h(
        'span',
        null,
        `En el reverso se verán: ${list}. Tápalos si quien recibe la copia no los necesita. `,
        state.side === 'back' ? null : h('button', { type: 'button', class: 'link', onclick: () => selectSide('back') }, 'Revisar el reverso'),
      ),
    );
  }

  function actions(...children: Child[]): HTMLElement {
    return h('div', { class: 'panel-actions' }, children);
  }

  function back(to: Step): HTMLButtonElement {
    return h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => go(to) }, icon('arrowLeft'), 'Atrás');
  }

  function modelPicker(): HTMLElement {
    return h(
      'fieldset',
      { class: 'options models' },
      h('legend', { class: 'field-label' }, '¿Qué modelo de DNI es?'),
      MODEL_ORDER.map((m) => {
        const p = DNI_MODELS[m];
        const input = h('input', { type: 'radio', name: 'model', value: m, checked: state.model === m, class: 'sr-only' });
        input.addEventListener('change', () => {
          setModel(m);
          emit('sides');
        });
        return h(
          'label',
          { class: 'option' },
          input,
          modelArt(m),
          h(
            'span',
            { class: 'option-text' },
            h('span', { class: 'option-title' }, p.name, ' ', h('span', { class: 'option-years' }, `· ${p.years}`)),
            h('span', { class: 'option-desc' }, p.tell),
          ),
        );
      }),
    );
  }

  /** Step 1: a locked registro is better unlocked now than noticed at the last click. */
  function lockedBanner(): Child {
    if (state.vault || !state.vaultExists) return null;
    return h(
      'div',
      { class: 'note note-record', 'data-registro': 'locked' },
      icon('lock'),
      h(
        'div',
        { class: 'note-body' },
        h('span', null, 'Tu registro está bloqueado. Desbloquéalo para que esta copia quede anotada.'),
        h('button', { type: 'button', class: 'btn btn-sm', onclick: openVaultDialog }, icon('unlock'), 'Desbloquear'),
      ),
    );
  }

  function panelCard(): Child[] {
    const has = !!state.sides.front;
    if (!has) {
      const tips: [IconName, string][] = [
        ['card', 'Pon el DNI sobre una superficie oscura.'],
        ['image', 'Evita reflejos sobre la foto y los datos.'],
        ['camera', 'Sujeta el móvil paralelo a la tarjeta.'],
      ];
      return [
        h('h2', { class: 'panel-title', tabindex: '-1' }, 'Empieza por tu DNI'),
        h('p', { class: 'lede' }, 'Una foto o un escaneo nítido. Se queda en este dispositivo y nunca se sube a ningún sitio.'),
        lockedBanner(),
        h('ul', { class: 'tips' }, tips.map(([i, t]) => h('li', null, icon(i), h('span', null, t)))),
        actions(h('span'), h('button', { type: 'button', class: 'btn btn-primary', disabled: true }, 'Continuar', icon('arrowRight'))),
      ];
    }
    const side = state.side === 'front' ? 'el anverso' : 'el reverso';
    return [
      h('h2', { class: 'panel-title', tabindex: '-1' }, 'Encuadra tu DNI'),
      h('p', { class: 'lede' }, `Arrastra la foto hasta que ${side} llene el marco de borde a borde. Usa la rueda o pellizca para acercar.`),
      lockedBanner(),
      modelPicker(),
      state.sides.back
        ? null
        : h(
            'p',
            { class: 'note note-quiet' },
            icon('card'),
            h(
              'span',
              null,
              'Casi siempre piden las dos caras. ',
              h('button', { type: 'button', class: 'link', onclick: () => selectSide('back') }, 'Añadir el reverso'),
            ),
          ),
      actions(h('span'), h('button', { type: 'button', class: 'btn btn-primary', onclick: () => go(2) }, 'Continuar', icon('arrowRight'))),
    ];
  }

  function panelRecipient(): Child[] {
    const id = nextId('entity');
    const listId = nextId('recipients');
    const datalist = h('datalist', { id: listId });
    const next = h('button', { type: 'button', class: 'btn btn-primary', disabled: !state.entity.trim(), onclick: () => go(3) }, 'Continuar', icon('arrowRight'));
    const entity = h('input', {
      id,
      class: 'input input-lg',
      value: state.entity,
      list: listId,
      maxlength: '60',
      autocomplete: 'off',
      spellcheck: 'false',
      placeholder: 'Inmobiliaria Sol, alquiler del piso',
      'data-entity': '',
    });
    entity.addEventListener('input', () => {
      state.entity = entity.value;
      next.disabled = !state.entity.trim();
      renderStepper();
      requestPreview();
    });
    entity.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && state.entity.trim()) go(3);
    });
    if (state.vault) {
      state.vault
        .entries()
        .then((entries) => {
          const names = [...new Set(entries.map((e) => e.entity))].slice(0, 30);
          datalist.replaceChildren(...names.map((n) => h('option', { value: n })));
        })
        .catch(() => {});
    }
    const date = h('input', { type: 'date', class: 'input input-date', value: state.date, 'aria-label': 'Fecha impresa en la copia' });
    date.addEventListener('change', () => {
      state.date = date.value || state.date;
      requestPreview(0);
    });
    const set = (fn: () => void) => () => (fn(), requestPreview(0));
    backNote = h('p', { class: 'note note-quiet', 'data-back-note': '' });
    updateBackNote();
    queueMicrotask(() => {
      if (!state.entity) entity.focus({ preventScroll: true });
    });
    return [
      h('h2', { class: 'panel-title', tabindex: '-1' }, '¿Para quién es esta copia?'),
      h('div', { class: 'field' }, h('label', { for: id, class: 'sr-only' }, 'Destinatario y motivo'), entity, datalist),
      h('p', { class: 'hint' }, 'Pon quién la recibe y para qué. Se imprime sobre todo el DNI, así que una copia filtrada delata su origen.'),
      preset().approximate
        ? h(
            'p',
            { class: 'note' },
            icon('warning'),
            h('span', null, `En el ${preset().name} de ${preset().years.toLowerCase()} la posición de los recuadros es aproximada. Comprueba que tapan la firma y el número de soporte, y arrástralos si hace falta.`),
          )
        : null,
      backNote,
      h('div', { class: 'field-row' }, h('span', { class: 'field-label' }, 'Fecha'), date),
      h(
        'div',
        { class: 'field-row' },
        h('span', { class: 'field-label' }, 'Marca de agua'),
        segmented<Strength>(
          'Intensidad de la marca de agua',
          [
            ['light', 'Suave'],
            ['standard', 'Normal'],
            ['strong', 'Fuerte'],
          ],
          state.strength,
          (v) => set(() => (state.strength = v))(),
        ),
      ),
      toggle('Blanco y negro', 'Para casi cualquier trámite basta con una copia en grises.', state.grayscale, (v) => set(() => (state.grayscale = v))()),
      h(
        'details',
        { class: 'more' },
        h('summary', null, 'Detalles de la protección'),
        toggle('Líneas de interferencia', 'Líneas finas y onduladas sobre la foto y los datos que a las herramientas de IA les cuesta borrar.', state.microLines, (v) =>
          set(() => (state.microLines = v))(),
        ),
        toggle('Grano', 'Un ruido sutil alrededor de las marcas que impide suavizarlas.', state.grain, (v) => set(() => (state.grain = v))()),
        toggle('Código oculto', 'Un código invisible que resiste cambios de tamaño y recompresión. Se aplica al crear la copia.', state.invisibleId, (v) => {
          state.invisibleId = v;
          scheduleDraft();
        }),
      ),
      actions(back(1), next),
    ];
  }

  function formatOption(value: Format, title: string, desc: string, glyph: IconName): HTMLElement {
    const input = h('input', { type: 'radio', name: 'format', value, checked: state.format === value, class: 'sr-only' });
    input.addEventListener('change', () => {
      state.format = value;
      scheduleDraft();
    });
    return h('label', { class: 'option' }, input, h('span', { class: 'option-icon' }, icon(glyph)), h('span', { class: 'option-text' }, h('span', { class: 'option-title' }, title), h('span', { class: 'option-desc' }, desc)));
  }

  function panelCopy(): Child[] {
    const sides = SIDES.filter((s) => state.sides[s]);
    // A copy made without the registro can't be added to it later (its ID comes from a
    // secret that only lives for this session), so this is decided here, visibly.
    const locked = !state.vault && state.vaultExists;
    const records = state.vault
      ? toggle('Guardar en el registro', 'Para poder rastrear esta copia si se filtra.', state.saveRecord, (v) => (state.saveRecord = v))
      : h(
          'div',
          { class: 'note note-record', 'data-registro': locked ? 'locked' : 'off' },
          icon(locked ? 'lock' : 'warning'),
          h(
            'div',
            { class: 'note-body' },
            locked
              ? h('span', null, h('strong', null, 'Tu registro está bloqueado. '), 'Si creas la copia sin desbloquearlo, no quedará anotada y Rastrear no podrá decir para quién era.')
              : h('span', null, h('strong', null, 'Esta copia no se podrá rastrear si se filtra. '), 'Para eso hace falta el registro: guarda para quién es cada copia, cifrado, en este dispositivo.'),
            locked ? null : h('button', { type: 'button', class: 'btn btn-sm', onclick: openVaultDialog }, 'Activar el registro'),
          ),
        );
    const remember = state.vault
      ? toggle('Recordar este DNI', 'Guarda la foto y el encuadre, cifrados, para que la próxima vez solo tengas que escribir el destinatario.', state.rememberCard, (v) => (state.rememberCard = v))
      : null;
    const create = locked
      ? h(
          'div',
          { class: 'row-end' },
          h('button', { type: 'button', class: 'btn', disabled: state.busy, onclick: () => void createCopy() }, 'Crear sin anotar'),
          h('button', { type: 'button', class: 'btn btn-primary btn-lg', disabled: state.busy, onclick: unlockAndCreate }, state.busy ? 'Creando…' : 'Desbloquear y crear'),
        )
      : h('button', { type: 'button', class: 'btn btn-primary btn-lg', disabled: state.busy, onclick: () => void createCopy() }, state.busy ? 'Creando…' : 'Crear copia');
    return [
      h('h2', { class: 'panel-title', tabindex: '-1' }, 'Crear la copia'),
      h(
        'dl',
        { class: 'summary' },
        h('div', null, h('dt', null, 'Para'), h('dd', null, state.entity.trim())),
        h('div', null, h('dt', null, 'Fecha'), h('dd', null, formatDate(state.date))),
        h('div', null, h('dt', null, 'Modelo'), h('dd', null, preset().name)),
        h('div', null, h('dt', null, 'Caras'), h('dd', null, sides.map((s) => SIDE_LABEL[s]).join(' y '))),
      ),
      h(
        'fieldset',
        { class: 'options' },
        h('legend', { class: 'field-label' }, 'Formato'),
        formatOption('pdf-a4', 'PDF en A4', 'Las dos caras en una página, a tamaño real. Lo que suelen pedir.', 'sheet'),
        formatOption('pdf-card', 'PDF a tamaño tarjeta', 'Una página de 85,6 × 54 mm por cara.', 'card'),
        formatOption('jpeg', 'Imágenes', 'Un JPEG por cara, para formularios que piden fotos.', 'image'),
      ),
      records,
      remember,
      actions(back(2), create),
    ];
  }

  function panelResult(): Child[] {
    const r = state.result!;
    const files = r.files.map((f) => new File([f.blob], f.name, { type: f.blob.type }));
    const canShare = typeof navigator.canShare === 'function' && navigator.canShare({ files });
    const what = r.format === 'jpeg' ? (files.length > 1 ? 'las imágenes' : 'la imagen') : 'el PDF';
    const label = r.downloaded ? 'Descargar de nuevo' : r.format === 'jpeg' ? (files.length > 1 ? 'Descargar imágenes' : 'Descargar imagen') : 'Descargar PDF';
    const primary = !r.downloaded && !(canShare && coarsePointer());
    const downloadBtn = h('button', { type: 'button', class: primary ? 'btn btn-primary' : 'btn', onclick: downloadResult }, icon('download'), label);
    const share = canShare
      ? h(
          'button',
          {
            type: 'button',
            class: coarsePointer() ? 'btn btn-primary' : 'btn',
            onclick: () => navigator.share({ files, title: `Copia del DNI para ${r.entity}` }).catch(() => {}),
          },
          icon('share'),
          'Compartir',
        )
      : null;
    return [
      h('h2', { class: 'panel-title', tabindex: '-1' }, 'Tu copia está lista'),
      h(
        'div',
        { class: 'receipt' },
        h(
          'div',
          { class: 'stamp-row' },
          h('div', { class: 'stamp' }, h('span', { class: 'stamp-label' }, 'ID de la copia'), h('span', { class: 'stamp-id' }, r.shortId)),
          copyIdButton(r.shortId),
        ),
        h('p', { class: 'receipt-line' }, 'Para ', h('strong', null, r.entity), `, ${formatDate(r.date)}.`),
        r.logged
          ? h('p', { class: 'receipt-note', 'data-logged': 'yes' }, icon('check'), h('span', null, 'Anotada en el registro. Si aparece en algún sitio, Rastrear dirá para quién era.'))
          : h(
              'p',
              { class: 'note', 'data-logged': 'no' },
              icon('warning'),
              h('span', null, h('strong', null, 'No anotada en el registro. '), 'Rastrear podrá leer su código, pero no decir para quién era. Si la querías anotada, crea otra con el registro desbloqueado.'),
            ),
      ),
      backupNudge(r),
      r.downloaded
        ? h('p', { class: 'receipt-note', 'data-downloaded': '' }, icon('download'), h('span', null, `Descarga iniciada: busca ${what} en tu carpeta de descargas.`))
        : null,
      h('div', { class: 'row-wrap' }, share, downloadBtn),
      h(
        'div',
        { class: 'panel-actions' },
        h('button', { type: 'button', class: 'btn btn-quiet', onclick: finish }, 'Terminar y borrar'),
        h('button', { type: 'button', class: 'btn', onclick: anotherCopy }, 'Otra copia para otra persona'),
      ),
    ];
  }

  /**
   * Right after recording a copy is when its backup matters: copies made since the last
   * backup live only on this device. Filled in once the count is known.
   */
  function backupNudge(r: NonNullable<typeof state.result>): HTMLElement | null {
    if (!r.logged) return null;
    const el = h('div', { class: 'note note-quiet', 'data-backup-nudge': '', hidden: true });
    const fill = async () => {
      const n = await unbackedCount().catch(() => 0);
      if (state.result !== r || !n) return void (el.hidden = true);
      clear(
        el,
        icon('info'),
        h(
          'div',
          { class: 'note-body' },
          h('span', null, n === 1 ? 'Esta copia solo está anotada en este dispositivo. ' : `${n} copias anotadas solo están en este dispositivo. `, 'Si lo pierdes, no podrás saber para quién eran.'),
          h('button', { type: 'button', class: 'btn btn-sm', onclick: async () => (await downloadBackupNow()) && void fill() }, icon('download'), 'Descargar copia de seguridad'),
        ),
      );
      el.hidden = false;
    };
    void fill();
    return el;
  }

  function renderPanel(): void {
    const body =
      state.step === 1 ? panelCard() : state.step === 2 ? panelRecipient() : state.result ? panelResult() : panelCopy();
    clear(panel, h('div', { class: 'panel-body', 'data-step': String(state.step) }, body));
  }

  function renderAll(): void {
    renderStepper();
    renderSideTabs();
    renderStage();
    renderTools();
    renderPanel();
  }

  on('step', renderAll);
  on('sides', () => {
    renderStepper();
    renderSideTabs();
    renderStage();
    renderTools();
    if (state.step === 1) renderPanel();
  });
  on('vault', () => {
    if (!currentSide()) renderStage();
    if (state.step === 1 || (state.step === 3 && !state.result)) renderPanel();
  });
  on('busy', () => {
    if (state.step === 3 && !state.result) renderPanel();
  });
  on('result', () => {
    renderStepper();
    renderStage();
    renderPanel();
  });
  on('view', () => {
    if (state.view === 'new') stage.draw();
  });

  on('sides', () => scheduleDraft());
  on('step', () => scheduleDraft());

  renderAll();
  void restoreDraft();
  return root;
}
