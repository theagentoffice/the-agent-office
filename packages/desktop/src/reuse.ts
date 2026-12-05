/**
 * Carries the last release's signed `framework` and `modules` into a build
 * when they haven't changed. Signing gives every binary a new signature each
 * time, and Electron Framework's seal holds its dylibs' bytes as the app's
 * holds every node_modules file's, so a build that signed them afresh changed
 * both components and every update downloaded them again (~500 MB) although
 * nothing in them had.
 *
 * The build's sign hook (scripts/sign.mjs) hashes each of them as packed,
 * before signing, together with the settings that sign it. When the last
 * release's manifest lists the same hash, that release's signed zip replaces
 * the packed component and isn't signed again, so the component keeps the
 * last release's hash and installed apps keep their copy.
 */

import { createHash } from 'node:crypto';
import { readManifest, type Component, type Hashes } from './components.js';

export const REUSABLE = ['framework', 'modules'] as const satisfies readonly Component[];
export type Reusable = (typeof REUSABLE)[number];

/** Where the sign hook leaves its hashes for scripts/components.mjs, in the release folder. */
export const SIGNING_RECORD = 'signing-record.json';

/** Each reusable component's hash as packed (with its signing settings) and as signed. */
export type SigningRecord = Record<Reusable, { unsigned: string; signed: string }>;

/** The hash a component is matched on: its tree as packed and the settings that sign it. */
export function unsignedHash(tree: string, settings: string): string {
  return createHash('sha256').update(JSON.stringify([tree, settings])).digest('hex');
}

/** The last release's signed components this build can use as they are: those packed from the same tree and signed the same way. */
export function reusable(previous: unknown, unsigned: Record<Reusable, string>): Array<{ component: Reusable; hash: string }> {
  const manifest = readManifest(previous);
  if (!manifest) return [];
  return REUSABLE.filter((component) => {
    const hash = manifest.unsigned?.[component];
    return !!hash && hash === unsigned[component];
  }).map((component) => ({ component, hash: manifest.components[component] }));
}

/** An osx-sign `ignore` filter for each of `roots` and everything inside it. */
export function within(roots: readonly string[]): (file: string) => boolean {
  return (file) => roots.some((root) => file === root || file.startsWith(`${root}/`));
}

/**
 * The unsigned hashes for this build's manifest: each recorded one whose
 * component is still as it was signed, so a record left by an earlier build
 * isn't published with this one.
 */
export function publishedUnsigned(record: unknown, hashes: Hashes): Partial<Hashes> {
  const entries = record as Partial<SigningRecord> | null;
  const unsigned: Partial<Hashes> = {};
  for (const component of REUSABLE) {
    const entry = entries?.[component];
    if (entry?.signed === hashes[component] && typeof entry.unsigned === 'string') unsigned[component] = entry.unsigned;
  }
  return unsigned;
}
