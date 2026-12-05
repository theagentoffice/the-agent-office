import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { RunnerMode } from '../protocol.js';

// A hire writes notes into the state folder, which is read once on import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-hire-lessons-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { EMBEDDING_DIM } = await import('../memory/embedder.js');
const { LESSONS_WIN } = await import('../memory/brief.js');
const { MemoryStore } = await import('../memory/store.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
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
  override async answerQuestion(): Promise<void> {}
}

/** A stand-in embedder: one direction per topic, so only text on the same topic is close. */
const TOPICS = [/question/i, /slack/i];
async function topicEmbed(text: string): Promise<Float32Array> {
  const vec = new Float32Array(EMBEDDING_DIM);
  const topic = TOPICS.findIndex((t) => t.test(text));
  vec[topic === -1 ? TOPICS.length : topic] = 1;
  return vec;
}

const ONE_AT_A_TIME = 'When discussing a request with the user before work starts, ask clarifying questions one at a time and wait for each answer.';
const QUESTION_GOTCHA = 'Text questions with lettered options are parsed by extractQuestion.';

const repo = join(home, 'app');
mkdirSync(repo);
execFileSync('git', ['init', '-q', '-b', 'main', repo]);
execFileSync('git', ['-C', repo, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);

async function firstPrompt(hire: { discuss?: boolean; kind?: 'ask' | 'research' }): Promise<string> {
  const db = openDb(':memory:');
  const repos = new Repositories(db);
  (repos as { memory: InstanceType<typeof MemoryStore> }).memory = new MemoryStore(db, topicEmbed);
  await repos.memory.save(repo, { lesson: ONE_AT_A_TIME, kind: 'correction' }, 'worker');
  await repos.memory.save(repo, { lesson: QUESTION_GOTCHA, kind: 'gotcha' }, 'worker');
  const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, { all: () => [] } as never, new EventBus(), { onHire() {} } as never);
  const runner = new FakeRunner({ worktreePath: home });
  manager['makeRunner'] = () => runner;
  await manager.hire({ task: 'Rename the Slack settings card', repo, ...hire });
  assert.equal(runner.prompts.length, 1);
  return runner.prompts[0]!;
}

describe('a saved lesson on how to ask questions', () => {
  it('reaches a Discuss hire on a ticket that is not about questions, and wins over the step', async () => {
    const brief = await firstPrompt({ discuss: true });
    assert.ok(brief.includes(ONE_AT_A_TIME), brief);
    const lessons = brief.indexOf('## Lessons from this repo');
    assert.ok(lessons > brief.indexOf('ask the questions you would want answered'));
    assert.ok(brief.indexOf(LESSONS_WIN) > lessons);
  });

  it('reaches a researcher hired with Discuss on a repo too', async () => {
    assert.ok((await firstPrompt({ discuss: true, kind: 'research' })).includes(ONE_AT_A_TIME));
  });

  it('brings no gotcha along, only how the user wants things done', async () => {
    assert.ok(!(await firstPrompt({ discuss: true })).includes(QUESTION_GOTCHA));
  });

  it('stays out of a normal hire on an unrelated ticket, as before', async () => {
    assert.ok(!(await firstPrompt({})).includes(ONE_AT_A_TIME));
  });
});
