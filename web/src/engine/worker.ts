// Engine worker: decode once → frame → WASM (in-place RGBA) → preview bitmap or clean JPEG.
//
// All pixel work happens here so the UI never blocks, and so the whole engine heap can
// be dropped with `worker.terminate()` (see EngineClient.dispose) when the user is done.

import { analyze, derive_identity, initSync, MarkOptions, watermark } from '../wasm/pkg/waxseal_core.js';
import wasmBase64 from '../wasm/pkg/waxseal_core_bg.wasm?b64';
import { applyFrame, ID1_ASPECT } from './frame';
import { buildPdf, pdfImages } from './pdf';
import {
  NOT_LOADED,
  type AnalyzeResult,
  type IdentityParams,
  type IdentityResult,
  type LoadParams,
  type LoadResult,
  type MarkSettings,
  type Methods,
  type ProcessParams,
  type ProcessResult,
  type RenderParams,
  type RpcRequest,
  type RpcResponse,
} from './protocol';

const EXPORT_MAX_SIDE = 2000;
const PREVIEW_MAX_SIDE = 1000;
/**
 * Sources are downscaled to this long side on load. Exports are at most EXPORT_MAX_SIDE
 * wide, so this still gives a full-size export when the card fills 60 % of the photo, and
 * a photo costs ~31 MB decoded instead of 108 MB at 6000 px or 190 MB for a 48 MP camera.
 * Both sides stay decoded while the user works, on phones that are also running a camera.
 */
export const SOURCE_MAX_SIDE = 3200;
const DEFAULT_QUALITY = 0.9;

interface WorkerScope {
  postMessage(message: unknown, transfer?: Transferable[]): void;
  onmessage: ((ev: MessageEvent<RpcRequest>) => void) | null;
}
const scope = self as unknown as WorkerScope;

let wasmMemory: WebAssembly.Memory | null = null;
function ensureWasm(): void {
  if (wasmMemory) return;
  // No fetch: the binary is inlined (see wasmBase64 in vite.config.ts) and compiled
  // synchronously, which workers may do for modules of any size.
  wasmMemory = initSync({ module: Uint8Array.from(atob(wasmBase64), (c) => c.charCodeAt(0)) }).memory;
}

/** Decoded, EXIF-oriented sources. Original file bytes are never kept. */
const sources = new Map<string, ImageBitmap>();

async function resized(bmp: ImageBitmap, maxSide: number): Promise<ImageBitmap> {
  const s = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  return createImageBitmap(bmp, {
    resizeWidth: Math.max(1, Math.round(bmp.width * s)),
    resizeHeight: Math.max(1, Math.round(bmp.height * s)),
    resizeQuality: 'high',
  });
}

async function load({ key, file, displayMax = 1600 }: LoadParams): Promise<LoadResult> {
  unload(key);
  let bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  if (Math.max(bmp.width, bmp.height) > SOURCE_MAX_SIDE) {
    const small = await resized(bmp, SOURCE_MAX_SIDE);
    bmp.close();
    bmp = small;
  }
  sources.set(key, bmp);
  return { width: bmp.width, height: bmp.height, display: await resized(bmp, displayMax) };
}

function unload(key: string): void {
  sources.get(key)?.close();
  sources.delete(key);
}

interface Framed {
  canvas: OffscreenCanvas;
  ctx: OffscreenCanvasRenderingContext2D;
  image: ImageData;
}

