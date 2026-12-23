// The whole product loop: records on, make copies, find which copy a leaked file is.

import { expect, test } from '@playwright/test';
import { createCopy, draftCount, draftSaved, errorToasts, loadedSides, recordToasts } from './helpers';

const PASS = 'caballo correcto grapa batería';

test('a leaked PDF is traced back to its recipient; locking wipes the photos', async ({ page }) => {
  test.slow();
  await recordToasts(page);
  await page.goto('/');
  // First run: the intro, ending with turning the records on.
  await page.getByRole('button', { name: 'Siguiente' }).click();
  await page.getByRole('button', { name: 'Siguiente' }).click();
  for (const input of await page.locator('.intro input[type=password]').all()) await input.fill(PASS);
  await page.getByRole('button', { name: 'Activar el registro y empezar' }).click();
  await expect(page.locator('.pill')).toContainText('Registro activo', { timeout: 30_000 });

  await page.getByRole('button', { name: 'Probar con un DNI de ejemplo' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  await page.getByRole('button', { name: 'Continuar' }).click();

  const pdfs: Buffer[] = [];
  for (const [i, who] of ['Banco Uno', 'Inmobiliaria Dos'].entries()) {
    await page.locator('input[data-entity]').fill(who);
    await page.getByRole('button', { name: 'Continuar' }).click();
    pdfs.push((await createCopy(page))[0]!.bytes);
    if (i === 0) await page.getByRole('button', { name: 'Otra copia para otra persona' }).click();
  }
  await draftSaved(page);

  await page.goto('/#trace');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Elegir archivo' }).click()]);
  await chooser.setFiles({ name: 'dni.pdf', mimeType: 'application/pdf', buffer: pdfs[1]! });
  await expect(page.locator('.trace-result')).toContainText('Inmobiliaria Dos', { timeout: 30_000 });
  await expect(page.locator('.trace-result')).not.toContainText('Banco Uno');

  // Locking drops the photos from memory and the draft from disk.
  await page.locator('.pill').click();
  await page.getByRole('button', { name: 'Bloquear ahora' }).click();
  await expect(page.locator('.pill')).toContainText('Registro bloqueado');
  expect(await loadedSides(page)).toEqual([]);
  await expect.poll(() => draftCount(page)).toBe(0);
  expect(await errorToasts(page)).toEqual([]);
});
