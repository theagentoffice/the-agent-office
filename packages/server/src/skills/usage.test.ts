import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Persona, UnstampedServerEvent } from '../protocol.js';

// The Toolkit is read from the office's state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-toolkit-usage-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
const { readToolkitNames, ToolkitUsage, usesInMessage, usesInToolCall } = await import('./usage.js');
const { sanitizeTrackingFact, TRACKING_EVENTS } = await import('../protocol.js');
type ToolkitNames = import('./usage.js').ToolkitNames;

after(() => rmSync(home, { recursive: true, force: true }));

/** A Toolkit with a general skill, one in the web repo, a persona, a repo agent, and two servers. */
const names: ToolkitNames = {
  skills: new Map([['create-pr', 'create-pr'], ['deploy', 'web/deploy']]),
  agents: new Map([['planner', 'planner'], ['terraform-reviewer', 'web/terraform-reviewer'], ['tf-review', 'web/terraform-reviewer']]),
  mcp: new Map([['postgres', 'global/postgres'], ['my db', 'web/my db'], ['my_db', 'web/my db']]),
};

const uses = (tool: unknown, input: unknown, label: unknown = '') => usesInToolCall(tool, input, label, names);

describe('what a tool call used', () => {
  // Each row: what the runner reported, as the adapters send it, and the item it used.
  const cases: Array<[string, unknown, unknown, string, string]> = [
    ["Claude Code's skill tool", 'Load skill: create-pr', { skill: 'create-pr' }, 'Load skill: create-pr', 'skill:create-pr'],
    ["Claude Code's skill tool shown before its details came", 'Load skill: deploy', undefined, 'Load skill: deploy', 'skill:web/deploy'],
    ['a SKILL.md read by Claude Code', 'read', { file_path: '/Users/me/.claude/skills/create-pr/SKILL.md' }, 'Read SKILL.md', 'skill:create-pr'],
    ['a SKILL.md read by Cursor', 'read', { path: '.cursor/skills/deploy/SKILL.md' }, 'Read File', 'skill:web/deploy'],
    ['a SKILL.md read by Codex with a shell command', 'execute', { command: ['bash', '-lc', "sed -n '1,200p' /Users/me/.agents/skills/deploy/SKILL.md"] }, '`sed -n`', 'skill:web/deploy'],
    ['an agent sent work by its type', 'think', { description: 'Plan the change', subagent_type: 'planner', prompt: 'Plan it' }, 'Plan the change', 'agent:planner'],
    ['an agent Claude Code started, named for its type', 'agent', { description: 'tf-review', prompt: 'Review the plan' }, 'tf-review', 'agent:web/terraform-reviewer'],
    ["a repo agent's file read", 'read', { file_path: '/work/web/.claude/agents/terraform-reviewer.md' }, 'Read terraform-reviewer.md', 'agent:web/terraform-reviewer'],
    ["a persona's Codex file read", 'execute', { command: 'cat ~/.codex/agents/planner.toml' }, '`cat`', 'agent:planner'],
    ["a persona's Copilot file read", 'read', { path: '/Users/me/.copilot/agents/planner.agent.md' }, 'Read', 'agent:planner'],
    ['a Claude Code MCP call', 'mcp__postgres__query', { sql: 'select 1' }, 'mcp__postgres__query', 'mcp:global/postgres'],
    ['a call to a server given to the runner under its runner name', 'mcp__my_db__query', {}, '', 'mcp:web/my db'],
    ['a Cursor MCP call', 'other', { providerIdentifier: 'postgres', toolName: 'query' }, 'postgres: query', 'mcp:global/postgres'],
    ['a Cursor MCP call with only its title', 'other', undefined, 'postgres: query', 'mcp:global/postgres'],
  ];
  for (const [what, tool, input, label, want] of cases) {
    it(`counts ${what}`, () => {
      assert.deepEqual(uses(tool, input, label).map((u) => `${u.kind}:${u.itemKey}`), [want]);
    });
  }

  it('counts each item once however many times one call names it', () => {
    const found = uses('execute', { command: 'cat .claude/skills/create-pr/SKILL.md .agents/skills/create-pr/SKILL.md' });
    assert.deepEqual(found, [{ kind: 'skill', itemKey: 'create-pr' }]);
  });

  it("leaves out the runner's own skills and agents, and names not in the Toolkit", () => {
    assert.deepEqual(uses('Load skill: update-config', { skill: 'update-config' }), []);
    assert.deepEqual(uses('think', { subagent_type: 'Explore' }), []);
    assert.deepEqual(uses('agent', { description: 'general-purpose' }), []);
    assert.deepEqual(uses('read', { file_path: '/repo/.claude/skills/someone-elses/SKILL.md' }), []);
    assert.deepEqual(uses('read', { file_path: '/repo/.claude/agents/README.md' }), []);
    assert.deepEqual(uses('mcp__figma__get_screenshot', {}), []);
  });

  it("never counts the office's own server, even with one of the user's by that name", () => {
    const withOffice: ToolkitNames = { ...names, mcp: new Map([...names.mcp, ['office', 'global/office']]) };
    assert.deepEqual(usesInToolCall('mcp__office__office_status', {}, '', withOffice), []);
    assert.deepEqual(usesInToolCall('other', { providerIdentifier: 'office', toolName: 'office_status' }, '', withOffice), []);
  });

  it('does not count editing a skill or an agent as using it', () => {
    assert.deepEqual(uses('edit', { file_path: '/Users/me/.claude/skills/create-pr/SKILL.md', old_string: 'a', new_string: 'b' }), []);
    assert.deepEqual(uses('write', { file_path: '/repo/.claude/agents/terraform-reviewer.md', content: 'x' }), []);
  });

  it('never throws, whatever it is given', () => {
    let deep: Record<string, unknown> = { path: '/x/skills/create-pr/SKILL.md' };
    for (let i = 0; i < 5000; i++) deep = { next: deep };
    const junk: unknown[] = [undefined, null, 0, 42, '', 'Load skill: ', [], [1, 2], {}, { skill: 5 }, { skill: null }, { subagent_type: {} },
      { command: { nested: [null, 7, { x: 'skills//SKILL.md' }] } }, { providerIdentifier: 3, toolName: 4 }, deep, 'x'.repeat(1_000_000)];
    for (const tool of [...junk, 'read', 'execute', 'other', 'mcp__', 'mcp____', 'agent']) {
      for (const input of junk) {
        for (const label of [undefined, null, 7, {}, 'postgres: query', 'Load skill: create-pr']) {
          assert.doesNotThrow(() => usesInToolCall(tool, input, label, names));
        }
      }
    }
  });
});

