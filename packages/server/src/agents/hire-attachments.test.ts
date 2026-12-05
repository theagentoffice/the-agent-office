import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { Config } from '../config.js';
import type { RunnerMode } from '../protocol.js';
import type { PromptFile, RunnerOptions } from './runner.js';

// A hire writes notes and uploads into the state folder, which is read once on
// import, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-hire-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, HireError } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { MAX_UPLOAD_BYTES, uploadsDir } = await import('../uploads.js');
const { testPng } = await import('../test-png.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: Array<{ text: string; files: PromptFile[] }> = [];
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string, files: PromptFile[] = []): Promise<void> {
    this.prompts.push({ text, files });
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
}

function office(setUp: (cfg: Config) => void = () => undefined) {
  const repos = new Repositories(openDb(':memory:'));
  const game = { onHire() {} } as never;
  const cfg = structuredClone(DEFAULT_CONFIG);
  setUp(cfg);
  const manager = new AgentManager(cfg, repos, { all: () => [] } as never, new EventBus(), game);
  const runners: FakeRunner[] = [];
  manager['makeRunner'] = () => {
    const runner = new FakeRunner({ worktreePath: home });
    runners.push(runner);
    return runner;
  };
  return { manager, repos, runners };
}

const upload = (name: string, mimeType: string, content: string | Buffer) => ({
  name,
  mimeType,
  data: Buffer.from(content).toString('base64'),
});

describe('files sent with a hire', () => {
  it('are saved, shown on the request and passed with the first prompt', async () => {
    const { manager, repos, runners } = office();
    const agent = await manager.hire({
      task: 'Work out why the totals are off',
      kind: 'research',
      attachments: [upload('totals.csv', 'text/csv', 'a,b\n1,2\n'), upload('shot.png', 'image/png', 'png')],
    });

    const [you] = repos.listMessages(agent.conversationId).filter((m) => m.role === 'you');
    assert.equal(you?.text, 'Work out why the totals are off');
    assert.deepEqual(you?.attachments?.map((a) => a.name), ['totals.csv', 'shot.png']);

    const dir = uploadsDir(agent.id);
    assert.equal(readFileSync(join(dir, you!.attachments![0]!.file), 'utf8'), 'a,b\n1,2\n');

    assert.equal(runners.length, 1);
    const [first] = runners[0]!.prompts;
    assert.deepEqual(first?.files.map((f) => [f.name, f.mimeType, f.path]), [
      ['totals.csv', 'text/csv', join(dir, you!.attachments![0]!.file)],
      ['shot.png', 'image/png', join(dir, you!.attachments![1]!.file)],
    ]);
  });

  it('are optional', async () => {
    const { manager, runners } = office();
    await manager.hire({ task: 'Read up on CRDTs', kind: 'research' });
    assert.deepEqual(runners[0]!.prompts[0]?.files, []);
  });

  it('reject the hire when they are too big, and seat nobody', async () => {
    const { manager, runners } = office();
    const big = upload('dump.log', 'text/plain', Buffer.alloc(MAX_UPLOAD_BYTES + 1));
    await assert.rejects(
      () => manager.hire({ task: 'Read this log', kind: 'research', attachments: [big] }),
      (err: Error) => err instanceof HireError && /MB/.test(err.message),
    );
    assert.equal(runners.length, 0);
    assert.deepEqual(manager.listAgents().filter((a) => !a.builtInPam), []);
  });

  it('reject the hire when one is malformed', async () => {
    const { manager, runners } = office();
    await assert.rejects(
      () => manager.hire({ task: 'Read this', kind: 'research', attachments: [{ name: 'x.txt' } as never] }),
      (err: Error) => err instanceof HireError && /name and its data/.test(err.message),
    );
    assert.equal(runners.length, 0);
    assert.deepEqual(manager.listAgents().filter((a) => !a.builtInPam), []);
  });
});

