import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import BetterSqlite3 from 'better-sqlite3';
import { expect, test } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const WORKER = 'qa-no-worktree-worker';

const call = async (method: string, path: string, body?: unknown, token = readFileSync(join(HOME, 'session-token'), 'utf8').trim()) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { 'content-type': 'application/json', 'x-agent-office-token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as Record<string, unknown> };
};

// The office keeps its workers in this database, and reads them from it on every request, so a worker
// with no folder of its own (the case ASK-275 adds) can stand in without a coding agent signed in.
const scratchDb = (): BetterSqlite3.Database => {
  const accountDb = join(HOME, 'accounts', USER_ID, 'office.db');
  return new BetterSqlite3(existsSync(accountDb) ? accountDb : join(HOME, 'office.db'));
};

const seedWorker = (): void => {
  const db = scratchDb();
  db.prepare(
    `INSERT OR REPLACE INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at)
     VALUES (?, 'QA-1', 'Quinn', 1, 'idle', '', '', '', ?)`,
  ).run(WORKER, new Date().toISOString());
  db.close();
};

test.beforeAll(async () => {
  await call('POST', '/api/account', { userId: USER_ID });
  seedWorker();
});

// The office is shared with the specs after this one, which count its workers and desks, so the stand-in leaves with it.
test.afterAll(() => {
  const db = scratchDb();
  db.prepare('DELETE FROM agents WHERE id = ?').run(WORKER);
  db.close();
});

// e598a2b4 (ASK-275): "POST /api/agents/:id/preview/open opens any http(s) page with nothing run locally; it counts as running."
// and "Addresses with a user name or password are refused." Neither says what the refusal reads. ari-home chose to keep checking only the 400 and that the message names the url, not its exact wording.
const refused = async (body: unknown, why: string): Promise<void> => {
  const answer = await call('POST', `/api/agents/${WORKER}/preview/open`, body);
  expect(answer.status, why).toBe(400);
  expect(String(answer.body.error), why).toMatch(/url/);
  // e598a2b4: "never repeat a refused address that has a user name or password in it."
  const said = JSON.stringify(answer.body);
  expect(said, why).not.toContain('secret');
  expect(said, why).not.toContain('me:');
  expect(said, why).not.toContain('example.com');
};

test.describe('Preview: open any page', () => {
  test('a worker with no folder of its own opens an https page, which counts as running with that address', async () => {
    const opened = await call('POST', `/api/agents/${WORKER}/preview/open`, { url: 'https://example.com/docs' });
    expect(opened.status).toBe(200);
    expect(opened.body).toMatchObject({ status: 'running', url: 'https://example.com/docs' });
    expect((await call('POST', `/api/agents/${WORKER}/preview/stop`, {})).status).toBe(200);
  });

  test('an http page opens too', async () => {
    expect((await call('POST', `/api/agents/${WORKER}/preview/open`, { url: 'http://example.com/' })).body).toMatchObject({ status: 'running', url: 'http://example.com/' });
    await call('POST', `/api/agents/${WORKER}/preview/stop`, {});
  });

  test('an address that is not http or https, has a user name or password, or is not an address is refused', async () => {
    for (const url of ['ftp://example.com', 'file:///etc/passwd', 'https://me:secret@example.com', 'https://me@example.com', 'not an address', '', 42, null]) {
      await refused({ url }, JSON.stringify(url));
    }
    await refused({}, 'no url');
  });

  test('a worker who is not in the office is refused with a 404', async () => {
    expect((await call('POST', '/api/agents/no-such-worker/preview/open', { url: 'https://example.com' })).status).toBe(404);
  });

  test('a wrong session token is refused with 401', async () => {
    expect(await call('POST', `/api/agents/${WORKER}/preview/open`, { url: 'https://example.com' }, 'not-the-token')).toEqual({
      status: 401,
      body: { error: 'Bad or missing session token.' },
    });
  });
});
