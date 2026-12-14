import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Agent, HireRequest, RunnerMode, ServerEvent } from '../protocol.js';

// A hire writes notes into the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-spaces-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, HireError, PAM_ID } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  constructor(readonly mode: RunnerMode, opts: { worktreePath: string }) {
    super(opts);
  }
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(): Promise<void> {}
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
}

/** A worker at a desk: idle, so it holds the desk without counting against the running limit. */
function worker(name: string, deskIndex: number, spaceId: string, patch: Partial<Agent> = {}): Agent {
  return {
    id: `a-${name.toLowerCase()}`,
    builtInPam: false,
    ticketKey: `ASK-${name}`,
    ticketSummary: 'test',
    name,
    deskIndex,
    spaceId,
    status: 'idle',
    bubble: '',
    repoPath: null,
    worktreePath: home,
    branch: null,
    baseBranch: null,
    chatId: null,
    prUrl: null,
    runnerMode: 'claude',
    model: null,
    adopted: false,
    kind: 'research',
    workPlan: null,
    permission: 'standard',
    chosenModel: null,
    effort: null,
    look: { hair: 'crop', hat: 'none', face: 'none', outfit: 'tee', shirtColor: null, hairColor: null },
    persona: null,
    instructions: null,
    pendingPermission: null,
    pendingQuestion: null,
    suggestions: [],
    grants: [],
    conversationId: 0,
    conversations: [],
    queuedMessages: 0,
    waitingMessages: [],
    sessionLive: false,
    runningSince: null,
    activity: 'idle',
    lastError: null,
    createdAt: new Date().toISOString(),
    endedAt: null,
    ...patch,
  };
}

/** A full space's worth of workers, at every desk. */
const crew = (prefix: string, spaceId: string): Agent[] => Array.from({ length: 16 }, (_, i) => worker(`${prefix}${i}`, i, spaceId));

/**
 * An office with Billing beside Default, and the workers given seated before it
 * opens, as after a restart.
 */
function office(seated: (billing: string) => Agent[] = () => []) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.agents.runnerMode = 'claude';
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => void events.push(e));
  const manager = new AgentManager(cfg, repos, {} as never, bus, { onHire() {}, onAnswer() {} } as never);
  manager['makeRunner'] = (record: Agent) => new FakeRunner(record.runnerMode, { worktreePath: home });
  const billing = manager.createSpace('Billing').id;
  for (const record of seated(billing)) repos.insertAgent(record);
  manager.restoreFromDb();
  const toasts = () => events.flatMap((e) => (e.type === 'toast' ? [e.toast.text] : []));
  const updated = () => events.flatMap((e) => (e.type === 'agent.updated' ? [e.agent.id] : []));
  const facts = () => events.flatMap((e) => (e.type === 'tracking' ? [e.fact] : []));
  return { manager, repos, cfg, billing, events, toasts, updated, facts };
}

const ask = (spaceId?: string): HireRequest => ({ task: 'Look into this', kind: 'research', ...(spaceId ? { spaceId } : {}) });

describe('desks in each space', () => {
  it('lets two workers in different spaces both hold desk 0', async () => {
    // Desks 1 to 15 are taken in both, so each hire can only get desk 0.
    const { manager, billing } = office((b) => [...crew('M', 'main'), ...crew('B', b)].filter((a) => a.deskIndex !== 0));
    const main = await manager.hire(ask('main'));
    const there = await manager.hire(ask(billing));
    assert.deepEqual([main.spaceId, main.deskIndex], ['main', 0]);
    assert.deepEqual([there.spaceId, there.deskIndex], [billing, 0]);
  });

  it('counts every live worker in a space as seated, busy or not, and nobody in another', () => {
    const { manager, billing } = office((b) => crew('B', b));
    assert.equal(manager.spaceFull(billing), true);
    assert.equal(manager.spaceFull('main'), false);
  });
});

