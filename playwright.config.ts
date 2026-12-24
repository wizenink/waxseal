import { defineConfig, devices } from '@playwright/test';

// Browser tests against the production bundle built in test mode (`npm run build:test`):
// same code, CSP and headers (web/public/_headers) as the deployed site, plus a `window.__waxseal` hook so tests can read
// engine memory and inject failures. Served by `vite preview`, as the real site is static.
const PORT = 4174;

export default defineConfig({
  testDir: 'e2e',
  timeout: 90_000,
  expect: { timeout: 15_000 },
  fullyParallel: true,
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  workers: process.env.CI ? 2 : undefined,
  reporter: process.env.CI ? [['github'], ['list']] : 'list',
  use: {
    baseURL: `http://127.0.0.1:${PORT}/`,
    trace: 'retain-on-failure',
    acceptDownloads: true,
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    // Touch phone: "Hacer foto" opens the in-page camera. Chromium's fake camera stands in
    // for a phone with three rear cameras (e2e/camera.spec.ts).
    {
      name: 'phone',
      use: {
        ...devices['Pixel 7'],
        permissions: ['camera'],
        launchOptions: { args: ['--use-fake-device-for-media-stream=device-count=3', '--use-fake-ui-for-media-stream'] },
      },
    },
  ],
  webServer: {
    command: `npx vite preview --outDir ../dist-test --host 127.0.0.1 --port ${PORT} --strictPort --bypass-lock`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: !process.env.CI,
  },
});
