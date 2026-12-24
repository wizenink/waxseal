// In-page camera. Handing off to the phone's camera app sends the browser to the
// background, and Android may kill the tab to give the camera app its memory: the photos
// already added are lost with it (the draft brings them back, the new one is gone). Here
// the page stays in front the whole time. The stream never leaves the page: there is no
// network to send it to (connect-src 'none'), and it is stopped as soon as the view closes.

import { h, clear } from './dom';
import { icon } from './icons';
import { rankCameras, type CameraInfo } from './lens';

/** Where the guide box was on the photo: centre and width, as fractions of its width and height. */
export interface GuideFrame {
  cx: number;
  cy: number;
  width: number;
}

export type CaptureResult =
  | { kind: 'photo'; file: File; guide: GuideFrame | null }
  | { kind: 'cancel' }
  /** The person asked for the camera app or the gallery instead (a fresh tap, so a file input can open). */
  | { kind: 'native' }
  | { kind: 'gallery' };

const CHOICE_KEY = 'waxseal.camera.v1';
/** How long to wait for the first frame before calling the camera stuck. */
const START_TIMEOUT_MS = 10_000;

let active: (() => void) | null = null;

/** Closes the camera view if open (locking or finishing wipes the session). */
export function closeCamera(): void {
  active?.();
}

export const cameraAvailable = (): boolean => isSecureContext && typeof navigator.mediaDevices?.getUserMedia === 'function';

/** Forgets the camera the person picked (part of erasing everything). */
export function forgetCamera(): void {
  try {
    localStorage.removeItem(CHOICE_KEY);
  } catch {
    /* storage unavailable */
  }
}

function storedChoice(): string | null {
  try {
    return localStorage.getItem(CHOICE_KEY);
  } catch {
    return null;
  }
}

function storeChoice(id: string): void {
  try {
    localStorage.setItem(CHOICE_KEY, id);
  } catch {
    /* storage unavailable */
  }
}

// Not in lib.dom yet: image-capture extensions to track capabilities/constraints.
interface ExtCapabilities extends MediaTrackCapabilities {
  focusMode?: string[];
  torch?: boolean;
}
type ExtConstraintSet = MediaTrackConstraintSet & { focusMode?: string; torch?: boolean };

function describe(err: unknown): string {
  const name = err instanceof DOMException || err instanceof Error ? err.name : '';
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return 'No hay permiso para usar la cámara. Puedes darlo en los ajustes del navegador, o usar la app de cámara.';
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'No hemos encontrado ninguna cámara.';
    case 'NotReadableError':
    case 'AbortError':
      return 'La cámara está ocupada por otra app. Ciérrala y vuelve a intentarlo.';
    case 'TimeoutError':
      return 'La cámara no responde.';
    default:
      return 'No se ha podido abrir la cámara.';
  }
}

function timeout(): DOMException {
  return new DOMException('camera did not start', 'TimeoutError');
}