describe('where a hire lands', () => {
  it('in the space it names, else the one last viewed', async () => {
    const { manager, billing } = office();
    assert.equal((await manager.hire(ask())).spaceId, 'main');
    assert.equal((await manager.hire(ask(billing))).spaceId, billing);
    manager.viewSpace(billing);
    assert.equal((await manager.hire(ask())).spaceId, billing);
  });

  it('refuses a space that is gone', async () => {
    const { manager } = office();
    await assert.rejects(manager.hire(ask('s-gone')), /That space is gone/);
    assert.throws(() => manager.viewSpace('s-gone'), /That space is gone/);
  });

  it('puts a worker’s request_hire beside it, and Pam’s own hires where the user is looking', async () => {
    const { manager, billing, repos } = office((b) => [worker('Ada', 0, b)]);
    const asked: HireRequest[] = [];
    manager.hire = async (req: HireRequest) => {
      asked.push(req);
      return repos.getAgent('a-ada')!;
    };
    manager['hireRequests'].set('h-1', { fromId: 'a-ada', fromName: 'Ada', fromRepo: null, ticketKey: null, task: 'Fix the API', wrongRepo: false });
    await manager.hireFromTool({ request_id: 'h-1' });
    await manager.hireFromTool({ task: 'Tidy the docs' });
    assert.equal(asked[0]!.spaceId, billing);
    assert.equal(asked[1]!.spaceId, undefined);
  });
});

describe('a full space', () => {
  it('refuses a hire, and does not queue it even with the running limit reached', async () => {
    const { manager, cfg, billing } = office((b) => crew('B', b));
    cfg.agents.maxConcurrent = 0;
    await assert.rejects(manager.hire(ask(billing)), (err: unknown) => err instanceof HireError && err.reason === 'full' && err.message === 'Billing is full.');
    assert.deepEqual(manager.queueView(), []);
    // Default still has room, so its hire waits at the door, keeping its space.
    await assert.rejects(manager.hire(ask()), (err: unknown) => err instanceof HireError && err.reason === 'queued');
    assert.equal(manager['hireQueue'][0]!.spaceId, 'main');
  });

  it('drops a queued hire with a toast when its space has filled by the time it starts', async () => {
    const { manager, cfg, billing, toasts } = office(() => crew('M', 'main'));
    cfg.agents.maxConcurrent = 0;
    await assert.rejects(manager.hire(ask(billing)), /queued at the door/);
    manager.viewSpace('main');
    for (let i = 0; i < 16; i++) manager.moveAgent(`a-m${i}`, billing);
    cfg.agents.maxConcurrent = 16;
    await manager['drainQueue']();
    assert.deepEqual(manager.queueView(), []);
    assert.equal(manager.listAgents().filter((a) => !a.builtInPam).length, 16);
    assert.ok(toasts().includes('Could not start that job: Billing is full.'));
  });

  it('tells intake there is no desk while the space last viewed is full', () => {
    const { manager, billing } = office((b) => crew('B', b));
    assert.equal(manager.viewedSpaceFull(), false);
    manager.viewSpace(billing);
    assert.equal(manager.viewedSpaceFull(), true);
  });
});

describe('a rehire', () => {
  const gone = (patch: Partial<Agent>) => worker('Ada', 3, 'main', { status: 'done', endedAt: new Date().toISOString(), ...patch });

  it('comes back to its old desk in its old space', async () => {
    const { manager, billing } = office((b) => [gone({ spaceId: b })]);
    const back = await manager.rehire('a-ada');
    assert.deepEqual([back.spaceId, back.deskIndex], [billing, 3]);
  });

  it('comes back to the space last viewed once its own is deleted or full', async () => {
    const deleted = office((b) => [gone({ spaceId: 's-deleted' }), worker('Bo', 0, b)]);
    deleted.manager.viewSpace(deleted.billing);
    assert.equal((await deleted.manager.rehire('a-ada')).spaceId, deleted.billing);

    const full = office((b) => [gone({ spaceId: b }), ...crew('B', b)]);
    const back = await full.manager.rehire('a-ada');
    assert.equal(back.spaceId, 'main');
    assert.ok(full.toasts().includes('Ada is back, in Default.'));
  });

  it('is refused when both are full', async () => {
    const { manager } = office((b) => [gone({ spaceId: b }), ...crew('B', b), ...crew('M', 'main')]);
    await assert.rejects(manager.rehire('a-ada'), (err: unknown) => err instanceof HireError && err.message === 'Billing and Default are full.');
    assert.equal(manager.listAgents().some((a) => a.id === 'a-ada'), false);
  });
});

