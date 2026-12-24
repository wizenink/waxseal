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
