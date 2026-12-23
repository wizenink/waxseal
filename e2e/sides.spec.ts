// Both sides of the card: adding, switching and replacing one never loses the other.
// Regression: on a phone, the front disappeared after taking the photo of the back.

import { expect, test } from '@playwright/test';
import { addPhoto, createCopy, errorToasts, loadedSides, openApp, photo, stats, toCopyStep } from './helpers';

test('adding the back keeps the front, and the copy has both', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 4000, 3000, 1));
  await addPhoto(page, 'Reverso', await photo(page, 4000, 3000, 2));

  expect(await loadedSides(page)).toEqual(['back', 'front']);
  await expect(page.getByRole('tab', { name: /Anverso/ }).locator('canvas.side-thumb')).toBeVisible();

  await toCopyStep(page, 'Inmobiliaria Sol');
  await expect(page.locator('.summary')).toContainText('Anverso y Reverso');
  const [pdf] = await createCopy(page);
  expect(pdf!.name).toMatch(/^DNI_Inmobiliaria-Sol_.*\.pdf$/);
  expect(pdf!.bytes.toString('latin1').match(/\/Subtype\s*\/Image/g)).toHaveLength(2);
  expect(await errorToasts(page)).toEqual([]);
});

test('the engine holds no photos while the camera or picker is open', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 4000, 3000, 1));
  let during: [number, number][] | null = null;
  await addPhoto(page, 'Reverso', await photo(page, 4000, 3000, 2), {
    onPickerOpen: async () => {
      during = (await stats(page)).sources;
    },
  });
  // The worker was dropped before the picker opened, so nothing decoded was left in it.
  expect(during).toEqual([]);
  expect(await loadedSides(page)).toEqual(['back', 'front']);

  // Both sides still render: the front is decoded again on demand.
  await page.getByRole('button', { name: 'Continuar' }).click();
  for (const side of ['Anverso', 'Reverso', 'Anverso']) {
    await page.getByRole('tab', { name: new RegExp(side) }).click();
    await expect.poll(() => page.evaluate(() => !!(window.__waxseal.state.sides[window.__waxseal.state.side] as { preview?: unknown }).preview)).toBe(true);
  }
  expect(await errorToasts(page)).toEqual([]);
});

test('replacing the front keeps the back', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await addPhoto(page, 'Reverso', await photo(page, 3000, 2000, 2));
  await page.getByRole('tab', { name: /Anverso/ }).click();
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Cambiar foto' }).click()]);
  await chooser.setFiles({ name: 'otra.jpg', mimeType: 'image/jpeg', buffer: await photo(page, 2400, 3200, 3) });
  await expect.poll(() => page.evaluate(() => window.__waxseal.state.sides.front?.height)).toBe(3200);
  expect(await loadedSides(page)).toEqual(['back', 'front']);
  expect(await errorToasts(page)).toEqual([]);
});

test('the sample card loads both sides', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Probar con un DNI de ejemplo' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  await expect(page.getByRole('tab', { name: /Anverso/ })).toHaveAttribute('aria-selected', 'true');
});
