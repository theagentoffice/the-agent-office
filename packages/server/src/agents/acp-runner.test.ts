import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { AcpRunner, CLAUDE_ACP, claudeAgent, claudeAgentType,codexConfig, thinkingSummaries, codexAgent, copilotAgent, cursorAgent, COPILOT_CLI, modelLabel, slashCommands, type AcpAgent } from './acp-runner.js';
import { NO_WORKTREE_YET, type RunnerEvent } from './events.js';
import { classifyRunnerError, explainRunnerError, splitRunnerError, type RunnerOptions } from './runner.js';
import type { QuestionRequest } from '../protocol.js';

/**
 * Stands in for `agent acp`. On a prompt it asks permission the way the CLI
 * does before a shell call, then ends the turn saying which option it got.
 */
const FAKE_AGENT = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let prompt = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/prompt') {
    prompt = msg.id;
    send({
      jsonrpc: '2.0',
      id: 'ask-1',
      method: 'session/request_permission',
      params: {
        sessionId: 'fake',
        toolCall: { toolCallId: 'call-1', title: '\`rg -n TODO\`', kind: 'execute' },
        options: [
          { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    });
  } else if (msg.id === 'ask-1') {
    const text = msg.result?.outcome?.optionId ?? 'cancelled';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'fake', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
    });
    send({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
  }
});
`;

describe('an ACP permission request', () => {
  it('takes an answer given while it is being announced', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-acp-'));
    const command = join(dir, 'agent');
    writeFileSync(command, FAKE_AGENT);
    chmodSync(command, 0o755);

    const runner = new AcpRunner({ worktreePath: dir, command });
    let said = '';
    const ended = new Promise<void>((resolve) => {
      runner.onEvent((e) => {
        // A standing approval answers right here, inside the event.
        if (e.kind === 'permission_request') void runner.answerPermission(e.request.id, true);
        if (e.kind === 'text_delta') said += e.text;
        if (e.kind === 'turn_end') resolve();
      });
    });

    try {
      await runner.start();
      await runner.prompt('go');
      const hung = await Promise.race([
        ended.then(() => false),
        new Promise<boolean>((resolve) => setTimeout(() => resolve(true), 5000).unref()),
      ]);
      assert.equal(hung, false, 'the turn hung on a request whose answer was dropped');
      assert.equal(said, 'allow-once');
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('is titled from the step it belongs to when it carries only its id, as Codex sends MCP approvals', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-acp-'));
    const command = join(dir, 'agent');
    writeFileSync(command, CODEX_MCP_AGENT);
    chmodSync(command, 0o755);

    const runner = new AcpRunner({ worktreePath: dir, command });
    let title = '';
    const ended = new Promise<void>((resolve) => {
      runner.onEvent((e) => {
        if (e.kind === 'permission_request') {
          title = e.request.title;
          void runner.answerPermission(e.request.id, true);
        }
        if (e.kind === 'turn_end') resolve();
      });
    });

    try {
      await runner.start();
      await runner.prompt('go');
      await ended;
      assert.equal(title, 'mcp.office.office_status');
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Announces an MCP call, then asks to approve it by id alone, the way codex-acp does. */
const CODEX_MCP_AGENT = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let prompt = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/prompt') {
    prompt = msg.id;
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'fake',
        update: {
          sessionUpdate: 'tool_call',
          toolCallId: 'call-1',
          title: 'mcp.office.office_status',
          kind: 'execute',
          status: 'pending',
          rawInput: { server: 'office', tool: 'office_status', arguments: {} },
        },
      },
    });
    send({
      jsonrpc: '2.0',
      id: 'ask-1',
      method: 'session/request_permission',
      params: {
        sessionId: 'fake',
        toolCall: { toolCallId: 'call-1', kind: 'execute', status: 'pending' },
        options: [
          { optionId: 'approved', name: 'Allow', kind: 'allow_once' },
          { optionId: 'cancel', name: 'Cancel', kind: 'reject_once' },
        ],
      },
    });
  } else if (msg.id === 'ask-1') {
    send({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
  }
});
`;

const RECORDING_AGENT = `
const fs = require('node:fs');
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let prompt = null;
let sid = 'fake';
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  fs.appendFileSync(process.env.ACP_LOG, line + '\\n');
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake', configOptions: JSON.parse(process.env.CONFIG_OPTIONS || '[]') } });
  } else if (msg.method === 'session/load') {
    sid = msg.params.sessionId;
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: msg.params.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'OLD REPLY ' } } } });
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.method === 'session/set_mode') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { configOptions: [] } });
  } else if (msg.method === 'session/prompt') {
    prompt = msg.id;
    send({
      jsonrpc: '2.0',
      id: 'ask-1',
      method: 'session/request_permission',
      params: {
        sessionId: 'fake',
        toolCall: { toolCallId: 'call-1', title: 'Edit notes.md', kind: 'edit', locations: [{ path: process.env.EDIT_PATH }] },
        options: [
          { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    });
  } else if (msg.id === 'ask-1') {
    const text = msg.result?.outcome?.optionId ?? 'cancelled';
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: sid, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } },
    });
    send({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
  }
});
`;

