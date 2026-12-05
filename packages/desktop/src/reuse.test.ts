import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Hashes } from './components.js';
import { publishedUnsigned, reusable, unsignedHash, within, type SigningRecord } from './reuse.js';

const H = (c: string) => c.repeat(64);

describe('an unsigned hash', () => {
  it('changes with the packed tree and with the signing settings', () => {
    const base = unsignedHash(H('a'), H('s'));
    assert.match(base, /^[0-9a-f]{64}$/);
    assert.equal(unsignedHash(H('a'), H('s')), base);
    assert.notEqual(unsignedHash(H('b'), H('s')), base);
    assert.notEqual(unsignedHash(H('a'), H('t')), base);
  });
});

describe('what a build reuses from the last release', () => {
  const unsigned = { framework: H('1'), modules: H('2') };
  const last = (fields: object = {}) => ({
    version: '0.6.33',
    components: { framework: H('a'), modules: H('b'), app: H('c') },
    unsigned,
    ...fields,
  });

  it('takes the signed hash of each component packed and signed the same way', () => {
    assert.deepEqual(reusable(last(), unsigned), [
      { component: 'framework', hash: H('a') },
      { component: 'modules', hash: H('b') },
    ]);
  });

  it('signs afresh a component whose packed tree or settings changed', () => {
    assert.deepEqual(reusable(last(), { ...unsigned, modules: H('3') }), [{ component: 'framework', hash: H('a') }]);
    assert.deepEqual(reusable(last(), { framework: H('4'), modules: H('3') }), []);
  });

  it('reuses nothing from a release that recorded no unsigned hashes', () => {
    assert.deepEqual(reusable(last({ unsigned: undefined }), unsigned), []);
    assert.deepEqual(reusable(last({ unsigned: {} }), unsigned), []);
    assert.deepEqual(reusable(last({ unsigned: { framework: '' } }), { ...unsigned, framework: '' }), []);
  });

  it('never reuses app', () => {
    const withApp = last({ unsigned: { ...unsigned, app: H('5') } });
    assert.deepEqual(
      reusable(withApp, { ...unsigned, app: H('5') } as typeof unsigned).map((match) => match.component),
      ['framework', 'modules'],
    );
  });

  it('reuses nothing without a usable manifest', () => {
    for (const body of [null, undefined, 'manifest', {}, { version: '0.6.33', unsigned }, last({ components: { framework: H('a'), modules: '../evil', app: H('c') } })]) {
      assert.deepEqual(reusable(body, unsigned), [], JSON.stringify(body));
    }
  });
});

describe('the paths left unsigned', () => {
  const skip = within(['/r/App.app/Contents/Frameworks/Electron Framework.framework', '/r/App.app/Contents/Resources/app/node_modules']);

  it('are the reused components and everything inside them', () => {
    assert.equal(skip('/r/App.app/Contents/Frameworks/Electron Framework.framework'), true);
    assert.equal(skip('/r/App.app/Contents/Frameworks/Electron Framework.framework/Versions/A/Libraries/libEGL.dylib'), true);
    assert.equal(skip('/r/App.app/Contents/Resources/app/node_modules/sharp/build/sharp.node'), true);
  });

  it("aren't the folders around them or a neighbour sharing their name's start", () => {
    assert.equal(skip('/r/App.app'), false);
    assert.equal(skip('/r/App.app/Contents/Frameworks'), false);
    assert.equal(skip('/r/App.app/Contents/Frameworks/The Agent Office Helper.app/Contents/MacOS/The Agent Office Helper'), false);
    assert.equal(skip('/r/App.app/Contents/Resources/app/node_modules2/x.node'), false);
  });

  it('are none when nothing was reused', () => {
    assert.equal(within([])('/r/App.app/Contents/Resources/app/node_modules/x.node'), false);
  });
});

describe('the unsigned hashes a build publishes', () => {
  const hashes: Hashes = { framework: H('a'), modules: H('b'), app: H('c') };
  const record: SigningRecord = { framework: { unsigned: H('1'), signed: H('a') }, modules: { unsigned: H('2'), signed: H('b') } };

  it('are those recorded for the components as they are in the bundle', () => {
    assert.deepEqual(publishedUnsigned(record, hashes), { framework: H('1'), modules: H('2') });
  });

  it("leave out a record that doesn't match the bundle, as one left by an earlier build", () => {
    assert.deepEqual(publishedUnsigned(record, { ...hashes, modules: H('d') }), { framework: H('1') });
    assert.deepEqual(publishedUnsigned(record, { ...hashes, framework: H('e'), modules: H('d') }), {});
  });

  it('are none without a usable record', () => {
    for (const body of [null, undefined, 'record', {}, { framework: { signed: H('a') } }]) {
      assert.deepEqual(publishedUnsigned(body, hashes), {}, JSON.stringify(body));
    }
  });

  it('let the next build with the same packed trees reuse both components', () => {
    const manifest = { version: '0.6.33', components: hashes, unsigned: publishedUnsigned(record, hashes) };
    assert.deepEqual(reusable(manifest, { framework: H('1'), modules: H('2') }), [
      { component: 'framework', hash: H('a') },
      { component: 'modules', hash: H('b') },
    ]);
  });
});