/** Opens the camera view for one side and resolves when the person is done with it. */
export function capturePhoto(sideLabel: string, fileName: string): Promise<CaptureResult> {
  return new Promise((resolve) => {
    let stream: MediaStream | null = null;
    let cameras: CameraInfo[] = [];
    let currentId = '';
    let torchOn = false;
    let shot: File | null = null;
    let shotGuide: GuideFrame | null = null;
    let shotUrl = '';
    let done = false;
    let generation = 0;

    const video = h('video', { class: 'camera-video', playsinline: true, muted: true, autoplay: true, 'aria-hidden': 'true' });
    video.muted = true;
    const review = h('img', { class: 'camera-review', alt: `Foto del ${sideLabel.toLowerCase()}`, hidden: true });
    const status = h('p', { class: 'camera-status', role: 'status' });
    const view = h('div', { class: 'camera-view' }, video, review);
    const guideBox = h('span', { class: 'camera-frame' });
    const guide = h('div', { class: 'camera-guide', 'aria-hidden': 'true' }, guideBox);
    const head = h('div', { class: 'camera-head' });
    const bar = h('div', { class: 'camera-bar' });
    const dialog = h('dialog', { class: 'camera', 'aria-label': 'Cámara' }, view, guide, head, status, bar);

    function stop(): void {
      generation++;
      stream?.getTracks().forEach((t) => t.stop());
      stream = null;
      video.srcObject = null;
      torchOn = false;
    }

    function finish(result: CaptureResult): void {
      if (done) return;
      done = true;
      active = null;
      stop();
      if (shotUrl) URL.revokeObjectURL(shotUrl);
      document.removeEventListener('visibilitychange', onVisibility);
      if (dialog.open) dialog.close();
      dialog.remove();
      resolve(result);
    }

    const btn = (label: string, cls: string, onclick: () => void) => h('button', { type: 'button', class: cls, onclick }, label);

    const closeBtn = () => h('button', { type: 'button', class: 'camera-icon', 'aria-label': 'Cerrar la cámara', onclick: () => finish({ kind: 'cancel' }) }, icon('x'));
    const nativeLink = () => h('button', { type: 'button', class: 'camera-link', onclick: () => finish({ kind: 'native' }) }, 'Usar la app de cámara');

    function track(): MediaStreamTrack | undefined {
      return stream?.getVideoTracks()[0];
    }

    function renderLive(): void {
      dialog.dataset.state = 'live';
      review.hidden = true;
      guide.hidden = false;
      const t = track();
      const caps = (t?.getCapabilities?.() ?? {}) as ExtCapabilities;
      clear(
        head,
        h('div', { class: 'camera-title' }, h('strong', null, sideLabel), h('span', null, 'Encaja la tarjeta en el recuadro, sin reflejos.')),
        caps.torch
          ? h(
              'button',
              { type: 'button', class: 'camera-icon', 'aria-label': torchOn ? 'Apagar la linterna' : 'Encender la linterna', 'aria-pressed': String(torchOn), onclick: toggleTorch },
              icon('flash'),
            )
          : null,
      );
      clear(
        bar,
        closeBtn(),
        h('button', { type: 'button', class: 'camera-shutter', 'aria-label': 'Capturar', disabled: !video.videoWidth, onclick: () => void capture() }),
        cameras.length > 1
          ? h('button', { type: 'button', class: 'camera-icon', 'aria-label': 'Cambiar de cámara', onclick: () => void switchCamera() }, icon('switchCamera'))
          : h('span', { class: 'camera-spacer' }),
        h('div', { class: 'camera-alt' }, nativeLink()),
      );
      status.textContent = '';
    }

    function renderStarting(): void {
      dialog.dataset.state = 'starting';
      review.hidden = true;
      guide.hidden = true;
      clear(head, h('div', { class: 'camera-title' }, h('strong', null, sideLabel)));
      status.textContent = 'Abriendo la cámara. Si el navegador te pide permiso, acéptalo: la imagen no sale de este dispositivo.';
      clear(bar, closeBtn(), h('span', { class: 'camera-spacer' }), h('span', { class: 'camera-spacer' }), h('div', { class: 'camera-alt' }, nativeLink()));
    }

    function renderError(err: unknown): void {
      dialog.dataset.state = 'error';
      review.hidden = true;
      guide.hidden = true;
      clear(head, h('div', { class: 'camera-title' }, h('strong', null, sideLabel)), closeBtn());
      status.textContent = describe(err);
      clear(
        bar,
        h(
          'div',
          { class: 'camera-choices' },
          btn('Usar la app de cámara', 'btn btn-primary', () => finish({ kind: 'native' })),
          btn('Elegir de la galería', 'btn', () => finish({ kind: 'gallery' })),
          btn('Reintentar', 'btn btn-quiet', () => void start()),
        ),
      );
    }

    function renderReview(): void {
      dialog.dataset.state = 'review';
      review.hidden = false;
      guide.hidden = true;
      clear(head, h('div', { class: 'camera-title' }, h('strong', null, sideLabel), h('span', null, 'Comprueba que se lee bien y no hay reflejos.')));
      status.textContent = '';
      clear(
        bar,
        h(
          'div',
          { class: 'camera-choices camera-choices-row' },
          btn('Repetir', 'btn', retake),
          btn('Usar foto', 'btn btn-primary', () => shot && finish({ kind: 'photo', file: shot, guide: shotGuide })),
        ),
      );
    }

    async function open(deviceId?: string): Promise<MediaStream> {
      const base: MediaTrackConstraints = { width: { ideal: 3840 }, height: { ideal: 2160 } };
      if (deviceId) {
        try {
          return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, deviceId: { exact: deviceId } } });
        } catch (err) {
          // That camera is gone (another phone, a reset): let the browser pick.
          if (!(err instanceof DOMException) || !['NotFoundError', 'OverconstrainedError'].includes(err.name)) throw err;
        }
      }
      return navigator.mediaDevices.getUserMedia({ audio: false, video: { ...base, facingMode: { ideal: 'environment' } } });
    }

    async function listCameras(): Promise<CameraInfo[]> {
      try {
        const all = await navigator.mediaDevices.enumerateDevices();
        return all.filter((d) => d.kind === 'videoinput').map((d) => ({ deviceId: d.deviceId, label: d.label }));
      } catch {
        return [];
      }
    }

    async function attach(s: MediaStream, gen: number): Promise<void> {
      if (gen !== generation || done) {
        s.getTracks().forEach((t) => t.stop());
        return;
      }
      stream = s;
      currentId = track()?.getSettings().deviceId ?? '';
      const caps = (track()?.getCapabilities?.() ?? {}) as ExtCapabilities;
      if (caps.focusMode?.includes('continuous')) {
        await track()
          ?.applyConstraints({ advanced: [{ focusMode: 'continuous' } as ExtConstraintSet] })
          .catch(() => {});
      }
      video.srcObject = s;
      await new Promise<void>((ok, fail) => {
        if (video.videoWidth) return ok();
        const timer = setTimeout(() => fail(timeout()), START_TIMEOUT_MS);
        video.addEventListener(
          'loadedmetadata',
          () => {
            clearTimeout(timer);
            ok();
          },
          { once: true },
        );
      });
      await video.play().catch(() => {});
    }

    async function startOnce(): Promise<void> {
      stop();
      const gen = generation;
      renderStarting();
      try {
        const preferred = storedChoice();
        let s = await open(preferred ?? undefined);
        if (gen !== generation || done) {
          s.getTracks().forEach((t) => t.stop());
          return;
        }
        // Labels are only readable once permission is granted, so rank after opening.
        cameras = rankCameras(await listCameras(), preferred);
        const best = cameras[0]?.deviceId;
        const got = s.getVideoTracks()[0]?.getSettings().deviceId;
        if (best && got && best !== got) {
          s.getTracks().forEach((t) => t.stop());
          s = await open(best);
        }
        await attach(s, gen);
        if (gen === generation && !done) renderLive();
      } catch (err) {
        if (gen !== generation || done) return;
        stop();
        renderError(err);
      }
    }

    const start = startOnce;

    async function switchCamera(): Promise<void> {
      if (cameras.length < 2) return;
      const i = cameras.findIndex((c) => c.deviceId === currentId);
      const next = cameras[(i + 1) % cameras.length]!;
      storeChoice(next.deviceId);
      stop();
      const gen = generation;
      renderStarting();
      try {
        await attach(await open(next.deviceId), gen);
        if (gen === generation && !done) renderLive();
      } catch (err) {
        if (gen !== generation || done) return;
        stop();
        renderError(err);
      }
    }

    async function toggleTorch(): Promise<void> {
      const t = track();
      if (!t) return;
      try {
        await t.applyConstraints({ advanced: [{ torch: !torchOn } as ExtConstraintSet] });
        torchOn = !torchOn;
      } catch {
        /* not supported after all */
      }
      renderLive();
    }

    async function capture(): Promise<void> {
      const w = video.videoWidth;
      const hgt = video.videoHeight;
      if (!w || !hgt || !stream) return;
      // The frame as shown, at the stream's full resolution. The camera app would give a
      // bigger photo, but the engine keeps at most 3200 px of it anyway.
      const framed = guideOnVideo(w, hgt);
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = hgt;
      canvas.getContext('2d')!.drawImage(video, 0, 0, w, hgt);
      const blob = await new Promise<Blob | null>((ok) => canvas.toBlob(ok, 'image/jpeg', 0.92));
      canvas.width = canvas.height = 0;
      if (!blob || done) return;
      shot = new File([blob], fileName, { type: 'image/jpeg' });
      shotGuide = framed;
      if (shotUrl) URL.revokeObjectURL(shotUrl);
      shotUrl = URL.createObjectURL(blob);
      review.src = shotUrl;
      video.pause();
      renderReview();
    }

    /**
     * The guide box in the video's own pixels, as fractions. The video is letterboxed
     * (object-fit: contain), so the box is measured against the picture, not the element.
     */
    function guideOnVideo(w: number, hgt: number): GuideFrame | null {
      const v = video.getBoundingClientRect();
      const g = guideBox.getBoundingClientRect();
      const scale = Math.min(v.width / w, v.height / hgt);
      if (!(scale > 0) || !(g.width > 0)) return null;
      const left = v.left + (v.width - w * scale) / 2;
      const top = v.top + (v.height - hgt * scale) / 2;
      const frame = { cx: (g.left + g.width / 2 - left) / scale / w, cy: (g.top + g.height / 2 - top) / scale / hgt, width: g.width / scale / w };
      return Object.values(frame).every(Number.isFinite) ? frame : null;
    }

    function retake(): void {
      shot = null;
      review.removeAttribute('src');
      if (shotUrl) URL.revokeObjectURL(shotUrl);
      shotUrl = '';
      if (stream && track()?.readyState === 'live') {
        void video.play().catch(() => {});
        renderLive();
      } else void start();
    }

    // Leaving the page releases the camera (and its memory); coming back reopens it.
    function onVisibility(): void {
      if (done) return;
      if (document.visibilityState === 'hidden') {
        stop();
        if (dialog.dataset.state !== 'review' && dialog.dataset.state !== 'error') renderStarting();
      } else if (dialog.dataset.state === 'starting') void start();
    }
    document.addEventListener('visibilitychange', onVisibility);

    // Escape, or the Android back gesture on a modal dialog.
    dialog.addEventListener('cancel', (e) => {
      e.preventDefault();
      finish({ kind: 'cancel' });
    });

    active?.();
    active = () => finish({ kind: 'cancel' });
    document.body.append(dialog);
    dialog.showModal();
    void start();
  });
}
