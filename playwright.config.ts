import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './e2e',
  workers: 2,
  timeout: 35000,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: { args: ['--disable-webgl'] },
    screenshot: 'only-on-failure',
    trace: 'retain-on-failure',
  },
  webServer: [
    {
      command: 'npm run preview -- --host 127.0.0.1 --strictPort',
      url: 'http://127.0.0.1:4173',
      reuseExistingServer: !process.env.CI,
    },
    {
      command: 'node --import tsx server/index.ts --simulator',
      env: { DATABASE_PATH: ':memory:', PORT: '4175' },
      url: 'http://127.0.0.1:4175/health',
    },
  ],
})
