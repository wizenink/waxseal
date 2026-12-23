// Memory: big camera photos must fit a phone, and running out of memory must recover.

import { expect, test } from '@playwright/test';
import { addPhoto, createCopy, errorToasts, injectFailure, MIB, openApp, photo, stats, toCopyStep } from './helpers';

const SOURCE_MAX_SIDE = 3200;
const OOM = 'Out of memory at ImageData creation';

test('two 48 MP photos stay within the memory budget through previews and exports', async ({ page }) => {
  test.slow();
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 8000, 6000, 1));
  await addPhoto(page, 'Reverso', await photo(page, 8000, 6000, 2));

  await page.getByRole('button', { name: 'Continuar' }).click();
  const entity = page.locator('input[data-entity]');
  await entity.pressSequentially('Inmobiliaria del Puerto, alquiler', { delay: 15 });
  for (const side of ['Reverso', 'Anverso', 'Reverso', 'Anverso']) {
    await page.getByRole('tab', { name: new RegExp(side) }).click();
    await page.waitForTimeout(250);
  }
  await page.getByRole('button', { name: 'Continuar' }).click();
  for (let i = 0; i < 2; i++) {
    await createCopy(page);
    await page.getByRole('button', { name: 'Otra copia para otra persona' }).click();
    await entity.fill(`Agencia ${i}`);
    await page.getByRole('button', { name: 'Continuar' }).click();
  }

  const s = await stats(page);
  expect(s.sources.length).toBeLessThanOrEqual(2);
  for (const [w, h] of s.sources) expect(Math.max(w, h)).toBeLessThanOrEqual(SOURCE_MAX_SIDE);
  // RGBA + two f32 planes at 2000 × 1261, rounded up by heap growth. Was 61 MiB.
  expect(s.wasmBytes).toBeLessThanOrEqual(48 * MIB);
  expect(await errorToasts(page)).toEqual([]);
});

test('a memory error in the preview restarts the engine and the preview still appears', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await injectFailure(page, 'preview', OOM);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect.poll(() => page.evaluate(() => !!(window.__waxseal.state.sides.front as { preview?: unknown }).preview)).toBe(true);
  expect(await page.evaluate(() => window.__waxseal.engine.restarts)).toBe(1);
  expect(await errorToasts(page)).toEqual([]);
});

test('a memory error while opening a photo is retried', async ({ page }) => {
  await openApp(page);
  // Inject once the picker is open: opening it drops the worker, and the fault with it.
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1), {
    onPickerOpen: () => injectFailure(page, 'load', 'RangeError: Array buffer allocation failed'),
  });
  expect(await page.evaluate(() => window.__waxseal.engine.restarts)).toBe(1);
  expect(await errorToasts(page)).toEqual([]);
});

test('a memory error during export is retried on a fresh engine', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await addPhoto(page, 'Reverso', await photo(page, 3000, 2000, 2));
  await toCopyStep(page, 'Banco Uno');
  await injectFailure(page, 'process', 'RuntimeError: unreachable');
  const files = await createCopy(page);
  expect(files).toHaveLength(1);
  expect(await page.evaluate(() => window.__waxseal.engine.restarts)).toBe(1);
  expect(await errorToasts(page)).toEqual([]);
});

test('if memory stays short, the user is told why, and the next try works', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await toCopyStep(page, 'Banco Uno');
  // Fail twice, so the automatic retry fails too.
  await page.evaluate((msg) => {
    const e = window.__waxseal.engine as unknown as { send: (...a: unknown[]) => Promise<unknown> };
    const send = e.send.bind(e);
    let left = 2;
    e.send = (method, ...rest) => (method === 'process' && left-- > 0 ? Promise.reject(new Error(msg)) : send(method, ...rest));
  }, OOM);
  await page.getByRole('button', { name: 'Crear copia' }).click();
  await expect.poll(() => errorToasts(page)).toEqual([
    'No se ha podido crear la copia: el dispositivo se ha quedado sin memoria. Cierra otras apps o pestañas y vuelve a intentarlo',
  ]);
  const files = await createCopy(page);
  expect(files).toHaveLength(1);
});

test('the engine survives being dropped mid-session', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await toCopyStep(page, 'Banco Uno');
  // release() only acts when idle; the step's preview may still be rendering.
  await expect
    .poll(() =>
      page.evaluate(async () => {
        window.__waxseal.engine.release();
        return ((await window.__waxseal.engine.call('stats')) as { sources: unknown[] }).sources.length;
      }),
    )
    .toBe(0);
  expect(await createCopy(page)).toHaveLength(1);
});
