import { defineConfig } from '@playwright/test'

export default defineConfig({
  testDir: './apps/web/e2e',
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:4173',
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
      ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH }
      : undefined,
  },
  webServer: [
    {
      // Separate ports, so tests never write to a localnet you already have running.
      command: 'npm run localnet:setup',
      url: 'http://127.0.0.1:18788/v1/config',
      env: { OPIDEX_RPC_PORT: '18545', OPIDEX_ARWEAVE_PORT: '11984', OPIDEX_ATTESTOR_PORT: '18788', OPIDEX_MAIL_PORT: '18789' },
      gracefulShutdown: { signal: 'SIGTERM', timeout: 5000 },
    },
    {
      command: 'npm run dev --workspace=@opidex/web -- --port 4173 --strictPort',
      url: 'http://127.0.0.1:4173',
      env: { OPIDEX_ATTESTOR_PORT: '18788', OPIDEX_MAIL_PORT: '18789' },
    },
  ],
})