describe('moving a worker', () => {
  it('seats it at a free desk in the other space at once, and its reviewer follows', () => {
    const { manager, repos, billing, updated } = office(() => [
      worker('Ada', 0, 'main', { reviewerId: 'r-lu' }),
      worker('Lu', -1, 'main', { id: 'r-lu', reviewingId: 'a-ada' }),
    ]);
    const moved = manager.moveAgent('a-ada', billing);
    assert.equal(moved.spaceId, billing);
    assert.ok(moved.deskIndex >= 0 && moved.deskIndex < 16);
    assert.equal(repos.getAgent('a-ada')?.spaceId, billing);
    assert.equal(manager.listAgents().find((a) => a.id === 'r-lu')?.spaceId, billing);
    assert.equal(repos.getAgent('r-lu')?.deskIndex, -1);
    assert.deepEqual(updated(), ['a-ada', 'r-lu']);
  });

  it('refuses a full space, and leaves the worker where it was', () => {
    const { manager, billing, repos } = office((b) => [worker('Ada', 5, 'main'), ...crew('B', b)]);
    assert.throws(() => manager.moveAgent('a-ada', billing), /Billing is full/);
    assert.deepEqual([repos.getAgent('a-ada')?.spaceId, repos.getAgent('a-ada')?.deskIndex], ['main', 5]);
  });

  it('refuses a reviewer on its own, and Pam', () => {
    const { manager, billing } = office(() => [worker('Ada', 0, 'main', { reviewerId: 'r-lu' }), worker('Lu', -1, 'main', { id: 'r-lu', reviewingId: 'a-ada' })]);
    assert.throws(() => manager.moveAgent('r-lu', billing), /Move Ada instead/);
    assert.throws(() => manager.moveAgent(PAM_ID, billing), /Pam is in every space/);
  });
});

