// Builds the extension into dist/, ready for chrome://extensions "Load unpacked"
// or a Chrome Web Store zip. BUG_REPORT_API points uploads somewhere else, such
// as a local Supabase for tests. BUG_REPORT_TEST_HOSTS (comma-separated match
// patterns) grants those sites up front, since a test can't click Chrome's
// permission prompt; never set it for a store build. BUG_REPORT_OFFICE points
// a test build at another office than the desktop app's on 127.0.0.1:4317,
// such as the practice office on 4318; only a test build takes it.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
if (process.env.BUG_REPORT_OFFICE && !process.env.BUG_REPORT_TEST_HOSTS) {
  console.error('BUG_REPORT_OFFICE is for test builds only: set BUG_REPORT_TEST_HOSTS too.');
  process.exit(1);
}
const out = join(root, 'dist');
rmSync(out, { recursive: true, force: true });
mkdirSync(out, { recursive: true });

const common = {
  bundle: true,
  target: 'chrome116',
  define: {
    __BUG_REPORT_API__: JSON.stringify(process.env.BUG_REPORT_API ?? ''),
    __OFFICE_URL__: JSON.stringify(process.env.BUG_REPORT_OFFICE ?? ''),
    // A test build's panel is an open shadow root, so Playwright can reach it; the page never can otherwise.
    __SHADOW_MODE__: JSON.stringify(process.env.BUG_REPORT_TEST_HOSTS ? 'open' : 'closed'),
  },
  logLevel: 'warning',
};
// Content scripts are classic scripts, so they are wrapped; the service worker and popup are modules.
await build({ ...common, entryPoints: [join(root, 'src/content.ts'), join(root, 'src/page-hooks.ts')], outdir: out, format: 'iife' });
await build({ ...common, entryPoints: [join(root, 'src/background.ts'), join(root, 'src/popup.ts')], outdir: out, format: 'esm' });

for (const file of readdirSync(join(root, 'static'))) copyFileSync(join(root, 'static', file), join(out, file));
if (process.env.BUG_REPORT_TEST_HOSTS) {
  const manifest = JSON.parse(readFileSync(join(out, 'manifest.json'), 'utf8'));
  // The office stays reachable whatever the test grants.
  manifest.host_permissions = [...process.env.BUG_REPORT_TEST_HOSTS.split(','), 'http://127.0.0.1/*'];
  writeFileSync(join(out, 'manifest.json'), JSON.stringify(manifest, null, 2));
}
console.log(`Built ${out}`);
