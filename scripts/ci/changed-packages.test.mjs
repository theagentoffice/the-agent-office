import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { PACKAGES, selectPackages } from './changed-packages.mjs';

describe('selectPackages', () => {
  it('picks nothing for a docs-only change', () => {
    assert.deepEqual(selectPackages(['README.md', 'docs/setup.md', 'notes/plan.md']), []);
  });

  it('picks each package a change touches, once, in a fixed order', () => {
    const files = ['packages/ui/src/a.ts', 'packages/server/src/b.ts', 'packages/ui/src/c.ts', 'packages/extension/src/d.ts'];
    assert.deepEqual(selectPackages(files), ['server', 'ui', 'extension']);
  });

  it('checks the server for the approval policy, which its tests read', () => {
    assert.deepEqual(selectPackages(['APPROVAL_POLICY.md']), ['server']);
  });

  it('picks every package when a shared file changes', () => {
    for (const file of ['package.json', 'package-lock.json', 'tsconfig.base.json', 'eslint.config.mjs', '.github/workflows/ci.yml']) {
      assert.deepEqual(selectPackages([file, 'README.md']), PACKAGES, file);
    }
  });

  it('ignores a package.json inside a package and folders that are not packages', () => {
    assert.deepEqual(selectPackages(['packages/ui/package.json']), ['ui']);
    assert.deepEqual(selectPackages(['packages/web/index.ts', 'video/src/a.ts']), []);
  });
});
