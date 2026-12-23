// The official DNI 4.0 specimen (Carmen Española Española, 99999999R, marked ESPECIMEN),
// used by the onboarding demo and "Probar con un DNI de ejemplo".
//
// Source: Government of Spain / Policía Nacional, via Wikimedia Commons, where it is
// published as public domain ("Spanish ID card (front side).webp" and "(back side)").
// Cropped to the card edge and upscaled from 473 px wide.
//
// Loaded through <img> (img-src 'self'): fetch() is blocked by connect-src 'none'.

import type { Side } from '../engine/protocol';
import backUrl from '../assets/dni4-especimen-reverso.jpg?url';
import frontUrl from '../assets/dni4-especimen-anverso.jpg?url';

const URLS: Record<Side, string> = { front: frontUrl, back: backUrl };

async function image(side: Side): Promise<HTMLImageElement> {
  const img = new Image();
  img.src = URLS[side];
  await img.decode();
  return img;
}

/** The specimen drawn on a canvas `width` px wide (default: its own size). */
export async function specimenCanvas(side: Side = 'front', width?: number): Promise<HTMLCanvasElement> {
  const img = await image(side);
  const w = width ?? img.naturalWidth;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = Math.round((w * img.naturalHeight) / img.naturalWidth);
  const g = c.getContext('2d');
  if (!g) throw new Error('2D canvas unavailable');
  g.imageSmoothingQuality = 'high';
  g.drawImage(img, 0, 0, c.width, c.height);
  return c;
}

/** The specimen as a file, as if the user had picked a photo of it. */
export async function specimenFile(side: Side): Promise<Blob> {
  return canvasBlob(await specimenCanvas(side));
}

export function canvasBlob(c: HTMLCanvasElement): Promise<Blob> {
  return new Promise((resolve, reject) => c.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', 0.92));
}
