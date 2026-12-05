import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, describe, it } from 'node:test';
import type { FastifyInstance } from 'fastify';
import type { OfficeManifest, OfficeSummary } from '../protocol.js';

// The state folder is read once on import, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-office-routes-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('../http/server.js');
const { SESSION_HEADER } = await import('../session.js');
const { OfficeService } = await import('./service.js');
const { OfficeStore } = await import('./store.js');

const here = dirname(fileURLToPath(import.meta.url));
const example = JSON.parse(readFileSync(join(here, '..', 'skills', 'builtin', 'office-designer', 'example.json'), 'utf8')) as OfficeManifest;
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==', 'base64');
const token = 'test-token';

describe('the office routes', () => {
  let app: FastifyInstance;
  const bus = new EventBus();
  const store = new OfficeStore();
  // No designer: generating is "not available here", which is enough to see the route and its error shape.
  const offices = new OfficeService(bus, null, () => 'claude', store);
  // The spaces drawn in a style a deletion takes away, as the office switches them back.
  const restyled: Array<[string, string]> = [];

  before(async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus,
      game: {} as never,
      agents: { restyleSpaces: (from: string, to: string) => void restyled.push([from, to]) } as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
      offices,
    });
  });
  after(async () => {
    await app.close();
    rmSync(home, { recursive: true, force: true });
  });

  const call = (method: 'GET' | 'POST' | 'PUT' | 'DELETE', url: string, body?: unknown) =>
    app.inject({
      method,
      url,
      headers: { [SESSION_HEADER]: token, ...(body !== undefined ? { 'content-type': 'application/json' } : {}) },
      ...(body !== undefined ? { payload: JSON.stringify(body) } : {}),
    });

  it('needs the session token like the rest of the API', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/offices' });
    assert.equal(res.statusCode, 401);
  });

  it('installs, lists, fetches, publishes, thumbnails and deletes an office', async () => {
    let res = await call('POST', '/api/offices/install', { listingId: 'cozy-cabin-1', creator: 'ada', manifest: example });
    assert.equal(res.statusCode, 200, res.body);
    const summary = (res.json() as { summary: OfficeSummary }).summary;
    assert.equal(summary.source.kind, 'installed');

    res = await call('GET', '/api/offices');
    assert.deepEqual((res.json() as { offices: OfficeSummary[] }).offices.map((o) => o.id), [summary.id]);
    assert.deepEqual((res.json() as { generations: unknown[] }).generations, []);

    res = await call('GET', `/api/offices/${summary.id}`);
    assert.equal(res.statusCode, 200);
    assert.equal((res.json() as { manifest: OfficeManifest }).manifest.name, example.name);
    assert.equal((res.json() as { brief: unknown }).brief, null);

    res = await call('GET', `/api/offices/${summary.id}/thumbnail`);
    assert.equal(res.statusCode, 404);

    res = await call('PUT', `/api/offices/${summary.id}/thumbnail`, { dataUrl: `data:image/png;base64,${PNG.toString('base64')}` });
    assert.equal(res.statusCode, 200, res.body);
    res = await call('GET', `/api/offices/${summary.id}/thumbnail`);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['content-type'], 'image/png');
    assert.equal(res.headers['cache-control'], 'no-cache');
    assert.deepEqual(res.rawPayload, PNG);

    res = await call('PUT', `/api/offices/${summary.id}/thumbnail`, { dataUrl: 'data:image/jpeg;base64,AAAA' });
    assert.equal(res.statusCode, 400);

    res = await call('POST', `/api/offices/${summary.id}/published`, { listingId: 'cozy-cabin-1' });
    assert.equal((res.json() as { summary: OfficeSummary }).summary.listingId, 'cozy-cabin-1');
    res = await call('POST', `/api/offices/${summary.id}/published`, { listingId: null });
    assert.equal((res.json() as { summary: OfficeSummary }).summary.listingId, null);

    res = await call('DELETE', `/api/offices/${summary.id}`);
    assert.equal(res.statusCode, 200);
    // A space drawn in it goes back to the office.
    assert.deepEqual(restyled, [[`user:${summary.id}`, 'office']]);
    res = await call('DELETE', `/api/offices/${summary.id}`);
    assert.equal(res.statusCode, 404);
    res = await call('GET', `/api/offices/${summary.id}`);
    assert.equal(res.statusCode, 404);
  });

  it('answers bad input with 400 and the contract errors, and unknown ids with 404', async () => {
    let res = await call('POST', '/api/offices/install', { listingId: 'cozy-cabin-1', creator: 'ada', manifest: { ...example, base: 'moon' } });
    assert.equal(res.statusCode, 400);
    assert.ok((res.json() as { errors: string[] }).errors.some((e) => e.startsWith('manifest.base')));

    res = await call('GET', '/api/offices/../etc');
    assert.notEqual(res.statusCode, 200);
    res = await call('GET', '/api/offices/Not%20An%20Id');
    assert.equal(res.statusCode, 404);
    res = await call('DELETE', '/api/offices/generations/g-nothing');
    assert.equal(res.statusCode, 404);
    res = await call('POST', '/api/offices/details', { prompt: '' });
    assert.equal(res.statusCode, 400);
    res = await call('POST', '/api/offices/generate', { brief: { prompt: 'x', details: {} } });
    assert.equal(res.statusCode, 400);
  });

  it('takes a thumbnail bigger than the default body limit, but not an absurd one', async () => {
    const { id } = store.save({ manifest: example, brief: null, source: { kind: 'generated' } });
    // About 1 MB of JSON: over Fastify's 1 MB default, under the route's own limit.
    const big = Buffer.concat([PNG, Buffer.alloc(700 * 1024)]);
    let res = await call('PUT', `/api/offices/${id}/thumbnail`, { dataUrl: `data:image/png;base64,${big.toString('base64')}` });
    assert.equal(res.statusCode, 200, res.body);
    const huge = Buffer.concat([PNG, Buffer.alloc(1200 * 1024)]);
    res = await call('PUT', `/api/offices/${id}/thumbnail`, { dataUrl: `data:image/png;base64,${huge.toString('base64')}` });
    assert.equal(res.statusCode, 413);
    store.delete(id);
  });
});

