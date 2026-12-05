import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { COMPONENTS, MANIFEST_ASSET, componentAsset, hashComponents } from '../dist/components.js';
import { SIGNING_RECORD, publishedUnsigned } from '../dist/reuse.js';

// Splits the signed app electron-builder made into one zip per component plus
// a manifest of their hashes (src/components.ts), so the updater can download
// only the components that changed. The full zip stays for fresh installs.
const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(desktop, 'release');
const bundle = join(release, 'mac-arm64', 'The Agent Office.app');
const { version } = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));

const { paths, hashes } = await hashComponents(bundle);
// An earlier build's zips would otherwise be published with this one's.
const stale = new RegExp(`^(${COMPONENTS.join('|')})-[0-9a-f]{64}\\.zip$`);
for (const file of readdirSync(release)) if (stale.test(file)) rmSync(join(release, file));
const work = mkdtempSync(join(tmpdir(), 'agent-office-components-'));
try {
  for (const component of COMPONENTS) {
    // The component's files alone, laid out as in the bundle, so unzipping
    // into a new bundle puts them in place. cp -c clones rather than copies.
    const tree = join(work, component);
    for (const rel of paths[component]) {
      mkdirSync(dirname(join(tree, rel)), { recursive: true });
      execFileSync('cp', ['-cR', join(bundle, rel), join(tree, rel)]);
    }
    const zip = join(release, componentAsset(component, hashes[component]));
    // ditto keeps the frameworks' symlinks, as electron-builder's zip does.
    execFileSync('ditto', ['-c', '-k', '--sequesterRsrc', tree, zip]);
    console.log(`${component}  ${hashes[component]}`);
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}

// With the hashes the sign hook took before signing, which the next release's
// build matches its own against (src/reuse.ts). An unsigned build has none.
const record = join(release, SIGNING_RECORD);
const unsigned = existsSync(record) ? publishedUnsigned(JSON.parse(readFileSync(record, 'utf8')), hashes) : {};
writeFileSync(join(release, MANIFEST_ASSET), JSON.stringify({ version, components: hashes, unsigned }, null, 2) + '\n');
console.log(`Wrote ${MANIFEST_ASSET}`);