describe('looking after spaces', () => {
  it('adds them at the end, up to nine, each named once in 1 to 30 characters', () => {
    const { manager } = office();
    assert.throws(() => manager.createSpace('  '), /1 to 30 characters/);
    assert.throws(() => manager.createSpace('x'.repeat(31)), /1 to 30 characters/);
    assert.throws(() => manager.createSpace('billing'), /already a space called Billing/);
    for (let i = 3; i <= 9; i++) manager.createSpace(`Space ${i}`, 'future');
    assert.throws(() => manager.createSpace('Ten'), /at most 9 spaces/);
    assert.deepEqual(manager.listSpaces().map((s) => s.name), ['Default', 'Billing', 'Space 3', 'Space 4', 'Space 5', 'Space 6', 'Space 7', 'Space 8', 'Space 9']);
    assert.equal(manager.listSpaces()[2]!.style, 'future');
  });

  it('renames, restyles and reorders them, telling the office each time', () => {
    const { manager, billing, events } = office();
    manager.updateSpace(billing, { name: 'Payments', style: 'mono' });
    manager.reorderSpaces([billing, 'main']);
    assert.throws(() => manager.reorderSpaces([billing]), /every space/);
    assert.deepEqual(manager.listSpaces().map((s) => [s.name, s.style]), [['Payments', 'mono'], ['Default', null]]);
    assert.equal(events.filter((e) => e.type === 'spaces.updated').length, 3);
  });

  it('deletes only an empty space other than Default, and hires go to Default once the viewed one is gone', () => {
    const { manager, billing } = office((b) => [worker('Ada', 0, b)]);
    assert.throws(() => manager.deleteSpace('main'), /Default is where everyone starts/);
    assert.throws(() => manager.deleteSpace(billing), /Move or fire everyone in Billing first/);
    manager.viewSpace(billing);
    manager.moveAgent('a-ada', 'main');
    manager.deleteSpace(billing);
    assert.deepEqual(manager.listSpaces().map((s) => s.id), ['main']);
    assert.equal(manager.viewedSpace().id, 'main');
  });

  it('keeps a space a hire is waiting at the door for', async () => {
    const { manager, cfg, billing } = office();
    cfg.agents.maxConcurrent = 0;
    await assert.rejects(manager.hire(ask(billing)), /queued at the door/);
    assert.throws(() => manager.deleteSpace(billing), /A hire is waiting for a desk in Billing\. Delete it once that worker has started\./);
    assert.ok(manager.listSpaces().some((s) => s.id === billing));
  });

  it('saves each space’s hire settings over what is saved there, and starts a new one on the defaults', () => {
    const { manager, billing, events } = office();
    const told = () => events.filter((e) => e.type === 'spaces.updated').length;
    const before = told();
    manager.updateSpace(billing, { hire: { filterSource: 'github', filterStatuses: ['open', 7, 'open'], filterMine: true, runner: 'codex' } });
    manager.updateSpace(billing, { hire: { filterMine: false, filterUnassigned: true } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { filterSource: 'github', filterStatuses: ['open'], filterUnassigned: true, runner: 'codex' });
    // Billing's settings leave Default alone.
    assert.equal(manager.listSpaces().find((s) => s.id === 'main')?.hire, undefined);
    assert.equal(told(), before + 2);
    assert.equal(manager.createSpace('Ops').hire, undefined);
  });

  it('drops a hire setting of the wrong kind, and clears one sent as null or empty', () => {
    const { manager, billing } = office();
    manager.updateSpace(billing, { hire: { filterSource: 'github', runner: 'claude' } });
    manager.updateSpace(billing, { hire: { filterSource: 'gitlab', filterMine: 'yes', runner: 4 } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { filterSource: 'github', runner: 'claude' });
    assert.equal(manager.updateSpace(billing, { hire: { filterSource: null, runner: null } }).hire, undefined);
    assert.throws(() => manager.updateSpace(billing, { hire: 'codex' }), /hire settings/);
  });

  it('saves a ticket sort, keeps it over one it does not know, and clears it for newest first or null', () => {
    const { manager, billing } = office();
    manager.updateSpace(billing, { hire: { ticketSort: 'title' } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { ticketSort: 'title' });
    manager.updateSpace(billing, { hire: { ticketSort: 'shuffle' } });
    manager.updateSpace(billing, { hire: { ticketSort: 7 } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { ticketSort: 'title' });
    assert.equal(manager.updateSpace(billing, { hire: { ticketSort: 'newest' } }).hire, undefined);
    manager.updateSpace(billing, { hire: { ticketSort: 'status' } });
    assert.equal(manager.updateSpace(billing, { hire: { ticketSort: null } }).hire, undefined);
  });

  it('saves a choice of no source, and clears it back to the default', () => {
    const { manager, billing } = office();
    manager.updateSpace(billing, { hire: { filterSource: 'none' } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { filterSource: 'none' });
    assert.equal(manager.updateSpace(billing, { hire: { filterSource: null } }).hire, undefined);
  });

  it('saves the GitHub repos ticked, once each, and clears them when none are', () => {
    const { manager, billing } = office();
    const longest = `${'o'.repeat(39)}/${'r'.repeat(100)}`;
    manager.updateSpace(billing, { hire: { filterRepos: ['acme/web', 7, '', 'acme/web', `${longest}x`, 'acme/api', longest] } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { filterRepos: ['acme/web', 'acme/api', longest] });
    manager.updateSpace(billing, { hire: { filterRepos: 'acme/web' } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { filterRepos: ['acme/web', 'acme/api', longest] });
    assert.equal(manager.updateSpace(billing, { hire: { filterRepos: [] } }).hire, undefined);
  });

  it('never saves a model or effort, which are each hire card’s own (ASK-226)', () => {
    const { manager, billing } = office();
    manager.updateSpace(billing, { hire: { runner: 'claude', model: 'opus', effort: 'high' } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { runner: 'claude' });
    assert.equal(manager.updateSpace(billing, { hire: { runner: null, model: 'opus', effort: 'high' } }).hire, undefined);
  });

  it('ignores a model and effort an older office saved in a space', () => {
    const { manager, repos, billing } = office();
    repos.setSpaceHire(billing, { runner: 'claude', model: 'opus', effort: 'medium' } as never);
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { runner: 'claude' });
    repos.setSpaceHire(billing, { model: 'opus', effort: 'medium' } as never);
    assert.equal(manager.listSpaces().find((s) => s.id === billing)?.hire, undefined);
  });

  it('saves the repo last hired in, with the repos read beside it, which go when another repo is picked', () => {
    const { manager, billing } = office();
    manager.updateSpace(billing, { hire: { repo: '/code/app', extraRepos: ['/code/lib', '', 4, '/code/lib'] } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { repo: '/code/app', extraRepos: ['/code/lib'] });
    manager.updateSpace(billing, { hire: { repo: '/code/site' } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { repo: '/code/site' });
    manager.updateSpace(billing, { hire: { repo: '/code/site', extraRepos: ['/code/app'] } });
    manager.updateSpace(billing, { hire: { repo: '/code/site' } });
    assert.deepEqual(manager.listSpaces().find((s) => s.id === billing)?.hire, { repo: '/code/site', extraRepos: ['/code/app'] });
    assert.equal(manager.updateSpace(billing, { hire: { repo: null, extraRepos: null } }).hire, undefined);
  });

  it('switches spaces drawn in a deleted office back to the office', () => {
    const { manager, billing } = office();
    manager.updateSpace(billing, { style: 'user:abc123' });
    manager.restyleSpaces('user:abc123', 'office');
    assert.equal(manager.listSpaces().find((s) => s.id === billing)?.style, 'office');
  });
});

describe('counting spaces', () => {
  it('counts a space created, a worker moved and a space deleted, and never sends a name', () => {
    const { manager, billing, facts } = office(() => [worker('Ada', 0, 'main')]);
    manager.createSpace('Acme Payments', null, 'phone');
    manager.moveAgent('a-ada', billing);
    manager.moveAgent('a-ada', billing);
    assert.throws(() => manager.moveAgent('a-ada', 's-gone'), /That space is gone/);
    manager.moveAgent('a-ada', 'main');
    manager.deleteSpace(billing);
    assert.throws(() => manager.deleteSpace('main'));
    assert.deepEqual(facts().map((f) => [f.name, f.origin, f.workerId]), [
      ['space_created', null, null],
      ['space_created', 'phone', null],
      ['worker_moved', null, null],
      ['worker_moved', null, null],
      ['space_deleted', null, null],
    ]);
    const sent = JSON.stringify(facts());
    for (const name of ['Billing', 'Acme', billing, 'Ada']) assert.equal(sent.includes(name), false, name);
  });
});

describe("Pam's list of workers", () => {
  const listed = async (o: ReturnType<typeof office>) => {
    const pam = o.manager['live'].get(PAM_ID)!;
    const result = (await o.manager['handleOfficeTool'](pam, 'list_workers', {})) as { content: Array<{ text: string }> };
    return result.content[0]!.text;
  };

  it('names each worker’s space once there is more than one', async () => {
    const o = office((b) => [worker('Ada', 0, 'main'), worker('Bo', 0, b)]);
    const text = await listed(o);
    assert.match(text, /- Ada \(a-ada\): .* - space Default/);
    assert.match(text, /- Bo \(a-bo\): .* - space Billing/);
  });

  it('says nothing of spaces in an office with only Default', async () => {
    const o = office(() => [worker('Ada', 0, 'main')]);
    o.manager.deleteSpace(o.billing);
    assert.doesNotMatch(await listed(o), /space/);
  });
});
