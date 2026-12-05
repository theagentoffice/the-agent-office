import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { MANIFEST_ASSET, componentAsset, componentPaths, treeHash } from '../dist/components.js';
import { REUSABLE, SIGNING_RECORD, reusable, unsignedHash, within } from '../dist/reuse.js';

// electron-builder's mac.sign hook (electron-builder.yml). It signs the packed
// app as electron-builder would, except that when the framework or modules is
// packed just as in the last release, that release's signed copy goes in its
// place and isn't signed again (src/reuse.ts). AO_REUSE_SIGNED_FROM is the URL
// the last release's assets download from; without it everything is signed.
const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const release = join(desktop, 'release');
const require = createRequire(import.meta.url);
// electron-builder's own signing (osx-sign, with its retries), which a hook replaces.
const { sign: signApp } = createRequire(require.resolve('electron-builder'))('app-builder-lib/out/codeSign/macCodeSign.js');

export default async function sign(opts) {
  const bundle = resolve(opts.app);
  const paths = await componentPaths(bundle);
  const settings = signingSettings(opts.identity);
  const unsigned = {};
  for (const component of REUSABLE) unsigned[component] = unsignedHash(await treeHash(bundle, paths[component]), settings);

  const from = process.env.AO_REUSE_SIGNED_FROM;
  const reused = from ? await reuse(from, bundle, paths, unsigned) : [];
  const skip = within(reused.flatMap((component) => paths[component].map((rel) => join(bundle, rel))));
  // One function: osx-sign 1.3 drops `ignore` altogether when it's an array.
  await signApp({ ...opts, ignore: (file) => skip(file) || !!opts.ignore?.(file) });

  const record = {};
  for (const component of REUSABLE) record[component] = { unsigned: unsigned[component], signed: await treeHash(bundle, paths[component]) };
  writeFileSync(join(release, SIGNING_RECORD), JSON.stringify(record, null, 2) + '\n');
}

// Everything that decides how a component gets signed, so changing any of it signs both again.
function signingSettings(identity) {
  const hash = createHash('sha256').update(`${identity}\n`);
  for (const file of ['electron-builder.yml', 'build/entitlements.mac.plist']) hash.update(readFileSync(join(desktop, file)));
  return hash.digest('hex');
}

/** Swaps in the last release's signed copy of each component packed just as in that release, and returns those swapped. */
async function reuse(from, bundle, paths, unsigned) {
  let manifest;
  try {
    manifest = JSON.parse(curl(`${from}/${MANIFEST_ASSET}`));
  } catch (err) {
    console.warn(`Couldn't fetch the last release's manifest, so signing every component: ${err.message}`);
    return [];
  }
  const matches = reusable(manifest, unsigned);
  for (const component of REUSABLE) {
    if (!matches.some((match) => match.component === component)) console.log(`Signing ${component}: it isn't as the last release packed it.`);
  }
  // In the release folder, so moving a component into the bundle is a rename.
  const work = mkdtempSync(join(release, '.reuse-'));
  try {
    const ready = [];
    for (const { component, hash } of matches) {
      const asset = componentAsset(component, hash);
      const tree = join(work, component);
      try {
        curl('--output', join(work, asset), `${from}/${asset}`);
        execFileSync('ditto', ['-x', '-k', join(work, asset), tree]);
        if ((await treeHash(tree, paths[component])) !== hash) throw new Error(`${asset} doesn't match its hash`);
        ready.push({ component, tree });
      } catch (err) {
        console.warn(`Couldn't reuse the last release's ${component}, so signing it: ${err.message}`);
      }
    }
    // Only once every download is checked: failing partway through this would leave the bundle half swapped.
    for (const { component, tree } of ready) {
      for (const rel of paths[component]) {
        rmSync(join(bundle, rel), { recursive: true, force: true });
        renameSync(join(tree, rel), join(bundle, rel));
      }
      console.log(`Reusing the last release's signed ${component}.`);
    }
    return ready.map(({ component }) => component);
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
}

// Not fetch: undici asserts, crashing the build, when a server closes the
// connection while a download waits on the disk.
function curl(...args) {
  return execFileSync('curl', ['--fail', '--silent', '--show-error', '--location', '--retry', '3', ...args], { encoding: 'utf8' });
}
