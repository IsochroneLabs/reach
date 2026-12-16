import { defineConfig, devices } from '@playwright/test'

const PORT = 4173

/**
 * Smoke tests against the production build (`vite preview`). The API is never called for real:
 * tests answer /api requests with fixtures (page.route). BASE_URL runs the same tests against a
 * deployed site (deploy.yml) instead of the local build.
 */
export default defineConfig({
  testDir: 'tests',
  forbidOnly: !!process.env.CI,
  retries: process.env.CI ? 1 : 0,
  // The map renders without a GPU in CI and slowly when several browsers share the runner: two
  // workers, and more time for the map to draw before an assertion or a test gives up.
  workers: process.env.CI ? 2 : undefined,
  timeout: process.env.CI ? 120_000 : 30_000,
  expect: { timeout: process.env.CI ? 15_000 : 5_000 },
  // line: a failure's details are printed when it happens, not only at the end (a job that runs
  // into its time limit would otherwise show no reason)
  reporter: process.env.CI ? [['line'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: process.env.BASE_URL ?? `http://127.0.0.1:${PORT}`,
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['Pixel 7'] } },
  ],
  webServer: process.env.BASE_URL
    ? undefined
    : {
        command: `npm run build && npm run preview -- --host 127.0.0.1 --port ${PORT} --strictPort`,
        url: `http://127.0.0.1:${PORT}`,
        reuseExistingServer: !process.env.CI,
        // Fixture mode for the data; /api/health still goes to /api and is answered by page.route.
        // LGL3D_DIR: three LoD2 houses for the Real 3D toggle (lgl3d.spec.ts, notes N46)
        env: { VITE_API_BASE: '/api', VITE_API_FIXTURES: '1', VITE_INTRO: '0', VITE_BUILD_SHA: 'playwright', LGL3D_DIR: 'web/tests/fixtures/lgl3d' },
      },
})
