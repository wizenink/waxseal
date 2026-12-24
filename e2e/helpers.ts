// Shared helpers for the browser tests. See playwright.config.ts.

import { expect, type Page } from '@playwright/test';

/** What the test build exposes on `window.__waxseal` (web/src/main.ts). */
interface Hook {
  engine: {
    call(method: string, params?: unknown): Promise<unknown>;
    restarts: number;
    release(): boolean;
  };
  state: { sides: Record<string, { width: number; height: number; quarter: number; key: string; frame: { cx: number; cy: number; width: number; angle: number }; boxes: { kind: string; on: boolean }[] } | undefined>; step: number; entity: string; side: string; session: number };
}
declare global {
  interface Window {
    __waxseal: Hook;
    __toasts: { kind: string; text: string }[];
  }
}

export interface EngineStats {
  wasmBytes: number;
  sources: [number, number][];
}

export const MIB = 1 << 20;

/** Records every toast shown in `window.__toasts`, across reloads. */
export async function recordToasts(page: Page): Promise<void> {
  await page.addInitScript(() => {
    window.__toasts = [];
    new MutationObserver((records) => {
      for (const r of records)
        for (const n of r.addedNodes)
          if (n instanceof HTMLElement && n.classList.contains('toast')) {
            window.__toasts.push({ kind: n.classList.contains('toast-error') ? 'error' : 'info', text: n.textContent ?? '' });
          }
    }).observe(document, { subtree: true, childList: true });
  });
}

/** Opens the app with the intro already seen, recording toasts. */
export async function openApp(page: Page, path = '/'): Promise<void> {
  await recordToasts(page);
  await page.addInitScript(() => localStorage.setItem('waxseal.intro.v1', '1'));
  await page.goto(path);
  await page.waitForFunction(() => !!window.__waxseal);
}

export const toasts = (page: Page) => page.evaluate(() => window.__toasts);
export const errorToasts = async (page: Page) => (await toasts(page)).filter((t) => t.kind === 'error').map((t) => t.text);
export const stats = (page: Page) => page.evaluate(() => window.__waxseal.engine.call('stats') as Promise<EngineStats>);
export const loadedSides = (page: Page) => page.evaluate(() => Object.keys(window.__waxseal.state.sides).filter((k) => window.__waxseal.state.sides[k]).sort());

/** Makes the next `times` engine calls of `method` fail with `message` (test builds only). */
export async function injectFailure(page: Page, method: string, message: string, times = 1): Promise<void> {
  await page.evaluate((p) => window.__waxseal.engine.call('__fail', p), { method, message, times });
}

const photoCache = new Map<string, Buffer>();

/**
 * A camera-like photo: a card-coloured rectangle with "text", a "portrait" and texture,
 * on a dark table, encoded as JPEG in the browser. `seed` changes the content.
 */
export async function photo(page: Page, width: number, height: number, seed = 1): Promise<Buffer> {
  const key = `${width}x${height}:${seed}`;
  const cached = photoCache.get(key);
  if (cached) return cached;
  const b64 = await page.evaluate(
    async ([w, h, seed]) => {
      let s = seed * 2654435761;
      const rnd = () => ((s = (s * 1103515245 + 12345) >>> 0) / 2 ** 32);
      const c = new OffscreenCanvas(w, h);
      const g = c.getContext('2d')!;
      g.fillStyle = '#2b2f36';
      g.fillRect(0, 0, w, h);
      const cw = w * 0.7;
      const ch = cw / 1.586;
      const x0 = (w - cw) / 2;
      const y0 = (h - ch) / 2;
      g.fillStyle = `hsl(${180 + seed * 20} 25% 82%)`;
      g.fillRect(x0, y0, cw, ch);
      g.fillStyle = '#7a6a5a';
      g.fillRect(x0 + cw * 0.05, y0 + ch * 0.2, cw * 0.28, ch * 0.6);
      g.fillStyle = '#223';
      for (let i = 0; i < 9; i++) g.fillRect(x0 + cw * 0.4, y0 + ch * (0.18 + i * 0.08), cw * (0.2 + rnd() * 0.35), ch * 0.03);
      for (let i = 0; i < 3000; i++) {
        g.fillStyle = `rgba(${(rnd() * 255) | 0},${(rnd() * 255) | 0},${(rnd() * 255) | 0},0.08)`;
        g.fillRect(rnd() * w, rnd() * h, 4 + rnd() * w * 0.02, 4 + rnd() * h * 0.02);
      }
      const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.9 });
      const u = new Uint8Array(await blob.arrayBuffer());
      let bin = '';
      for (let i = 0; i < u.length; i += 0x8000) bin += String.fromCharCode(...u.subarray(i, i + 0x8000));
      return btoa(bin);
    },
    [width, height, seed] as const,
  );
  const buf = Buffer.from(b64, 'base64');
  photoCache.set(key, buf);
  return buf;
}

