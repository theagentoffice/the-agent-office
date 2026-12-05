import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { exampleManifest } from '../scene/test-manifest.js';
import { RETRY_AFTER_MS, cachedManifest, forgetOffice, officeManifest, setOfficeClock, setOfficeFetcher } from './offices.js';

afterEach(() => setOfficeFetcher(null));

describe('the manifest cache', () => {
  it('fetches an office once and keeps it', async () => {
    let calls = 0;
    setOfficeFetcher(async () => (calls++, exampleManifest()));
    assert.equal(cachedManifest('below-deck', 'v1'), undefined);
    const first = await officeManifest('below-deck', 'v1');
    const second = await officeManifest('below-deck', 'v1');
    assert.equal(first?.name, 'Below Deck');
    assert.equal(second, first);
    assert.equal(calls, 1);
    assert.equal(cachedManifest('below-deck', 'v1'), first);
  });

  it('fetches it again when the list says the office changed', async () => {
    let calls = 0;
    setOfficeFetcher(async () => ({ ...exampleManifest(), name: `Version ${++calls}` }));
    assert.equal((await officeManifest('below-deck', 'v1'))?.name, 'Version 1');
    assert.equal(cachedManifest('below-deck', 'v2'), undefined, 'the old one is not good for the new time');
    assert.equal((await officeManifest('below-deck', 'v2'))?.name, 'Version 2');
  });

  it('is null for a manifest that fails the contract, so the room falls back to the office', async () => {
    setOfficeFetcher(async () => ({ ...exampleManifest(), base: 'castle' }));
    assert.equal(await officeManifest('below-deck', 'v1'), null);
    setOfficeFetcher(async () => ({ not: 'a manifest' }));
    assert.equal(await officeManifest('other', 'v1'), null);
  });

  it('is null for an office the server cannot find, and asks again only after a while', async () => {
    let calls = 0;
    let now = 1_000;
    setOfficeClock(() => now);
    setOfficeFetcher(async () => {
      calls++;
      throw new Error('404');
    });
    setOfficeClock(() => now);
    assert.equal(await officeManifest('gone-one', 'v1'), null);
    assert.equal(await officeManifest('gone-one', 'v1'), null);
    assert.equal(cachedManifest('gone-one', 'v1'), null, 'known to be missing, so a redraw does not ask again');
    assert.equal(calls, 1);
    now += RETRY_AFTER_MS;
    assert.equal(cachedManifest('gone-one', 'v1'), undefined);
    assert.equal(await officeManifest('gone-one', 'v1'), null);
    assert.equal(calls, 2);
  });

  it('forgets an office that is deleted', async () => {
    setOfficeFetcher(async () => exampleManifest());
    await officeManifest('below-deck', 'v1');
    forgetOffice('below-deck');
    assert.equal(cachedManifest('below-deck', 'v1'), undefined);
  });
});
