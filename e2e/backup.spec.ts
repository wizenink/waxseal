// Backing up and restoring the registro: a lost phone or a new browser must not take every
// record with it. The file is the registro as stored (still encrypted with its passphrase).

import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  chooseBackup,
  confirmRestore,
  downloadBackup,
  enableRegistro,
  errorToasts,
  openApp,
  openRegistro,
  recordedCopy,
  recordedNames,
  toasts,
} from './helpers';

test.setTimeout(120_000); // several key derivations (PBKDF2, 600 000 rounds) per test

/** A second browser profile: another device, with nothing in common but the file. */
async function otherDevice(browser: Browser): Promise<Page> {
  const ctx = await browser.newContext({ acceptDownloads: true });
  return ctx.newPage();
}

const dialog = (page: Page) => page.locator('dialog.sheet');

test('the backup is encrypted, and the reminder tracks copies made since', async ({ page }) => {
  await enableRegistro(page);
  await recordedCopy(page, 'Banco Uno');
  await openRegistro(page);
  await expect(page.locator('[data-unbacked="1"]')).toContainText('no está en ninguna copia de seguridad');
  await expect(page.locator('[data-last-backup=never]')).toBeVisible();

  const file = await downloadBackup(page);
  expect(file.name).toMatch(/^waxseal-registro-\d{4}-\d{2}-\d{2}-\d{4}\.json$/);
  const json = JSON.parse(file.bytes.toString('utf8')) as { format: string; ledger: unknown[] };
  expect(json.format).toBe('waxseal-registro');
  expect(json.ledger).toHaveLength(1);
  // Nothing readable about the copies: no recipient, no copy ID.
  expect(file.bytes.toString('utf8')).not.toContain('Banco');
  const shortId = await page.locator('.record-id').first().innerText();
  expect(file.bytes.toString('utf8')).not.toContain(shortId);

  await expect(page.locator('[data-unbacked]')).toHaveCount(0);
  await expect(page.locator('[data-last-backup=yes]')).toBeVisible();

  await recordedCopy(page, 'Gestoría Tres');
  await openRegistro(page);
  await expect(page.locator('[data-unbacked="1"]')).toBeVisible();
  expect(await errorToasts(page)).toEqual([]);
});

test('a new device restores the registro, and Rastrear names the recipient', async ({ page, browser }) => {
  await enableRegistro(page);
  const pdf = await recordedCopy(page, 'Inmobiliaria Dos');
  const backup = await downloadBackup(page);

  const other = await otherDevice(browser);
  await openApp(other);
  await openRegistro(other);
  await chooseBackup(other, other.getByRole('button', { name: 'Restaurar una copia de seguridad' }), backup.bytes);
  await expect(dialog(other).locator('[data-relation=none]')).toBeVisible();
  await expect(dialog(other)).toContainText('1 copia anotada');

  await confirmRestore(other, 'esta no es la contraseña');
  await expect(dialog(other).getByRole('alert')).toHaveText('Esa no es la contraseña de esta copia de seguridad.');
  await confirmRestore(other);
  await expect(dialog(other)).not.toBeVisible({ timeout: 30_000 });
  expect((await toasts(other)).map((t) => t.text)).toContain('Registro restaurado, con 1 copia anotada.');
  await expect(other.locator('.pill')).toContainText('Registro activo');
  expect(await recordedNames(other)).toContain('Inmobiliaria Dos');
  await expect(other.locator('[data-unbacked]')).toHaveCount(0);

  // The secret came back too: the leaked PDF is read and traced on the new device.
  await other.getByRole('navigation', { name: 'Secciones' }).getByRole('link', { name: 'Rastrear' }).click();
  const [chooser] = await Promise.all([other.waitForEvent('filechooser'), other.getByRole('button', { name: 'Elegir archivo' }).click()]);
  await chooser.setFiles({ name: 'dni.pdf', mimeType: 'application/pdf', buffer: pdf });
  await expect(other.locator('.trace-result')).toContainText('Inmobiliaria Dos', { timeout: 30_000 });
  expect(await errorToasts(other)).toEqual([]);
});

