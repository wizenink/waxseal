// The browser may reload the tab at any time (Android kills background tabs to free
// memory for the camera app). Photos already added must come back, and only to this tab.

import { expect, test } from '@playwright/test';
import { addPhoto, ageDrafts, createCopy, draftCount, draftSaved, errorToasts, isPhone, loadedSides, openApp, openCamera, photo, toasts, toCopyStep } from './helpers';

test('the tab is reloaded while the camera is open: the front comes back', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 4000, 3000, 1));
  await page.getByRole('button', { name: 'Girar a la derecha' }).click();

  // Open the camera (phone) or the picker (desktop) for the back right away, within the
  // save debounce: opening it must save the latest framing. Then the tab is killed.
  if (await isPhone(page)) await openCamera(page, 'Reverso');
  else {
    await page.getByRole('tab', { name: /Reverso/ }).click();
    await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Elegir imagen', exact: true }).click()]);
  }
  await expect.poll(() => draftCount(page)).toBe(1);
  await page.reload();
  await page.waitForFunction(() => !!window.__waxseal);

  await expect.poll(() => loadedSides(page)).toEqual(['front']);
  expect(await page.evaluate(() => window.__waxseal.state.sides.front?.quarter)).toBe(1);
  expect((await toasts(page)).map((t) => t.text)).toContain('Hemos recuperado las fotos que habías añadido.');

  // And the flow continues: add the back now.
  await addPhoto(page, 'Reverso', await photo(page, 4000, 3000, 2));
  expect(await loadedSides(page)).toEqual(['back', 'front']);
  expect(await errorToasts(page)).toEqual([]);
});

test('step, recipient and settings come back too', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await addPhoto(page, 'Reverso', await photo(page, 3000, 2000, 2));
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.locator('input[data-entity]').fill('Gestoría Tres');
  await page.getByRole('switch', { name: /Blanco y negro/ }).uncheck();
  await draftSaved(page);
  await page.waitForTimeout(500);

  await page.reload();
  await expect(page.getByRole('heading', { name: '¿Para quién es esta copia?' })).toBeVisible();
  await expect(page.locator('input[data-entity]')).toHaveValue('Gestoría Tres');
  await expect(page.getByRole('switch', { name: /Blanco y negro/ })).not.toBeChecked();
  expect(await loadedSides(page)).toEqual(['back', 'front']);
});

test('another tab does not get this tab\'s photos', async ({ page, context }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await draftSaved(page);

  const other = await context.newPage();
  await openApp(other);
  await other.waitForTimeout(800);
  expect(await loadedSides(other)).toEqual([]);
  // The first tab's draft is untouched.
  expect(await draftCount(other)).toBe(1);
});

test('finishing deletes the draft', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await toCopyStep(page, 'Banco Uno');
  await createCopy(page);
  await draftSaved(page);
  await page.getByRole('button', { name: 'Terminar y borrar' }).click();
  await expect.poll(() => draftCount(page)).toBe(0);
  await page.reload();
  await page.waitForTimeout(800);
  expect(await loadedSides(page)).toEqual([]);
});

test('a draft older than 30 minutes is deleted, not restored', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 3000, 2000, 1));
  await draftSaved(page);
  await page.evaluate(() => window.__waxseal.engine.release());
  await ageDrafts(page, 31 * 60_000);
  // Stop the page from saving a fresh draft on the way out.
  await page.evaluate(() => {
    const s = window.__waxseal.state.sides;
    delete s.front;
  });
  await page.reload();
  await page.waitForTimeout(800);
  expect(await loadedSides(page)).toEqual([]);
  await expect.poll(() => draftCount(page)).toBe(0);
});
