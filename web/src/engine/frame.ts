// Card framing shared by the editor (main thread) and the renderer (worker), so what
// you line up on screen is exactly what gets exported.
//
// A Frame places an ID-1 card on the source image: its centre (cx, cy) and width in
// source pixels, and the angle of the card's x-axis in the source (radians).

/** ISO/IEC 7810 ID-1: 85.6 × 53.98 mm. */
export const ID1_ASPECT = 85.6 / 53.98;
/** Corner radius as a fraction of card width (3.18 mm). */
export const ID1_CORNER = 3.18 / 85.6;

export interface Frame {
  cx: number;
  cy: number;
  width: number;
  angle: number;
}

type Ctx2D = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;

/**
 * Transforms `ctx` so that drawing the source at (0, 0) shows it framed in a card
 * `cardWidth` pixels wide, centred on (centerX, centerY). `sourceScale` is the size of
 * the bitmap being drawn relative to the full-resolution source (for previews).
 */
export function applyFrame(ctx: Ctx2D, f: Frame, cardWidth: number, centerX: number, centerY: number, sourceScale = 1): void {
  const k = cardWidth / f.width;
  ctx.translate(centerX, centerY);
  ctx.scale(k, k);
  ctx.rotate(-f.angle);
  ctx.translate(-f.cx, -f.cy);
  if (sourceScale !== 1) ctx.scale(1 / sourceScale, 1 / sourceScale);
}

/** The largest card frame that fits entirely inside the image at the given angle (90° steps). */
export function coverFrame(width: number, height: number, angle = 0): Frame {
  const quarterTurned = Math.round(angle / (Math.PI / 2)) % 2 !== 0;
  const [w, h] = quarterTurned ? [height, width] : [width, height];
  const cardWidth = w / h > ID1_ASPECT ? h * ID1_ASPECT : w;
  return { cx: width / 2, cy: height / 2, width: cardWidth, angle };
}
