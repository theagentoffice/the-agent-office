import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const NO_WORKER = 'no-such-worker';
const NO_OFFICE = 'no-such-office';

const call = async (method: string, path: string, body?: unknown) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as { error?: string } };
};

test('stopping, firing or rehiring a worker who is not in the office is refused with a 404 that names the worker', async () => {
  expect(await call('POST', `/api/agents/${NO_WORKER}/stop`)).toEqual({ status: 404, body: { error: `No agent ${NO_WORKER} is at a desk.` } });
  expect(await call('POST', `/api/agents/${NO_WORKER}/fire`)).toEqual({ status: 404, body: { error: `No agent ${NO_WORKER} is at a desk.` } });
  expect(await call('POST', `/api/agents/${NO_WORKER}/rehire`)).toEqual({ status: 404, body: { error: 'No such worker.' } });
});

test('asking for a review of a worker who is not in the office is refused with "That worker is not in the office."', async () => {
  const refused = await call('POST', `/api/agents/${NO_WORKER}/request-review`);
  expect(refused.status).toBeGreaterThanOrEqual(400);
  expect(refused.body).toEqual({ error: 'That worker is not in the office.' });
});

test('pull request watch refuses a missing on flag with "on is required." and an unknown worker with a 404', async () => {
  for (const body of [{}, { on: 'yes' }, { on: 1 }]) {
    expect(await call('POST', `/api/agents/${NO_WORKER}/pr-watch`, body)).toEqual({ status: 400, body: { error: 'on is required.' } });
  }
  expect(await call('POST', `/api/agents/${NO_WORKER}/pr-watch`, { on: true })).toEqual({ status: 404, body: { error: `No agent ${NO_WORKER} is at a desk.` } });
});

test('changing a worker\'s runner with no runnerMode is refused with "Pass runnerMode in the body."', async () => {
  for (const body of [{}, { runnerMode: '' }, { runnerMode: 5 }]) {
    expect(await call('PUT', `/api/agents/${NO_WORKER}/runner`, body)).toEqual({ status: 400, body: { error: 'Pass runnerMode in the body.' } });
  }
});

test('an idea with no title is refused with "An idea needs a title." and notes that are not text with "Notes must be text."', async () => {
  for (const body of [{}, { title: '' }, { title: '   ' }]) {
    expect(await call('POST', '/api/ideas', body)).toEqual({ status: 400, body: { error: 'An idea needs a title.' } });
  }
  expect(await call('POST', '/api/ideas', { title: 'Tidy the lobby', notes: 5 })).toEqual({ status: 400, body: { error: 'Notes must be text.' } });
});

test('an idea id that is not a number is "No such idea." and one that does not exist is "That idea no longer exists."', async () => {
  const notANumber = { status: 404, body: { error: 'No such idea.' } };
  const gone = { status: 404, body: { error: 'That idea no longer exists.' } };
  expect(await call('PATCH', '/api/ideas/abc', {})).toEqual(notANumber);
  expect(await call('POST', '/api/ideas/abc/ready')).toEqual(notANumber);
  expect(await call('PATCH', '/api/ideas/999999', { title: 'x' })).toEqual(gone);
  expect(await call('POST', '/api/ideas/999999/ready')).toEqual(gone);
  expect(await call('POST', '/api/ideas/999999/shape', {})).toEqual(gone);
  expect(await call('POST', '/api/ideas/999999/start-work')).toEqual(gone);
});

test('an office that does not exist is refused with "No such office." and a malformed id with "That is not an office id."', async () => {
  const none = { status: 404, body: { error: 'No such office.' } };
  expect(await call('GET', `/api/offices/${NO_OFFICE}`)).toEqual(none);
  expect(await call('DELETE', `/api/offices/${NO_OFFICE}`)).toEqual(none);
  expect(await call('POST', `/api/offices/${NO_OFFICE}/published`, {})).toEqual(none);
  expect(await call('PUT', `/api/offices/${NO_OFFICE}/thumbnail`, {})).toEqual(none);
  const malformed = await call('GET', '/api/offices/..%2Fx');
  expect(malformed.status).toBe(404);
  expect(malformed.body.error).toContain('That is not an office id.');
});