async function runClaudeTurn(
  opts: Omit<RunnerOptions, 'worktreePath'>,
  editInside: boolean,
  agentFor: (opts: RunnerOptions) => AcpAgent = claudeAgent,
  configOptions: unknown[] = [],
) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-claude-'));
  const script = join(dir, 'agent.cjs');
  const log = join(dir, 'log.jsonl');
  writeFileSync(script, RECORDING_AGENT);
  writeFileSync(log, '');
  process.env.ACP_LOG = log;
  process.env.EDIT_PATH = editInside ? join(dir, 'notes.md') : '/elsewhere/notes.md';
  process.env.CONFIG_OPTIONS = JSON.stringify(configOptions);

  const full = { ...opts, worktreePath: dir };
  const runner = new AcpRunner(full, { ...agentFor(full), command: process.execPath, args: [script] });
  let said = '';
  let asked = false;
  const ended = new Promise<void>((resolve) => {
    runner.onEvent((e) => {
      if (e.kind === 'permission_request') {
        asked = true;
        void runner.answerPermission(e.request.id, true);
      }
      if (e.kind === 'text_delta') said += e.text;
      if (e.kind === 'turn_end') resolve();
    });
  });
  try {
    await runner.start();
    await runner.prompt('go');
    await ended;
    const sent = readFileSync(log, 'utf8')
      .trim()
      .split('\n')
      .map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> });
    return {
      dir,
      said,
      asked,
      menu: runner.modelMenu(),
      ownMenu: runner.menu,
      model: runner.model,
      sent: (method: string) => sent.find((m) => m.method === method)?.params,
      config: () =>
        sent
          .filter((m) => m.method === 'session/set_config_option')
          .map((m) => `${String(m.params?.['configId'])}=${String(m.params?.['value'])}`),
    };
  } finally {
    await runner.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('Cursor over ACP', () => {
  it('passes the office tools into its session', async () => {
    const mcp = { type: 'http' as const, name: 'office', url: 'http://127.0.0.1:1/api/mcp/office/pam', headers: [] };
    const { sent } = await runClaudeTurn({ mcpServers: () => [mcp] }, true, cursorAgent);
    assert.deepEqual(sent('session/new')!['mcpServers'], [mcp]);
  });

  it('starts on a short model name, and leaves a name from its menu out of the command', () => {
    const opts = { worktreePath: '/tmp/agent-office-test' };
    assert.deepEqual(cursorAgent({ ...opts, model: 'gpt-5.6-sol-high' }).args, ['acp', '--model', 'gpt-5.6-sol-high']);
    assert.deepEqual(cursorAgent({ ...opts, model: 'gpt-5.6-sol[context=272k,reasoning=medium,fast=false]' }).args, ['acp']);
    assert.deepEqual(cursorAgent(opts).args, ['acp']);
  });

  it('picks a model named as its menu names it once the session is open', async () => {
    const { config } = await runClaudeTurn({ model: 'gpt-6.2-astra[reasoning=high,fast=false]' }, true, cursorAgent);
    assert.deepEqual(config(), ['model=gpt-6.2-astra[reasoning=high,fast=false]']);
  });

  it('leaves a short name it started on alone', async () => {
    const { config } = await runClaudeTurn({ model: 'gpt-5.6-sol-high' }, true, cursorAgent);
    assert.deepEqual(config(), []);
  });

  it('picks a new model from its menu in the middle of a session', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-cursor-'));
    const script = join(dir, 'agent.cjs');
    const log = join(dir, 'log.jsonl');
    writeFileSync(script, RECORDING_AGENT);
    writeFileSync(log, '');
    process.env.ACP_LOG = log;
    process.env.CONFIG_OPTIONS = '[]';
    const opts = { worktreePath: dir, model: 'gpt-5.6-sol-high' };
    const runner = new AcpRunner(opts, { ...cursorAgent(opts), command: process.execPath, args: [script] });
    try {
      await runner.start();
      await runner.applySetup({ permission: 'standard', model: 'gpt-6.2-astra[reasoning=high,fast=false]', effort: null });
      const values = readFileSync(log, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { method?: string; params?: Record<string, unknown> })
        .filter((m) => m.method === 'session/set_config_option')
        .map((m) => `${String(m.params?.['configId'])}=${String(m.params?.['value'])}`);
      assert.deepEqual(values, ['model=gpt-6.2-astra[reasoning=high,fast=false]']);
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Says why on its error output and quits as it starts, as Cursor does with a model it will not use. */
const REFUSING_AGENT = `
for (const line of JSON.parse(process.env.STDERR_LINES || '[]')) process.stderr.write(line + '\\n');
process.exit(1);
`;

/** Writes its reason in two pieces a moment apart, the last with no newline, then quits. */
const SPLITTING_AGENT = `
process.stderr.write('Cannot use this model: ', () => setTimeout(() => process.stderr.write('grok-4.6[fast=false].', () => process.exit(1)), 50));
`;

describe('a CLI that quits by itself', () => {
  async function exitError(lines: string[], agent = REFUSING_AGENT): Promise<string[]> {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-refusing-'));
    const script = join(dir, 'agent.cjs');
    writeFileSync(script, agent);
    process.env.STDERR_LINES = JSON.stringify(lines);
    const opts = { worktreePath: dir };
    const runner = new AcpRunner(opts, { ...cursorAgent(opts), command: process.execPath, args: [script] });
    const errors: string[] = [];
    runner.onEvent((e) => {
      if (e.kind === 'error') errors.push(e.message);
    });
    try {
      await runner.start().catch(() => {});
      await new Promise((r) => setTimeout(r, 100));
      return errors;
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('says the last thing it printed on its error output', async () => {
    assert.deepEqual(await exitError(['Starting up', 'Cannot use this model: grok-4.6[fast=false].', '']), ['Cannot use this model: grok-4.6[fast=false].']);
  });

  it('keeps a line it wrote in pieces whole, and one it never ended', async () => {
    assert.deepEqual(await exitError([], SPLITTING_AGENT), ['Cannot use this model: grok-4.6[fast=false].']);
  });

  it('shortens a long message to about 300 characters', async () => {
    const [message] = await exitError([`Cannot use this model: x. Available models: ${'gpt-5.6-sol-high, '.repeat(40)}`]);
    assert.equal(message?.length, 300);
    assert.match(message!, /^Cannot use this model: x\. Available models: gpt-5\.6-sol-high, .*…$/);
  });

  it('gives its exit code when it printed nothing', async () => {
    assert.deepEqual(await exitError([]), ['The agent process exited with code 1.']);
  });
});

describe('a thinking update', () => {
  const thought = (content: unknown) => {
    const runner = new AcpRunner({ worktreePath: '/tmp/agent-office-test' }, claudeAgent({ worktreePath: '/tmp/agent-office-test' }));
    const events: unknown[] = [];
    runner.onEvent((e) => events.push(e));
    runner['handleNotification']('session/update', { update: { sessionUpdate: 'agent_thought_chunk', content } });
    return events;
  };

  it('passes on what the model is thinking', () => {
    assert.deepEqual(thought({ type: 'text', text: 'Checking the retry path' }), [{ kind: 'thinking', text: 'Checking the retry path' }]);
  });

  it('still says it is thinking when the CLI shows none of it', () => {
    assert.deepEqual(thought({ type: 'text', text: '' }), [{ kind: 'thinking' }]);
  });
});

describe('a usage update', () => {
  const usage = (update: Record<string, unknown>, sessionId?: string, setup?: (runner: AcpRunner) => void) => {
    const runner = new AcpRunner({ worktreePath: '/tmp/agent-office-test' }, claudeAgent({ worktreePath: '/tmp/agent-office-test' }));
    runner['sessionId'] = 'root';
    setup?.(runner);
    const events: unknown[] = [];
    runner.onEvent((e) => events.push(e));
    runner['handleNotification']('session/update', { sessionId, update: { sessionUpdate: 'usage_update', ...update } });
    return events;
  };

  it('says how full the context is, leaving out the cost', () => {
    assert.deepEqual(usage({ used: 45213, size: 200000, cost: { amount: 1.2, currency: 'USD' } }, 'root'), [
      { kind: 'context', used: 45213, size: 200000 },
    ]);
  });

  it('ignores a report that is missing a number, or has a bad one', () => {
    for (const bad of [{ size: 200000 }, { used: 10 }, { used: Number.NaN, size: 200000 }, { used: '10', size: 200000 }, { used: -1, size: 200000 }, { used: 10, size: 0 }]) {
      assert.deepEqual(usage(bad, 'root'), [], JSON.stringify(bad));
    }
  });

  it("ignores a helper agent's context", () => {
    const helper = (r: AcpRunner) => r['applyHelpers']({ kind: 'spawned', id: 'a1', name: 'Helper', task: '' });
    const events = usage({ used: 10, size: 200000 }, 'a1', helper);
    assert.equal(events.some((e) => (e as { kind: string }).kind === 'context'), false);
  });

  it('ignores reports from a chat being replayed', () => {
    assert.deepEqual(usage({ used: 10, size: 200000 }, 'root', (r) => (r['replaying'] = true)), []);
  });

  it("keeps Claude Code's own 1M window for Opus through steps and turns, never the 200k estimate", () => {
    const opts = { worktreePath: '/tmp/agent-office-test', model: 'opus' };
    const runner = new AcpRunner(opts, claudeAgent(opts));
    runner['sessionId'] = 'root';
    const contexts: unknown[] = [];
    runner.onEvent((e) => e.kind === 'context' && contexts.push(e));
    runner['countPrompt']('x'.repeat(4000));
    runner['handleNotification']('session/update', { sessionId: 'root', update: { sessionUpdate: 'usage_update', used: 22580, size: 1_000_000 } });
    runner['emit']({ kind: 'tool_end', callId: 't1', tool: 'Bash', ok: true });
    runner['emit']({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(contexts, [{ kind: 'context', used: 22580, size: 1_000_000 }]);
  });
});

describe('a turn Claude Code starts by itself, as when a background command finishes', () => {
  const woken = () => {
    const runner = new AcpRunner({ worktreePath: '/tmp/agent-office-test' }, claudeAgent({ worktreePath: '/tmp/agent-office-test' }));
    runner['sessionId'] = 'root';
    runner['_started'] = true;
    const events: Array<{ kind: string }> = [];
    runner.onEvent((e) => events.push(e));
    const update = (u: Record<string, unknown>, sessionId = 'root') => runner['handleNotification']('session/update', { sessionId, update: u });
    const ended = () => events.filter((e) => e.kind === 'turn_end');
    return { runner, update, ended };
  };
  const result = { sessionUpdate: 'usage_update', used: 1000, size: 200_000, _meta: { '_claude/origin': { kind: 'task-notification' } } };

  it('is a turn from its first step until Claude Code reports how it ended', () => {
    const { runner, update, ended } = woken();
    update({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'cat out.txt', kind: 'execute', rawInput: { command: 'cat out.txt' } });
    assert.equal(runner.isBusy, true);
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'READY_FOR_REVIEW: abc1234' } });
    update({ sessionUpdate: 'usage_update', used: 900, size: 200_000 });
    assert.equal(ended().length, 0, 'a report in the middle of the turn says nothing of its end');
    update(result);
    assert.deepEqual(ended(), [{ kind: 'turn_end', text: 'end_turn' }]);
    assert.equal(runner.isBusy, false);
  });

  it('starts on its words or its thinking as well', () => {
    for (const first of [{ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } }, { sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'Hm' } }]) {
      const { runner, update } = woken();
      update(first);
      assert.equal(runner.isBusy, true, first.sessionUpdate);
    }
  });

  it("is not started by a step's details that come just after a turn has ended, or by a helper agent", () => {
    const { runner, update, ended } = woken();
    update({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' });
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'x' } }, 'someone-else');
    assert.equal(runner.isBusy, false);
    update(result);
    assert.equal(ended().length, 0);
  });

  it('is left alone for a CLI that never says when one is over', () => {
    const runner = new AcpRunner({ worktreePath: '/tmp/agent-office-test' }, codexAgent({ worktreePath: '/tmp/agent-office-test' }));
    runner['sessionId'] = 'root';
    runner['_started'] = true;
    runner['handleNotification']('session/update', { sessionId: 'root', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } } });
    assert.equal(runner.isBusy, false);
  });

  it('ends with the answer instead once a prompt of ours joins it', async () => {
    const { runner, update, ended } = woken();
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done.' } });
    runner['peer'] = { request: () => new Promise(() => {}) } as never;
    await runner.prompt('And the docs?');
    update(result);
    assert.equal(ended().length, 0);
    assert.equal(runner.isBusy, true);
  });
});

describe('a context the CLI does not report', () => {
  const silent = (opts: Partial<RunnerOptions> = {}) => {
    const runner = new AcpRunner({ worktreePath: '/tmp/agent-office-test', ...opts }, cursorAgent({ worktreePath: '/tmp/agent-office-test' }));
    runner['sessionId'] = 'root';
    const events: Array<{ kind: string }> = [];
    runner.onEvent((e) => events.push(e));
    const update = (u: Record<string, unknown>) => runner['handleNotification']('session/update', { sessionId: 'root', update: u });
    return { runner, events, update, contexts: () => events.filter((e) => e.kind === 'context') };
  };

  it('is estimated at four characters a token after each step and turn, against a 200k window', () => {
    const { runner, update, contexts } = silent();
    runner['countPrompt']('x'.repeat(400));
    update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'y'.repeat(400) } });
    runner['emit']({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(contexts(), [{ kind: 'context', used: 200, size: 200_000, estimated: true }]);
  });

  it('carries on from the estimate of the chat it resumes', () => {
    const { runner, contexts } = silent({ context: { used: 1000, size: 200_000, estimated: true } });
    runner['emit']({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(contexts(), [{ kind: 'context', used: 1000, size: 200_000, estimated: true }]);
  });

  it('is not estimated once the CLI has reported its own', () => {
    const { runner, update, contexts } = silent();
    runner['countPrompt']('x'.repeat(4000));
    update({ sessionUpdate: 'usage_update', used: 5000, size: 400_000 });
    runner['emit']({ kind: 'turn_end', text: 'end_turn' });
    assert.deepEqual(contexts(), [{ kind: 'context', used: 5000, size: 400_000 }]);
  });
});

describe('a Claude worker on Opus 5.5 (ASK-386)', () => {
  it('reads as Opus 5.5 before its session names the model, and as its id only on Cursor', () => {
    const opts = { worktreePath: '/tmp/agent-office-test', model: 'claude-opus-5-5' };
    assert.equal(new AcpRunner(opts, claudeAgent(opts)).model, 'Opus 5.5');
    assert.equal(new AcpRunner({ ...opts, model: 'opus' }, claudeAgent({ ...opts, model: 'opus' })).model, 'opus');
    assert.equal(new AcpRunner(opts, cursorAgent(opts)).model, 'claude-opus-5-5');
  });
});

describe('CLAUDE_ACP', () => {
  it('is the installed claude-agent-acp bin, which workers, the sign-in check and sign-in run', () => {
    const pkg = JSON.parse(readFileSync(join(CLAUDE_ACP, '..', '..', 'package.json'), 'utf8')) as { name: string; bin: Record<string, string> };
    assert.equal(pkg.name, '@agentclientprotocol/claude-agent-acp');
    assert.equal(CLAUDE_ACP, join(CLAUDE_ACP, '..', '..', pkg.bin['claude-agent-acp']!));
    assert.equal(claudeAgent({ worktreePath: '/tmp/agent-office-test' }).args?.[0], CLAUDE_ACP);
  });
});

describe('Claude artifacts', () => {
  const opts = { worktreePath: '/tmp/agent-office-test' };
  const settings = (agent: AcpAgent) => (agent.sessionMeta?.['claudeCode'] as { options: { settings?: unknown } }).options.settings;

  it('are turned on for Claude workers only, and every call comes to the office', () => {
    const claude = claudeAgent(opts);
    assert.equal(claude.env?.['CLAUDE_CODE_ARTIFACT'], '1');
    assert.deepEqual(settings(claude), { showThinkingSummaries: true, permissions: { ask: ['Artifact'] } });
    for (const agent of [cursorAgent(opts), codexAgent(opts), copilotAgent(opts)]) assert.equal(agent.env?.['CLAUDE_CODE_ARTIFACT'], undefined);
  });

  it('stay on with CLAUDE_MODEL_CONFIG, whose models the settings keep', () => {
    const before = process.env['CLAUDE_MODEL_CONFIG'];
    const modelOverrides = { 'claude-opus-5-5': 'arn:aws:bedrock:opus' };
    const availableModels = ['opus', 'sonnet'];
    process.env['CLAUDE_MODEL_CONFIG'] = JSON.stringify({ modelOverrides, availableModels, other: true });
    try {
      const claude = claudeAgent(opts);
      assert.equal(claude.env?.['CLAUDE_CODE_ARTIFACT'], '1');
      assert.deepEqual(settings(claude), { modelOverrides, availableModels, permissions: { ask: ['Artifact'] } });
      process.env['CLAUDE_MODEL_CONFIG'] = 'not json';
      assert.deepEqual(settings(claudeAgent(opts)), { permissions: { ask: ['Artifact'] } });
    } finally {
      if (before === undefined) delete process.env['CLAUDE_MODEL_CONFIG'];
      else process.env['CLAUDE_MODEL_CONFIG'] = before;
    }
  });
});

describe('auto-compact', () => {
  const opts = { worktreePath: '/tmp/agent-office-test' };

  it("sets Claude Code's percent, and leaves it out for the agent's own default", () => {
    assert.equal(claudeAgent({ ...opts, autoCompact: 65 }).env?.['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'], '65');
    assert.equal(claudeAgent({ ...opts, autoCompact: null }).env?.['CLAUDE_AUTOCOMPACT_PCT_OVERRIDE'], undefined);
  });

  it("gives Codex a token limit once a report has said the window, and leaves the rest of its config", () => {
    const features = { default_mode_request_user_input: true };
    assert.deepEqual(codexConfig({ ...opts, autoCompact: 65, context: { used: 1, size: 272_000 } }), { features, model_auto_compact_token_limit: 176_800 });
    assert.deepEqual(codexConfig({ ...opts, autoCompact: 65 }), { features });
    assert.deepEqual(codexConfig({ ...opts, autoCompact: 65, context: { used: 1, size: 200_000, estimated: true } }), { features });
    assert.deepEqual(codexConfig({ ...opts, autoCompact: null, context: { used: 1, size: 272_000 } }), { features });
    assert.deepEqual(JSON.parse(codexAgent({ ...opts, autoCompact: 50, context: { used: 1, size: 100_000 } }).env!['CODEX_CONFIG']!), { features, model_auto_compact_token_limit: 50_000 });
  });
});

/** A CLI that writes down what it was started with, then answers enough to open a session. */
const ENV_AGENT = String.raw`
const { writeFileSync } = require('node:fs');
writeFileSync(process.env.ENV_LOG, JSON.stringify({ GH_TOKEN: process.env.GH_TOKEN ?? null, CODEX_CONFIG: process.env.CODEX_CONFIG ?? null }));
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const m = JSON.parse(line);
  const result = m.method === 'initialize' ? { protocolVersion: 1, agentCapabilities: {} } : m.method === 'session/new' ? { sessionId: 's1' } : {};
  if (m.id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\n');
});
`;

describe("a worker's environment", () => {
  const started = async (agentFor: (opts: RunnerOptions) => AcpAgent, env: RunnerOptions['env']) => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-env-'));
    const script = join(dir, 'agent.cjs');
    writeFileSync(script, ENV_AGENT);
    process.env.ENV_LOG = join(dir, 'env.json');
    const opts: RunnerOptions = { worktreePath: dir, env };
    const runner = new AcpRunner(opts, { ...agentFor(opts), command: process.execPath, args: [script] });
    try {
      await runner.start();
      return JSON.parse(readFileSync(join(dir, 'env.json'), 'utf8')) as { GH_TOKEN: string | null; CODEX_CONFIG: string | null };
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it("hands the CLI the repo account's GitHub token", async () => {
    assert.equal((await started(claudeAgent, async () => ({ GH_TOKEN: 'gho_work' }))).GH_TOKEN, 'gho_work');
  });

  it("has Codex set it in every command's environment too", async () => {
    const seen = await started(codexAgent, async () => ({ GH_TOKEN: 'gho_work' }));
    assert.deepEqual(JSON.parse(seen.CODEX_CONFIG!).shell_environment_policy, { set: { GH_TOKEN: 'gho_work' } });
    const none = await started(codexAgent, async () => ({}));
    assert.equal(JSON.parse(none.CODEX_CONFIG!).shell_environment_policy, undefined);
  });

  it('still starts when the token cannot be read', async () => {
    const before = process.env.GH_TOKEN;
    delete process.env.GH_TOKEN;
    try {
      assert.equal((await started(claudeAgent, async () => { throw new Error('gh is not installed'); })).GH_TOKEN, null);
    } finally {
      if (before !== undefined) process.env.GH_TOKEN = before;
    }
  });
});

describe("Claude Code's thinking", () => {
  const summarized = { type: 'adaptive', display: 'summarized' };
  const shown = { showThinkingSummaries: true };

  it('is shown summarized on the default model and the adaptive ones', () => {
    assert.deepEqual(thinkingSummaries(null, {}), { settings: shown, thinking: summarized });
    assert.deepEqual(thinkingSummaries('opus', {}), { settings: shown, thinking: summarized });
  });

  it('is shown on Haiku without setting a thinking mode it does not have', () => {
    assert.deepEqual(thinkingSummaries('haiku', {}), { settings: shown });
    assert.deepEqual(thinkingSummaries('claude-haiku-4-5-20251001', {}), { settings: shown });
  });

  it('keeps the mode or budget MAX_THINKING_TOKENS chose', () => {
    assert.deepEqual(thinkingSummaries('opus', { MAX_THINKING_TOKENS: '0' }), { settings: shown });
    assert.deepEqual(thinkingSummaries('opus', { MAX_THINKING_TOKENS: '8000' }), { settings: shown });
  });

  it('leaves the settings to CLAUDE_MODEL_CONFIG when that is set', () => {
    assert.deepEqual(thinkingSummaries('opus', { CLAUDE_MODEL_CONFIG: '{}' }), { thinking: summarized });
  });
});

describe('Claude Code over ACP', () => {
  const mcp = { type: 'http' as const, name: 'jira', url: 'http://127.0.0.1:1/api/mcp/jira', headers: [] };

  it('opens a session with project settings only, the office tools, and edits accepted', async () => {
    const { said, asked, sent } = await runClaudeTurn({ model: 'opus', mcpServers: () => [mcp] }, true);
    const session = sent('session/new')!;
    assert.deepEqual(session['mcpServers'], [mcp]);
    assert.deepEqual(session['_meta'], {
      claudeCode: {
        options: {
          settingSources: ['project'],
          model: 'opus',
          settings: { showThinkingSummaries: true, permissions: { ask: ['Artifact'] } },
          thinking: { type: 'adaptive', display: 'summarized' },
        },
      },
    });
    assert.equal(session['additionalDirectories'], undefined);
    assert.equal(sent('session/set_mode')!['modeId'], 'acceptEdits');
    assert.equal(asked, true);
    assert.equal(said, 'allow-once');
  });

  it("sets the worker's own model and effort on the session", async () => {
    const { config } = await runClaudeTurn({ model: 'sonnet', effort: 'high' }, true);
    assert.deepEqual(config(), ['model=sonnet', 'effort=high']);
  });

  it('puts the model back to its default and effort on Medium when the worker has none, and leaves effort off a model without it', async () => {
    assert.deepEqual((await runClaudeTurn({}, true)).config(), ['model=default', 'effort=medium']);
    assert.deepEqual((await runClaudeTurn({ model: 'haiku', effort: 'max' }, true)).config(), ['model=haiku']);
  });

  const efforts = (currentValue: string) => [
    {
      id: 'effort',
      category: 'thought_level',
      currentValue,
      options: [{ value: 'default', name: 'Default' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }],
    },
  ];

  it("runs Default effort on Medium even when the user's settings chose a higher level", async () => {
    const { config, ownMenu } = await runClaudeTurn({}, true, claudeAgent, efforts('high'));
    assert.deepEqual(config(), ['model=default', 'effort=medium']);
    assert.deepEqual(ownMenu?.startedOn, { effort: 'medium' });
  });

  it('names Medium as Default effort when no settings chose a level', async () => {
    const { config, ownMenu } = await runClaudeTurn({}, true, claudeAgent, efforts('default'));
    assert.deepEqual(config(), ['model=default', 'effort=medium']);
    assert.deepEqual(ownMenu?.startedOn, { effort: 'medium' });
  });

  it("keeps the session's own menu, with no Default entry, and names the model Claude Code's default comes to", async () => {
    const claudeConfig = [
      {
        id: 'model',
        category: 'model',
        currentValue: 'default',
        options: [
          { value: 'default', name: 'Default (recommended)', description: 'Opus 5.5' },
          { value: 'opus', name: 'Opus 5.5', description: 'For complex work' },
          { value: 'sonnet', name: 'Sonnet 5.5' },
        ],
      },
      { id: 'effort', category: 'thought_level', currentValue: 'default', options: [{ value: 'default', name: 'Default' }, { value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] },
    ];
    const { ownMenu } = await runClaudeTurn({ model: 'sonnet' }, true, claudeAgent, claudeConfig);
    assert.deepEqual(ownMenu, {
      models: [
        { value: 'opus', label: 'Opus 5.5', hint: 'For complex work' },
        { value: 'sonnet', label: 'Sonnet 5.5' },
      ],
      efforts: [
        { value: 'medium', label: 'Medium' },
        { value: 'high', label: 'High' },
      ],
      startedOn: { model: 'opus', effort: 'medium' },
    });
  });

  it('has no menu of its own when the session lists no settings', async () => {
    assert.equal((await runClaudeTurn({}, true)).ownMenu, null);
  });

  it('asks before edits in its own worktree on Ask first', async () => {
    const { sent } = await runClaudeTurn({ permission: 'ask' }, true);
    assert.equal(sent('session/set_mode')!['modeId'], 'default');
  });

  it('lets edits inside the notes folder through without asking, and reads the repo from there', async () => {
    const { said, asked, sent } = await runClaudeTurn({ readOnlyRepo: '/repo' }, true);
    assert.deepEqual(sent('session/new')!['additionalDirectories'], ['/repo']);
    assert.equal(sent('session/set_mode')!['modeId'], 'default');
    assert.equal(asked, false);
    assert.equal(said, 'allow-once');
  });

  it('does not take the history replayed on resume for a new reply', async () => {
    const { said, sent } = await runClaudeTurn({ chatId: 'earlier' }, true);
    assert.equal(sent('session/load')!['sessionId'], 'earlier');
    assert.equal(said, 'allow-once');
  });

  it('still refuses edits outside the notes folder before the worktree exists', async () => {
    const { said, asked } = await runClaudeTurn({ readOnlyRepo: '/repo' }, false);
    assert.equal(asked, false);
    assert.equal(said, 'reject-once');
  });

  it('says on the refused step that there is no worktree yet, not that the user refused', () => {
    const runner = new AcpRunner({ worktreePath: '/notes', readOnlyRepo: '/repo' }, claudeAgent({ worktreePath: '/notes' }));
    const events: RunnerEvent[] = [];
    runner.onEvent((e) => events.push(e));
    const options = [{ optionId: 'allow-once', kind: 'allow_once' }, { optionId: 'reject-once', kind: 'reject_once' }];
    void runner['onPermissionRequest']({ options, toolCall: { toolCallId: 'c1', kind: 'edit', rawInput: { file_path: '/repo/a.ts' } } });
    runner['handleNotification']('session/update', {
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'failed', rawOutput: 'User refused permission to run tool' },
    });
    runner['handleNotification']('session/update', {
      update: { sessionUpdate: 'tool_call_update', toolCallId: 'c2', status: 'failed', rawOutput: 'User refused permission to run tool' },
    });

    const ends = events.filter((e) => e.kind === 'tool_end');
    assert.deepEqual(ends.map((e) => e.kind === 'tool_end' && e.output), [NO_WORKTREE_YET, 'User refused permission to run tool']);
  });
});

describe('Codex over ACP', () => {
  it('works in the workspace on its own model, and passes the office tools', async () => {
    const mcp = { type: 'http' as const, name: 'jira', url: 'http://127.0.0.1:1/api/mcp/jira', headers: [] };
    const { asked, said, sent } = await runClaudeTurn({ model: 'sonnet', mcpServers: () => [mcp] }, true, codexAgent);
    assert.deepEqual(sent('session/new')!['mcpServers'], [mcp]);
    assert.equal(sent('session/set_mode')!['modeId'], 'workspace-write');
    assert.equal(sent('session/set_config_option'), undefined);
    assert.equal(asked, true);
    assert.equal(said, 'allow-once');
  });

  const offered = [
    {
      id: 'model',
      category: 'model',
      currentValue: 'gpt-a',
      options: [
        { value: 'gpt-a', name: 'GPT A', description: 'Workhorse' },
        { value: 'gpt-6.2-astra', name: 'GPT-6.2 Astra' },
      ],
    },
    {
      id: 'reasoning_effort',
      category: 'thought_level',
      currentValue: 'medium',
      options: [
        { value: 'medium', name: 'Medium' },
        { value: 'ultra', name: 'Ultra' },
      ],
    },
  ];

  it('offers only the models and efforts the CLI lists, and records what it started on', async () => {
    const { menu, model } = await runClaudeTurn({}, true, codexAgent, offered);
    assert.deepEqual(menu.models, [
      { value: 'gpt-a', label: 'GPT A', hint: 'Workhorse' },
      { value: 'gpt-6.2-astra', label: 'GPT-6.2 Astra' },
    ]);
    assert.deepEqual(menu.efforts.map((e) => e.value), ['medium', 'ultra']);
    assert.deepEqual(menu.startedOn, { model: 'gpt-a', effort: 'medium' });
    assert.equal(model, 'GPT A');
  });

  it('sets the model and effort a worker picked from that list', async () => {
    const { config } = await runClaudeTurn({ model: 'gpt-6.2-astra', effort: 'ultra' }, true, codexAgent, offered);
    assert.deepEqual(config(), ['model=gpt-6.2-astra', 'reasoning_effort=ultra']);
  });

  it('stays on its own default for a Claude model and effort it does not offer', async () => {
    const { config } = await runClaudeTurn({ model: 'sonnet', effort: 'max' }, true, codexAgent, offered);
    assert.deepEqual(config(), ['model=gpt-a', 'reasoning_effort=medium']);
  });

  it('asks before every edit for a worker set to ask first', async () => {
    const { sent } = await runClaudeTurn({ permission: 'ask' }, true, codexAgent);
    assert.equal(sent('session/set_mode')!['modeId'], 'read-only');
  });

  it('is read-only while analyzing, with the repo as an extra directory', async () => {
    const { sent } = await runClaudeTurn({ readOnlyRepo: '/repo' }, true, codexAgent);
    assert.deepEqual(sent('session/new')!['additionalDirectories'], ['/repo']);
    assert.equal(sent('session/set_mode')!['modeId'], 'read-only');
    assert.equal(sent('session/set_config_option'), undefined);
  });
});

/** Asks to read the file READ_PATH names, then ends the turn. */
const READING_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let prompt = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.method === 'session/prompt') {
    prompt = msg.id;
    send({
      jsonrpc: '2.0',
      id: 'ask-1',
      method: 'session/request_permission',
      params: {
        sessionId: 'fake',
        toolCall: { toolCallId: 'call-1', title: 'Read file', kind: 'read', locations: [{ path: process.env.READ_PATH }] },
        options: [
          { optionId: 'allow-once', name: 'Allow', kind: 'allow_once' },
          { optionId: 'reject-once', name: 'Reject', kind: 'reject_once' },
        ],
      },
    });
  } else if (msg.id === 'ask-1') {
    send({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
  }
});
`;

describe('a researcher reading repos beside its own', () => {
  /** Whether a read of `path` comes to the office marked as only reading the worker's own folders. */
  async function readOnly(path: string): Promise<boolean | undefined> {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-reader-'));
    const script = join(dir, 'agent.cjs');
    writeFileSync(script, READING_AGENT);
    process.env.READ_PATH = path;
    const opts = { worktreePath: dir, readOnlyRepo: '/repos/web', extraRepos: ['/repos/api'] };
    const runner = new AcpRunner(opts, { ...claudeAgent(opts), command: process.execPath, args: [script] });
    let flag: boolean | undefined;
    const ended = new Promise<void>((resolve) => {
      runner.onEvent((e) => {
        if (e.kind === 'permission_request') {
          flag = e.request.readOnly;
          void runner.answerPermission(e.request.id, true);
        }
        if (e.kind === 'turn_end') resolve();
      });
    });
    try {
      await runner.start();
      await runner.prompt('go');
      await ended;
      return flag;
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  }

  it('reads them without asking, as it does its own repo, and nothing else', async () => {
    assert.equal(await readOnly('/repos/api/src/filters.ts'), true);
    assert.equal(await readOnly('/repos/web/src/app.ts'), true);
    assert.equal(await readOnly('/repos/billing/src/app.ts'), undefined);
  });

  it('opens them to the session with its own repo and files', () => {
    const opts = { worktreePath: '/wt', readOnlyRepo: '/repos/web', extraRepos: ['/repos/api'], uploadsDir: '/up' };
    assert.deepEqual(claudeAgent(opts).additionalDirectories, ['/repos/web', '/repos/api', '/up']);
    assert.deepEqual(codexAgent(opts).additionalDirectories, ['/repos/web', '/repos/api', '/up']);
    assert.deepEqual(copilotAgent(opts).args.slice(2), ['--add-dir', '/repos/web', '--add-dir', '/repos/api', '--add-dir', '/up']);
    // With no repo of its own held read only, nothing would stop it changing them.
    assert.deepEqual(claudeAgent({ ...opts, readOnlyRepo: null }).additionalDirectories, ['/up']);
  });
});

describe('Copilot over ACP', () => {
  it('runs the bundled CLI on its own model, with the extra directories as flags', () => {
    const agent = copilotAgent({ worktreePath: '/wt', model: 'sonnet', readOnlyRepo: '/repo', uploadsDir: '/up' });
    assert.equal(agent.mode, 'copilot');
    assert.deepEqual(agent.args, [COPILOT_CLI, '--acp', '--add-dir', '/repo', '--add-dir', '/up']);
    assert.equal(agent.passMcpServers, true);
  });

  it('reports the model the CLI picked, not the Claude one the worker was set to', () => {
    const runner = new AcpRunner({ worktreePath: '/wt', model: 'sonnet' }, copilotAgent({ worktreePath: '/wt' }));
    assert.equal(runner.model, null);
  });

  it('still refuses edits outside the notes folder while analyzing', async () => {
    const { said, asked } = await runClaudeTurn({ readOnlyRepo: '/repo' }, false, copilotAgent);
    assert.equal(asked, false);
    assert.equal(said, 'reject-once');
  });
});

describe('the model an ACP session reports', () => {
  const options = [
    { value: 'default', name: 'Default (recommended)', description: 'Opus 5.5' },
    { value: 'sonnet', name: 'Sonnet 5.5', description: 'Most efficient for simpler tasks' },
  ];

  it('names the model behind the default', () => {
    assert.equal(modelLabel({ configOptions: [{ id: 'model', category: 'model', currentValue: 'default', options }] }), 'Opus 5.5');
  });

  it('names a chosen model', () => {
    assert.equal(modelLabel({ configOptions: [{ id: 'model', category: 'model', currentValue: 'sonnet', options }] }), 'Sonnet 5.5');
  });

  it('names the configured model, which the session still reports as the default', () => {
    assert.equal(modelLabel({ configOptions: [{ id: 'model', category: 'model', currentValue: 'default', options }] }, 'sonnet'), 'Sonnet 5.5');
  });

  it('shows a configured model the session does not list as it was written', () => {
    assert.equal(modelLabel({ configOptions: [{ id: 'model', category: 'model', currentValue: 'default', options }] }, 'claude-haiku-4-5'), 'claude-haiku-4-5');
  });

  it('falls back to the models state', () => {
    assert.equal(modelLabel({ models: { currentModelId: 'gpt-5', availableModels: [{ modelId: 'gpt-5', name: 'GPT-5' }] } }), 'GPT-5');
  });

  it('is null when the session says nothing', () => {
    assert.equal(modelLabel({ sessionId: 'x' }), null);
  });
});

describe('the slash commands an ACP session offers', () => {
  it('keeps each name, description and input hint', () => {
    assert.deepEqual(
      slashCommands([
        { name: 'review', description: 'Review a PR ', input: { hint: 'PR number' } },
        { name: '/release-notes', description: 'How to write release notes', input: null },
      ]),
      [
        { name: 'review', description: 'Review a PR', hint: 'PR number' },
        { name: 'release-notes', description: 'How to write release notes', hint: null },
      ],
    );
  });

  it('drops entries without a name, and anything that is not a list', () => {
    assert.deepEqual(slashCommands([{ description: 'nameless' }, null, { name: ' ' }]), []);
    assert.deepEqual(slashCommands(undefined), []);
  });
});

const SESSIONS_AGENT = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let next = 0;
const hanging = new Map();
const say = (sessionId, text) =>
  send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const p = msg.params ?? {};
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 's' + ++next } });
  } else if (msg.method === 'session/load') {
    say(p.sessionId, 'replayed history');
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  } else if (msg.method === 'session/prompt') {
    const text = p.prompt.map((b) => b.text ?? '').join('');
    if (text === 'hang') {
      hanging.set(p.sessionId, msg.id);
      return;
    }
    say(p.sessionId, p.sessionId + ':' + text);
    send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  } else if (msg.method === 'session/cancel') {
    const id = hanging.get(p.sessionId);
    hanging.delete(p.sessionId);
    send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    setTimeout(() => say(p.sessionId, 'late from ' + p.sessionId), 50);
  }
});
`;

/**
 * Announces a bare "Terminal", the way Claude Code does before a command has
 * its details, and ends the turn without ever running it. On "hang" it waits
 * for a cancel instead.
 */
const BARE_STEP_AGENT = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let hanging = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const p = msg.params ?? {};
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      method: 'session/update',
      params: { sessionId: 'fake', update: { sessionUpdate: 'tool_call', toolCallId: 'call-1', title: 'Terminal', kind: 'execute', status: 'pending' } },
    });
    if (p.prompt.map((b) => b.text ?? '').join('') === 'hang') hanging = msg.id;
    else send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } });
  } else if (msg.method === 'session/cancel') {
    send({ jsonrpc: '2.0', id: hanging, result: { stopReason: 'cancelled' } });
  }
});
`;

describe('a step announced just before the turn ends', () => {
  const steps = async (text: string, stop: (runner: AcpRunner) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-bare-'));
    const command = join(dir, 'agent');
    writeFileSync(command, BARE_STEP_AGENT);
    chmodSync(command, 0o755);
    const runner = new AcpRunner({ worktreePath: dir, command });
    const kinds: string[] = [];
    runner.onEvent((e) => {
      if (e.kind === 'tool_start' || e.kind === 'turn_end') kinds.push(e.kind);
    });
    try {
      await runner.start();
      await runner.prompt(text);
      await stop(runner);
      // Past the wait for the step's details.
      await new Promise((resolve) => setTimeout(resolve, 1500));
      return kinds;
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  };

  it('is never started once the turn has ended', async () => {
    const kinds = await steps('go', async (runner) => {
      while (runner.isBusy) await new Promise((resolve) => setTimeout(resolve, 10));
    });
    assert.deepEqual(kinds, ['turn_end']);
  });

  it('is never started once the turn has been stopped', async () => {
    const kinds = await steps('hang', (runner) => runner.cancel());
    assert.deepEqual(kinds, ['turn_end']);
  });
});

/**
 * Sends agents off the way Claude Code does once the client takes them: each
 * announced in the worker's session, working in a session of its own, and
 * reported finished. On "go" one of two finishes and the turn ends with the
 * other still out; on "hang" it waits for a cancel with one out.
 */
const HELPERS_AGENT = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
const update = (sessionId, u) => send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId, update: u } });
let caps = null;
let hanging = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  const p = msg.params ?? {};
  if (msg.method === 'initialize') {
    caps = p.clientCapabilities;
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'root' } });
  } else if (msg.method === 'session/prompt') {
    update('root', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'subagents=' + JSON.stringify(caps.subagents) } });
    update('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'a1', name: 'Sleep A', task: 'Sleep for\\n60 seconds', capabilities: {} });
    if (p.prompt.map((b) => b.text ?? '').join('') === 'hang') {
      hanging = msg.id;
      return;
    }
    update('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'a2', name: 'Sleep B', task: 'Sleep B', capabilities: {} });
    update('a1', { sessionUpdate: 'tool_call', toolCallId: 'c1', title: '\`sleep 60\`', kind: 'execute', rawInput: { command: 'sleep 60' } });
    update('stranger', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'not ours' } });
    update('a1', { sessionUpdate: 'tool_call_update', toolCallId: 'c1', status: 'completed' });
    update('root', { sessionUpdate: 'subagent_state_update', subagentSessionId: 'a1', state: 'completed' });
    setTimeout(() => send({ jsonrpc: '2.0', id: msg.id, result: { stopReason: 'end_turn' } }), 20);
  } else if (msg.method === 'session/cancel') {
    send({ jsonrpc: '2.0', id: hanging, result: { stopReason: 'cancelled' } });
  } else if (msg.id !== undefined) {
    send({ jsonrpc: '2.0', id: msg.id, result: {} });
  }
});
`;

