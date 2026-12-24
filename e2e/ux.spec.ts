// Friction fixes: each test is a place where people used to stumble.

import { expect, test, type Page } from '@playwright/test';
import { addPhoto, camera, createCopy, loadedSides, openApp, openCamera, photo, sampleToCopyStep, toasts } from './helpers';

const frameOf = (page: Page, side: 'front' | 'back') =>
  page.evaluate((side) => {
    const s = window.__waxseal.state.sides[side]!;
    return { ...s.frame, imgW: s.width, imgH: s.height };
  }, side);

/** The sample card on step 2, recipient typed. */
async function sampleOnRecipientStep(page: Page): Promise<void> {
  await page.getByRole('button', { name: 'Probar con un DNI de ejemplo' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.locator('input[data-entity]').fill('Inmobiliaria Sol');
}

test('the camera guide becomes the step 1 frame, so the card is not lined up twice', async ({ page, isMobile }) => {
  test.skip(!isMobile, 'The in-page camera is offered on touch screens');
  await openApp(page);
  await openCamera(page, 'Anverso');
  // Where the guide box sits on the picture, measured the same way a person sees it.
  const expected = await camera(page).evaluate((dialog) => {
    const video = dialog.querySelector('video')!;
    const v = video.getBoundingClientRect();
    const g = dialog.querySelector('.camera-frame')!.getBoundingClientRect();
    const scale = Math.min(v.width / video.videoWidth, v.height / video.videoHeight);
    const left = v.left + (v.width - video.videoWidth * scale) / 2;
    const top = v.top + (v.height - video.videoHeight * scale) / 2;
    return { cx: (g.left + g.width / 2 - left) / scale / video.videoWidth, cy: (g.top + g.height / 2 - top) / scale / video.videoHeight, width: g.width / scale / video.videoWidth };
  });
  await camera(page).getByRole('button', { name: 'Capturar' }).click();
  await camera(page).getByRole('button', { name: 'Usar foto' }).click();
  await expect(camera(page)).toHaveCount(0);
  await expect.poll(() => loadedSides(page)).toEqual(['front']);

  const f = await frameOf(page, 'front');
  expect(f.cx / f.imgW).toBeCloseTo(expected.cx, 2);
  expect(f.cy / f.imgH).toBeCloseTo(expected.cy, 2);
  expect(f.width / f.imgW).toBeCloseTo(expected.width, 2);
  // Not the whole photo: the guide is smaller than the picture.
  expect(f.width).toBeLessThan(f.imgW * 0.97);
});

test('step 2 lists the reverso covers too, and says what the reverso shows', async ({ page }) => {
  await openApp(page);
  await sampleOnRecipientStep(page);
  await expect(page.getByRole('tab', { name: /Anverso/ })).toHaveAttribute('aria-selected', 'true');

  const back = page.getByRole('group', { name: 'Tapado del reverso' });
  await expect(page.getByRole('group', { name: 'Tapado del anverso' })).toBeVisible();
  await expect(back.getByRole('button', { name: 'Domicilio' })).toHaveAttribute('aria-pressed', 'false');
  const note = page.locator('[data-back-note]');
  await expect(note).toContainText('En el reverso se verán: domicilio, lugar de nacimiento, nombre de los padres y zona MRZ completa.');

  // Covering a reverso field from the anverso shows the reverso, with the box on.
  await back.getByRole('button', { name: 'Domicilio' }).click();
  await expect(page.getByRole('tab', { name: /Reverso/ })).toHaveAttribute('aria-selected', 'true');
  await expect(back.getByRole('button', { name: 'Domicilio' })).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => window.__waxseal.state.sides.back!.boxes.find((b) => b.kind === 'address')!.on)).toBe(true);
  await expect(note).not.toContainText('domicilio');
  // "Tapar otra zona" belongs to the side on screen.
  await expect(back.getByRole('button', { name: 'Tapar otra zona' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Tapado del anverso' }).getByRole('button', { name: 'Tapar otra zona' })).toHaveCount(0);

  for (const name of ['Lugar de nacimiento', 'Nombre de los padres', 'Zona MRZ completa']) await back.getByRole('button', { name }).click();
  await expect(note).toBeHidden();
});

test('with only the anverso, there is no reverso to warn about', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 1600, 1000, 1));
  await page.getByRole('button', { name: 'Continuar' }).click();
  await expect(page.getByRole('group', { name: 'Tapado del anverso' })).toBeVisible();
  await expect(page.getByRole('group', { name: 'Tapado del reverso' })).toHaveCount(0);
  await expect(page.locator('[data-back-note]')).toBeHidden();
});

