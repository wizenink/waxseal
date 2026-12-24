// The page around the views: header and footer.

import { expect, test } from '@playwright/test';
import { openApp } from './helpers';

test('the footer links to the source code, in a new tab, without a referrer', async ({ page }) => {
  await openApp(page);
  const link = page.getByRole('contentinfo').getByRole('link', { name: 'Código fuente' });
  await link.scrollIntoViewIfNeeded();
  await expect(link).toBeVisible();
  await expect(link).toHaveAttribute('href', 'https://github.com/wizenink/waxseal');
  await expect(link).toHaveAttribute('target', '_blank');
  await expect(link).toHaveAttribute('rel', 'noopener noreferrer');
});

test('hashed assets are cached for good; the page and the service worker are always checked', async ({ page, request }) => {
  await openApp(page);
  const script = await page.locator('script[src*="assets/"]').first().getAttribute('src');
  expect(script).toMatch(/assets\/index-[\w-]+\.js$/);
  const asset = (await request.get(new URL(script!, page.url()).href)).headers();
  expect(asset['cache-control']).toBe('public, max-age=31536000, immutable');
  // Browsers keep them; Cloudflare's cache in front of a custom domain doesn't.
  expect(asset['cloudflare-cdn-cache-control']).toBe('no-store');
  expect((await request.get('/')).headers()['cache-control'] ?? '').not.toContain('immutable');
  expect((await request.get('/sw.js')).headers()['cache-control']).toBe('no-cache');
});