describe('agents Claude Code sends off', () => {
  const watch = async (text: string, stop: (runner: AcpRunner) => Promise<void>) => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-helpers-'));
    const script = join(dir, 'agent.cjs');
    writeFileSync(script, HELPERS_AGENT);
    const opts = { worktreePath: dir };
    const runner = new AcpRunner(opts, { ...claudeAgent(opts), command: process.execPath, args: [script] });
    const seen: string[] = [];
    let said = '';
    runner.onEvent((e) => {
      if (e.kind === 'text_delta') said += e.text;
      if (e.kind === 'background') seen.push(`waiting on ${e.agents.map((a) => a.name).join(', ') || 'none'}`);
      if (e.kind === 'tool_start') seen.push(`start ${e.callId} ${e.label}`);
      if (e.kind === 'tool_end') seen.push(`end ${e.callId}`);
      if (e.kind === 'helper_type') seen.push(`type ${e.callId} ${e.agentType}`);
      if (e.kind === 'turn_end') seen.push('turn_end');
    });
    try {
      await runner.start();
      await runner.prompt(text);
      await stop(runner);
      return { seen, said, after: runner.backgroundAgents };
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  };
  const settle = async (runner: AcpRunner) => {
    while (runner.isBusy) await new Promise((resolve) => setTimeout(resolve, 10));
  };

  it('asks to hear about them, shows each as a step, and keeps their own steps', async () => {
    const { seen, said } = await watch('go', settle);
    assert.equal(said, 'subagents={}');
    assert.deepEqual(seen, [
      'start a1 Sleep A',
      'waiting on Sleep A',
      'start a2 Sleep B',
      'waiting on Sleep A, Sleep B',
      'start c1 `sleep 60`',
      'end c1',
      'end a1',
      'waiting on Sleep B',
      'turn_end',
      'waiting on none',
    ]);
  });

  it('keeps the task on one line, and forgets them when the turn is stopped', async () => {
    const { seen, after } = await watch('hang', async (runner) => {
      while (!runner.backgroundAgents.length) await new Promise((resolve) => setTimeout(resolve, 10));
      const [only] = runner.backgroundAgents;
      assert.equal(only?.task, 'Sleep for 60 seconds');
      assert.ok(!Number.isNaN(Date.parse(only!.since)));
      await runner.cancel();
    });
    assert.deepEqual(seen.slice(-2), ['waiting on none', 'turn_end']);
    assert.deepEqual(after, []);
  });

  it('is not asked of the other CLIs', () => {
    const opts = { worktreePath: tmpdir() };
    for (const agent of [cursorAgent(opts), codexAgent(opts), copilotAgent(opts)]) assert.equal(agent.subagents, undefined);
  });

  it("says which named agent one is, from Claude Code's note of it", async () => {
    const claude = mkdtempSync(join(tmpdir(), 'agent-office-claude-config-'));
    const notes = join(claude, 'projects', '-somewhere-else', 'root', 'subagents');
    mkdirSync(notes, { recursive: true });
    writeFileSync(join(notes, 'agent-a1.meta.json'), JSON.stringify({ agentType: 'planner', description: 'Sleep A', toolUseId: 'toolu_1' }));
    const before = process.env.CLAUDE_CONFIG_DIR;
    process.env.CLAUDE_CONFIG_DIR = claude;
    try {
      const { seen } = await watch('go', settle);
      assert.deepEqual(seen.slice(0, 3), ['start a1 Sleep A', 'waiting on Sleep A', 'type a1 planner']);
      assert.equal(seen.filter((s) => s.startsWith('type ')).length, 1);
    } finally {
      if (before === undefined) delete process.env.CLAUDE_CONFIG_DIR;
      else process.env.CLAUDE_CONFIG_DIR = before;
      rmSync(claude, { recursive: true, force: true });
    }
  });
});