test('a side added by mistake can be removed on its own', async ({ page }) => {
  await openApp(page);
  await page.getByRole('button', { name: 'Probar con un DNI de ejemplo' }).click();
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  await page.getByRole('tab', { name: /Reverso/ }).click();
  await page.getByRole('button', { name: 'Quitar el reverso' }).click();
  expect(await loadedSides(page)).toEqual(['front']);
  await expect(page.getByRole('tab', { name: /Reverso/ })).toContainText('Opcional');
  await expect(page.getByText('Añade el reverso de tu DNI')).toBeVisible();
  expect((await toasts(page)).map((t) => t.text)).toContain('Reverso quitado.');
  expect(await page.evaluate(() => window.__waxseal.engine.call('stats'))).toMatchObject({ sources: [expect.anything()] });
});

test('a pasted photo goes to the missing side, and says so', async ({ page }) => {
  await openApp(page);
  await addPhoto(page, 'Anverso', await photo(page, 1600, 1000, 1));
  const frontKey = await page.evaluate(() => window.__waxseal.state.sides.front!.key);
  const bytes = [...(await photo(page, 1600, 1000, 2))];
  await page.evaluate((bytes) => {
    const dt = new DataTransfer();
    dt.items.add(new File([new Uint8Array(bytes)], 'pegada.jpg', { type: 'image/jpeg' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, bytes);
  await expect.poll(() => loadedSides(page)).toEqual(['back', 'front']);
  expect(await page.evaluate(() => window.__waxseal.state.sides.front!.key)).toBe(frontKey);
  await expect.poll(async () => (await toasts(page)).map((t) => t.text)).toContain('Añadida como reverso.');
});

test('on a computer the copy is already downloaded: the button offers it again, quietly', async ({ page, isMobile }) => {
  test.skip(isMobile, 'Phones download on request');
  await openApp(page);
  await sampleToCopyStep(page, 'Inmobiliaria Sol');
  await createCopy(page);
  const again = page.getByRole('button', { name: 'Descargar de nuevo' });
  await expect(again).toBeVisible();
  await expect(again).not.toHaveClass(/btn-primary/);
  await expect(page.locator('[data-downloaded]')).toContainText('Descarga iniciada: busca el PDF en tu carpeta de descargas.');
  const [d] = await Promise.all([page.waitForEvent('download'), again.click()]);
  expect(d.suggestedFilename()).toMatch(/\.pdf$/);
});

test('the copy ID can be copied in one tap', async ({ page, context, isMobile }) => {
  test.skip(isMobile, 'Same code on phones; clipboard permissions are simpler to grant here');
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await openApp(page);
  await sampleToCopyStep(page, 'Inmobiliaria Sol');
  await createCopy(page);
  const id = (await page.locator('.stamp-id').textContent())!;
  await page.getByRole('button', { name: `Copiar el ID ${id}` }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(id);
  await expect(page.getByRole('button', { name: 'ID copiado' })).toBeVisible();
});

test('the passphrase can be shown while typing it twice', async ({ page }) => {
  await page.goto('/');
  await page.getByRole('button', { name: 'Siguiente' }).click();
  await page.getByRole('button', { name: 'Siguiente' }).click();
  const fields = page.locator('.intro input.input');
  await expect(fields).toHaveCount(2);
  for (const f of await fields.all()) await expect(f).toHaveAttribute('type', 'password');
  const show = page.locator('.intro').getByRole('button', { name: 'Mostrar' });
  await show.click();
  for (const f of await fields.all()) await expect(f).toHaveAttribute('type', 'text');
  await expect(page.locator('.intro').getByRole('button', { name: 'Ocultar' })).toHaveAttribute('aria-pressed', 'true');
  await page.locator('.intro').getByRole('button', { name: 'Ocultar' }).click();
  for (const f of await fields.all()) await expect(f).toHaveAttribute('type', 'password');
});

test('the intro is a modal dialog: the page behind is out of reach, and Escape skips it', async ({ page }) => {
  await page.goto('/');
  const intro = page.getByRole('dialog', { name: /./ }).filter({ has: page.locator('.intro-top') });
  await expect(intro).toBeVisible();
  expect(await page.evaluate(() => document.querySelector<HTMLDialogElement>('dialog.intro')?.open && document.querySelector('dialog.intro')!.matches(':modal'))).toBe(true);
  for (let i = 0; i < 25; i++) {
    await page.keyboard.press('Tab');
    expect(await page.evaluate(() => !!document.activeElement?.closest('.intro') || document.activeElement === document.body)).toBe(true);
  }
  await page.keyboard.press('Escape');
  await expect(page.locator('dialog.intro')).toHaveCount(0);
  expect(await page.evaluate(() => localStorage.getItem('waxseal.intro.v1'))).toBe('1');
  await expect(page.getByRole('button', { name: 'Probar con un DNI de ejemplo' })).toBeVisible();
});
