/**
 * The app bundle in three parts that change at different rates, so an update
 * downloads only the parts that changed: `framework` (Electron, which changes
 * when we bump it), `modules` (the server's node_modules, which change on a
 * dependency bump) and `app` (everything else: our code, Info.plist, the
 * helpers and the code signature, which change with every release).
 *
 * CI (scripts/components.mjs) hashes the signed bundle, zips each part as
 * `<part>-<hash>.zip` and lists the hashes in a manifest. The updater hashes
 * the installed bundle the same way, keeps the parts whose hash matches and
 * downloads the rest.
 */

import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { lstat, readdir, readlink } from 'node:fs/promises';
import { join } from 'node:path';
import { pipeline } from 'node:stream/promises';

export const COMPONENTS = ['framework', 'modules', 'app'] as const;
export type Component = (typeof COMPONENTS)[number];
export type Hashes = Record<Component, string>;

export interface Manifest {
  version: string;
  components: Hashes;
  /** The next release's build matches its components against these (src/reuse.ts). */
  unsigned?: Partial<Hashes>;
}

export interface Asset {
  url: string;
  size: number;
}

export interface Plan {
  /** Every component's hash in the new version, to check the assembled bundle against. */
  expected: Hashes;
  /** Unchanged: copied out of the installed bundle. */
  clone: Component[];
  /** Changed: downloaded from the release. */
  download: Array<{ component: Component; asset: Asset }>;
}

/** The release asset listing every component's hash. */
export const MANIFEST_ASSET = 'The-Agent-Office-mac-arm64.manifest.json';

const HASH = /^[0-9a-f]{64}$/;
const HASH_WORKERS = 8;

/** A component's zip among the release assets. */
export function componentAsset(component: Component, hash: string): string {
  return `${component}-${hash}.zip`;
}

/** Folders holding more than one component, which the split looks inside. */
const MIXED = new Set(['', 'Contents', 'Contents/Frameworks', 'Contents/Resources', 'Contents/Resources/app']);

/**
 * The component a path inside the bundle belongs to, whole subtree included,
 * or null for a folder that holds more than one. Electron's frameworks keep
 * no trace of our version; the Helper apps beside them do (electron-builder
 * writes it into their Info.plist), so they go with `app`.
 */
function owner(rel: string): Component | null {
  if (rel === 'Contents/Resources/app/node_modules') return 'modules';
  if (/^Contents\/Frameworks\/[^/]+\.framework$/.test(rel)) return 'framework';
  return MIXED.has(rel) ? null : 'app';
}

/** The topmost paths, relative to the bundle, that make up each component. */
export async function componentPaths(bundle: string): Promise<Record<Component, string[]>> {
  const paths: Record<Component, string[]> = { framework: [], modules: [], app: [] };
  const visit = async (rel: string): Promise<void> => {
    for (const name of (await readdir(join(bundle, rel))).sort()) {
      const child = rel ? `${rel}/${name}` : name;
      const component = owner(child);
      if (component || !(await lstat(join(bundle, child))).isDirectory()) paths[component ?? 'app'].push(child);
      else await visit(child);
    }
  };
  await visit('');
  return paths;
}

async function fileHash(file: string): Promise<string> {
  const hash = createHash('sha256');
  await pipeline(createReadStream(file), hash);
  return hash.digest('hex');
}

/**
 * One hash for the trees at `paths` under `root`: every path in sorted order,
 * with each file's sha256 and exec bit and each symlink's target. Timestamps
 * and other mode bits don't count, as zipping and unzipping don't keep them.
 */
export async function treeHash(root: string, paths: readonly string[]): Promise<string> {
  const entries: string[][] = [];
  const files: Array<{ entry: string[]; full: string }> = [];
  const add = async (rel: string): Promise<void> => {
    const full = join(root, rel);
    const stat = await lstat(full);
    if (stat.isSymbolicLink()) entries.push(['link', rel, await readlink(full)]);
    else if (stat.isDirectory()) {
      entries.push(['dir', rel]);
      for (const name of (await readdir(full)).sort()) await add(`${rel}/${name}`);
    } else {
      const entry = ['file', rel, stat.mode & 0o111 ? 'x' : '-'];
      entries.push(entry);
      files.push({ entry, full });
    }
  };
  for (const rel of [...paths].sort()) await add(rel);
  // Files a few at a time: a bundle's files mostly aren't in the disk cache,
  // and reading one after another leaves the disk waiting (4x slower).
  let next = 0;
  const worker = async (): Promise<void> => {
    for (let file = files[next++]; file; file = files[next++]) file.entry.push(await fileHash(file.full));
  };
  await Promise.all(Array.from({ length: HASH_WORKERS }, worker));
  const hash = createHash('sha256');
  for (const entry of entries) hash.update(`${JSON.stringify(entry)}\n`);
  return hash.digest('hex');
}

/** Each component's paths and hash in the bundle at `bundle`. */
export async function hashComponents(bundle: string): Promise<{ paths: Record<Component, string[]>; hashes: Hashes }> {
  const paths = await componentPaths(bundle);
  const hashes = {} as Hashes;
  for (const component of COMPONENTS) hashes[component] = await treeHash(bundle, paths[component]);
  return { paths, hashes };
}

/** A manifest as fetched, whatever its version, or null when it isn't one. */
export function readManifest(body: unknown): Manifest | null {
  const manifest = body as Partial<Manifest> | null;
  if (!manifest || typeof manifest.version !== 'string' || typeof manifest.components !== 'object' || !manifest.components) return null;
  for (const component of COMPONENTS) {
    const hash = manifest.components[component];
    if (typeof hash !== 'string' || !HASH.test(hash)) return null;
  }
  return manifest as Manifest;
}

/** A manifest as fetched, or null when it isn't one for `version`. */
export function parseManifest(body: unknown, version: string): Manifest | null {
  const manifest = readManifest(body);
  return manifest?.version === version ? manifest : null;
}

/**
 * What a component update to `version` takes: the components whose hash
 * matches the installed one are cloned, the others downloaded. Null when it
 * can't be done that way (no usable manifest, or a changed component without
 * its zip), and the updater falls back to the full zip.
 */
export function planUpdate(body: unknown, version: string, local: Hashes | null, assets: ReadonlyMap<string, Asset>): Plan | null {
  const manifest = parseManifest(body, version);
  if (!manifest) return null;
  const plan: Plan = { expected: { ...manifest.components }, clone: [], download: [] };
  for (const component of COMPONENTS) {
    const hash = manifest.components[component];
    if (local?.[component] === hash) {
      plan.clone.push(component);
      continue;
    }
    const asset = assets.get(componentAsset(component, hash));
    if (!asset) return null;
    plan.download.push({ component, asset });
  }
  return plan;
}