test('restoring onto the same registro adds what is missing', async ({ page }) => {
  await enableRegistro(page);
  await recordedCopy(page, 'Banco Uno');
  await recordedCopy(page, 'Gestoría Tres');
  const backup = await downloadBackup(page);

  // Delete one entry (two-step delete), then restore the backup over it.
  const del = page.getByRole('button', { name: 'Borrar la entrada de Gestoría Tres' });
  await del.click();
  await del.click();
  await expect(page.locator('.record')).toHaveCount(1);

  await chooseBackup(page, page.getByRole('button', { name: 'Restaurar desde un archivo' }), backup.bytes);
  await expect(dialog(page).locator('[data-relation=same]')).toBeVisible();
  await confirmRestore(page);
  await expect(dialog(page)).not.toBeVisible({ timeout: 30_000 });
  expect((await toasts(page)).map((t) => t.text)).toContain('Se ha añadido 1 copia anotada que faltaba.');
  const names = await recordedNames(page);
  expect(names).toContain('Banco Uno');
  expect(names).toContain('Gestoría Tres');
  await expect(page.locator('.record')).toHaveCount(2);
});

test('another registro is replaced only after a clear warning', async ({ page, browser }) => {
  await enableRegistro(page);
  await recordedCopy(page, 'Banco Uno');
  const backup = await downloadBackup(page);

  const other = await otherDevice(browser);
  await enableRegistro(other, 'otra contraseña distinta');
  await recordedCopy(other, 'Otro Sitio');
  await openRegistro(other);
  await chooseBackup(other, other.getByRole('button', { name: 'Restaurar desde un archivo' }), backup.bytes);
  const warning = dialog(other).locator('[data-relation=other]');
  await expect(warning).toContainText('Este navegador ya tiene otro registro, con 1 copia anotada.');
  await expect(warning).toContainText('se borrarán de aquí');
  await expect(dialog(other).getByRole('button', { name: 'Sustituir y restaurar' })).toBeVisible();

  // The registro about to be replaced can be saved first, from the warning itself.
  const [saved] = await Promise.all([other.waitForEvent('download'), warning.getByRole('button', { name: 'Descargar antes una copia de seguridad de este registro' }).click()]);
  const savedJson = JSON.parse(await (await import('node:fs/promises')).readFile(await saved.path(), 'utf8'));
  expect(savedJson.ledger).toHaveLength(1);
  expect(savedJson.header).not.toEqual(JSON.parse(backup.bytes.toString('utf8')).header);
  await expect(dialog(other)).toBeVisible();

  await confirmRestore(other);
  await expect(dialog(other)).not.toBeVisible({ timeout: 30_000 });
  await expect(other.locator('.pill')).toContainText('Registro activo');
  const names = await recordedNames(other);
  expect(names).toContain('Banco Uno');
  expect(names).not.toContain('Otro Sitio');
});

test('a file that is not a backup is refused; a damaged entry is skipped, the rest restored', async ({ page, browser }) => {
  await enableRegistro(page);
  await recordedCopy(page, 'Banco Uno');
  await recordedCopy(page, 'Gestoría Tres');
  const backup = await downloadBackup(page);

  const other = await otherDevice(browser);
  await openApp(other);
  await openRegistro(other);
  const restore = other.getByRole('button', { name: 'Restaurar una copia de seguridad' });
  await chooseBackup(other, restore, Buffer.from('{"hola": 1}'));
  await expect.poll(async () => (await errorToasts(other)).join()).toContain('ese archivo no es una copia de seguridad de waxseal');
  await expect(dialog(other)).not.toBeVisible();

  // Flip one byte of one entry's ciphertext.
  const json = JSON.parse(backup.bytes.toString('utf8')) as { ledger: { sealed: { ct: string } }[] };
  const ct = Buffer.from(json.ledger[0]!.sealed.ct, 'base64');
  ct[0] = ct[0]! ^ 0xff;
  json.ledger[0]!.sealed.ct = ct.toString('base64');
  await chooseBackup(other, restore, Buffer.from(JSON.stringify(json)));
  await confirmRestore(other);
  await expect(dialog(other)).not.toBeVisible({ timeout: 30_000 });
  await expect.poll(async () => (await errorToasts(other)).join()).toContain('Una entrada estaba dañada y se ha omitido.');
  await expect(other.locator('.record')).toHaveCount(1);
});
