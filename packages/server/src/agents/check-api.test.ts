import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import type { RunnerMode } from '../protocol.js';
import type { RunnerEvent } from './events.js';
import type { PromptFile } from './runner.js';

// A hire writes notes into the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-check-api-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { SecretStore } = await import('../secrets.js');
const { MASK } = await import('../skills/mcp.js');
const { isLocalUrl, receipt } = await import('./check-api.js');

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: string[] = [];
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string, _files: PromptFile[] = []): Promise<void> {
    this.prompts.push(text);
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
  reply(text: string): void {
    this.emit({ kind: 'text_delta', text } as RunnerEvent);
    this._busy = false;
    this.emit({ kind: 'turn_end', text: 'end_turn' } as RunnerEvent);
  }
}

/** The throwaway API: what it was sent, and answers that echo what the tests need echoed. */
const received: Array<{ method: string; url: string; headers: IncomingMessage['headers']; body: string }> = [];
const api = createServer((req, res) => {
  let body = '';
  req.on('data', (c: Buffer) => (body += c.toString()));
  req.on('end', () => {
    received.push({ method: req.method!, url: req.url!, headers: req.headers, body });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/orders' && req.method === 'POST') {
      const order = JSON.parse(body || '{}') as { sku?: string };
      if (!order.sku) return res.writeHead(400).end(JSON.stringify({ error: 'sku is required' }));
      return res.writeHead(201).end(JSON.stringify({ id: 42, sku: order.sku }));
    }
    if (req.url === '/me') {
      if (req.headers.authorization !== 'Bearer s3cr3t-token-value') return res.writeHead(401).end('{"error":"who are you"}');
      return res.writeHead(200).end(JSON.stringify({ user: 'ada', seen: req.headers.authorization }));
    }
    if (req.url?.startsWith('/echo')) {
      const pad = Number(new URL(req.url, 'http://x').searchParams.get('pad') ?? 0);
      return res.writeHead(200).end(JSON.stringify({ pad: 'x'.repeat(pad), headers: req.headers, body }));
    }
    if (req.url === '/big') {
      res.writeHead(200, { 'content-type': 'text/plain' });
      // 4 MB, in pieces: the office reads the first 1 MB and lets go.
      const piece = 'a'.repeat(64 * 1024);
      let left = 64;
      const more = () => {
        while (left > 0) {
          left--;
          if (!res.write(piece)) return void res.once('drain', more);
        }
        res.end('needle-at-the-end');
      };
      return more();
    }
    return res.writeHead(500).end('{"error":"boom"}');
  });
});
let base = '';
let closedPort = 0;

before(async () => {
  await new Promise<void>((resolve) => api.listen(0, '127.0.0.1', resolve));
  base = `http://localhost:${(api.address() as AddressInfo).port}`;
  // A port nothing listens on: bound, then let go.
  const spare = createServer();
  await new Promise<void>((resolve) => spare.listen(0, '127.0.0.1', resolve));
  closedPort = (spare.address() as AddressInfo).port;
  await new Promise((resolve) => spare.close(resolve));
});
after(() => {
  api.close();
  rmSync(home, { recursive: true, force: true });
});

const cipher = { encrypt: async (v: string) => Buffer.from(v).toString('hex'), decrypt: async (v: string) => Buffer.from(v, 'hex').toString() };

async function office() {
  const repos = new Repositories(openDb(':memory:'));
  const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, {} as never, new EventBus(), { onHire() {} } as never);
  manager['makeRunner'] = () => new FakeRunner({ worktreePath: home });
  manager.retitle = async () => 'title';
  const secrets = new SecretStore(cipher, null);
  manager.secrets = secrets;
  const agent = await manager.hire({ task: 'Build the orders API', kind: 'research' });
  const l = manager['live'].get(agent.id)!;
  l.record.repoPath = '/repos/orders';
  (l.runner as FakeRunner)['_started'] = true;
  const check = async (args: Record<string, unknown>) => {
    const before = received.length;
    const result = await manager.officeTools(agent.id)!.callTool('check_api', args);
    const posted = repos.listMessages(agent.conversationId).filter((m) => m.text.includes('API receipt'));
    return {
      result,
      text: (result.content[0] as { text: string }).text,
      posted: posted.map((m) => m.text),
      sent: received.slice(before),
    };
  };
  return { manager, repos, agent, secrets, check, live: l };
}