/** True on the touch project, where "Hacer foto" opens the in-page camera. */
export const isPhone = (page: Page) => page.evaluate(() => matchMedia('(pointer: coarse)').matches);

/**
 * Adds a photo for one side from a file: select the side's tab, press "Elegir imagen",
 * answer the picker. `capture` presses "Hacer foto" and then "Usar la app de cámara"
 * in the camera view instead, as when handing off to the phone's camera app.
 */
export async function addPhoto(
  page: Page,
  side: 'Anverso' | 'Reverso',
  file: Buffer,
  opts: { onPickerOpen?: () => Promise<void>; cameraApp?: boolean } = {},
): Promise<void> {
  await page.getByRole('tab', { name: new RegExp(side) }).click();
  let open: () => Promise<unknown>;
  if (opts.cameraApp) {
    await page.getByRole('button', { name: 'Hacer foto', exact: true }).click();
    open = () => camera(page).getByRole('button', { name: 'Usar la app de cámara' }).first().click();
  } else open = () => page.getByRole('button', { name: 'Elegir imagen', exact: true }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), open()]);
  await opts.onPickerOpen?.();
  await chooser.setFiles({ name: `${side.toLowerCase()}.jpg`, mimeType: 'image/jpeg', buffer: file });
  await expect(page.getByRole('tab', { name: new RegExp(side) }).locator('canvas.side-thumb')).toBeVisible();
  await expect(page.locator('.stage')).not.toHaveAttribute('data-busy', '');
}

/** The in-page camera view (web/src/ui/camera.ts). */
export const camera = (page: Page) => page.getByRole('dialog', { name: 'Cámara' });
export const cameraState = (page: Page) => camera(page).getAttribute('data-state');

/** Opens the camera view for one side and waits for the live picture. */
export async function openCamera(page: Page, side: 'Anverso' | 'Reverso'): Promise<void> {
  await page.getByRole('tab', { name: new RegExp(side) }).click();
  await page.getByRole('button', { name: 'Hacer foto', exact: true }).click();
  await expect(camera(page)).toHaveAttribute('data-state', 'live');
  await expect(camera(page).getByRole('button', { name: 'Capturar' })).toBeEnabled();
}

/** Takes a photo of one side with the in-page camera and keeps it. */
export async function takePhoto(page: Page, side: 'Anverso' | 'Reverso', opts: { whileLive?: () => Promise<void> } = {}): Promise<void> {
  await openCamera(page, side);
  await opts.whileLive?.();
  await camera(page).getByRole('button', { name: 'Capturar' }).click();
  await expect(camera(page)).toHaveAttribute('data-state', 'review');
  await camera(page).getByRole('button', { name: 'Usar foto' }).click();
  await expect(camera(page)).toHaveCount(0);
  await expect(page.getByRole('tab', { name: new RegExp(side) }).locator('canvas.side-thumb')).toBeVisible();
  await expect(page.locator('.stage')).not.toHaveAttribute('data-busy', '');
}

