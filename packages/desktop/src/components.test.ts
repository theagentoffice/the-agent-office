import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';
import { componentAsset, componentPaths, hashComponents, planUpdate, type Asset, type Hashes } from './components.js';

const scratch = mkdtempSync(join(tmpdir(), 'ao-components-'));
after(() => rmSync(scratch, { recursive: true, force: true }));

let bundles = 0;
/** A small bundle laid out like the real one; `edit` changes it before it's returned. */
function bundle(edit?: (root: string) => void): string {
  const root = join(scratch, `${bundles++}`, 'The Agent Office.app');
  const files: Record<string, string> = {
    'Contents/Info.plist': '<plist>0.6.13</plist>',
    'Contents/MacOS/The Agent Office': 'binary',
    'Contents/_CodeSignature/CodeResources': 'signature',
    'Contents/Frameworks/Electron Framework.framework/Versions/A/Electron Framework': 'electron',
    'Contents/Frameworks/Mantle.framework/Versions/A/Mantle': 'mantle',
    'Contents/Frameworks/The Agent Office Helper.app/Contents/Info.plist': '<plist>0.6.13</plist>',
    'Contents/Resources/icon.icns': 'icon',
    'Contents/Resources/app/main.js': 'main',
    'Contents/Resources/app/server/dist/index.js': 'server',
    'Contents/Resources/app/node_modules/zod/index.js': 'zod',
    'Contents/Resources/app/node_modules/.bin/tool': 'tool',
  };
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content);
  }
  chmodSync(join(root, 'Contents/MacOS/The Agent Office'), 0o755);
  symlinkSync('Versions/A/Electron Framework', join(root, 'Contents/Frameworks/Electron Framework.framework/Electron Framework'));
  edit?.(root);
  return root;
}

async function hashes(root: string): Promise<Hashes> {
  return (await hashComponents(root)).hashes;
}

describe('the bundle split', () => {
  it('puts Electron in framework, node_modules in modules, and the rest, Helpers included, in app', async () => {
    assert.deepEqual(await componentPaths(bundle()), {
      framework: ['Contents/Frameworks/Electron Framework.framework', 'Contents/Frameworks/Mantle.framework'],
      modules: ['Contents/Resources/app/node_modules'],
      app: [
        'Contents/Frameworks/The Agent Office Helper.app',
        'Contents/Info.plist',
        'Contents/MacOS',
        'Contents/Resources/app/main.js',
        'Contents/Resources/app/server',
        'Contents/Resources/icon.icns',
        'Contents/_CodeSignature',
      ],
    });
  });
});

describe('a component hash', () => {
  it('is the same for the same contents, wherever the bundle is', async () => {
    const first = await hashes(bundle());
    assert.deepEqual(await hashes(bundle()), first);
    for (const hash of Object.values(first)) assert.match(hash, /^[0-9a-f]{64}$/);
    assert.equal(new Set(Object.values(first)).size, 3);
  });

  it('changes only for the component whose file content changed', async () => {
    const base = await hashes(bundle());
    const app = await hashes(bundle((root) => writeFileSync(join(root, 'Contents/Resources/app/main.js'), 'main v2')));
    assert.notEqual(app.app, base.app);
    assert.equal(app.modules, base.modules);
    assert.equal(app.framework, base.framework);

    const modules = await hashes(bundle((root) => writeFileSync(join(root, 'Contents/Resources/app/node_modules/zod/index.js'), 'zod v2')));
    assert.notEqual(modules.modules, base.modules);
    assert.equal(modules.app, base.app);
    assert.equal(modules.framework, base.framework);

    const helper = await hashes(bundle((root) => writeFileSync(join(root, 'Contents/Frameworks/The Agent Office Helper.app/Contents/Info.plist'), '<plist>0.6.14</plist>')));
    assert.notEqual(helper.app, base.app);
    assert.equal(helper.framework, base.framework);
  });

  it('counts added files and empty folders', async () => {
    const base = await hashes(bundle());
    const added = await hashes(bundle((root) => writeFileSync(join(root, 'Contents/Resources/app/node_modules/zod/extra.js'), '')));
    assert.notEqual(added.modules, base.modules);
    const empty = await hashes(bundle((root) => mkdirSync(join(root, 'Contents/Resources/app/node_modules/empty'))));
    assert.notEqual(empty.modules, base.modules);
  });

  it('counts the exec bit but not the other mode bits', async () => {
    const base = await hashes(bundle());
    const plain = await hashes(bundle((root) => chmodSync(join(root, 'Contents/MacOS/The Agent Office'), 0o644)));
    assert.notEqual(plain.app, base.app);
    const readOnly = await hashes(bundle((root) => chmodSync(join(root, 'Contents/MacOS/The Agent Office'), 0o555)));
    assert.equal(readOnly.app, base.app);
  });

  it('counts a symlink by its target, not as the file it points at', async () => {
    const base = await hashes(bundle());
    const retargeted = await hashes(
      bundle((root) => {
        const link = join(root, 'Contents/Frameworks/Electron Framework.framework/Electron Framework');
        rmSync(link);
        symlinkSync('Versions/B/Electron Framework', link);
      }),
    );
    assert.notEqual(retargeted.framework, base.framework);
    const copied = await hashes(
      bundle((root) => {
        const link = join(root, 'Contents/Frameworks/Electron Framework.framework/Electron Framework');
        rmSync(link);
        writeFileSync(link, 'electron');
      }),
    );
    assert.notEqual(copied.framework, base.framework);
  });
});