describe('check_api', () => {
  it('posts a receipt of checks that pass, and returns it to the worker', async () => {
    const { check } = await office();
    const { result, text, posted, sent } = await check({
      base_url: base,
      note: 'orders v1',
      checks: [
        { name: 'Create order', method: 'POST', path: '/orders', body: '{"sku":"A1"}', expect_status: 201, expect_contains: '"id"' },
        { name: 'Missing sku is rejected', method: 'POST', path: '/orders', body: '{}', expect_status: 400 },
      ],
    });
    assert.equal(result.isError, undefined);
    assert.equal(posted.length, 1);
    assert.equal(text, posted[0]);
    assert.match(text, /^API receipt #1 — 2 of 2 passed · orders v1\nPassed: Create order — POST \/orders → 201, \d+ ms\nPassed: Missing sku is rejected — POST \/orders → 400, \d+ ms/);
    assert.match(text, /"sku is required"/);
    assert.equal(sent.length, 2);
  });

  it('fails a wrong status or a body without expect_contains, and says why', async () => {
    const { text } = await check0({
      base_url: base,
      checks: [
        { name: 'Read it back', path: '/orders/42', expect_status: 200 },
        { name: 'Has the sku', method: 'POST', path: '/orders', body: '{"sku":"A1"}', expect_contains: 'B2' },
        { name: 'Any 2xx', path: '/nowhere' },
      ],
    });
    assert.match(text, /0 of 3 passed/);
    assert.match(text, /Failed: Read it back — GET \/orders\/42 → 500, \d+ ms \(expected 200\)/);
    assert.match(text, /Failed: Has the sku — POST \/orders → 201, \d+ ms \(the body has no "B2"\)/);
    assert.match(text, /Failed: Any 2xx — GET \/nowhere → 500, \d+ ms \(expected 2xx\)/);
  });

  it('fails each check on a server that is not running, rather than crashing', async () => {
    const { result, text } = await check0({ base_url: `http://127.0.0.1:${closedPort}`, checks: [{ name: 'Up?', path: '/health' }, { name: 'Again', path: '/health' }] });
    assert.equal(result.isError, undefined);
    assert.match(text, /0 of 2 passed/);
    assert.match(text, /Failed: Up\? — GET \/health → connection refused, \d+ ms/);
  });

  it('refuses an address off this computer, or more than 20 checks, and sends nothing', async () => {
    for (const [args, said] of [
      [{ base_url: 'https://api.example.com', checks: [{ name: 'x', path: '/' }] }, /not on this computer/],
      [{ base_url: 'http://localhost.example.com:3000', checks: [{ name: 'x', path: '/' }] }, /not on this computer/],
      [{ base_url: base, checks: Array.from({ length: 21 }, (_, i) => ({ name: `c${i}`, path: '/orders' })) }, /at most 20/],
      [{ base_url: base, checks: [{ name: 'x', path: '//api.example.com/' }] }, /one \//],
    ] as const) {
      const { result, text, posted, sent } = await check0(args);
      assert.equal(result.isError, true);
      assert.match(text, said);
      assert.deepEqual([posted.length, sent.length], [0, 0]);
    }
  });

  it('sends headers but never shows them, even a token echoed back in the body', async () => {
    const { text, posted, sent } = await check0({
      base_url: base,
      checks: [{ name: 'Echo', method: 'POST', path: '/echo', body: 'plain', headers: { 'X-Api-Key': 'literal-key-9999', 'X-Trace': 'trace-abc', Accept: 'application/secret-token-99' } }],
    });
    // Accept is hidden in the body too; the response's own type still shows on its line.
    assert.doesNotMatch(posted[0]!, /secret-token-99/);
    assert.match(posted[0]!, /→ 200, application\/json/);
    assert.equal(sent[0]!.headers['x-api-key'], 'literal-key-9999');
    assert.match(text, /1 of 1 passed/);
    assert.doesNotMatch(posted[0]!, /literal-key-9999|trace-abc/);
    assert.ok(posted[0]!.includes(MASK));
  });

  it('masks a secret the body echoes JSON-escaped, or past where the receipt cuts the body', async () => {
    const { text, sent } = await check0({
      base_url: base,
      checks: [
        { name: 'Escaped', path: '/echo', headers: { 'X-Api-Key': 'a"b-token-value' } },
        { name: 'Near the cut', path: '/echo?pad=1990', headers: { Authorization: 'Bearer late-token-value-123' } },
      ],
    });
    assert.equal(sent[0]!.headers['x-api-key'], 'a"b-token-value');
    assert.doesNotMatch(text, /b-token-value|a\\"b/);
    assert.doesNotMatch(text, /late-|Bearer l/);
  });

  it('reads at most 1 MB of a huge body, rather than all of it', async () => {
    const { text } = await check0({ base_url: base, checks: [{ name: 'Big', path: '/big', expect_contains: 'needle-at-the-end' }] });
    assert.match(text, /Failed: Big — GET \/big → 200, \d+ ms \(the body has no "needle-at-the-end"\)/);
    assert.match(text, /cut short/);
  });

  it("fills ${env:NAME} from the repo's secrets and masks it everywhere", async () => {
    const { check, secrets, manager, agent } = await office();
    await secrets.save('/repos/orders', 'API_TOKEN', 's3cr3t-token-value');
    const { result, text, sent } = await check({
      base_url: base,
      checks: [{ name: 'Who am I', path: '/me', headers: { Authorization: 'Bearer ${env:API_TOKEN}' }, expect_contains: 'ada' }],
    });
    assert.equal(sent[0]!.headers.authorization, 'Bearer s3cr3t-token-value');
    assert.match(text, /1 of 1 passed/);
    const everywhere = [text, JSON.stringify(result), JSON.stringify(manager['repos'].listMessages(agent.conversationId)), JSON.stringify(manager.listAgents().find((a) => a.id === agent.id)!)];
    for (const said of everywhere) assert.doesNotMatch(said, /s3cr3t-token-value/);
    // The echoed header shows as the mask, whole.
    assert.ok(text.includes(`"seen": "${MASK}"`));
  });

  it('fails a check whose ${env:NAME} nothing fills in, sends nothing, and asks for it', async () => {
    const { check, manager, agent, secrets, live } = await office();
    const { text, sent } = await check({
      base_url: base,
      checks: [
        { name: 'Who am I', path: '/me', headers: { Authorization: 'Bearer ${env:NOT_SAVED_TOKEN}' } },
        { name: 'Still runs', method: 'POST', path: '/orders', body: '{"sku":"A1"}' },
      ],
    });
    assert.deepEqual(sent.map((s) => s.url), ['/orders']);
    assert.match(text, /Failed: Who am I — GET \/me → not sent: NOT_SAVED_TOKEN isn't saved\. Add NOT_SAVED_TOKEN on your computer\./);
    assert.equal(text, (await manager['repos'].listMessages(agent.conversationId)).filter((m) => m.text.includes('API receipt')).at(-1)!.text);
    const view = () => manager.listAgents().find((a) => a.id === agent.id)!;
    assert.deepEqual(view().missingSecrets, ['NOT_SAVED_TOKEN']);
    // That turn's end raises the hand; a later turn about something else doesn't again.
    (live.runner as FakeRunner).reply('Waiting on the token.');
    assert.equal(view().status, 'needs_you');
    (live.runner as FakeRunner).reply('Something else.');
    assert.notEqual(view().status, 'needs_you');

    // Saving it puts the hand down and tells the worker to run its checks again.
    await secrets.save('/repos/orders', 'NOT_SAVED_TOKEN', 'now-saved-value');
    manager.secretSaved('/repos/orders', 'NOT_SAVED_TOKEN');
    assert.deepEqual(manager.listAgents().find((a) => a.id === agent.id)!.missingSecrets, []);
    await new Promise((resolve) => setTimeout(resolve, 20));
    assert.match((live.runner as FakeRunner).prompts.at(-1) ?? '', /NOT_SAVED_TOKEN is saved for this repo now\. Run check_api again\./);
  });

  it('closes the box on Skip or any reply, and opens it again when a later check still misses the name', async () => {
    const { check, manager, agent, live } = await office();
    const runner = live.runner as FakeRunner;
    const view = () => manager.listAgents().find((a) => a.id === agent.id)!;
    const ask = () => check({ base_url: base, checks: [{ name: 'Who am I', path: '/me', headers: { Authorization: 'Bearer ${env:SKIPPED_TOKEN}' } }] });

    await ask();
    runner.reply('Waiting on the token.');
    assert.equal(view().status, 'needs_you');
    await manager.secretsSkipped(agent.id);
    assert.deepEqual(view().missingSecrets, []);
    assert.notEqual(view().status, 'needs_you');
    assert.equal(runner.prompts.at(-1), 'SKIPPED_TOKEN was skipped by the user. Carry on without it.');
    runner.reply('Carrying on.');

    await ask();
    assert.deepEqual(view().missingSecrets, ['SKIPPED_TOKEN']);
    runner.reply('Waiting on the token.');
    // The office's own nudge leaves the box up; the user typing closes it.
    await manager.sendMessage(agent.id, 'Take a screenshot.');
    assert.deepEqual(view().missingSecrets, ['SKIPPED_TOKEN']);
    runner.reply('Still waiting on the token.');
    await manager.sendMessage(agent.id, 'Never mind the token, do the rest.', undefined, undefined, [], true);
    assert.deepEqual(view().missingSecrets, []);
    assert.notEqual(view().status, 'needs_you');
    runner.reply('Done the rest.');

    await ask();
    assert.deepEqual(view().missingSecrets, ['SKIPPED_TOKEN']);
  });

  it('does nothing on Skip when no secret is asked for, and fails for a worker it does not know', async () => {
    const { manager, agent, live } = await office();
    const sent = (live.runner as FakeRunner).prompts.length;
    await manager.secretsSkipped(agent.id);
    assert.equal((live.runner as FakeRunner).prompts.length, sent);
    await assert.rejects(manager.secretsSkipped('no-such-worker'));
  });
});

/** One check in a fresh office. */
async function check0(args: Record<string, unknown>) {
  return (await office()).check(args);
}

describe('receipt', () => {
  it('masks a secret that straddles where the body is cut', () => {
    const check = { name: 'Cut', method: 'GET', path: '/x', body: null, headers: {}, expectStatus: null, expectContains: null };
    const call = { method: 'GET', url: 'http://localhost:1/x', status: 200, error: null, mime: 'text/plain', ms: 1, requestBody: null, responseBody: `${'x'.repeat(1995)}straddling-secret-42${'y'.repeat(100)}`, responseSize: 2115, binary: false };
    const text = receipt({ baseUrl: 'http://localhost:1', checks: [check], note: null }, [{ check, call, passed: true, reason: null, missing: [] }], ['straddling-secret-42']);
    assert.doesNotMatch(text, /strad/);
    assert.match(text, /cut short/);
  });
});

describe('isLocalUrl', () => {
  it("takes this computer's addresses only, as the Preview tab does", () => {
    for (const url of ['http://localhost:3000', 'http://127.0.0.1:8000/x', 'http://[::1]:5000', 'http://devbox:80']) assert.equal(isLocalUrl(url, ['devbox']), true, url);
    for (const url of ['http://example.com', 'ftp://localhost', 'http://10.0.0.2', 'nonsense']) assert.equal(isLocalUrl(url, ['devbox']), false, url);
  });
});