/** Renders the framed card. Areas outside the photo come out white. */
function frameToPixels(p: RenderParams, maxSide: number): Framed {
  const src = sources.get(p.key);
  if (!src) throw new Error(NOT_LOADED);
  const width = Math.max(64, Math.round(Math.min(maxSide, p.frame.width)));
  const height = Math.round(width / ID1_ASPECT);
  const canvas = new OffscreenCanvas(width, height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable in worker');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.save();
  applyFrame(ctx, p.frame, width, width / 2, height / 2);
  ctx.drawImage(src, 0, 0);
  ctx.restore();
  return { canvas, ctx, image: ctx.getImageData(0, 0, width, height, { colorSpace: 'srgb' }) };
}

function markOptions(s: MarkSettings): MarkOptions {
  const o = new MarkOptions();
  o.grayscale = s.grayscale;
  o.normalize = s.normalize;
  o.intensity = s.intensity;
  o.text_scale = s.textScale;
  o.micro_lines = s.microLines;
  o.grain = s.grain;
  o.embed_payload = s.embedPayload;
  if (s.payloadStrength !== undefined) o.payload_strength = s.payloadStrength;
  return o;
}

/** Runs the WASM pipeline on the framed pixels in place and writes them back to the canvas. */
function mark(p: RenderParams, f: Framed): { phashHex: string; dhashHex: string } {
  const rgba = new Uint8Array(f.image.data.buffer, f.image.data.byteOffset, f.image.data.byteLength);
  const opts = markOptions(p.settings);
  try {
    // wasm-bindgen copies `rgba` into WASM memory and copies the result back before returning.
    const report = watermark(
      rgba,
      f.image.width,
      f.image.height,
      p.text,
      p.seedHex,
      p.payloadHex,
      p.layoutHex,
      Float32Array.from(p.redactions),
      Float32Array.from(p.anchors),
      opts,
    );
    const hashes = { phashHex: report.phash_hex, dhashHex: report.dhash_hex };
    report.free();
    f.ctx.putImageData(f.image, 0, 0);
    return hashes;
  } finally {
    opts.free();
    rgba.fill(0);
  }
}

function preview(p: RenderParams): ImageBitmap {
  ensureWasm();
  const f = frameToPixels(p, p.maxSide ?? PREVIEW_MAX_SIDE);
  mark(p, f);
  return f.canvas.transferToImageBitmap();
}

async function processImage(p: ProcessParams): Promise<ProcessResult> {
  ensureWasm();
  const f = frameToPixels(p, p.maxSide ?? EXPORT_MAX_SIDE);
  try {
    const hashes = mark(p, f);
    // Canvas JPEG encoding writes a bare JFIF stream: no EXIF, GPS, maker notes or
    // thumbnails from the original survive.
    const jpeg = await f.canvas.convertToBlob({ type: 'image/jpeg', quality: p.quality ?? DEFAULT_QUALITY });
    return { jpeg, width: f.canvas.width, height: f.canvas.height, ...hashes };
  } finally {
    f.ctx.clearRect(0, 0, f.canvas.width, f.canvas.height);
  }
}

function identity(p: IdentityParams): IdentityResult {
  ensureWasm();
  const id = derive_identity(p.entity, p.timestampMs, p.salt);
  try {
    return { shortId: id.short_id, seedHex: id.seed_hex, payloadHex: id.payload_hex, layoutHex: id.layout_hex };
  } finally {
    id.free();
  }
}

/** Verification: the suspect image as-is (no framing), long side ≤ 2000. */
async function analyzeImage(file: Blob, salt?: Uint8Array): Promise<AnalyzeResult> {
  ensureWasm();
  const full = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const bmp = await resized(full, EXPORT_MAX_SIDE);
  full.close();
  const canvas = new OffscreenCanvas(bmp.width, bmp.height);
  const ctx = canvas.getContext('2d', { alpha: false, willReadFrequently: true });
  if (!ctx) throw new Error('2D canvas unavailable in worker');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, bmp.width, bmp.height);
  ctx.drawImage(bmp, 0, 0);
  bmp.close();
  const image = ctx.getImageData(0, 0, canvas.width, canvas.height, { colorSpace: 'srgb' });
  const rgba = new Uint8Array(image.data.buffer, image.data.byteOffset, image.data.byteLength);
  try {
    const a = analyze(rgba, image.width, image.height, salt);
    try {
      return {
        phashHex: a.phash_hex,
        dhashHex: a.dhash_hex,
        payloadHex: a.payload_hex,
        payloadShortId: a.payload_short_id,
        payloadConfidence: a.payload_confidence,
      };
    } finally {
      a.free();
    }
  } finally {
    rgba.fill(0);
  }
}

/** Test builds only: makes the next `times` calls of `method` fail with `message`. */
const injected = new Map<string, { message: string; times: number }>();

type Handlers = { [M in keyof Methods]: (p: Methods[M][0]) => Methods[M][1] | Promise<Methods[M][1]> };
const handlers: Handlers = {
  identity,
  load,
  unload: (p) => unload(p.key),
  preview,
  process: processImage,
  pdf: (p) => buildPdf(p.pages, p.layout),
  __fail: (p) => {
    if (import.meta.env.MODE !== 'test') throw new Error('test only');
    injected.set(p.method, { message: p.message, times: p.times ?? 1 });
  },
  stats: () => ({
    wasmBytes: wasmMemory?.buffer.byteLength ?? 0,
    sources: [...sources.values()].map((b) => [b.width, b.height] as [number, number]),
  }),
  analyze: async (p) => {
    if (!p.pdf) return [await analyzeImage(p.file, p.salt)];
    const results: AnalyzeResult[] = [];
    for (const img of await pdfImages(p.file)) {
      try {
        results.push(await analyzeImage(img, p.salt));
      } catch {
        /* An image this browser can't decode (CMYK, encrypted): skip it. */
      }
    }
    return results;
  },
};

function transferables(result: unknown): Transferable[] {
  if (result instanceof ImageBitmap) return [result];
  if (result && typeof result === 'object' && 'display' in result && result.display instanceof ImageBitmap) {
    return [result.display];
  }
  return [];
}

scope.onmessage = async (ev) => {
  const { id, method, params } = ev.data;
  let res: RpcResponse;
  let transfer: Transferable[] = [];
  try {
    if (import.meta.env.MODE === 'test') {
      const f = injected.get(method);
      if (f && f.times-- > 0) throw new Error(f.message);
    }
    const handler = handlers[method] as (p: unknown) => unknown;
    const result = await handler(params);
    transfer = transferables(result);
    res = { id, ok: true, result };
  } catch (err) {
    res = { id, ok: false, error: err instanceof Error ? err.message : String(err) };
  }
  scope.postMessage(res, transfer);
};
