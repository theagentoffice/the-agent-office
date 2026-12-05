import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { defineConfig, devices } from '@playwright/test';

process.env.AGENT_OFFICE_E2E_PORT ||= execFileSync(process.execPath, [
  '-e',
  "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close(); });",
], { encoding: 'utf8' });
process.env.AGENT_OFFICE_E2E_HOME ||= mkdtempSync(join(tmpdir(), 'agent-office-ui-e2e-'));

const PORT = process.env.AGENT_OFFICE_E2E_PORT;
const HOME = process.env.AGENT_OFFICE_E2E_HOME;

export default defineConfig({
  testDir: '.',
  fullyParallel: false,
  workers: 1,
  reporter: 'list',
  use: { baseURL: `http://127.0.0.1:${PORT}`, trace: 'retain-on-failure' },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'], viewport: { width: 1400, height: 1000 } } }],
  webServer: {
    command: `mkdir -p "${HOME}/home" && node ../../server/dist/index.js`,
    url: `http://127.0.0.1:${PORT}/`,
    reuseExistingServer: false,
    env: { AGENT_OFFICE_PORT: PORT, AGENT_OFFICE_HOME: HOME, HOME: join(HOME, 'home'), AGENT_OFFICE_SANDBOX_SECRETS: '1' },
  },
});
