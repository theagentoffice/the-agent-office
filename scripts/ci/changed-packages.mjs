#!/usr/bin/env node
// Picks the packages CI checks, from the files a PR changes.
// `node scripts/ci/changed-packages.mjs <base> <head>` checks what changed between them;
// with no arguments (a push to main) it picks every package.
// Writes `packages=<json list>` to $GITHUB_OUTPUT when set, otherwise prints the list.

import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const PACKAGES = ['server', 'ui', 'desktop', 'extension'];

// Files every package depends on: changing one checks everything.
const SHARED = ['package.json', 'package-lock.json', 'tsconfig.base.json', 'eslint.config.mjs', '.github/workflows/ci.yml'];

export function selectPackages(files) {
  if (files.some((file) => SHARED.includes(file))) return [...PACKAGES];
  const picked = new Set();
  for (const file of files) {
    const name = file.match(/^packages\/([^/]+)\//)?.[1];
    if (PACKAGES.includes(name)) picked.add(name);
    // The approval policy's tests live in packages/server.
    if (file === 'APPROVAL_POLICY.md') picked.add('server');
  }
  return PACKAGES.filter((name) => picked.has(name));
}

function changedFiles(base, head) {
  const out = execFileSync('git', ['diff', '--name-only', `${base}...${head}`], { encoding: 'utf8' });
  return out.split('\n').filter(Boolean);
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [base, head] = process.argv.slice(2);
  const packages = base && head ? selectPackages(changedFiles(base, head)) : [...PACKAGES];
  const line = `packages=${JSON.stringify(packages)}`;
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${line}\n`);
  console.log(line);
}
