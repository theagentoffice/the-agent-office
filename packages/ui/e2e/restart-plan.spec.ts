import { spawn, type ChildProcess } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import BetterSqlite3 from 'better-sqlite3';
import { expect, test } from '@playwright/test';

const SERVER = fileURLToPath(new URL('../../server/dist/index.js', import.meta.url));
const PLAN = 'Plan: add a Remove button to the cart page.';

// This office is its own: a private home and a free port, never the shared e2e office, never port 4317 and never ~/.agent-office.
const freePort = (): number =>
  Number(
    execFileSync(process.execPath, ['-e', "const s = require('node:net').createServer().listen(0, '127.0.0.1', () => { process.stdout.write(String(s.address().port)); s.close(); });"], { encoding: 'utf8' }),
  );

let home: string;
let port: number;
let office: ChildProcess | null = null;

const start = async (): Promise<void> => {
  office = spawn(process.execPath, [SERVER], {
    env: { ...process.env, AGENT_OFFICE_PORT: String(port), AGENT_OFFICE_HOME: home, HOME: join(home, 'home'), AGENT_OFFICE_SANDBOX_SECRETS: '1' },
    stdio: 'ignore',
  });
  await expect.poll(async () => (await fetch(`http://127.0.0.1:${port}/`).catch(() => null))?.status, { timeout: 30_000 }).toBe(200);
};

const stop = async (): Promise<void> => {
  const running = office;
  office = null;
  if (!running || running.exitCode !== null) return;
  const exited = new Promise((done) => running.once('exit', done));
  running.kill('SIGTERM');
  await exited;
};

const state = async (): Promise<{ agents: Array<{ id: string; status: string; bubble: string; workPlan: string | null }>; messages: Array<{ agentId: string; role: string; text: string }> }> => {
  const token = readFileSync(join(home, 'session-token'), 'utf8').trim();
  const response = await fetch(`http://127.0.0.1:${port}/api/state`, { headers: { 'x-agent-office-token': token } });
  return response.json() as ReturnType<typeof state>;
};
const workers = async () => (await state()).agents;

test.beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), 'agent-office-restart-e2e-'));
  mkdirSync(join(home, 'home'));
  port = freePort();
});

test.afterEach(async () => {
  await stop();
  rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
});

// 1b47acbe (#718): "Start work keeps the saved plan until the worktree path and branch are saved... After a restart, a worker whose plan
// was waiting or starting comes back to 'Wants to start work' and is not resumed with 'carry on'."
test('a worker whose plan was waiting or starting when the office closed comes back to "Wants to start work"', async () => {
  await start();
  await stop();
  const db = new BetterSqlite3(join(home, 'office.db'));
  const insert = db.prepare(
    `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, work_plan, created_at)
     VALUES (?, ?, ?, ?, ?, '/scratch/shop', '', ?, ?, ?)`,
  );
  const now = new Date().toISOString();
  insert.run('qa-waiting', 'QA-1', 'Quinn', 1, 'needs_you', '', PLAN, now);
  insert.run('qa-starting', 'QA-2', 'Riley', 2, 'starting', '', PLAN, now);
  insert.run('qa-working', 'QA-3', 'Sam', 3, 'working', '', null, now);
  db.close();

  await start();
  const byId = new Map((await workers()).map((w) => [w.id, w]));
  for (const id of ['qa-waiting', 'qa-starting']) {
    // "keeps the plan": it is still there to start, not just the label.
    expect(byId.get(id), id).toMatchObject({ status: 'needs_you', bubble: 'Wants to start work', workPlan: PLAN });
  }
  // A worker that was mid-turn with no plan is not given one: it is stopped, to be resumed.
  expect(byId.get('qa-working')?.status).toBe('idle');
});

// 1b47acbe (#718): "an automatic job's worker starts its plan again by itself" after a restart, where any other waits for Start work.
// The plan is started in a real (scratch) git repository, so the worker comes back with a worktree and a branch of its own.
test("an automatic job's worker with a saved plan and no worktree starts its plan again by itself after a restart", async () => {
  const repo = join(home, 'shop');
  mkdirSync(repo);
  const git = (...args: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=QA', '-c', 'user.email=qa@example.com', ...args], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('commit', '-q', '--allow-empty', '-m', 'first');

  // Workers cut off by a restart are picked up again once an account is signed in, not at boot.
  const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
  const signIn = async () =>
    fetch(`http://127.0.0.1:${port}/api/account`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(home, 'session-token'), 'utf8').trim() },
      body: JSON.stringify({ userId: USER_ID }),
    });
  await start();
  await signIn();
  await stop();
  const db = new BetterSqlite3(join(home, 'accounts', USER_ID, 'office.db'));
  const insert = db.prepare(
    `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, work_plan, auto_start, kind, created_at)
     VALUES (?, ?, ?, ?, 'working', ?, '', '', ?, ?, 'ask', ?)`,
  );
  const now = new Date().toISOString();
  insert.run('qa-job', 'QA-1', 'Jo', 1, repo, PLAN, 1, now);
  insert.run('qa-plain', 'QA-2', 'Pat', 2, repo, PLAN, 0, now);
  db.close();

  await start();
  await signIn();
  const branchOf = async (id: string) => ((await workers()) as Array<{ id: string; branch?: string }>).find((w) => w.id === id)?.branch ?? '';
  await expect.poll(() => branchOf('qa-job'), { timeout: 30_000 }).not.toBe('');
  // The saved plan reached the worker: it opens the worker's chat as its brief (the agent itself is not signed in here, so that is as far as it goes).
  const briefsOf = async () => (await state()).messages.filter((m) => m.role === 'brief');
  await expect.poll(async () => (await briefsOf()).filter((m) => m.agentId === 'qa-job' && m.text.includes(PLAN)).length, { timeout: 30_000 }).toBe(1);
  const briefs = await briefsOf();
  expect(briefs.filter((m) => m.agentId === 'qa-plain')).toHaveLength(0);
  // Any other worker waits for Start work, with no worktree made for it.
  expect(await branchOf('qa-plain')).toBe('');
  expect((await workers()).find((w) => w.id === 'qa-plain')).toMatchObject({ status: 'needs_you', bubble: 'Wants to start work' });
});
