import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { defineConfig } from '@playwright/test';

const dataDirectory = process.env.FACTORY_TEST_DB_DIR || mkdtempSync(join(tmpdir(), 'factory-browser-'));
process.env.FACTORY_TEST_DB_DIR = dataDirectory;

export default defineConfig({
  testDir: './tests/browser',
  workers: 1,
  use: {
    baseURL: 'http://127.0.0.1:3130',
    channel: process.env.PLAYWRIGHT_CHANNEL || undefined,
  },
  webServer: {
    command: 'npm run dev -- --port 3130',
    url: 'http://127.0.0.1:3130',
    timeout: 120_000,
    env: {
      DATABASE_PATH: join(dataDirectory, 'e2e.sqlite'),
      DEEPSEEK_API_KEY: 'test-fixture',
      ENABLE_SEMANTIC_SEARCH: '0',
      APP_CURRENCY: 'CNY',
      NODE_OPTIONS: '--require=' + JSON.stringify(resolve('tests/deepseek-fixture.cjs')),
    },
  },
});
