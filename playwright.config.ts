import { defineConfig } from '@playwright/test';

const port = Number(process.env.PORT ?? 3000);
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: './tests/e2e',
  timeout: 120000,
  use: {
    baseURL,
    headless: true
  },
  webServer: {
    command: `PORT=${port} PUBLIC_BASE_URL=${baseURL} CATAN_TEST_SEED=smoke-seed npm run dev`,
    url: baseURL,
    timeout: 120000,
    reuseExistingServer: !process.env.CI
  }
});