describe('what a message the user typed used', () => {
  it('counts a slash command for a Toolkit skill', () => {
    assert.deepEqual(usesInMessage('/create-pr for the login fix', names), [{ kind: 'skill', itemKey: 'create-pr' }]);
    assert.deepEqual(usesInMessage('  /deploy', names), [{ kind: 'skill', itemKey: 'web/deploy' }]);
  });

  it('leaves out other messages and commands', () => {
    for (const text of ['please /create-pr', '/compact', '/create-prs', '/create-pr:now', 'create-pr', '', null, 12, {}]) {
      assert.deepEqual(usesInMessage(text, names), [], String(text));
    }
  });
});

describe("counting a worker's uses", () => {
  const worker = { id: 'a-ada', repoPath: '/work/web', builtInPam: false };
  const setup = (opts: { failingRepos?: boolean; failingNames?: boolean } = {}) => {
    const recorded: string[] = [];
    const byWorker: string[] = [];
    const events: UnstampedServerEvent[] = [];
    let reads = 0;
    const usage = new ToolkitUsage(
      {
        recordToolkitUse: (kind, itemKey) => {
          if (opts.failingRepos) throw new Error('database is closed');
          recorded.push(`${kind}:${itemKey}`);
        },
        recordWorkerToolkitUse: (workerId, kind, itemKey) => {
          byWorker.push(`${workerId} ${kind}:${itemKey}`);
        },
      },
      { emit: (event) => events.push(event) },
      () => [],
      () => {
        reads++;
        if (opts.failingNames) throw new Error('EACCES');
        return names;
      },
    );
    return { usage, recorded, byWorker, events, reads: () => reads };
  };

  it('counts an item once per turn, however it was used, and again the next turn', () => {
    const { usage, recorded } = setup();
    usage.message(worker, '/create-pr');
    usage.toolCall(worker, 'Load skill: create-pr', { skill: 'create-pr' }, 'Load skill: create-pr');
    usage.toolCall(worker, 'read', { file_path: '/Users/me/.claude/skills/create-pr/SKILL.md' }, 'Read SKILL.md');
    usage.toolCall(worker, 'mcp__postgres__query', {}, '');
    usage.mcpCall(worker, 'global/postgres');
    assert.deepEqual(recorded, ['skill:create-pr', 'mcp:global/postgres']);

    usage.endTurn(worker.id);
    usage.toolCall(worker, 'read', { file_path: '/Users/me/.claude/skills/create-pr/SKILL.md' }, 'Read SKILL.md');
    assert.deepEqual(recorded, ['skill:create-pr', 'mcp:global/postgres', 'skill:create-pr']);
  });

  it("keeps each worker's turn apart", () => {
    const { usage, recorded } = setup();
    usage.mcpCall(worker, 'global/postgres');
    usage.mcpCall({ ...worker, id: 'a-bea' }, 'global/postgres');
    assert.deepEqual(recorded, ['mcp:global/postgres', 'mcp:global/postgres']);
  });

  it('counts an agent Claude Code started by its type, and not its own', () => {
    const { usage, recorded } = setup();
    usage.subagent(worker, 'planner');
    usage.subagent(worker, 'Explore');
    usage.subagent(worker, undefined);
    assert.deepEqual(recorded, ['agent:planner']);
  });

  it('counts each use for the worker too, once per turn like the office', () => {
    const { usage, byWorker } = setup();
    usage.message(worker, '/create-pr');
    usage.toolCall(worker, 'Load skill: create-pr', { skill: 'create-pr' }, 'Load skill: create-pr');
    usage.subagent({ ...worker, id: 'a-bea' }, 'planner');
    usage.endTurn(worker.id);
    usage.message(worker, '/create-pr');
    assert.deepEqual(byWorker, ['a-ada skill:create-pr', 'a-bea agent:planner', 'a-ada skill:create-pr']);
  });

  it("says so on the bus, and never as a tracking event", () => {
    const { usage, events } = setup();
    usage.toolCall(worker, 'mcp__postgres__query', {}, '');
    assert.deepEqual(events, [
      { type: 'toolkit.used', kind: 'mcp', itemKey: 'global/postgres' },
      { type: 'worker.usage.changed', workerId: 'a-ada' },
    ]);
    assert.ok(!events.some((e) => e.type === 'tracking'));
  });

  it("counts Pam's too", () => {
    const { usage, recorded, byWorker } = setup();
    const pam = { id: 'pam', repoPath: null, builtInPam: true };
    usage.mcpCall(pam, 'global/postgres');
    assert.deepEqual(recorded, ['mcp:global/postgres']);
    assert.deepEqual(byWorker, ['pam mcp:global/postgres']);
  });

  it("leaves a call to a server the office serves to the office, which counts it after Ask first", () => {
    const { usage, recorded } = setup();
    usage.serving(worker.id, ['global/postgres']);
    usage.toolCall(worker, 'mcp__postgres__query', {}, '');
    usage.toolCall(worker, 'other', { providerIdentifier: 'postgres', toolName: 'query' }, 'postgres: query');
    usage.toolCall(worker, 'mcp__my_db__query', {}, '');
    assert.deepEqual(recorded, ['mcp:web/my db']);
    usage.mcpCall(worker, 'global/postgres');
    assert.deepEqual(recorded, ['mcp:web/my db', 'mcp:global/postgres']);
    // Another worker's session is its own.
    usage.toolCall({ ...worker, id: 'a-bea' }, 'mcp__postgres__query', {}, '');
    assert.deepEqual(recorded, ['mcp:web/my db', 'mcp:global/postgres', 'mcp:global/postgres']);
  });

  it('forgets the Toolkit it read, the turns and the sessions on reset', () => {
    const { usage, recorded, reads } = setup();
    usage.serving(worker.id, ['global/postgres']);
    usage.toolCall(worker, 'mcp__postgres__query', {}, '');
    usage.message(worker, '/create-pr');
    assert.deepEqual(recorded, ['skill:create-pr']);
    usage.reset();
    usage.message(worker, '/create-pr');
    usage.toolCall(worker, 'mcp__postgres__query', {}, '');
    assert.deepEqual(recorded, ['skill:create-pr', 'skill:create-pr', 'mcp:global/postgres']);
    assert.equal(reads(), 2);
  });

  it('reads the Toolkit once for many calls', () => {
    const { usage, reads } = setup();
    for (let i = 0; i < 20; i++) usage.toolCall(worker, 'read', { path: `/repo/src/file-${i}.ts` }, '');
    assert.equal(reads(), 1);
  });

  it('never throws when the Toolkit or the database cannot be read', () => {
    for (const opts of [{ failingNames: true }, { failingRepos: true }]) {
      const { usage } = setup(opts);
      assert.doesNotThrow(() => {
        usage.toolCall(worker, 'mcp__postgres__query', {}, '');
        usage.message(worker, '/create-pr');
        usage.subagent(worker, 'planner');
        usage.mcpCall(worker, 'global/postgres');
        usage.endTurn(worker.id);
      });
    }
  });
});

