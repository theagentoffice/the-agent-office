import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { expect, test } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const NO_WORKER = 'no-such-worker';
const NO_REPO = 'That worker has no repo to save secrets for.';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const DB = join(HOME, 'accounts', USER_ID, 'office.db');
const WORKER = 'qa-secrets-worker';
const REPO = '/qa/secrets-repo';
const worker = (name: string) => `/api/agents/${WORKER}/secrets${name ? `/${name}` : ''}`;

const call = async (method: string, path: string, body?: unknown, token = readFileSync(join(HOME, 'session-token'), 'utf8').trim()) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as { error?: string } };
};

// Issue #599: "A worker's repo's saved secrets for check_api. Names only."
test.describe('check_api saved secrets', () => {
  test('listing, saving or removing a secret for a worker with no repo is refused with "That worker has no repo to save secrets for."', async () => {
    expect(await call('GET', `/api/agents/${NO_WORKER}/secrets`)).toEqual({ status: 404, body: { error: NO_REPO } });
    expect(await call('PUT', `/api/agents/${NO_WORKER}/secrets/API_KEY`, { value: 'x' })).toEqual({ status: 404, body: { error: NO_REPO } });
    expect(await call('DELETE', `/api/agents/${NO_WORKER}/secrets/API_KEY`)).toEqual({ status: 404, body: { error: NO_REPO } });
  });

  test('a secrets request with a wrong session token is refused, and one with no token too', async () => {
    expect((await call('GET', `/api/agents/${NO_WORKER}/secrets`, undefined, 'wrong')).status).toBe(401);
    expect((await call('PUT', `/api/agents/${NO_WORKER}/secrets/API_KEY`, { value: 'x' }, 'wrong')).status).toBe(401);
    expect((await call('DELETE', `/api/agents/${NO_WORKER}/secrets/API_KEY`, undefined, '')).status).toBe(401);
  });
});

test('a receipt\'s Run again on a worker who is not in the office is refused', async () => {
  const refused = await call('POST', `/api/agents/${NO_WORKER}/receipts/1/run`);
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(refused.body.error).toBeTruthy();
});

// The start-work card's permission pick: "permission must be ask, standard or auto."
test('starting work with a permission that is not ask, standard or auto is refused with "permission must be ask, standard or auto."', async () => {
  for (const permission of ['everything', 5, '']) {
    expect(await call('POST', `/api/agents/${NO_WORKER}/start`, { approve: true, permission })).toEqual({ status: 400, body: { error: 'permission must be ask, standard or auto.' } });
  }
});

test('starting work with no approve is still refused with "approve is required."', async () => {
  expect(await call('POST', `/api/agents/${NO_WORKER}/start`, { permission: 'auto' })).toEqual({ status: 400, body: { error: 'approve is required.' } });
});

// A worker on a repo is put straight into the signed-in account's database: hiring one would start a real coding agent.
test.describe('check_api saved secrets, for a worker on a repo', () => {
  test.beforeAll(async () => {
    await call('POST', '/api/account', { userId: USER_ID });
    const db = new Database(DB);
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at, ended_at)
       VALUES (?, 'qa:secrets', 'QA', 0, 'idle', ?, '', '', '2026-01-01T00:00:00Z', '2026-01-01T00:00:01Z')`,
    ).run(WORKER, REPO);
    db.close();
  });

  test.afterAll(() => {
    const db = new Database(DB);
    db.prepare('DELETE FROM agents WHERE id = ?').run(WORKER);
    db.close();
  });

  test('a repo with nothing saved lists no names, and saving is available', async () => {
    const listed = await fetch(`${BASE}${worker('')}`, { headers: { 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() } });
    expect(listed.status).toBe(200);
    expect(await listed.json()).toEqual({ available: true, names: [] });
  });

  test('a saved value gives back its name only, never the value; saving again replaces it; removing takes it away', async () => {
    const token = readFileSync(join(HOME, 'session-token'), 'utf8').trim();
    const raw = async (method: string, path: string, body?: unknown) => {
      const r = await fetch(`${BASE}${path}`, { method, headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': token }, body: body === undefined ? undefined : JSON.stringify(body) });
      return { status: r.status, text: await r.text() };
    };
    const first = await raw('PUT', worker('QA_KEY'), { value: 'hunter2-first' });
    expect(first.status).toBe(200);
    expect(JSON.parse(first.text)).toEqual({ available: true, names: ['QA_KEY'] });
    expect(first.text).not.toContain('hunter2');

    const second = await raw('PUT', worker('A_KEY'), { value: 'hunter2-second' });
    expect(JSON.parse(second.text).names).toEqual(['A_KEY', 'QA_KEY']);

    const replaced = await raw('PUT', worker('QA_KEY'), { value: 'hunter2-third' });
    expect(JSON.parse(replaced.text).names).toEqual(['A_KEY', 'QA_KEY']);
    expect((await raw('GET', worker(''))).text).not.toContain('hunter2');

    expect(JSON.parse((await raw('DELETE', worker('QA_KEY'))).text).names).toEqual(['A_KEY']);
    expect(JSON.parse((await raw('DELETE', worker('A_KEY'))).text).names).toEqual([]);
  });

  test('removing a secret that is not saved is refused with a 404 that says "NAME isn\'t saved."', async () => {
    expect(await call('DELETE', worker('NOT_SAVED'))).toEqual({ status: 404, body: { error: "NOT_SAVED isn't saved." } });
  });

  test('a value that is missing, not text or only spaces is refused with "Type the value to save."', async () => {
    for (const body of [{}, { value: 5 }, { value: '   ' }]) {
      expect(await call('PUT', worker('QA_KEY'), body)).toEqual({ status: 400, body: { error: 'Type the value to save.' } });
    }
  });

  test('a name with a space or a leading digit is refused with "A name is letters, digits and _, and starts with a letter or _."', async () => {
    for (const name of ['has%20space', '1starts_with_digit']) {
      expect(await call('PUT', worker(name), { value: 'x' })).toEqual({ status: 400, body: { error: 'A name is letters, digits and _, and starts with a letter or _.' } });
    }
  });

  test('a value over 10,000 characters is refused with "A value is at most 10,000 characters."', async () => {
    expect(await call('PUT', worker('QA_KEY'), { value: 'x'.repeat(10_001) })).toEqual({ status: 400, body: { error: 'A value is at most 10,000 characters.' } });
  });
});
