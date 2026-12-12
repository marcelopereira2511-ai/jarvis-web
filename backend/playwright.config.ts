import { defineConfig, devices } from '@playwright/test'

// Test servers use separate ports so they don't conflict with running dev servers.
// Backend test: 3099  Frontend test: 5199

export default defineConfig({
  testDir: './e2e',
  timeout: 20_000,
  retries: 0,
  reporter: 'list',

  webServer: [
    {
      // Backend test instance: SKIP_JWT bypasses auth, PORT avoids conflict with dev server.
      // Real API keys are loaded from .env files as usual so live AI calls still work.
      command: 'npx tsx src/index.ts',
      env: {
        PORT: '3099',
        SKIP_JWT: 'true',
        FRONTEND_URL: 'http://localhost:5199',
      },
      port: 3099,
      reuseExistingServer: true,
      timeout: 30_000,
    },
    {
      // Frontend test instance: no Supabase configured → dev bypass active → shows HUD directly.
      command: 'npx vite --port 5199',
      cwd: '../frontend',
      env: {
        VITE_BACKEND_URL: 'http://localhost:3099',
        VITE_SUPABASE_URL: '',
        VITE_PUBLISHABLE_KEY: '',
      },
      port: 5199,
      reuseExistingServer: true,
      timeout: 30_000,
    },
  ],

  use: {
    baseURL: 'http://localhost:3099',
    headless: true,
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },

  projects: [
    {
      name: 'api',
      use: { ...devices['Desktop Chrome'] },
      testMatch: '**/api.spec.ts',
    },
    {
      name: 'ui',
      use: {
        ...devices['Desktop Chrome'],
        baseURL: 'http://localhost:5199',
      },
      testMatch: '**/ui.spec.ts',
    },
  ],
})
