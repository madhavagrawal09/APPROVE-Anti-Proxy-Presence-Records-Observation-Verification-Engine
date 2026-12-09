import { defineConfig } from '@playwright/test';

const baseURL = 'http://127.0.0.1:4179';
export default defineConfig({
  testDir: './tests',
  outputDir: './build/test-results',
  webServer: { command: 'npm run dev -- --host 127.0.0.1 --port 4179 --strictPort', url: baseURL },
  use: { baseURL, launchOptions: { executablePath: process.env.CHROMIUM_PATH } },
});