describe("Claude Code's note of an agent's type", () => {
  const notes = (cwd: string) => {
    const claude = mkdtempSync(join(tmpdir(), 'agent-office-claude-notes-'));
    const write = (dir: string, id: string, text: string) => {
      mkdirSync(join(claude, 'projects', dir, 's-1', 'subagents'), { recursive: true });
      writeFileSync(join(claude, 'projects', dir, 's-1', 'subagents', `agent-${id}.meta.json`), text);
    };
    write(cwd.replace(/[^a-zA-Z0-9]/g, '-'), 'a1', JSON.stringify({ agentType: ' Explore ', toolUseId: 'toolu_1' }));
    write('-another-folder', 'a2', JSON.stringify({ agentType: 'planner' }));
    write('-another-folder', 'a3', '{not json');
    write('-another-folder', 'a4', JSON.stringify({ agentType: '' }));
    write('-another-folder', 'a5', 'null');
    return claude;
  };

  it("reads it from the session's folder, or finds the session in another", () => {
    const cwd = '/Users/me/.agent-office/notes/ask-1';
    const claude = notes(cwd);
    try {
      assert.equal(claudeAgentType('s-1', 'a1', cwd, claude), 'Explore');
      assert.equal(claudeAgentType('s-1', 'a2', cwd, claude), 'planner');
      // A finished agent picked up again is the same one.
      assert.equal(claudeAgentType('s-1', 'a2:generation:2', cwd, claude), 'planner');
    } finally {
      rmSync(claude, { recursive: true, force: true });
    }
  });

  it('is null when there is no note, or nothing usable in it', () => {
    const cwd = '/work/web';
    const claude = notes(cwd);
    try {
      for (const id of ['a3', 'a4', 'a5', 'a9', '../a1', '']) assert.equal(claudeAgentType('s-1', id, cwd, claude), null, id);
      assert.equal(claudeAgentType('../s-1', 'a1', cwd, claude), null);
      assert.equal(claudeAgentType('s-1', 'a1', cwd, join(claude, 'missing')), null);
    } finally {
      rmSync(claude, { recursive: true, force: true });
    }
  });
});

