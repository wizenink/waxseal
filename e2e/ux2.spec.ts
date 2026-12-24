// Second round of friction fixes: Rastrear by typed ID, the locked registro said up
// front, the idle-lock warning, the backup reminder after a copy, the camera on tablets.

import { expect, test, type Page } from '@playwright/test';
import { enableRegistro, loadedSides, openApp, recordedCopy, unlockInDialog } from './helpers';

test.setTimeout(120_000); // key derivations (PBKDF2, 600 000 rounds)

const openTrace = async (page: Page) => {
  await page.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Rastrear' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Rastrear una filtración' })).toBeVisible();
};

/** IDs of the recorded copies, newest first, read from the unlocked registro. */
const recordedIds = (page: Page) =>
  page.evaluate(async () => {
    const vault = (window.__waxseal.state as unknown as { vault: { entries(): Promise<{ entity: string; shortId: string }[]> } }).vault;
    return Object.fromEntries((await vault.entries()).map((e) => [e.entity, e.shortId]));
  });

const search = async (page: Page, id: string) => {
  const form = page.getByRole('search', { name: 'Buscar por ID' });
  await form.getByLabel('¿Se lee el ID en la marca de agua?').fill(id);
  await form.getByRole('button', { name: 'Buscar' }).click();
};

const result = (page: Page) => page.locator('.trace-result');

/** Makes the page look hidden (another app or tab in front) or visible again. */
const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  page.evaluate((state) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  }, state);

test('Rastrear finds a copy by the ID read off its watermark, typed loosely or in part', async ({ page }) => {
  await enableRegistro(page);
  await recordedCopy(page, 'Inmobiliaria Sol');
  await recordedCopy(page, 'Banco Dos');
  const ids = await recordedIds(page);
  const sol = ids['Inmobiliaria Sol']!;
  await openTrace(page);

  // Lower case, a space for the dash, and O / L where the ID has 0 / 1.
  await search(page, sol.toLowerCase().replace('-', ' ').replace(/0/g, 'o').replace(/1/g, 'l'));
  await expect(result(page).locator('.verdict-match')).toContainText(`${sol} es la copia que hiciste para Inmobiliaria Sol.`);

  // Only part of it readable.
  await search(page, sol.slice(0, 4));
  await expect(result(page)).toContainText('Inmobiliaria Sol');

  await search(page, 'ZZZZ-ZZZY');
  await expect(result(page).locator('.verdict-none')).toContainText('Ninguna copia de tu registro tiene el ID ZZZZ-ZZZY.');
  await search(page, 'UUUU');
  await expect(result(page)).toContainText('Eso no parece un ID de waxseal');
  await search(page, 'AB');
  await expect(result(page)).toContainText('Escribe al menos 4 caracteres del ID.');
});

test('a locked registro is said before choosing a file, and a typed ID waits for the unlock', async ({ page }) => {
  await enableRegistro(page);
  await recordedCopy(page, 'Inmobiliaria Sol');
  const sol = (await recordedIds(page))['Inmobiliaria Sol']!;
  await page.reload();
  await page.waitForFunction(() => !!window.__waxseal);
  await openTrace(page);

  const note = page.locator('[data-trace-lock]');
  await expect(note).toContainText('Tu registro está bloqueado.');
  await search(page, sol);
  await expect(result(page)).toContainText(`Desbloquea el registro para buscar ${sol}.`);
  await result(page).getByRole('button', { name: 'Desbloquear el registro' }).click();
  await unlockInDialog(page);
  await expect(note).toBeHidden();
  await expect(result(page).locator('.verdict-match')).toContainText('Inmobiliaria Sol');
});

test('without a registro, a typed ID says there is nowhere to look', async ({ page }) => {
  await openApp(page);
  await openTrace(page);
  await expect(page.locator('[data-trace-lock]')).toBeHidden();
  await search(page, 'ABCD-1234');
  await expect(result(page)).toContainText('En este dispositivo no hay registro.');
});

test('the idle lock warns a minute before, and any tap puts it off', async ({ page }) => {
  await page.clock.install();
  await enableRegistro(page);
  const warning = page.locator('.idle-warning');

  await page.clock.fastForward('14:01');
  await expect(warning).toContainText('El registro se bloqueará en un minuto por inactividad');
  await warning.getByRole('button', { name: 'Seguir usándolo' }).click();
  await expect(warning).toHaveCount(0);

  await page.clock.fastForward('13:00');
  await expect(warning).toHaveCount(0);
  await expect(page.locator('.pill')).toContainText('Registro activo');
  await page.clock.fastForward('01:01');
  await expect(warning).toBeVisible();
  await page.clock.fastForward('01:00');
  await expect(page.locator('.pill')).toContainText('Registro bloqueado');
  await expect(warning).toHaveCount(0);
});

test('a hidden page gets no warning, but coming back in the last minute shows it', async ({ page }) => {
  await page.clock.install();
  await enableRegistro(page);
  const warning = page.locator('.idle-warning');
  await setVisibility(page, 'hidden');
  await page.clock.fastForward('14:10');
  await expect(warning).toHaveCount(0);
  await setVisibility(page, 'visible');
  await expect(warning).toBeVisible();
});

test('after recording a copy, the result offers a backup until there is one', async ({ page }) => {
  await enableRegistro(page);
  await recordedCopy(page, 'Inmobiliaria Sol');
  const nudge = page.locator('[data-backup-nudge]');
  await expect(nudge).toContainText('Esta copia solo está anotada en este dispositivo.');

  const [d] = await Promise.all([page.waitForEvent('download'), nudge.getByRole('button', { name: 'Descargar copia de seguridad' }).click()]);
  expect(d.suggestedFilename()).toMatch(/^waxseal-registro-.*\.json$/);
  await expect(nudge).toBeHidden();

  await recordedCopy(page, 'Banco Dos');
  await expect(nudge).toContainText('Esta copia solo está anotada en este dispositivo.');
});

test('copies made without the registro get no backup reminder', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Probar con un DNI de ejemplo' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.locator('input[data-entity]').fill('Inmobiliaria Sol');
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByRole('button', { name: 'Crear copia' }).click();
  await expect(page.getByRole('heading', { name: 'Tu copia está lista' })).toBeVisible({ timeout: 60_000 });
  await expect(page.locator('[data-backup-nudge]')).toHaveCount(0);
});

test('a tablet with a trackpad still offers the camera, next to the file picker', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Phones already show the camera as the main button');
  await page.addInitScript(() => {
    const real = window.matchMedia.bind(window);
    window.matchMedia = (q: string) => (q === '(any-pointer: coarse)' ? ({ ...real(q), matches: true, media: q } as MediaQueryList) : real(q));
  });
  await openApp(page);
  const camera = page.getByRole('button', { name: 'Hacer foto', exact: true });
  await expect(camera).toBeVisible();
  await expect(camera).not.toHaveClass(/btn-primary/);
  await expect(page.getByRole('button', { name: 'Elegir imagen', exact: true })).toHaveClass(/btn-primary/);
});

test('a computer without a touch screen shows no camera button', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Desktop profile only');
  await openApp(page);
  await expect(page.getByRole('button', { name: 'Elegir imagen', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Hacer foto', exact: true })).toHaveCount(0);
});