describe('signing in while a designer is working', () => {
  let app: FastifyInstance;
  let moved = true;
  const bus = new EventBus();
  // A designer that never finishes its turn, so the build stays running.
  const designer = async () => ({
    workdir: join(home, 'designer'),
    chatId: null,
    ask: () => new Promise<string>(() => undefined),
    onActivity: () => undefined,
    close: async () => undefined,
  });
  const offices = new OfficeService(bus, designer, () => 'claude', new OfficeStore());
  const userId = '11111111-1111-4111-8111-111111111111';

  before(async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.port = 0;
    app = await buildServer({
      cfg,
      repos: new Repositories(openDb(':memory:')),
      bus,
      game: {} as never,
      agents: {} as never,
      pollers: [],
      factory: {} as never,
      factoryPoller: {} as never,
      token,
      health: () => ({}) as never,
      offices,
      switchAccount: async () => moved,
    });
  });
  after(() => app.close());

  const post = (url: string, body: unknown) =>
    app.inject({ method: 'POST', url, headers: { [SESSION_HEADER]: token, 'content-type': 'application/json' }, payload: JSON.stringify(body) });

  it('keeps the generation on a reload, and drops it only when the account changes', async () => {
    const brief = { prompt: 'a pirate ship', details: { theme: 'Pirates', scene: '', people: '', decor: '', notes: '', style: 'cozy' } };
    const made = await post('/api/offices/generate', { brief });
    assert.equal(made.statusCode, 200, made.body);
    assert.equal(offices.listGenerations().length, 1);
    const id = offices.listGenerations()[0]!.id;
    const log = await app.inject({ method: 'GET', url: `/api/offices/generations/${id}/log`, headers: { [SESSION_HEADER]: token } });
    assert.equal(log.statusCode, 200, log.body);
    assert.match((JSON.parse(log.body) as { entries: Array<{ text: string }> }).entries[0]!.text, /Starting the designer on Claude Code/);
    const resume = await post(`/api/offices/generations/${id}/resume`, {});
    assert.equal(resume.statusCode, 409);
    assert.match(resume.body, /cannot be resumed/);
    assert.equal((await post('/api/offices/generations/g-nope/resume', {})).statusCode, 404);

    // The page signs in again on every load. The office is still on that account, so the designer keeps working for it.
    moved = false;
    assert.equal((await post('/api/account', { userId })).statusCode, 200);
    assert.equal(offices.listGenerations().length, 1);

    moved = true;
    assert.equal((await post('/api/account', { userId })).statusCode, 200);
    assert.equal(offices.listGenerations().length, 0);
  });
});