/** Keeps every camera stream the page opens in `window.__streams`, to check they are stopped. */
export async function recordStreams(page: Page): Promise<void> {
  await page.addInitScript(() => {
    const w = window as unknown as { __streams: MediaStream[] };
    w.__streams = [];
    const md = navigator.mediaDevices;
    if (!md?.getUserMedia) return;
    const original = md.getUserMedia.bind(md);
    md.getUserMedia = async (c) => {
      const s = await original(c);
      w.__streams.push(s);
      return s;
    };
  });
}

/** Camera tracks still running. */
export const liveTracks = (page: Page) =>
  page.evaluate(() =>
    (window as unknown as { __streams: MediaStream[] }).__streams.flatMap((s) => s.getTracks()).filter((t) => t.readyState === 'live').length,
  );

/** Waits until the debounced draft save has written (storage/draft.ts). */
export async function draftSaved(page: Page): Promise<void> {
  await page.waitForTimeout(600);
  await expect.poll(() => draftCount(page)).toBeGreaterThan(0);
}

/** Draft records in IndexedDB, for any tab. */
export function draftCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const r = indexedDB.open('waxseal-draft', 1);
        r.onupgradeneeded = () => r.result.createObjectStore('drafts', { keyPath: 'id' });
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const q = db.transaction('drafts').objectStore('drafts').count();
          q.onsuccess = () => {
            db.close();
            resolve(q.result);
          };
          q.onerror = () => reject(q.error);
        };
      }),
  );
}

/** Rewrites `savedAt` of every draft, to simulate time passing. */
export function ageDrafts(page: Page, ms: number): Promise<void> {
  return page.evaluate(
    (ms) =>
      new Promise<void>((resolve, reject) => {
        const r = indexedDB.open('waxseal-draft', 1);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result;
          const t = db.transaction('drafts', 'readwrite');
          const store = t.objectStore('drafts');
          const all = store.getAll();
          all.onsuccess = () => {
            for (const rec of all.result as { savedAt: number }[]) store.put({ ...rec, savedAt: rec.savedAt - ms });
          };
          t.oncomplete = () => {
            db.close();
            resolve();
          };
          t.onerror = () => reject(t.error);
        };
      }),
    ms,
  );
}

/** Goes from step 1 to the "Crear la copia" step for `entity`. */
export async function toCopyStep(page: Page, entity: string): Promise<void> {
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.locator('input[data-entity]').fill(entity);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('heading', { name: 'Crear la copia' })).toBeVisible();
}

/** Presses "Crear copia" and returns the downloaded files. */
export async function createCopy(page: Page): Promise<{ name: string; bytes: Buffer }[]> {
  const files: { name: string; bytes: Buffer }[] = [];
  const onDownload = async (d: import('@playwright/test').Download) => {
    const path = await d.path();
    files.push({ name: d.suggestedFilename(), bytes: await (await import('node:fs/promises')).readFile(path) });
  };
  page.on('download', onDownload);
  await page.getByRole('button', { name: 'Crear copia' }).click();
  await expect(page.getByRole('heading', { name: 'Tu copia está lista' })).toBeVisible({ timeout: 60_000 });
  // Phones show Download/Share instead of downloading straight away.
  if (await isPhone(page)) await page.getByRole('button', { name: /^Descargar (PDF|imagen|imágenes)$/ }).click();
  await expect.poll(() => files.length, { timeout: 15_000 }).toBeGreaterThan(0);
  page.off('download', onDownload);
  return files;
}

export const PASS = 'caballo correcto grapa batería';

/**
 * Turns the registro on from the intro, then reloads: a new page load starts with the
 * registro locked, as when someone comes back to the app.
 */
