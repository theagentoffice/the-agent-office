import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const BASE = `http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}`;
const NO_WORKER = 'no-such-worker';
const NO_REPO = '/nowhere/not-a-repo';

const call = async (method: string, path: string, body?: unknown, token = readFileSync(join(HOME, 'session-token'), 'utf8').trim()) => {
  const response = await fetch(`${BASE}${path}`, {
    method,
    headers: { ...(body === undefined ? {} : { 'content-type': 'application/json' }), 'x-agent-office-token': token },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, body: (await response.json().catch(() => ({}))) as { error?: string } };
};

test('a wrong session token is refused with "Bad or missing session token." on a read and on a write', async () => {
  expect(await call('GET', '/api/state', undefined, 'not-the-token')).toEqual({ status: 401, body: { error: 'Bad or missing session token.' } });
  expect(await call('POST', '/api/agents', { task: 'say hi' }, 'not-the-token')).toEqual({ status: 401, body: { error: 'Bad or missing session token.' } });
  expect((await call('GET', '/api/state')).status).toBe(200);
});

test('hiring with no ticket and no task is refused with "Pass a ticketKey, or a task to do."', async () => {
  for (const body of [{}, { task: '' }, { task: '   ' }, { ticketKey: '' }]) {
    expect(await call('POST', '/api/agents', body)).toEqual({ status: 400, body: { error: 'Pass a ticketKey, or a task to do.' } });
  }
});

test('a chat message with no text and no attachments is refused with "text or attachments are required."', async () => {
  for (const body of [{}, { text: '' }, { text: '   ' }, { text: '', attachments: [] }]) {
    expect(await call('POST', `/api/agents/${NO_WORKER}/messages`, body)).toEqual({ status: 400, body: { error: 'text or attachments are required.' } });
  }
});

test('a malformed permission answer is refused with "requestId and allow are required." or the scope message', async () => {
  const required = { status: 400, body: { error: 'requestId and allow are required.' } };
  expect(await call('POST', `/api/agents/${NO_WORKER}/permission`, {})).toEqual(required);
  expect(await call('POST', `/api/agents/${NO_WORKER}/permission`, { requestId: 'r1' })).toEqual(required);
  expect(await call('POST', `/api/agents/${NO_WORKER}/permission`, { requestId: 'r1', allow: 'yes' })).toEqual(required);
  expect(await call('POST', `/api/agents/${NO_WORKER}/permission`, { allow: true })).toEqual(required);
  expect(await call('POST', `/api/agents/${NO_WORKER}/permission`, { requestId: 'r1', allow: true, scope: 'forever' })).toEqual({
    status: 400,
    body: { error: "scope must be 'once', 'session' or 'always'." },
  });
});

test('a malformed question answer is refused with "requestId and answers are required."', async () => {
  const required = { status: 400, body: { error: 'requestId and answers are required.' } };
  expect(await call('POST', `/api/agents/${NO_WORKER}/question`, {})).toEqual(required);
  expect(await call('POST', `/api/agents/${NO_WORKER}/question`, { requestId: 'r1' })).toEqual(required);
  expect(await call('POST', `/api/agents/${NO_WORKER}/question`, { requestId: 'r1', answers: 'blue' })).toEqual(required);
  expect(await call('POST', `/api/agents/${NO_WORKER}/question`, { answers: null })).toEqual(required);
});

test('Office Memory refuses a missing repo or lesson with "repo is required." and "lesson is required."', async () => {
  expect(await call('GET', '/api/memories')).toEqual({ status: 400, body: { error: 'repo is required.' } });
  expect(await call('POST', '/api/memories', { lesson: 'Run the tests first.' })).toEqual({ status: 400, body: { error: 'repo is required.' } });
  expect(await call('POST', '/api/memories', { repo: NO_REPO })).toEqual({ status: 400, body: { error: 'lesson is required.' } });
  expect(await call('POST', '/api/memories', { repo: NO_REPO, lesson: '   ' })).toEqual({ status: 400, body: { error: 'lesson is required.' } });
  expect(await call('PUT', '/api/memories/1', { lesson: '' })).toEqual({ status: 400, body: { error: 'lesson is required.' } });
  expect(await call('PUT', '/api/memories/abc', { lesson: 'x' })).toEqual({ status: 400, body: { error: 'Invalid memory ID.' } });
  expect(await call('DELETE', '/api/memories/abc')).toEqual({ status: 400, body: { error: 'Invalid memory ID.' } });
  expect(await call('PUT', '/api/memories/999999', { lesson: 'x' })).toEqual({ status: 404, body: { error: 'Memory not found.' } });
});

test('Automatic QA and Auto-development refuse a bad request with the message that names what to fix', async () => {
  expect(await call('PUT', '/api/automation', {})).toEqual({ status: 400, body: { error: 'Pass the repo path.' } });
  expect(await call('PUT', '/api/automation', { path: NO_REPO, qa: 'on' })).toEqual({ status: 400, body: { error: 'qa must be true or false.' } });
  expect(await call('PUT', '/api/automation', { path: NO_REPO, readyLabel: ' ' })).toEqual({ status: 400, body: { error: 'readyLabel must be a label name.' } });
  expect(await call('PUT', '/api/automation', { path: NO_REPO, maxOpenPrs: 50 })).toEqual({ status: 400, body: { error: 'maxOpenPrs must be a whole number from 0 to 20.' } });
  expect(await call('PUT', '/api/automation', { path: NO_REPO, qa: true })).toEqual({ status: 404, body: { error: `${NO_REPO} is not one of the office's repos.` } });
  expect(await call('POST', '/api/automation/qa', {})).toEqual({ status: 400, body: { error: 'Pass the repo path.' } });
  expect(await call('POST', '/api/automation/qa', { path: NO_REPO, mode: 'everything' })).toEqual({ status: 400, body: { error: 'mode must be discovery, gaps or changes.' } });
  expect(await call('POST', '/api/automation/release', {})).toEqual({ status: 400, body: { error: 'Pass the repo path and the claim.' } });
  expect(await call('POST', '/api/automation/release', { path: NO_REPO, issueKey: 'ASK-1' })).toEqual({ status: 409, body: { error: 'ASK-1 has no claim to release.' } });
});

// Message from saveAutoCompact; the setting is "a percent from 30 to 90, or null for the agent's own default."
test('Auto-compact refuses a percent outside 30 to 90 and keeps one inside it, or null for the agent\'s own default', async () => {
  const error = "Auto-compact takes a percent from 30 to 90, or null for the agent's own default.";
  const saved = async (body: unknown) => {
    const answer = await call('PUT', '/api/settings/auto-compact', body);
    expect(answer.status, JSON.stringify(body)).toBe(200);
    return answer.body as { autoCompact?: unknown };
  };
  for (const body of [{ percent: 29 }, { percent: 91 }, { percent: 'half' }, { percent: 65, perRunner: { claude: 10 } }, { percent: 65, perRunner: { codex: 95 } }]) {
    expect(await call('PUT', '/api/settings/auto-compact', body), JSON.stringify(body)).toEqual({ status: 400, body: { error } });
  }
  expect((await saved({ percent: 30 })).autoCompact).toEqual({ percent: 30 });
  expect((await saved({ percent: 90 })).autoCompact).toEqual({ percent: 90 });
  expect((await saved({ percent: 50, perRunner: { claude: null, codex: 40 } })).autoCompact).toEqual({ percent: 50, perRunner: { claude: null, codex: 40 } });
  expect((await saved({ percent: null })).autoCompact).toEqual({ percent: null });
  expect((await saved({ percent: 65 })).autoCompact).toEqual({ percent: 65 });
});
