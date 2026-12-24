// App state: one plain object plus topic-based change notifications.

import { EngineClient } from '../engine/client';
import type { Frame } from '../engine/frame';
import type { IdentityResult, Side } from '../engine/protocol';
import { DNI_MODELS, type DniModel, type DniPreset } from '../presets';
import { randomBytes } from '../storage/crypto';
import type { Vault } from '../storage/vault';

export const engine = new EngineClient();

export type View = 'new' | 'records' | 'trace';
export type Step = 1 | 2 | 3;
export type Strength = 'light' | 'standard' | 'strong';
export type Format = 'pdf-a4' | 'pdf-card' | 'jpeg';

export const STRENGTH: Record<Strength, number> = { light: 0.3, standard: 0.55, strong: 0.8 };

export interface CoverBox {
  id: string;
  /** Preset region key, or 'custom' for boxes the user added. */
  kind: string;
  label: string;
  /** Normalized [x, y, w, h] on the card. */
  rect: [number, number, number, number];
  on: boolean;
}

export interface SideState {
  side: Side;
  /** Worker-side source key. */
  key: string;
  /** Kept only so the user can opt in to saving it (encrypted). */
  file: Blob;
  width: number;
  height: number;
  display: ImageBitmap;
  frame: Frame;
  /** Quarter turns and fine straightening (degrees); frame.angle derives from both. */
  quarter: number;
  fine: number;
  boxes: CoverBox[];
  preview: ImageBitmap | null;
}

export interface ExportResult {
  shortId: string;
  entity: string;
  date: string;
  format: Format;
  files: { name: string; blob: Blob }[];
  front: Blob | null;
  logged: boolean;
  /** Already saved by the automatic download on a computer. */
  downloaded: boolean;
}

export const state = {
  view: 'new' as View,
  step: 1 as Step,
  side: 'front' as Side,
  model: 'dni4' as DniModel,
  sides: {} as Partial<Record<Side, SideState>>,

  entity: '',
  date: today(),
  strength: 'standard' as Strength,
  grayscale: true,
  microLines: true,
  grain: true,
  invisibleId: true,

  format: 'pdf-a4' as Format,
  saveRecord: true,
  rememberCard: false,

  vault: null as Vault | null,
  vaultExists: false,
  savedCard: false,

  /** Ephemeral-mode secret: unique IDs this session, never persisted. */
  sessionSalt: randomBytes(32),
  /** Stand-in identity for live previews; real exports derive their own. */
  previewId: null as IdentityResult | null,
  result: null as ExportResult | null,
  busy: false,
  /** Bumped by every wipe, so work started before it can tell its results are stale. */
  session: 0,
};

export type Topic = 'view' | 'step' | 'sides' | 'settings' | 'vault' | 'result' | 'busy' | 'wipe';
const listeners = new Map<Topic, Set<() => void>>();

export function on(topic: Topic, fn: () => void): void {
  let set = listeners.get(topic);
  if (!set) listeners.set(topic, (set = new Set()));
  set.add(fn);
}

export function emit(...topics: Topic[]): void {
  const fns = new Set<() => void>();
  for (const t of topics) listeners.get(t)?.forEach((f) => fns.add(f));
  fns.forEach((f) => f());
}

export function today(): string {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

/** "17 dic 2026", for the interface. */
export function formatDate(iso: string): string {
  const d = new Date(`${iso}T12:00:00`);
  return Number.isNaN(d.getTime()) ? iso : new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', year: 'numeric' }).format(d).replace('.', '');
}

/** "17/12/2026", as printed on the copy. */
export function printedDate(iso: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(iso);
  return m ? `${m[3]}/${m[2]}/${m[1]}` : iso;
}

/** The text woven into the watermark. */
export function markText(entity: string, iso: string, shortId: string): string {
  return `${entity} | ${printedDate(iso)} | ${shortId}`;
}

export function preset(): DniPreset {
  return DNI_MODELS[state.model];
}

let boxSeq = 0;
export function newBoxId(): string {
  return `box-${++boxSeq}`;
}

export function defaultBoxes(side: Side, model: DniModel = state.model): CoverBox[] {
  return DNI_MODELS[model].regions
    .filter((r) => r.side === side)
    .map((r) => ({ id: newBoxId(), kind: r.key, label: r.label, rect: [r.rect[0], r.rect[1], r.rect[2], r.rect[3]], on: r.on }));
}

/** Switches model: preset boxes are replaced, boxes the user added are kept. */
export function setModel(model: DniModel): void {
  if (model === state.model) return;
  state.model = model;
  for (const s of Object.values(state.sides)) {
    if (s) s.boxes = [...defaultBoxes(s.side, model), ...s.boxes.filter((b) => b.kind === 'custom')];
  }
}

export function currentSide(): SideState | undefined {
  return state.sides[state.side];
}

export function salt(): Uint8Array {
  return state.vault?.secretSalt ?? state.sessionSalt;
}

/**
 * Drops everything sensitive held in this tab: loaded photos, previews, exported copies,
 * decrypted records and the worker (with its WASM memory). Each view clears its own part
 * on the 'wipe' topic; this resets the shared state.
 */
export function wipeSession(): void {
  state.session++;
  emit('wipe');
  engine.dispose();
  state.entity = '';
  state.result = null;
  state.side = 'front';
  state.step = 1;
  emit('sides', 'step');
}