describe('planning an update', () => {
  const H = (c: string) => c.repeat(64);
  const installed: Hashes = { framework: H('a'), modules: H('b'), app: H('c') };
  const manifest = (components: Partial<Hashes>, version = '0.6.14') => ({ version, components: { ...installed, ...components } });
  const assetsFor = (components: Hashes) =>
    new Map<string, Asset>(Object.entries(components).map(([component, hash]) => [componentAsset(component as keyof Hashes, hash), { url: `https://x/${component}.zip`, size: 10 }]));

  it('downloads only what changed and clones the rest', () => {
    const next = manifest({ app: H('d') });
    assert.deepEqual(planUpdate(next, '0.6.14', installed, assetsFor(next.components)), {
      expected: next.components,
      clone: ['framework', 'modules'],
      download: [{ component: 'app', asset: { url: 'https://x/app.zip', size: 10 } }],
    });
  });

  it('downloads app and modules, not framework, on a dependency bump', () => {
    const next = manifest({ modules: H('e'), app: H('d') });
    const plan = planUpdate(next, '0.6.14', installed, assetsFor(next.components));
    assert.deepEqual(plan?.clone, ['framework']);
    assert.deepEqual(plan?.download.map((d) => d.component), ['modules', 'app']);
  });

  it('downloads everything when the installed hashes are unknown', () => {
    const next = manifest({ app: H('d') });
    assert.deepEqual(planUpdate(next, '0.6.14', null, assetsFor(next.components))?.download.map((d) => d.component), ['framework', 'modules', 'app']);
  });

  it('needs no zip for a component it clones', () => {
    const next = manifest({ app: H('d') });
    const assets = new Map([[componentAsset('app', H('d')), { url: 'https://x/app.zip', size: 10 }]]);
    assert.deepEqual(planUpdate(next, '0.6.14', installed, assets)?.clone, ['framework', 'modules']);
  });

  it('gives up when a changed component has no zip', () => {
    const next = manifest({ modules: H('e'), app: H('d') });
    const assets = assetsFor(next.components);
    assets.delete(componentAsset('modules', H('e')));
    assert.equal(planUpdate(next, '0.6.14', installed, assets), null);
  });

  it('gives up without a usable manifest for this version', () => {
    const next = manifest({ app: H('d') });
    const assets = assetsFor(next.components);
    for (const body of [null, undefined, 'manifest', {}, { version: '0.6.14' }, manifest({ app: H('d') }, '0.6.15')]) {
      assert.equal(planUpdate(body, '0.6.14', installed, assets), null, JSON.stringify(body));
    }
    assert.equal(planUpdate(manifest({ app: 'D'.repeat(64) }), '0.6.14', installed, assets), null);
    assert.equal(planUpdate(manifest({ app: '../../evil' }), '0.6.14', installed, assets), null);
    assert.equal(planUpdate({ version: '0.6.14', components: { framework: H('a'), app: H('d') } }, '0.6.14', installed, assets), null);
  });
});
