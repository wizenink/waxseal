// The registro decision before "Crear copia". A copy made without the registro can't be
// added to it later, so a locked registro must be hard to miss, and an unrecorded copy
// must say so.

import { expect, test } from '@playwright/test';
import { errorToasts, lockedRegistro, openApp, PASS, recordedNames, sampleToCopyStep, unlockInDialog } from './helpers';

const ready = (page: import('@playwright/test').Page) => expect(page.getByRole('heading', { name: 'Tu copia está lista' })).toBeVisible({ timeout: 60_000 });

test('locked registro: "Desbloquear y crear" unlocks, creates and records the copy', async ({ page }) => {
  test.slow();
  await lockedRegistro(page);
  // Said on step 1 already, before any work.
  await expect(page.locator('.note-record[data-registro=locked]')).toContainText('Tu registro está bloqueado');
  await sampleToCopyStep(page, 'Banco Uno');

  const note = page.locator('.note-record[data-registro=locked]');
  await expect(note).toContainText('no quedará anotada');
  await expect(page.getByRole('button', { name: 'Crear copia', exact: true })).toHaveCount(0);
  await page.getByRole('button', { name: 'Desbloquear y crear' }).click();
  await unlockInDialog(page);

  await ready(page);
  await expect(page.locator('[data-logged=yes]')).toContainText('Anotada en el registro');
  expect(await recordedNames(page)).toContain('Banco Uno');
  expect(await errorToasts(page)).toEqual([]);
});

test('locked registro: "Crear sin anotar" is a deliberate choice, and the result says so', async ({ page }) => {
  test.slow();
  await lockedRegistro(page);
  await sampleToCopyStep(page, 'Gestoría Tres');
  await page.getByRole('button', { name: 'Crear sin anotar' }).click();

  await ready(page);
  await expect(page.locator('[data-logged=no]')).toContainText('No anotada en el registro');
  await page.locator('.pill').click();
  await unlockInDialog(page);
  expect(await recordedNames(page)).not.toContain('Gestoría Tres');
});

test('locked registro: closing the unlock dialog creates nothing', async ({ page }) => {
  test.slow();
  await lockedRegistro(page);
  await sampleToCopyStep(page, 'Banco Uno');
  await page.getByRole('button', { name: 'Desbloquear y crear' }).click();
  await expect(page.locator('dialog.sheet')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.sheet')).not.toBeVisible();
  await expect(page.getByRole('heading', { name: 'Crear la copia' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Tu copia está lista' })).toHaveCount(0);
});

test('locked registro: unlocking from the step 1 banner', async ({ page }) => {
  test.slow();
  await lockedRegistro(page);
  const banner = page.locator('.note-record[data-registro=locked]');
  await banner.getByRole('button', { name: 'Desbloquear' }).click();
  await unlockInDialog(page);
  await expect(banner).toHaveCount(0);
  await expect(page.locator('.pill')).toContainText('Registro activo');
});

test('no registro: a visible note, and the copy is still one tap away', async ({ page }) => {
  await openApp(page);
  await expect(page.locator('.note-record')).toHaveCount(0); // nothing on step 1
  await sampleToCopyStep(page, 'Banco Uno');
  await expect(page.locator('.note-record[data-registro=off]')).toContainText('no se podrá rastrear');
  await page.getByRole('button', { name: 'Crear copia', exact: true }).click();
  await ready(page);
  await expect(page.locator('[data-logged=no]')).toContainText('No anotada en el registro');
  expect(await errorToasts(page)).toEqual([]);
});

test('no registro: activating it from the copy step records the next copy', async ({ page }) => {
  test.slow();
  await openApp(page);
  await sampleToCopyStep(page, 'Banco Uno');
  await page.locator('.note-record').getByRole('button', { name: 'Activar el registro' }).click();
  const dialog = page.locator('dialog.sheet');
  for (const input of await dialog.locator('input[type=password]').all()) await input.fill(PASS);
  await dialog.getByRole('button', { name: 'Activar el registro' }).click();
  await expect(dialog).not.toBeVisible({ timeout: 30_000 });

  await expect(page.getByRole('switch', { name: /Guardar en el registro/ })).toBeChecked();
  await page.getByRole('button', { name: 'Crear copia', exact: true }).click();
  await ready(page);
  await expect(page.locator('[data-logged=yes]')).toBeVisible();
  expect(await recordedNames(page)).toContain('Banco Uno');
});
