// Which rear camera to use. Phones with several rear cameras (main, ultra-wide, tele,
// macro) list them all, and the browser's own pick for `facingMode: 'environment'` is
// not always the main one. The ultra-wide often can't focus at the 10–15 cm a card needs,
// so the main lens goes first. No DOM here, so the rules can be tested on their own.

export interface CameraInfo {
  deviceId: string;
  label: string;
}

const REAR = /\b(back|rear|environment)\b|trasera/i;
const FRONT = /\b(front|user|face ?time)\b|frontal|delantera/i;
// Lenses that are worse for a close-up of a card than the main one.
const SPECIAL = /ultra|wide|dual|triple|gran angular|tele|zoom|macro|depth|profundidad|infrared|\bir\b|monochrome/i;
// Android Chrome: "camera2 0, facing back". The lowest id facing back is the main sensor.
const CAMERA2 = /camera2 (\d+)/i;

function score(label: string): [number, number] {
  // iOS: "Back Camera" is the main lens; "Back Dual Wide Camera" and friends switch lenses
  // by themselves or are a single special lens.
  const special = SPECIAL.test(label) ? 1 : 0;
  const id = CAMERA2.exec(label);
  return [special, id ? Number(id[1]) : 1000];
}

/**
 * The cameras to offer, best first: rear cameras if any is labelled as such, otherwise
 * every camera not labelled as front (desktops, unlabelled lists), and failing that all
 * of them (a laptop's only webcam). `preferred`
 * (a camera the person picked before) goes first when it is still there.
 */
export function rankCameras(cameras: CameraInfo[], preferred?: string | null): CameraInfo[] {
  const usable = cameras.filter((c) => c.deviceId);
  const rear = usable.filter((c) => REAR.test(c.label) && !FRONT.test(c.label));
  const notFront = usable.filter((c) => !FRONT.test(c.label));
  const pool = rear.length ? rear : notFront.length ? notFront : usable;
  const ranked = pool
    .map((c, i) => ({ c, i, s: score(c.label) }))
    .sort((a, b) => a.s[0] - b.s[0] || a.s[1] - b.s[1] || a.i - b.i)
    .map((x) => x.c);
  const p = preferred ? ranked.findIndex((c) => c.deviceId === preferred) : -1;
  if (p > 0) ranked.unshift(...ranked.splice(p, 1));
  return ranked;
}