describe('what stays on this Mac', () => {
  it('adds no tracking event and no fact field for the Toolkit', () => {
    assert.ok(!TRACKING_EVENTS.some((name) => /toolkit|skill|mcp|agent_used|subagent/.test(name)));
    const fact = sanitizeTrackingFact({
      id: '0f8fad5b-d9cb-469f-a165-70867728950e',
      name: 'message_sent',
      occurredAt: '2026-11-05T10:00:00.000Z',
      kind: 'skill',
      itemKey: 'create-pr',
      skill: 'create-pr',
      toolkit: { skill: 'create-pr' },
    });
    assert.deepEqual(Object.keys(fact ?? {}).sort(), [
      'choice', 'count', 'effort', 'error', 'errorCode', 'fingerprint', 'frames', 'hasPr', 'id', 'model', 'name', 'occurredAt', 'origin', 'osVersion',
      'permission', 'persona', 'phase', 'phones', 'result', 'runner', 'runnerVersion', 'signature', 'source', 'spaces', 'tickets', 'trackers',
      'workerId', 'workerKind',
    ]);
    assert.ok(!JSON.stringify(fact).includes('create-pr'));
  });
});

describe("a worker's Toolkit", () => {
  const office = process.env.AGENT_OFFICE_HOME!;
  const repo = join(home, 'code', 'web');
  const write = (path: string, text: string) => {
    mkdirSync(join(path, '..'), { recursive: true });
    writeFileSync(path, text);
  };
  const skill = (dir: string, id: string) => write(join(dir, id, 'SKILL.md'), `---\nname: ${id}\ndescription: ${id}\n---\nDo it.\n`);
  const server = (name: string, repoName: string | null) => ({
    key: `${repoName ?? 'global'}/${name}`, name, scope: repoName ? 'repo' : 'global', repo: repoName, repoPath: repoName ? repo : null,
    toolId: 'claude', from: 'Claude Code', file: '~/.claude.json', alsoIn: [], kind: 'local', transport: 'stdio',
    command: 'npx', args: [], env: {}, cwd: null, url: null, headers: {}, note: null,
  });

  skill(join(office, 'skills', 'global'), 'create-pr');
  skill(join(office, 'skills', 'global'), 'deploy');
  skill(join(office, 'skills', 'repos', 'web'), 'deploy');
  skill(join(repo, '.claude', 'skills'), 'release');
  write(join(office, 'skills-state.json'), JSON.stringify({ lastSyncedAt: null, repoSyncedAt: {}, fileTimestamps: {}, globalRequired: [], repoRequired: {}, globalOnlyWhenAsked: [], repoOnlyWhenAsked: {}, libraryRepos: [repo] }));
  write(join(office, 'repo-agents-state.json'), JSON.stringify({
    repos: { web: { path: repo, syncedAt: '2026-11-01T00:00:00.000Z', updated: [], agents: [{ id: 'terraform-reviewer', name: 'tf-review', title: 'Terraform Reviewer', description: '', instructions: '', model: null, tools: null, disallowedTools: null, otherKeys: [], file: '.claude/agents/terraform-reviewer.md', content: '', mtimeMs: 0 }] } },
    hidden: {},
  }));
  write(join(office, 'mcp-state.json'), JSON.stringify({
    syncedAt: '2026-11-01T00:00:00.000Z', updated: [], settings: {}, errors: {},
    servers: [server('postgres', null), server('my db', null), server('office', null), server('my db', 'web')],
  }));
  const personas = [{ id: 'p1', name: 'Planner', instructions: 'Plan it.' }, { id: 'p2', name: 'Planner', instructions: 'Plan it.' }] as Persona[];

  it("is the general items and its repo's, the repo's winning a shared name", () => {
    const found = readToolkitNames(repo, personas);
    assert.deepEqual(Object.fromEntries(found.skills), { 'create-pr': 'create-pr', deploy: 'web/deploy', release: 'web/release' });
    // A persona by the name its files go by, kept under its id, which a renumbered name does not change.
    assert.deepEqual(Object.fromEntries(found.agents), {
      planner: 'p1', 'planner-2': 'p2', 'terraform-reviewer': 'web/terraform-reviewer', 'tf-review': 'web/terraform-reviewer',
    });
    assert.deepEqual(Object.fromEntries(found.mcp), { postgres: 'global/postgres', 'my db': 'web/my db', my_db: 'web/my db' });
  });

  it('is only the general items for a worker in a repo outside the library, or none', () => {
    for (const repoPath of [join(home, 'code', 'other'), null]) {
      const found = readToolkitNames(repoPath, []);
      assert.deepEqual(Object.fromEntries(found.skills), { 'create-pr': 'create-pr', deploy: 'deploy' });
      assert.deepEqual(Object.fromEntries(found.agents), {});
      assert.deepEqual(Object.fromEntries(found.mcp), { postgres: 'global/postgres', 'my db': 'global/my db', my_db: 'global/my db' });
    }
  });
});