export async function lockedRegistro(page: Page): Promise<void> {
  await enableRegistro(page);
  await page.reload();
  await page.waitForFunction(() => !!window.__waxseal);
  await expect(page.locator('.pill')).toContainText('Registro bloqueado');
}

/** Loads the sample card and goes to the "Crear la copia" step for `entity`. */
export async function sampleToCopyStep(page: Page, entity: string): Promise<void> {
  await page.getByRole('button', { name: 'Probar con un DNI de ejemplo' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  await toCopyStep(page, entity);
}

/** Answers the open registro dialog with the passphrase. */
export async function unlockInDialog(page: Page): Promise<void> {
  const dialog = page.locator('dialog.sheet');
  await dialog.locator('input[type=password]').fill(PASS);
  await dialog.getByRole('button', { name: 'Desbloquear', exact: true }).click();
  await expect(dialog).not.toBeVisible({ timeout: 30_000 });
}

/** Names in the Registro view (opened without a reload, which would lock it). */
export async function recordedNames(page: Page): Promise<string> {
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Registro' }).click();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await page.waitForTimeout(300);
  return (await page.getByRole('main').innerText()) ?? '';
}

/** Turns the registro on from the intro; it stays unlocked. */
export async function enableRegistro(page: Page, passphrase = PASS): Promise<void> {
  await recordToasts(page);
  await page.goto('/');
  await page.waitForFunction(() => !!window.__waxseal);
  await page.getByRole('button', { name: 'Siguiente' }).click();
  await page.getByRole('button', { name: 'Siguiente' }).click();
  for (const input of await page.locator('.intro input[type=password]').all()) await input.fill(passphrase);
  await page.getByRole('button', { name: 'Activar el registro y empezar' }).click();
  await expect(page.locator('.pill')).toContainText('Registro activo', { timeout: 30_000 });
}

/** Opens the Registro view without a reload (which would lock it). */
export async function openRegistro(page: Page): Promise<void> {
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Registro' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Registro' })).toBeVisible();
}

/** Makes one recorded copy of the sample card for `entity`, from wherever the app is. */
export async function recordedCopy(page: Page, entity: string): Promise<Buffer> {
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Nueva copia' }).click();
  const another = page.getByRole('button', { name: 'Otra copia para otra persona' });
  const sample = page.getByRole('button', { name: 'Probar con un DNI de ejemplo' });
  await expect(another.or(sample)).toBeVisible();
  if (await another.isVisible()) {
    await page.getByRole('button', { name: 'Otra copia para otra persona' }).click();
  } else {
    await sample.click();
    await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
    await page.getByRole('button', { name: 'Continuar' }).click();
  }
  await page.locator('input[data-entity]').fill(entity);
  await page.getByRole('button', { name: 'Continuar' }).click();
  return (await createCopy(page))[0]!.bytes;
}

/** Presses "Descargar copia de seguridad" in the Registro view and returns the file. */
export async function downloadBackup(page: Page): Promise<{ name: string; bytes: Buffer }> {
  await openRegistro(page);
  const [d] = await Promise.all([page.waitForEvent('download'), page.locator('.backup').getByRole('button', { name: 'Descargar copia de seguridad' }).click()]);
  const bytes = await (await import('node:fs/promises')).readFile(await d.path());
  return { name: d.suggestedFilename(), bytes };
}

/** Starts a restore with `trigger` (a button that opens the file picker) and gives it `file`. */
export async function chooseBackup(page: Page, trigger: import('@playwright/test').Locator, file: Buffer): Promise<void> {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), trigger.click()]);
  await chooser.setFiles({ name: 'waxseal-registro.json', mimeType: 'application/json', buffer: file });
}

/** Types the passphrase into the open restore dialog and confirms. */
export async function confirmRestore(page: Page, passphrase = PASS): Promise<void> {
  const dialog = page.locator('dialog.sheet');
  await dialog.locator('input[type=password]').fill(passphrase);
  await dialog.getByRole('button', { name: /restaurar$/i }).click();
}
