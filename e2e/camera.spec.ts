// "Hacer foto" on a phone: the camera runs inside the page, so the browser is never sent
// to the background (where Android may kill it, losing the front while the back is being
// taken). Chromium's fake camera stands in for a phone with three rear cameras.

import { expect, test, type Page } from '@playwright/test';
import {
  camera,
  createCopy,
  draftCount,
  errorToasts,
  liveTracks,
  loadedSides,
  openApp,
  openCamera,
  photo,
  recordStreams,
  stats,
  takePhoto,
  toasts,
  toCopyStep,
} from './helpers';

test.skip(({ isMobile }) => !isMobile, 'The camera button is shown on touch screens only');

/** Device id of the camera stream opened last. */
const currentCamera = (page: Page) =>
  page.evaluate(() => {
    const streams = (window as unknown as { __streams: MediaStream[] }).__streams;
    return streams.at(-1)?.getVideoTracks()[0]?.getSettings().deviceId ?? '';
  });

/** Makes the page look hidden (another app in front) or visible again. */
const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('both sides from the in-page camera: the front is kept and the page never leaves', async ({ page }) => {
  await recordStreams(page);
  await openApp(page);
  let pickers = 0;
  page.on('filechooser', () => pickers++);

  await takePhoto(page, 'Anverso');
  expect(await loadedSides(page)).toEqual(['front']);

  await takePhoto(page, 'Reverso', {
    whileLive: async () => {
      // While the back is being taken: the front is saved, the engine holds nothing, and
      // this page is still the one in front.
      expect(await draftCount(page)).toBe(1);
      expect((await stats(page)).sources).toEqual([]);
      expect(await page.evaluate(() => document.visibilityState)).toBe('visible');
      expect(await liveTracks(page)).toBe(1);
    },
  });
  expect(await loadedSides(page)).toEqual(['back', 'front']);
  expect(pickers).toBe(0);
  expect(await liveTracks(page)).toBe(0);

  // The photo is the camera frame at the stream's resolution, not a thumbnail.
  const size = await page.evaluate(() => window.__waxseal.state.sides.front!);
  expect(Math.max(size.width, size.height)).toBeGreaterThanOrEqual(1280);

  // And the copy carries both sides.
  await toCopyStep(page, 'Banco Uno');
  const [pdf] = await createCopy(page);
  expect(pdf!.bytes.toString('latin1').match(/\/Subtype\s*\/Image/g)).toHaveLength(2);
  expect(await errorToasts(page)).toEqual([]);
});

test('retake, close and Escape', async ({ page }) => {
  await recordStreams(page);
  await openApp(page);

  await openCamera(page, 'Anverso');
  await camera(page).getByRole('button', { name: 'Capturar' }).click();
  await expect(camera(page)).toHaveAttribute('data-state', 'review');
  await expect(camera(page).getByRole('img')).toBeVisible();
  await camera(page).getByRole('button', { name: 'Repetir' }).click();
  await expect(camera(page)).toHaveAttribute('data-state', 'live');
  await camera(page).getByRole('button', { name: 'Capturar' }).click();
  await camera(page).getByRole('button', { name: 'Usar foto' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['front']);

  await openCamera(page, 'Reverso');
  await camera(page).getByRole('button', { name: 'Cerrar la cámara' }).click();
  await expect(camera(page)).toHaveCount(0);
  expect(await liveTracks(page)).toBe(0);

  await openCamera(page, 'Reverso');
  await page.keyboard.press('Escape');
  await expect(camera(page)).toHaveCount(0);
  expect(await liveTracks(page)).toBe(0);

  expect(await loadedSides(page)).toEqual(['front']);
  expect(await toasts(page)).toEqual([]);
});

test('no permission: the camera app and the gallery are offered', async ({ page }) => {
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  });
  await openApp(page);

  await page.getByRole('button', { name: 'Hacer foto', exact: true }).click();
  await expect(camera(page)).toHaveAttribute('data-state', 'error');
  await expect(camera(page).getByRole('status')).toHaveText(/No hay permiso para usar la cámara/);
  const [app] = await Promise.all([page.waitForEvent('filechooser'), camera(page).getByRole('button', { name: 'Usar la app de cámara' }).click()]);
  expect(await app.element().getAttribute('capture')).toBe('environment');
  await app.setFiles({ name: 'anverso.jpg', mimeType: 'image/jpeg', buffer: await photo(page, 3000, 2000, 1) });
  await expect.poll(() => loadedSides(page)).toEqual(['front']);

  await page.getByRole('tab', { name: /Reverso/ }).click();
  await page.getByRole('button', { name: 'Hacer foto', exact: true }).click();
  const [gallery] = await Promise.all([page.waitForEvent('filechooser'), camera(page).getByRole('button', { name: 'Elegir de la galería' }).click()]);
  expect(await gallery.element().getAttribute('capture')).toBeNull();
  await gallery.setFiles({ name: 'reverso.jpg', mimeType: 'image/jpeg', buffer: await photo(page, 3000, 2000, 2) });
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  expect(await errorToasts(page)).toEqual([]);
});

test('without a camera API, "Hacer foto" opens the camera app', async ({ page }) => {
  await page.addInitScript(() => Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined }));
  await openApp(page);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Hacer foto', exact: true }).click()]);
  expect(await chooser.element().getAttribute('capture')).toBe('environment');
  await expect(camera(page)).toHaveCount(0);
});

test('the camera picked with "Cambiar de cámara" is used next time', async ({ page }) => {
  await recordStreams(page);
  await openApp(page);

  await openCamera(page, 'Anverso');
  const first = await currentCamera(page);
  await camera(page).getByRole('button', { name: 'Cambiar de cámara' }).click();
  await expect(camera(page)).toHaveAttribute('data-state', 'live');
  const second = await currentCamera(page);
  expect(second).not.toBe(first);
  expect(await liveTracks(page)).toBe(1);
  await camera(page).getByRole('button', { name: 'Cerrar la cámara' }).click();

  await openCamera(page, 'Anverso');
  expect(await currentCamera(page)).toBe(second);
  expect(await liveTracks(page)).toBe(1);
});

test('leaving the page stops the camera, coming back reopens it', async ({ page }) => {
  await recordStreams(page);
  await openApp(page);
  await openCamera(page, 'Anverso');

  await setVisibility(page, 'hidden');
  await expect.poll(() => liveTracks(page)).toBe(0);
  await setVisibility(page, 'visible');
  await expect(camera(page)).toHaveAttribute('data-state', 'live');
  expect(await liveTracks(page)).toBe(1);

  await camera(page).getByRole('button', { name: 'Capturar' }).click();
  await camera(page).getByRole('button', { name: 'Usar foto' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['front']);
  expect(await liveTracks(page)).toBe(0);
  expect(await errorToasts(page)).toEqual([]);
});

test('the site allows its own camera and nothing else', async ({ request }) => {
  for (const path of ['/', '/index.html']) {
    const headers = (await request.get(path)).headers();
    expect(headers['permissions-policy']).toContain('camera=(self)');
    expect(headers['permissions-policy']).toContain('microphone=()');
    expect(headers['permissions-policy']).toContain('geolocation=()');
    expect(headers['content-security-policy']).toContain("connect-src 'none'");
  }
});
