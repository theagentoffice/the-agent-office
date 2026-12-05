import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { canReplace, replaceApp } from './replace.js';

const scratch = mkdtempSync(join(tmpdir(), 'ao-replace-'));
after(() => {
  execFileSync('chmod', ['-R', 'u+w', scratch]);
  rmSync(scratch, { recursive: true, force: true });
});

let installs = 0;
/** An installed app in its own Applications folder, and a new version put together in a work folder. */
function install(): { apps: string; bundle: string; work: string; fresh: string } {
  const root = join(scratch, `${installs++}`);
  const apps = join(root, 'Applications');
  const bundle = join(apps, 'The Agent Office.app');
  const work = join(root, 'work');
  const fresh = join(work, 'The Agent Office.app');
  const put = (app: string, plist: string) => {
    mkdirSync(join(app, 'Contents', 'MacOS'), { recursive: true });
    writeFileSync(join(app, 'Contents', 'Info.plist'), plist);
  };
  put(bundle, '0.6.30');
  put(fresh, '0.6.33');
  return { apps, bundle, work, fresh };
}

const version = (bundle: string) => readFileSync(join(bundle, 'Contents', 'Info.plist'), 'utf8');

describe('replacing the installed app', () => {
  it('swaps its Contents when only the bundle is writable, as for a standard account in /Applications', async () => {
    const { apps, bundle, work, fresh } = install();
    chmodSync(apps, 0o555);
    assert.equal(canReplace(bundle, work), true);
    await replaceApp(fresh, bundle, work);
    assert.equal(version(bundle), '0.6.33');
    assert.deepEqual(readdirSync(bundle), ['Contents']);
    assert.equal(readFileSync(join(work, 'Contents.old', 'Info.plist'), 'utf8'), '0.6.30');
    assert.equal(existsSync(`${bundle}.old`), false);
  });

  it('renames the whole bundle when it can only write the folder the bundle is in', async () => {
    const { bundle, work, fresh } = install();
    chmodSync(bundle, 0o555);
    assert.equal(canReplace(bundle, work), true);
    await replaceApp(fresh, bundle, work);
    assert.equal(version(bundle), '0.6.33');
    assert.equal(version(`${bundle}.old`), '0.6.30');
  });

  it("can't when it can write neither the bundle nor its folder, so the update is downloaded by hand", () => {
    const { apps, bundle, work } = install();
    chmodSync(bundle, 0o555);
    chmodSync(apps, 0o555);
    assert.equal(canReplace(bundle, work), false);
  });

  it("can't swap Contents it can't write", () => {
    const { apps, bundle, work } = install();
    chmodSync(join(bundle, 'Contents'), 0o555);
    chmodSync(apps, 0o555);
    assert.equal(canReplace(bundle, work), false);
  });

  it('puts the old Contents back when the new ones fail to move in', async () => {
    const { bundle, work, fresh } = install();
    rmSync(join(fresh, 'Contents'), { recursive: true });
    await assert.rejects(replaceApp(fresh, bundle, work));
    assert.equal(version(bundle), '0.6.30');
    assert.deepEqual(readdirSync(bundle), ['Contents']);
  });
});
