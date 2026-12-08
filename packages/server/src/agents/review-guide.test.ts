import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The skills library lives under the home folder, so the tests get their own.
const home = realpathSync(mkdtempSync(join(tmpdir(), 'agent-office-review-guide-')));
process.env.HOME = home;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { WorkSources } = await import('../sources/work-source.js');
const { skillsFor } = await import('../skills/sync.js');
type Agent = import('../protocol.js').Agent;
type Game = import('../game/index.js').Game;

after(() => rmSync(home, { recursive: true, force: true }));

const skill = (dir: string, id: string, name = id) => {
  mkdirSync(join(dir, id), { recursive: true });
  writeFileSync(join(dir, id, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\nCheck it.\n`);
};

// The repo's main checkout and the worker's worktree, each with the security guide committed.
const repo = join(home, 'code', 'app');
const worktree = join(home, 'worktrees', 'app-1');
skill(join(repo, '.claude', 'skills'), 'security');
skill(join(worktree, '.claude', 'skills'), 'security');
// A general skill, and the repo's own with the same id, which wins.
const library = join(home, '.agent-office', 'skills');
skill(join(library, 'global'), 'checklist', 'Office checklist');
skill(join(library, 'global'), 'style');
skill(join(library, 'repos', 'app'), 'checklist', 'App checklist');
// Committed in the checkout, but not on the worker's branch.
skill(join(repo, '.claude', 'skills'), 'only-on-main');

class FakeRunner extends BaseRunner {
  readonly mode = 'acp' as const;
  readonly prompts: string[] = [];
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string): Promise<void> {
    this.prompts.push(text);
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
}

function agent(id: string, name: string, extra: Partial<Agent>): Agent {
  return {
    id, builtInPam: false, ticketKey: 'ASK-1', ticketSummary: 'Export', name, deskIndex: 0, spaceId: 'main', status: 'idle',
    bubble: '', repoPath: repo, worktreePath: worktree, branch: 'ask-1-export', baseBranch: null, chatId: null, prUrl: null, runnerMode: 'acp',
    model: null, adopted: false, kind: 'ticket', workPlan: null, permission: 'standard', chosenModel: null, effort: null,
    look: { hair: 'crop', hat: 'none', face: 'none', outfit: 'tee', shirtColor: null, hairColor: null }, persona: null,
    instructions: null, pendingPermission: null, pendingQuestion: null, suggestions: [], grants: [], conversationId: 0, conversations: [],
    queuedMessages: 0, waitingMessages: [], sessionLive: false, runningSince: null, activity: 'idle', lastError: null,
    createdAt: new Date().toISOString(), endedAt: null, ...extra,
  };
}

/** Ada's work in the app repo, reviewed by Rex, with `reviewSkill` set for the repo. */
function office(reviewSkill: string | null) {
  const repos = new Repositories(openDb(':memory:'));
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.repos.automation = { [repo]: { reviewSkill } };
  const manager = new AgentManager(cfg, repos, new WorkSources([]), new EventBus(), { onAnswer() {} } as unknown as Game);
  repos.insertAgent(agent('a-ada', 'Ada', { reviewerId: 'r-rex' }));
  repos.insertAgent(agent('r-rex', 'Rex', { reviewingId: 'a-ada', status: 'reviewing', deskIndex: -1 }));
  manager.restoreFromDb();
  const rex = manager['live'].get('r-rex')!;
  const runner = new FakeRunner({ worktreePath: worktree });
  rex.runner = runner;
  manager['wire'](rex);
  manager['liveTicket'] = async () => null;
  const ada = manager['live'].get('a-ada')!.record;
  const review = () => manager['startReview'](rex, ada, true);
  const said = () => repos.listMessages(rex.record.conversationId).map((m) => m.text);
  const used = () => repos.listToolkitUsage().map((u) => `${u.kind}:${u.itemKey}`);
  return { manager, ada, runner, review, said, used };
}

describe('the review skill (issue #36)', () => {
  it('lists the general skills, the repo’s own and the committed ones, the repo’s winning for the same id', () => {
    const skills = skillsFor({ name: 'app', path: repo });
    assert.deepEqual(skills.map((s) => s.id).sort(), ['checklist', 'only-on-main', 'security', 'style']);
    assert.equal(skills.find((s) => s.id === 'checklist')!.name, 'App checklist');
    assert.equal(skills.find((s) => s.id === 'security')!.fromRepo, true);
  });

  it('tells the reviewer to follow the skill, in the worktree it shares with the worker, and counts it as used', async () => {
    const { runner, review, said, used } = office('security');
    await review();
    const brief = runner.prompts[0]!;
    const file = join(worktree, '.claude', 'skills', 'security', 'SKILL.md');
    assert.ok(brief.includes(`## Review guide\n\nFollow the skill at \`${file}\` for this review. Report what it flags as findings, and its required checks as lines in the requirements checklist.`), brief);
    // Before the findings format.
    assert.ok(brief.indexOf('## Review guide') < brief.indexOf('## How to respond'));
    assert.ok(!said().some((t) => /was not found/.test(t)));
    assert.deepEqual(used(), ['skill:app/security']);
  });

  it('points at a library skill in the library', async () => {
    const { runner, review } = office('checklist');
    await review();
    assert.ok(runner.prompts[0]!.includes(join(library, 'repos', 'app', 'checklist', 'SKILL.md')));
  });

  it('gives exactly today’s brief with no skill set', async () => {
    const { manager, ada, runner, review, said } = office(null);
    await review();
    assert.equal(runner.prompts[0], await manager['buildReviewerBrief'](ada));
    assert.ok(!runner.prompts[0]!.includes('## Review guide'));
    assert.ok(!said().some((t) => /review skill/i.test(t)));
  });

  it('reviews without a skill that is gone, or not in the worker’s checkout, and says so in one line', async () => {
    for (const id of ['deleted', 'only-on-main']) {
      const { runner, review, said, used } = office(id);
      await review();
      assert.ok(!runner.prompts[0]!.includes('## Review guide'), id);
      assert.ok(said().includes(`The review skill ${id} was not found in this checkout, so this review runs without it`), said().join('\n'));
      assert.deepEqual(used(), [], id);
    }
  });
});
