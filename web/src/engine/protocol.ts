// Typed RPC contract between the UI thread and the engine worker.

import type { Frame } from './frame';

export type Side = 'front' | 'back';
/** Normalized rectangles, flattened: [x, y, w, h, x, y, w, h, …] in 0..1 of the card. */
export type FlatRects = number[];

export interface MarkSettings {
  grayscale: boolean;
  normalize: boolean;
  /** 0..1 */
  intensity: number;
  textScale: number;
  microLines: boolean;
  grain: boolean;
  embedPayload: boolean;
  payloadStrength?: number;
}

export interface IdentityParams {
  entity: string;
  timestampMs: number;
  /** Local secret, ≥16 bytes. */
  salt: Uint8Array;
}
export interface IdentityResult {
  shortId: string;
  seedHex: string;
  payloadHex: string;
  /** Secret stego layout of the vault whose salt derived this identity. */
  layoutHex: string;
}

/** Decodes a file once and keeps it in the worker under `key`. */
export interface LoadParams {
  key: string;
  file: Blob;
  /** Long side of the returned display bitmap. Default 1600. */
  displayMax?: number;
}
export interface LoadResult {
  /** Full source size after EXIF orientation. */
  width: number;
  height: number;
  /** Downscaled copy for the framing editor (transferred). */
  display: ImageBitmap;
}

export interface RenderParams {
  key: string;
  frame: Frame;
  text: string;
  seedHex: string;
  payloadHex: string;
  /** Secret stego layout; omitted → the public legacy layout (copies made without a vault). */
  layoutHex?: string;
  redactions: FlatRects;
  anchors: FlatRects;
  settings: MarkSettings;
  /** Output card width cap. Never upscales beyond the source. */
  maxSide?: number;
}

export interface ProcessParams extends RenderParams {
  /** JPEG quality. Default 0.9. */
  quality?: number;
}
export interface ProcessResult {
  jpeg: Blob;
  width: number;
  height: number;
  phashHex: string;
  dhashHex: string;
}

export interface PdfPage {
  jpeg: Blob;
  width: number;
  height: number;
}
export interface PdfParams {
  pages: PdfPage[];
  layout: 'card' | 'a4';
}

export interface AnalyzeResult {
  phashHex: string;
  dhashHex: string;
  payloadHex: string;
  payloadShortId: string;
  payloadConfidence: number;
}

export interface Methods {
  identity: [IdentityParams, IdentityResult];
  load: [LoadParams, LoadResult];
  unload: [{ key: string }, void];
  /** Fast, low-resolution render for the live preview (transferred bitmap). */
  preview: [RenderParams, ImageBitmap];
  process: [ProcessParams, ProcessResult];
  pdf: [PdfParams, Blob];
  /** One result per image: a PDF yields each embedded JPEG (front and back). */
  /** `salt`: the unlocked vault's secret, needed to read copies made with that vault. */
  analyze: [{ file: Blob; pdf?: boolean; salt?: Uint8Array }, AnalyzeResult[]];
  /** Memory diagnostics, used by the tests: WASM heap size and decoded source sizes. */
  stats: [void, EngineStats];
  /** Test builds only: the next `times` (default 1) calls of `method` fail with `message`. */
  __fail: [{ method: Method; message: string; times?: number }, void];
}
export interface EngineStats {
  wasmBytes: number;
  sources: [number, number][];
}
export type Method = keyof Methods;

export interface RpcRequest<M extends Method = Method> {
  id: number;
  method: M;
  params: Methods[M][0];
}
export type RpcResponse = { id: number; ok: true; result: unknown } | { id: number; ok: false; error: string };

/** Error message the worker uses when a key was never loaded or the worker restarted. */
export const NOT_LOADED = 'image not loaded';
