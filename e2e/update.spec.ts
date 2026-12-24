// Installing a version (first visit or update) through the service worker. Right after a
// deploy, a file of the new version can be answered by the previous deployment with the
// app's page (Cloudflare Pages serves index.html, status 200, for unknown paths). That page
// must never be stored as a script: the install retries past the HTTP cache, or fails and
// leaves the running version alone.

import { expect, test, type BrowserContext, type Page } from '@playwright/test';

test.skip(({ isMobile }) => isMobile, 'Same service worker on every profile: run once');

const PAGE = '<!doctype html><html><body>previous deployment</body></html>';

/** Answers the service worker's first `times` requests for the main script with the page. */
async function staleScript(context: BrowserContext, times: number): Promise<{ served: () => number }> {
  let served = 0;
  await context.route(/\/assets\/index-[\w-]+\.js$/, async (route) => {
    if (route.request().serviceWorker() && served < times) {
      served++;
      await route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body: PAGE });
    } else await route.fallback();
  });
  return { served: () => served };
}

const mainScript = (page: Page) => page.locator('script[src*="assets/index-"]').first().getAttribute('src');

test('a wrong answer is fetched again past the cache, and the right file is stored', async ({ context, page }) => {
  const stale = await staleScript(context, 1);
  await page.goto('/');
  await page.evaluate(() => navigator.serviceWorker.ready);
  expect(stale.served()).toBe(1);
  const src = (await mainScript(page))!;
  const stored = await page.evaluate(async (src) => {
    const res = await caches.match(new URL(src, location.href).href);
    return res ? (await res.text()).slice(0, 200) : null;
  }, src);
  expect(stored).not.toBeNull();
  expect(stored).not.toContain('<!doctype html>');
});

test('if the answer stays wrong, the install fails and nothing is stored', async ({ context, page }) => {
  const stale = await staleScript(context, 1000);
  await page.goto('/');
  await expect.poll(() => stale.served()).toBeGreaterThanOrEqual(2);
  await expect
    .poll(() => page.evaluate(async () => (await navigator.serviceWorker.getRegistration())?.active?.state ?? 'none'), { timeout: 10_000 })
    .toBe('none');
  const cached = await page.evaluate(async () => {
    const out: string[] = [];
    for (const key of await caches.keys()) for (const req of await (await caches.open(key)).keys()) out.push(req.url);
    return out;
  });
  expect(cached.filter((u) => /assets\/index-[\w-]+\.js$/.test(u))).toEqual([]);
  // The page itself still works: this tab loaded the real script from the network.
  await expect(page.getByRole('button', { name: 'Probar con un DNI de ejemplo' })).toBeVisible();
});