describe('switching an ACP session in place', () => {
  it('keeps the process, cancels the turn, and keeps the old session out of the new one', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-sessions-'));
    const command = join(dir, 'agent');
    writeFileSync(command, SESSIONS_AGENT);
    chmodSync(command, 0o755);

    const runner = new AcpRunner({ worktreePath: dir, command });
    let said = '';
    const sessions: string[] = [];
    let ends = 0;
    let onEnd = () => {};
    runner.onEvent((e) => {
      if (e.kind === 'text_delta') said += e.text + '|';
      if (e.kind === 'session') sessions.push(e.chatId);
      if (e.kind === 'turn_end') {
        ends++;
        onEnd();
      }
    });
    const turn = async (text: string) => {
      const done = new Promise<void>((resolve) => (onEnd = resolve));
      await runner.prompt(text);
      await done;
    };

    try {
      await runner.start();
      const { pid } = await runner.probe();
      await turn('a');

      await runner.prompt('hang');
      assert.equal(runner.isBusy, true);
      assert.equal(await runner.switchSession(null), true);
      assert.equal(runner.isBusy, false);
      assert.equal(runner.chatId, null);
      await turn('b');
      await new Promise((resolve) => setTimeout(resolve, 150));

      assert.equal(await runner.switchSession('s1'), true);
      await turn('c');

      assert.equal((await runner.probe()).pid, pid);
      assert.equal(said, 's1:a|s2:b|s1:c|');
      assert.deepEqual(sessions, ['s1', 's2', 's1']);
      assert.equal(runner.chatId, 's1');
      assert.equal(ends, 4);
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('does not switch before the process has started', async () => {
    const runner = new AcpRunner({ worktreePath: tmpdir(), command: 'unused' });
    assert.equal(await runner.switchSession(null), false);
  });
});

describe('a turn started as the last one ends', () => {
  // The office starts a message that waited for the turn's end from its turn_end (ASK-306).
  it('stays busy, so what is typed during it waits and Send now can reach it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-sessions-'));
    const command = join(dir, 'agent');
    writeFileSync(command, SESSIONS_AGENT);
    chmodSync(command, 0o755);

    const runner = new AcpRunner({ worktreePath: dir, command });
    let ends = 0;
    const ended = new Promise<void>((resolve) => {
      runner.onEvent((e) => {
        if (e.kind !== 'turn_end' || ends++) return;
        void runner.prompt('hang');
        resolve();
      });
    });
    try {
      await runner.start();
      await runner.prompt('a');
      await ended;
      await new Promise((resolve) => setTimeout(resolve, 50));
      assert.equal(runner.isBusy, true);
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

/** Fails every prompt the way Codex does once the plan's usage is used up. */
const LIMITED_AGENT = `#!/usr/bin/env node
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/prompt') {
    send({
      jsonrpc: '2.0',
      id: msg.id,
      error: { code: -32603, message: 'Internal error', data: { message: "You've hit your usage limit. Try again at 3:00 PM.", codexErrorInfo: 'usageLimitExceeded' } },
    });
  }
});
`;

describe('a runner whose plan has run out', () => {
  it('fails the turn saying so, not "Internal error"', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-limited-'));
    const command = join(dir, 'agent');
    writeFileSync(command, LIMITED_AGENT);
    chmodSync(command, 0o755);
    const runner = new AcpRunner({ worktreePath: dir, command });
    const failed = new Promise<string>((resolve) => {
      runner.onEvent((e) => {
        if (e.kind === 'error') resolve(e.message);
      });
    });
    try {
      await runner.start();
      await runner.prompt('go');
      const message = await failed;
      assert.equal(message, "You've hit your usage limit. Try again at 3:00 PM.");
      assert.equal(classifyRunnerError('codex', message).shortMessage, 'Usage limit reached');
    } finally {
      await runner.dispose();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('a runner whose CLI is not installed', () => {
  it('fails to start with why, and without raising a second error', async () => {
    const runner = new AcpRunner({ worktreePath: tmpdir(), command: 'agent-office-no-such-cli' });
    const errors: string[] = [];
    runner.onEvent((e) => {
      if (e.kind === 'error') errors.push(e.message);
    });
    await assert.rejects(runner.start(), /Could not start `agent-office-no-such-cli acp`: spawn agent-office-no-such-cli ENOENT/);
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(errors, []);
    assert.equal(runner.isStarted, false);
  });
});

describe('a runner whose worktree has been deleted', () => {
  it('says the folder is gone, not that the CLI is missing', async () => {
    const gone = join(tmpdir(), `agent-office-gone-${process.pid}`);
    const runner = new AcpRunner({ worktreePath: gone }, { ...claudeAgent({ worktreePath: gone }), command: process.execPath, args: [] });
    const err = await runner.start().then(() => null, (e: Error) => e);
    assert.equal(err?.message, `\`${gone}\` no longer exists.`);
    const classified = classifyRunnerError('claude', err!.message);
    assert.notEqual(classified.type, 'cli_missing');
    assert.equal(classified.shortMessage, 'Worktree is gone');
    assert.equal(runner.isStarted, false);
  });
});

describe('a runner error shown to the user', () => {
  it('says how to sign in to the runner that asked', () => {
    assert.match(explainRunnerError('copilot', 'Authentication required'), /npx @github\/copilot login/);
    assert.match(explainRunnerError('codex', 'Copilot could not open a session: Authentication required'), /npx @openai\/codex login/);
  });

  it('says the Cursor CLI is missing rather than how the spawn failed', () => {
    assert.equal(
      explainRunnerError('acp', 'Could not start `agent acp`: spawn agent ENOENT'),
      'The Cursor CLI is not installed: `agent` is not on your PATH.',
    );
  });

  it('names the command, not the label, of a missing CLI', () => {
    assert.equal(
      explainRunnerError('claude', 'spawn claude ENOENT'),
      'The Claude Code CLI is not installed: `claude` is not on your PATH.',
    );
    assert.match(explainRunnerError('copilot', 'spawn copilot ENOENT'), /`copilot` is not on your PATH/);
    assert.match(explainRunnerError('codex', 'spawn codex ENOENT'), /`codex` is not on your PATH/);
  });

  it('leaves any other error as it was', () => {
    assert.equal(explainRunnerError('claude', 'The agent process exited with code 1.'), 'The agent process exited with code 1.');
  });
});

describe('classifying runner errors', () => {
  it('classifies out-of-credits errors as quota with switch_model action', () => {
    const err = classifyRunnerError('claude', 'You are out of usage credits for this model.');
    assert.equal(err.type, 'quota');
    assert.equal(err.action, 'switch_model');
    assert.equal(err.shortMessage, 'Out of credits');
  });

  it('says in plain words that Claude ended the turn with a tool still open, with Retry (#863)', () => {
    const err = classifyRunnerError('claude', 'Claude ended the turn without returning results for tool calls: toolu_01, toolu_02');
    assert.equal(err.type, 'tool_unfinished');
    assert.equal(err.action, 'retry');
    assert.equal(err.message, 'Claude stopped before a tool it started had finished. Retry to carry on.');
    assert.equal(err.shortMessage, 'A tool did not finish');
  });

  it('classifies a used-up plan as quota, however the runner words it', () => {
    for (const message of [
      "You've hit your session limit · resets 5pm (America/Los_Angeles)",
      "You've reached your Opus limit",
      "You've hit your usage limit. Upgrade to Pro or try again at 3:00 PM.",
    ]) {
      const err = classifyRunnerError('claude', message);
      assert.equal(err.type, 'quota', message);
      assert.equal(err.shortMessage, 'Usage limit reached', message);
      assert.equal(err.message, message);
    }
  });

  it('classifies quota exhausted errors as quota', () => {
    const err = classifyRunnerError('claude', 'Error: quota_exhausted');
    assert.equal(err.type, 'quota');
    assert.equal(err.action, 'switch_model');
  });

  it('classifies rate limit errors as rate_limit with wait action', () => {
    const err = classifyRunnerError('claude', 'Rate limit exceeded. Please try again later.');
    assert.equal(err.type, 'rate_limit');
    assert.equal(err.action, 'wait');
    assert.equal(err.shortMessage, 'Rate limited');
  });

  it('classifies 429 errors as rate_limit', () => {
    const err = classifyRunnerError('claude', 'Error 429: Too many requests');
    assert.equal(err.type, 'rate_limit');
    assert.equal(err.action, 'wait');
  });

  it('classifies overloaded errors as overloaded with retry action', () => {
    const err = classifyRunnerError('claude', 'The service is currently overloaded. Please try again.');
    assert.equal(err.type, 'overloaded');
    assert.equal(err.action, 'retry');
    assert.equal(err.shortMessage, 'Service overloaded');
  });

  it('classifies model unavailable errors as model_unavailable with switch_model action', () => {
    const err = classifyRunnerError('claude', 'Model not available: claude-5-ultra');
    assert.equal(err.type, 'model_unavailable');
    assert.equal(err.action, 'switch_model');
    assert.equal(err.shortMessage, 'Model unavailable');
  });

  it('classifies connection errors as connection with retry action', () => {
    const err = classifyRunnerError('claude', 'Error: ECONNREFUSED');
    assert.equal(err.type, 'connection');
    assert.equal(err.action, 'retry');
    assert.equal(err.shortMessage, 'Connection failed');
  });

  it('classifies a dropped socket as a network error', () => {
    for (const message of ['read ECONNRESET', 'socket hang up', 'Error: RetriableError: [aborted] Client socket disconnected']) {
      const err = classifyRunnerError('codex', message);
      assert.equal(err.type, 'connection', message);
      assert.equal(err.action, 'retry', message);
      assert.equal(err.shortMessage, 'Network error', message);
    }
  });

  it('classifies timeout errors as connection', () => {
    const err = classifyRunnerError('claude', 'Request timed out after 30s');
    assert.equal(err.type, 'connection');
    assert.equal(err.action, 'retry');
    assert.equal(err.shortMessage, 'Request timed out');
  });

  it('classifies CLI missing errors as cli_missing with install action', () => {
    const err = classifyRunnerError('claude', 'spawn claude ENOENT');
    assert.equal(err.type, 'cli_missing');
    assert.equal(err.action, 'install');
    assert.match(err.message, /not on your PATH/);
  });

  it('classifies process exit errors as process with retry action', () => {
    const err = classifyRunnerError('claude', 'The agent process exited with code 1.');
    assert.equal(err.type, 'process');
    assert.equal(err.action, 'retry');
    assert.equal(err.shortMessage, 'Process crashed');
  });

  it('classifies unknown errors as unknown with retry action', () => {
    const err = classifyRunnerError('claude', 'Something weird happened');
    assert.equal(err.type, 'unknown');
    assert.equal(err.action, 'retry');
  });

  it('truncates long short messages to 46 chars', () => {
    const longMessage = 'This is a very long error message that should be truncated for display in the bubble';
    const err = classifyRunnerError('claude', longMessage);
    assert.ok(err.shortMessage.length <= 46);
  });

  it('files a deleted worktree as worktree_gone, not unknown', () => {
    assert.equal(classifyRunnerError('claude', '`/Users/me/.agent-office/worktrees/acme/x` no longer exists.').type, 'worktree_gone');
  });

  it('reads a status code only as a status, never a number elsewhere in the text', () => {
    for (const message of [
      'SyntaxError: Unexpected token } at line 401',
      'Parsed 500 files before the agent gave up',
      'Wrote 429 lines, then stopped',
      'build step 503 of 900 did not finish',
      'invoice 402 has no customer',
    ]) {
      assert.equal(classifyRunnerError('codex', message).type, 'unknown', message);
    }
    const statuses: Array<[string, string]> = [
      ['API Error: 401 {"type":"error","error":{"type":"authentication_error"}}', 'auth'],
      ['Request failed with status code 402', 'quota'],
      ['HTTP 429 from the provider', 'rate_limit'],
      ['HTTP/1.1 503', 'overloaded'],
      ['status: 502', 'connection'],
      ['upstream returned 504 Gateway Timeout', 'connection'],
    ];
    for (const [message, type] of statuses) assert.equal(classifyRunnerError('codex', message).type, type, message);
  });

  it('sorts the new categories', () => {
    const cases: Array<[string, string]> = [
      ["This model's maximum context length is 200000 tokens", 'context_too_long'],
      ['prompt is too long: 212000 tokens > 200000 maximum', 'context_too_long'],
      ['EACCES: permission denied, open /Users/me/acme/.env', 'permission_denied'],
      ['Operation not permitted', 'permission_denied'],
      ['Internal error (-32603): session not found', 'protocol'],
      ['Could not parse the runner output: Unexpected token < in JSON at position 0', 'protocol'],
      ['Request was aborted by the user.', 'cancelled'],
      ['The operation was cancelled by user', 'cancelled'],
    ];
    for (const [message, type] of cases) assert.equal(classifyRunnerError('claude', message).type, type, message);
  });
});

const ASKING_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let prompt = null;
let caps = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    caps = msg.params.clientCapabilities;
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1 } });
  } else if (msg.method === 'session/new' || msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/prompt') {
    prompt = msg.id;
    send({ jsonrpc: '2.0', id: 'form-1', method: 'elicitation/create', params: { sessionId: 'fake', mode: 'form', ...JSON.parse(process.env.FORM) } });
    if (process.env.WITHDRAW) setTimeout(() => send({ jsonrpc: '2.0', method: '$/cancel_request', params: { requestId: 'form-1' } }), 200);
  } else if (msg.id === 'form-1') {
    const text = JSON.stringify({ caps, result: msg.result });
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fake', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    send({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
  }
});
`;

const QUESTIONS_FORM = {
  message: 'Please answer the following questions.',
  requestedSchema: {
    type: 'object',
    properties: {
      question_0: {
        type: 'string',
        title: 'Database',
        description: 'Which database?',
        oneOf: [
          { const: 'Postgres', title: 'Postgres', description: 'Relational' },
          { const: 'SQLite', title: 'SQLite' },
        ],
      },
      question_0_custom: { type: 'string', title: 'Other' },
      question_1: {
        type: 'array',
        title: 'Extras',
        description: 'Which extras?',
        items: { anyOf: [{ const: 'Cache', title: 'Cache' }, { const: 'Queue', title: 'Queue' }] },
      },
      question_1_custom: { type: 'string', title: 'Other' },
    },
  },
};

async function askTurn(
  form: unknown,
  answer: (runner: AcpRunner, request: QuestionRequest) => void,
  agentFor: (opts: RunnerOptions) => AcpAgent = claudeAgent,
  withdraw = false,
) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-ask-'));
  const script = join(dir, 'agent.cjs');
  writeFileSync(script, ASKING_AGENT);
  process.env.FORM = JSON.stringify(form);
  if (withdraw) process.env.WITHDRAW = '1';
  else delete process.env.WITHDRAW;
  const opts = { worktreePath: dir };
  const runner = new AcpRunner(opts, { ...agentFor(opts), command: process.execPath, args: [script] });
  let said = '';
  const asked: QuestionRequest[] = [];
  const resolved: string[] = [];
  const ended = new Promise<void>((resolve) => {
    runner.onEvent((e) => {
      if (e.kind === 'question_request') {
        asked.push(e.request);
        answer(runner, e.request);
      }
      if (e.kind === 'question_resolved') resolved.push(e.requestId);
      if (e.kind === 'text_delta') said += e.text;
      if (e.kind === 'turn_end') resolve();
    });
  });
  try {
    await runner.start();
    await runner.prompt('go');
    await ended;
    return { asked, resolved, ...(JSON.parse(said) as { caps: Record<string, unknown>; result: unknown }) };
  } finally {
    await runner.dispose();
    rmSync(dir, { recursive: true, force: true });
  }
}

describe('a question form from Claude Code', () => {
  it('becomes a question, and the picks go back as an accepted form', async () => {
    const { asked, resolved, caps, result } = await askTurn(QUESTIONS_FORM, (runner, request) => {
      void runner.answerQuestion(request.id, {
        question_0: { picks: ['SQLite'], other: 'for tests' },
        question_1: { picks: ['Cache', 'Queue', 'Nonsense'], other: 'Search' },
      });
    });

    assert.deepEqual(caps['elicitation'], { form: {} });
    assert.equal(asked.length, 1);
    assert.deepEqual(resolved, [asked[0]!.id]);
    assert.equal(asked[0]!.title, 'Please answer the following questions.');
    assert.deepEqual(
      asked[0]!.questions.map((q) => ({ key: q.key, header: q.header, multiple: q.multiple, otherKey: q.otherKey, options: q.options.map((o) => o.label) })),
      [
        { key: 'question_0', header: 'Database', multiple: false, otherKey: 'question_0_custom', options: ['Postgres', 'SQLite'] },
        { key: 'question_1', header: 'Extras', multiple: true, otherKey: 'question_1_custom', options: ['Cache', 'Queue'] },
      ],
    );
    assert.deepEqual(result, {
      action: 'accept',
      content: { question_0: 'SQLite', question_0_custom: 'for tests', question_1: ['Cache', 'Queue'], question_1_custom: 'Search' },
    });
  });

  it('declines a form with nothing to pick from, without asking', async () => {
    const form = { message: 'Your API key?', requestedSchema: { type: 'object', properties: { key: { type: 'string' } }, required: ['key'] } };
    const { asked, result } = await askTurn(form, () => {});
    assert.equal(asked.length, 0);
    assert.deepEqual(result, { action: 'decline' });
  });

  it('sends a skip as a decline', async () => {
    const { result } = await askTurn(QUESTIONS_FORM, (runner, request) => void runner.answerQuestion(request.id, null));
    assert.deepEqual(result, { action: 'decline' });
  });

  it('cancels the form when the turn is stopped', async () => {
    const { resolved, asked, result } = await askTurn(QUESTIONS_FORM, (runner) => void runner.cancel());
    assert.deepEqual(resolved, [asked[0]!.id]);
    assert.deepEqual(result, { action: 'cancel' });
  });

  it('takes the question away when the agent withdraws it', async () => {
    const { resolved, asked, result } = await askTurn(QUESTIONS_FORM, () => {}, claudeAgent, true);
    assert.deepEqual(resolved, [asked[0]!.id]);
    assert.deepEqual(result, { action: 'cancel' });
  });
});

const CODEX_FORM = {
  message: 'Codex needs your input to continue.',
  requestedSchema: {
    type: 'object',
    properties: {
      size: {
        type: 'string',
        title: 'What size should the pie be?',
        description: 'Size',
        _meta: { codex: { isOther: true, isSecret: false } },
        oneOf: [
          { const: 'Small', title: 'Small', description: 'For two' },
          { const: 'Large', title: 'Large' },
          { const: 'None of the above', title: 'None of the above' },
        ],
      },
      size_note: { type: 'string', title: 'Additional answer or note', _meta: { codex: { questionId: 'size', role: 'user_note', isSecret: false } } },
    },
    required: ['size'],
  },
};

describe('a question from Codex', () => {
  it('puts its question in the title and its header on the chip, and sends a typed answer as its note', async () => {
    const { asked, caps, result } = await askTurn(
      CODEX_FORM,
      (runner, request) => void runner.answerQuestion(request.id, { size: { picks: [], other: 'Medium' } }),
      codexAgent,
    );

    assert.deepEqual(caps['elicitation'], { form: {} });
    const [q] = asked[0]!.questions;
    assert.equal(asked[0]!.title, 'What size should the pie be?');
    assert.deepEqual({ header: q!.header, text: q!.text, otherKey: q!.otherKey }, { header: 'Size', text: null, otherKey: 'size_note' });
    assert.deepEqual(result, { action: 'accept', content: { size_note: 'Medium' } });
  });
});

describe('form elicitation', () => {
  it('is offered to Claude Code and Codex, which ask with it', () => {
    const opts = { worktreePath: '/tmp' };
    assert.equal(claudeAgent(opts).formElicitation, true);
    assert.equal(codexAgent(opts).formElicitation, true);
    assert.equal(copilotAgent(opts).formElicitation, undefined);
  });
});

describe('a reply that ends with the CLI reporting a failed request', () => {
  it('is an error when that is all the reply says', () => {
    const error = 'Error: RetriableError: [aborted] Client network socket disconnected before secure TLS connection was established';
    assert.deepEqual(splitRunnerError(error), { said: '', error });
    assert.deepEqual(splitRunnerError('API Error: Connection error.'), { said: '', error: 'API Error: Connection error.' });
  });

  it('keeps what the worker said before the error', () => {
    // Cursor runs each step's text together, then puts its error on a paragraph of its own.
    const said = 'Let me get the rest of the diff:Let me check if this test failure is related to the PR changes:';
    assert.deepEqual(splitRunnerError(`${said}\n\nError: RetriableError: [unavailable] Error`), {
      said,
      error: 'Error: RetriableError: [unavailable] Error',
    });
  });

  it('is not an error when the worker only mentions one', () => {
    assert.equal(splitRunnerError('I fixed the Error: handling in the login form.'), null);
    assert.equal(splitRunnerError('Error: the test was failing.\n\nI fixed it by awaiting the save.'), null);
    assert.equal(splitRunnerError('The test printed this:\nError: expected 2 to equal 3'), null);
    assert.equal(splitRunnerError('Done.\n\nError: the test was failing.\nI fixed it by awaiting the save.'), null);
    assert.equal(splitRunnerError(`Done.\n\nError: ${'x'.repeat(500)}`), null);
    assert.equal(splitRunnerError(''), null);
  });
});

/**
 * Adapter fixtures for the two shapes of helper report, fed straight to the
 * runner. They prove the parsing and the states only, not what a real CLI
 * sends: the real CLI checks are in the PR.
 *
 * - claude-agent-acp 0.86 (before ASK-386): recorded shape, `subagent_spawned`
 *   then one `subagent_state_update`, taken from its dist/native-subagents.js.
 * - claude-agent-acp 0.120 (installed): `subagent_update`, the "rfd" form
 *   that it sends a client declaring `subagents: {}`, read from its
 *   dist/native-subagents.js (rfdAnnouncement, rfdEndState). Not captured
 *   from a live session.
 */
describe('helper reports, in either shape', () => {
  const runnerFor = (agent: (opts: RunnerOptions) => AcpAgent = claudeAgent) => {
    const opts = { worktreePath: '/tmp/agent-office-test' };
    const runner = new AcpRunner(opts, agent(opts));
    runner['sessionId'] = 'root';
    // No note to look for the helper's type in.
    runner['findHelperType'] = () => {};
    const seen: string[] = [];
    runner.onEvent((e) => {
      if (e.kind === 'background') seen.push(`${e.waiting ? 'waiting on' : 'running'} ${e.agents.map((a) => `${a.name}:${a.state}`).join(', ') || 'none'}`);
      if (e.kind === 'tool_start') seen.push(`start ${e.callId}`);
      if (e.kind === 'tool_end') seen.push(`end ${e.callId} ${e.ok ? 'ok' : 'not ok'}`);
      if (e.kind === 'text_delta') seen.push(`said ${e.text}`);
    });
    const send = (sessionId: string, update: Record<string, unknown>) => runner['handleNotification']('session/update', { sessionId, update });
    return { runner, seen, send };
  };
  const say = (text: string) => ({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });

  it('follows 0.86: spawned, then its outcome', () => {
    const { runner, seen, send } = runnerFor();
    send('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'a1', name: 'Sleep A', task: 'sleep', capabilities: {} });
    send('root', { sessionUpdate: 'subagent_state_update', subagentSessionId: 'a1', state: 'failed' });
    assert.deepEqual(seen, ['start a1', 'waiting on Sleep A:running', 'end a1 not ok', 'running none']);
    assert.deepEqual(runner.backgroundAgents, []);
  });

  it('follows 0.120: announced by its first update, done when idle', () => {
    const { runner, seen, send } = runnerFor();
    send('root', { sessionUpdate: 'subagent_update', sessionId: 'a1', title: 'Explore', description: 'Find the config', state: { state: 'running' } });
    assert.deepEqual(runner.backgroundAgents.map((a) => [a.name, a.task, a.state]), [['Explore', 'Find the config', 'running']]);
    send('root', { sessionUpdate: 'subagent_update', sessionId: 'a1', state: { state: 'requires_action' } });
    send('root', { sessionUpdate: 'subagent_update', sessionId: 'a1', state: { state: 'idle', stopReason: 'cancelled' } });
    assert.deepEqual(seen, ['start a1', 'waiting on Explore:running', 'end a1 not ok', 'running none']);
  });

  it("says an unknown 0.120 state in words, and doesn't count it as running", () => {
    const { runner, send } = runnerFor();
    send('root', { sessionUpdate: 'subagent_update', sessionId: 'a1', title: 'Explore', state: { state: 'unknown' } });
    assert.deepEqual(runner.backgroundAgents.map((a) => a.state), ['unknown']);
    assert.equal(runner.waitingOnAgents, false);
  });

  it('only says waiting while the worker itself is silent', () => {
    const { runner, seen, send } = runnerFor();
    send('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'a1', name: 'A' });
    assert.equal(runner.waitingOnAgents, true);
    // Seen from claude-agent-acp 0.86 in the sandbox: usage on the worker's session while its agent works.
    send('root', { sessionUpdate: 'usage_update', used: 10, size: 200000 });
    assert.equal(runner.waitingOnAgents, true);
    send('root', say('meanwhile'));
    assert.equal(runner.waitingOnAgents, false);
    // The helper's own words are not the worker's.
    send('a1', say('helper'));
    assert.equal(runner.waitingOnAgents, false);
    assert.deepEqual(seen, ['start a1', 'waiting on A:running', 'running A:running', 'said meanwhile', 'said helper']);
  });

  it('never says waiting for a CLI not known to hold its turn', () => {
    for (const agent of [codexAgent, cursorAgent, copilotAgent]) {
      const { runner, send } = runnerFor(agent);
      send('root', { sessionUpdate: 'subagent_update', sessionId: 'a1', title: 'A', state: { state: 'running' } });
      assert.equal(runner.backgroundAgents.length, 1);
      assert.equal(runner.waitingOnAgents, false);
    }
    assert.equal(claudeAgent({ worktreePath: '/tmp' }).holdsTurnForHelpers, true);
    for (const agent of [codexAgent, cursorAgent, copilotAgent]) assert.equal(agent({ worktreePath: '/tmp' }).holdsTurnForHelpers, undefined);
  });

  it('takes no helper from attribution alone, as Copilot 1.0.92 sends it', () => {
    // Copilot puts the agent's id on a chunk; that says who wrote it, not that an agent is running.
    const { runner, seen, send } = runnerFor(copilotAgent);
    send('root', { ...say('from a helper'), agentId: 'helper-1' });
    assert.deepEqual(runner.backgroundAgents, []);
    assert.deepEqual(seen, ['said from a helper']);
  });

  it('makes one with no outcome unknown when the turn ends, and lets no late update revive it', () => {
    const { runner, seen, send } = runnerFor();
    send('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'a1', name: 'A' });
    runner['loseHelpers']();
    assert.deepEqual(runner.backgroundAgents, []);
    assert.equal(runner['helpers'].get('a1')?.state, 'unknown');
    send('root', { sessionUpdate: 'subagent_spawned', subagentSessionId: 'a1', name: 'A' });
    send('root', { sessionUpdate: 'subagent_update', sessionId: 'a1', state: { state: 'running' } });
    // Its own late steps are no longer shown as the worker's.
    send('a1', say('late'));
    assert.deepEqual(runner.backgroundAgents, []);
    assert.deepEqual(seen, ['start a1', 'waiting on A:running', 'running none']);
  });
});

/**
 * Stands in for a CLI that may take `_session/steering`: its turn stays open
 * until a steer arrives, which it answers with STEER_OUTCOME, says back what
 * it got, then ends the turn.
 */
const STEERING_AGENT = `
const send = (m) => process.stdout.write(JSON.stringify(m) + '\\n');
let prompt = null;
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    send({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: 1, ...(process.env.STEERS ? { _meta: { steering: { supported: true } } } : {}) } });
  } else if (msg.method === 'session/new' || msg.method === 'session/set_mode' || msg.method === 'session/set_config_option') {
    send({ jsonrpc: '2.0', id: msg.id, result: { sessionId: 'fake' } });
  } else if (msg.method === 'session/prompt') {
    prompt = msg.id;
  } else if (msg.method === '_session/steering') {
    send({ jsonrpc: '2.0', id: msg.id, result: { outcome: process.env.STEER_OUTCOME } });
    const text = JSON.stringify(msg.params);
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'fake', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    send({ jsonrpc: '2.0', id: prompt, result: { stopReason: 'end_turn' } });
  }
});
`;

async function steeringRunner(steers: boolean, outcome = 'injected', agentFor: (opts: RunnerOptions) => AcpAgent = claudeAgent) {
  const dir = mkdtempSync(join(tmpdir(), 'agent-office-fake-steer-'));
  const script = join(dir, 'agent.cjs');
  writeFileSync(script, STEERING_AGENT);
  if (steers) process.env.STEERS = '1';
  else delete process.env.STEERS;
  process.env.STEER_OUTCOME = outcome;
  const opts = { worktreePath: dir };
  const runner = new AcpRunner(opts, { ...agentFor(opts), command: process.execPath, args: [script] });
  let said = '';
  const ended = new Promise<void>((resolve) => {
    runner.onEvent((e) => {
      if (e.kind === 'text_delta') said += e.text;
      if (e.kind === 'turn_end') resolve();
    });
  });
  await runner.start();
  const done = async () => {
    await runner.dispose();
    rmSync(dir, { recursive: true, force: true });
  };
  return { runner, said: () => said, ended, done };
}

describe('steering a turn in flight', () => {
  it('is offered when the CLI says it takes steering, and puts the message into the turn', async () => {
    const { runner, said, ended, done } = await steeringRunner(true);
    try {
      assert.equal(runner.canSteer, true);
      await runner.prompt('start');
      assert.equal(await runner.steer('also check the tests'), true);
      await ended;
      const params = JSON.parse(said());
      assert.equal(params.sessionId, 'fake');
      assert.deepEqual(params.prompt, [{ type: 'text', text: 'also check the tests' }]);
      // Claude Code hands it back rather than start a turn of its own the office is not waiting on.
      assert.deepEqual(params._meta, { steering: { idleBehavior: 'promptRequired' } });
    } finally {
      await done();
    }
  });

  it('does not count a turn the CLI started on its own as taken', async () => {
    // That turn has no session/prompt of the office's, so nothing would ever say it ended.
    const { runner, ended, done } = await steeringRunner(true, 'startedNewTurn');
    try {
      await runner.prompt('start');
      assert.equal(await runner.steer('more'), false);
      await ended;
    } finally {
      await done();
    }
  });

  it('is not offered by Codex, which starts a turn of its own when it is late rather than hand the message back', async () => {
    const { runner, said, done } = await steeringRunner(true, 'injected', codexAgent);
    try {
      assert.equal(runner.canSteer, false);
      await runner.prompt('start');
      assert.equal(await runner.steer('wait for me'), false);
      assert.equal(said(), '');
    } finally {
      await done();
    }
  });

  it('gives the message back when the turn ended before it could join', async () => {
    const { runner, ended, done } = await steeringRunner(true, 'promptRequired');
    try {
      await runner.prompt('start');
      assert.equal(await runner.steer('too late'), false);
      await ended;
    } finally {
      await done();
    }
  });

  it('sends nothing with no turn in flight', async () => {
    const { runner, said, done } = await steeringRunner(true);
    try {
      assert.equal(await runner.steer('nobody is listening'), false);
      assert.equal(said(), '');
    } finally {
      await done();
    }
  });

  it('is not offered by a CLI that does not say it takes steering', async () => {
    const { runner, said, done } = await steeringRunner(false);
    try {
      assert.equal(runner.canSteer, false);
      await runner.prompt('start');
      assert.equal(await runner.steer('wait for me'), false);
      assert.equal(said(), '');
    } finally {
      await done();
    }
  });
});