describe('repos a research hire reads beside its own', () => {
  const gitRepo = (name: string): string => {
    const path = join(home, 'repos', name);
    execFileSync('git', ['init', '-q', '-b', 'main', path]);
    execFileSync('git', ['-C', path, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    return path;
  };
  const web = gitRepo('web');
  const api = gitRepo('api');
  // Both already known, so the hire neither scans folders nor adds them to the list.
  const known = (cfg: Config) => {
    cfg.repos.roots = [];
    cfg.repos.known = [web, api].map((path) => ({ path, baseBranch: 'main' }));
  };

  it('are kept on the worker, opened read only with its repo, and named in its brief', async () => {
    const { manager, repos, runners } = office(known);
    const agent = await manager.hire({ task: 'Shape this idea', kind: 'research', repo: web, extraRepos: [api, web] });
    assert.deepEqual(agent.extraRepos, [api], 'its own repo is not listed twice');
    assert.deepEqual(repos.getAgent(agent.id)?.extraRepos, [api]);

    const brief = runners[0]!.prompts[0]!.text;
    assert.ok(brief.includes(`- Repo: ${web}, read only.`));
    assert.ok(brief.includes(`- Also: ${api}, read only`));
    assert.ok(brief.includes(`Read anything you need in ${web} and ${api}. Do not change a single file.`));

    const real = AgentManager.prototype['makeRunner'].call(manager, repos.getAgent(agent.id)!, null) as unknown as { opts: RunnerOptions };
    assert.equal(real.opts.readOnlyRepo, web);
    assert.deepEqual(real.opts.extraRepos, [api]);
    // Once it has a worktree of its own, nothing would keep it out of them.
    const working = AgentManager.prototype['makeRunner'].call(manager, { ...repos.getAgent(agent.id)!, branch: 'ASK-1-x' }, null) as unknown as { opts: RunnerOptions };
    assert.deepEqual(working.opts.extraRepos, []);
  });

  it('are refused without a repo of its own, or when not a repo', async () => {
    const { manager, runners } = office(known);
    const refused = (pattern: RegExp) => (err: Error) => err instanceof HireError && pattern.test(err.message);
    await assert.rejects(() => manager.hire({ task: 'Shape it', kind: 'research', extraRepos: [api] }), refused(/job with a repo of its own/));
    await assert.rejects(
      () => manager.hire({ task: 'Shape it', kind: 'research', repo: web, extraRepos: [join(home, 'nowhere')] }),
      refused(/not a git repo/),
    );
    assert.equal(runners.length, 0);
  });
});

describe('share_screenshot', () => {
  const share = async (args: Record<string, unknown>, files: Record<string, Buffer | string> = {}) => {
    const { manager, repos } = office();
    const agent = await manager.hire({ task: 'Check the login page', kind: 'research' });
    for (const [name, content] of Object.entries(files)) writeFileSync(join(agent.worktreePath, name), content);
    const result = await manager.officeTools(agent.id)!.callTool('share_screenshot', args);
    const posted = repos.listMessages(agent.conversationId).filter((m) => m.attachments?.length);
    return { agent, result, posted, text: (result.content[0] as { text: string }).text };
  };

  it('saves the picture with the worker and posts it in their chat', async () => {
    const png = testPng(4, 3);
    writeFileSync(join(home, 'login'), png);
    const { agent, result, posted } = await share({ path: join(home, 'login'), caption: 'The login page after the fix' });
    assert.equal(result.isError, undefined);
    assert.equal(posted.length, 1);
    assert.equal(posted[0]!.role, 'agent');
    assert.equal(posted[0]!.text, 'The login page after the fix');
    const [shot] = posted[0]!.attachments!;
    assert.deepEqual([shot!.name, shot!.mimeType, shot!.size], ['login.png', 'image/png', png.length]);
    assert.deepEqual(readFileSync(join(uploadsDir(agent.id), shot!.file)), png);
  });

  it('finds a relative path in the working folder', async () => {
    const { result, posted } = await share({ path: 'relative.png' }, { 'relative.png': testPng(2, 2) });
    assert.equal(result.isError, undefined);
    assert.equal(posted[0]!.text, '');
  });

  it('turns away a missing file or one that is not a picture, and posts nothing', async () => {
    for (const [path, said] of [['missing.png', /no picture/], ['fake.png', /not a PNG/], ['', /Give the path/]] as const) {
      const { result, posted, text } = await share({ path }, { 'fake.png': 'not a picture' });
      assert.equal(result.isError, true);
      assert.match(text, said);
      assert.equal(posted.length, 0);
    }
  });

  it('turns away a folder or a pipe without reading it', async () => {
    const { manager, repos } = office();
    const agent = await manager.hire({ task: 'Check the login page', kind: 'research' });
    execFileSync('mkfifo', [join(agent.worktreePath, 'pipe.png')]);
    for (const path of ['pipe.png', '.']) {
      const result = await manager.officeTools(agent.id)!.callTool('share_screenshot', { path });
      assert.equal(result.isError, true);
      assert.match((result.content[0] as { text: string }).text, /not a picture file/);
    }
    assert.equal(repos.listMessages(agent.conversationId).filter((m) => m.attachments?.length).length, 0);
  });
});
