import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, describe, it } from 'node:test';
import { OFFICE_ID, type OfficeBrief, type OfficeManifest } from '../office-contract.js';

// The state folder is read once on import, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-offices-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { officesRoot, setActiveAccount } = await import('../config.js');
const { OfficeStore, OfficeError, officeIdFor, THUMBNAIL_MAX_BYTES } = await import('./store.js');

const here = dirname(fileURLToPath(import.meta.url));
const example = JSON.parse(readFileSync(join(here, '..', 'skills', 'builtin', 'office-designer', 'example.json'), 'utf8')) as OfficeManifest;
const brief: OfficeBrief = {
  prompt: 'A pirate ship',
  details: { theme: 'Pirates', scene: 'Below deck', people: 'Crew', decor: 'Barrels', notes: '', style: 'playful' },
};

/** A 1x1 PNG, the smallest real one. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);
const pngUrl = (bytes: Buffer = PNG) => `data:image/png;base64,${bytes.toString('base64')}`;

after(() => {
  setActiveAccount(null);
  rmSync(home, { recursive: true, force: true });
});

describe('the office store', () => {
  const store = new OfficeStore();

  it('makes ids the contract accepts, from any name', () => {
    for (const name of ['Pirate Ship', '  ', '!!!', 'Ünïcödé café', 'x'.repeat(200)]) {
      const id = officeIdFor(name);
      assert.match(id, OFFICE_ID, name);
      assert.ok(id.length <= 64);
    }
    assert.match(officeIdFor('Pirate Ship'), /^pirate-ship-[0-9a-f]{6}$/);
    assert.notEqual(officeIdFor('Same'), officeIdFor('Same'));
  });

  it('saves a generated office with its brief and lists it', () => {
    const summary = store.save({ manifest: example, brief, source: { kind: 'generated' } });
    assert.equal(summary.name, example.name);
    assert.equal(summary.source.kind, 'generated');
    assert.equal(summary.hasThumbnail, false);
    assert.equal(summary.listingId, null);
    assert.ok(existsSync(join(officesRoot(), summary.id, 'office.json')));
    assert.ok(existsSync(join(officesRoot(), summary.id, 'brief.json')));
    assert.ok(existsSync(join(officesRoot(), summary.id, 'meta.json')));

    const record = store.get(summary.id)!;
    assert.deepEqual(record.brief, brief);
    assert.equal(record.manifest.base, example.base);
    assert.deepEqual(store.list().map((o) => o.id), [summary.id]);
    store.delete(summary.id);
  });

  it('overwrites an office by id, keeping its id, listing and creation time', async () => {
    const first = store.save({ manifest: example, brief, source: { kind: 'generated' } });
    store.setListing(first.id, 'pirate-ship-listing');
    await new Promise((r) => setTimeout(r, 5));
    const second = store.save({ manifest: { ...example, name: 'Night ship' }, brief, source: { kind: 'generated' }, id: first.id });
    assert.equal(second.id, first.id);
    assert.equal(second.name, 'Night ship');
    assert.equal(second.listingId, 'pirate-ship-listing');
    assert.equal(second.createdAt, first.createdAt);
    assert.ok(second.updatedAt > first.updatedAt);
    store.delete(first.id);
  });

  it('skips a folder that no longer passes the contract, without failing the list', () => {
    const good = store.save({ manifest: example, brief: null, source: { kind: 'generated' } });
    const bad = join(officesRoot(), 'broken-office-1');
    mkdirSync(bad, { recursive: true });
    writeFileSync(join(bad, 'office.json'), JSON.stringify({ ...example, base: 'moon' }));
    mkdirSync(join(officesRoot(), 'Not An Id'), { recursive: true });
    writeFileSync(join(officesRoot(), 'stray-file'), 'x');
    assert.deepEqual(store.list().map((o) => o.id), [good.id]);
    assert.throws(() => store.need('broken-office-1'), (err: unknown) => err instanceof OfficeError && err.status === 404);
    rmSync(bad, { recursive: true, force: true });
    store.delete(good.id);
  });

  it('refuses ids that are not office ids before touching the disk', () => {
    for (const id of ['../x', 'A', 'UPPER', 'a b', '', 'x'.repeat(70)]) {
      assert.throws(() => store.get(id), (err: unknown) => err instanceof OfficeError && err.status === 404, id);
    }
    assert.equal(store.get('never-saved-office'), null);
    assert.throws(() => store.need('never-saved-office'), /No such office/);
  });

  it('keeps a thumbnail only when it is a small PNG', () => {
    const { id } = store.save({ manifest: example, brief: null, source: { kind: 'generated' } });
    assert.equal(store.thumbnailPath(id), null);
    assert.throws(() => store.setThumbnail(id, 42), /data URL/);
    assert.throws(() => store.setThumbnail(id, 'data:image/jpeg;base64,AAAA'), /PNG data URL/);
    assert.throws(() => store.setThumbnail(id, `data:image/png;base64,${Buffer.from('not a png at all').toString('base64')}`), /not a PNG/);
    const huge = Buffer.concat([PNG, Buffer.alloc(THUMBNAIL_MAX_BYTES)]);
    assert.throws(() => store.setThumbnail(id, pngUrl(huge)), /too big/);

    const summary = store.setThumbnail(id, pngUrl());
    assert.equal(summary.hasThumbnail, true);
    assert.deepEqual(readFileSync(store.thumbnailPath(id)!), PNG);
    store.delete(id);
  });

  it('installs a listing once: reinstalling overwrites the same office', () => {
    const source = { kind: 'installed' as const, listingId: 'cozy-cabin-abc', creator: 'ada', installedAt: new Date().toISOString() };
    const first = store.save({ manifest: example, brief: null, source });
    assert.equal(store.findInstalled('cozy-cabin-abc')?.id, first.id);
    const again = store.save({ manifest: { ...example, name: 'Cabin v2' }, brief: null, source, id: first.id });
    assert.equal(again.id, first.id);
    assert.equal(again.name, 'Cabin v2');
    assert.equal(store.get(first.id)!.brief, null);
    assert.equal(store.list().length, 1);
    store.delete(first.id);
  });

  it('records and clears the listing an office was published as', () => {
    const { id } = store.save({ manifest: example, brief, source: { kind: 'generated' } });
    assert.equal(store.setListing(id, 'pirate-ship-xyz').listingId, 'pirate-ship-xyz');
    assert.equal(store.setListing(id, null).listingId, null);
    assert.throws(() => store.setListing(id, 'Bad Id'), /listing id or null/);
    assert.throws(() => store.setListing('missing-office', 'ok-id'), /No such office/);
    store.delete(id);
  });

  it('refuses a manifest outside the contract', () => {
    assert.throws(
      () => store.save({ manifest: { ...example, looks: [] } as OfficeManifest, brief: null, source: { kind: 'generated' } }),
      (err: unknown) => err instanceof OfficeError && err.status === 400 && err.errors.some((e) => e.includes('manifest.looks')),
    );
    assert.equal(store.list().length, 0);
  });

  it('deletes an office, and says so when there was none', () => {
    const { id } = store.save({ manifest: example, brief: null, source: { kind: 'generated' } });
    assert.equal(store.delete(id), true);
    assert.equal(store.delete(id), false);
    assert.equal(existsSync(join(officesRoot(), id)), false);
  });

  it('follows the signed-in account', () => {
    const shared = store.save({ manifest: example, brief: null, source: { kind: 'generated' } });
    setActiveAccount('user-b');
    assert.equal(store.list().length, 0);
    assert.equal(store.get(shared.id), null);
    setActiveAccount(null);
    assert.equal(store.list().length, 1);
    store.delete(shared.id);
  });
});
