import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir, platform, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DEFAULT_PORT } from '../protocol.js';
import { run } from '../util.js';
import { killTree } from '../agents/process-tree.js';
import type { Decision } from './authority.js';
import { COVERAGE_FILE } from './coverage-file.js';

export interface CommandResult {
  code: number;
  output: string;
}

export interface ExecOptions {
  cwd: string;
  env: NodeJS.ProcessEnv;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/** Runs a confirmed command. Tests pass a fake; nothing here ever calls a model. */
export type Exec = (command: string, opts: ExecOptions) => Promise<CommandResult>;

/** Output kept from a run: the end, where failures are reported. */
const OUTPUT_LIMIT = 200_000;

/**
 * The repo's own suite command, through the shell, since the user confirmed it as
 * typed. Stop (the signal) and the time limit kill everything it started.
 */
export const shellExec: Exec = (command, opts) =>
  new Promise((resolve) => {
    const child = spawn('/bin/sh', ['-c', command], { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '';
    const take = (chunk: Buffer) => {
      output = (output + chunk.toString()).slice(-OUTPUT_LIMIT);
    };
    child.stdout.on('data', take);
    child.stderr.on('data', take);
    const kill = () => {
      if (child.pid) void killTree(child.pid).catch(() => child.kill('SIGKILL'));
    };
    const timer = setTimeout(() => {
      output += `\n[agent-office] Stopped after ${Math.round((opts.timeoutMs ?? 0) / 1000)}s.`;
      kill();
    }, opts.timeoutMs ?? 30 * 60_000);
    opts.signal?.addEventListener('abort', kill, { once: true });
    child.on('error', (err) => {
      clearTimeout(timer);
      resolve({ code: 127, output: `${output}\n${err.message}` });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      opts.signal?.removeEventListener('abort', kill);
      resolve({ code: code ?? 1, output });
    });
  });

/** npm's own settings for the process that started the office, such as ignore-scripts or a userconfig with tokens: never a scratch run's. */
const NPM_CONTEXT = /^npm_/i;

/** Environment names that carry credentials, kept out of every scratch run. */
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|SESSION|COOKIE|_KEY$/i;

/**
 * A private home, office folder, temp folder and port for a run, so it never
 * touches ~/.agent-office, port 4317 or the user's own accounts, and has no
 * credentials to send anything to production with.
 */
export async function privateEnv(scratch: string): Promise<NodeJS.ProcessEnv> {
  const env: NodeJS.ProcessEnv = {};
  for (const [k, v] of Object.entries(process.env)) if (!SECRET_ENV.test(k) && !NPM_CONTEXT.test(k)) env[k] = v;
  for (const sub of ['home', 'office', 'tmp']) mkdirSync(join(scratch, sub), { recursive: true });
  const port = String(await freePort());
  return {
    ...env,
    HOME: join(scratch, 'home'),
    AGENT_OFFICE_HOME: join(scratch, 'office'),
    AGENT_OFFICE_PORT: port,
    PORT: port,
    TMPDIR: join(scratch, 'tmp'),
    CI: '1',
    ...sharedCaches(env),
  };
}

/**
 * The download caches this Mac already has, so a fresh checkout's install
 * and browsers come from them instead of the network each run. Caches hold
 * packages and browsers, never credentials.
 */
function sharedCaches(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const home = homedir();
  const caches = platform() === 'darwin' ? join(home, 'Library', 'Caches') : join(home, '.cache');
  return {
    npm_config_cache: env.npm_config_cache ?? join(home, '.npm'),
    PLAYWRIGHT_BROWSERS_PATH: env.PLAYWRIGHT_BROWSERS_PATH ?? join(caches, 'ms-playwright'),
    electron_config_cache: env.electron_config_cache ?? join(caches, 'electron'),
  };
}

/** How a fresh checkout gets its locked dependencies, from whichever lockfile it has. */
export function setupCommand(dir: string): string | null {
  if (existsSync(join(dir, 'package-lock.json'))) return 'npm ci --no-audit --no-fund --prefer-offline';
  if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm install --frozen-lockfile --prefer-offline';
  if (existsSync(join(dir, 'yarn.lock'))) return 'yarn install --frozen-lockfile';
  return null;
}

/** Installs a fresh checkout's dependencies, then runs the confirmed command in it. */
export async function runInCheckout(command: string, opts: ExecOptions & { exec?: Exec }): Promise<CommandResult> {
  const exec = opts.exec ?? shellExec;
  const setup = setupCommand(opts.cwd);
  if (setup) {
    const installed = await exec(setup, opts);
    if (installed.code !== 0) {
      return { code: installed.code, output: `${installed.output}\n[agent-office] Installing dependencies with \`${setup}\` failed, so the suite did not run.` };
    }
  }
  return exec(command, opts);
}

/** A port nothing listens on, never the real office's. */
export async function freePort(): Promise<number> {
  for (;;) {
    const port = await new Promise<number>((resolve, reject) => {
      const srv = createServer();
      srv.once('error', reject);
      srv.listen(0, '127.0.0.1', () => {
        const addr = srv.address();
        srv.close(() => resolve(typeof addr === 'object' && addr ? addr.port : 0));
      });
    });
    if (port && port !== DEFAULT_PORT) return port;
  }
}

/**
 * A checkout of exactly this commit in a private temp folder, apart from the
 * repo's worktrees, so nothing a worker left lying around is verified.
 */
export async function freshCheckout(repoPath: string, sha: string): Promise<{ dir: string; scratch: string; cleanup: () => void }> {
  const scratch = mkdtempSync(join(tmpdir(), 'ao-verify-'));
  const dir = join(scratch, 'src');
  const cleanup = () => rmSync(scratch, { recursive: true, force: true });
  try {
    // A base SHA seen on GitHub may not be in the local repo yet.
    const have = await run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: repoPath }).then(() => true, () => false);
    if (!have) await run('git', ['fetch', '--quiet', 'origin'], { cwd: repoPath, timeoutMs: 120_000 });
    await run('git', ['clone', '--quiet', '--shared', '--no-checkout', repoPath, dir], { timeoutMs: 120_000 });
    await run('git', ['checkout', '--quiet', '--detach', sha], { cwd: dir, timeoutMs: 120_000 });
  } catch (err) {
    cleanup();
    throw err;
  }
  return { dir, scratch, cleanup };
}

export function sha256(data: Buffer | string): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * The names of the tests a run reports failing, from the reporters the office
 * knows: TAP and node's own, Jest and Vitest, Playwright, pytest. A run that
 * failed without naming any counts as one failure named for its exit.
 */
export function failingTests(output: string): string[] {
  const found = new Set<string>();
  const patterns = [
    /^\s*not ok \d+ - (.+?)\s*(?:#.*)?$/gm,
    /^\s*✖ (.+?)(?: \(\d[\d.]*m?s\))?$/gm,
    /^\s*● (.+?)$/gm,
    /^\s*✘\s+\d*\s*(.+?)(?: \(\d[\d.]*m?s\))?$/gm,
    /^FAILED (\S+)/gm,
  ];
  for (const re of patterns) for (const m of output.matchAll(re)) if (m[1] && !/^failing tests:?$/i.test(m[1].trim())) found.add(m[1].trim());
  return [...found];
}

/** The names of the tests a run reports passing, in the same reporters as `failingTests`. */
export function passingTests(output: string): string[] {
  const found = new Set<string>();
  const patterns = [/^\s*ok \d+ - (.+?)\s*(?:#.*)?$/gm, /^\s*✔ (.+?)(?: \(\d[\d.]*m?s\))?$/gm, /^\s*✓\s+\d*\s*(.+?)(?: \(\d[\d.]*m?s\))?$/gm, /^PASSED (\S+)/gm];
  for (const re of patterns) for (const m of output.matchAll(re)) if (m[1]) found.add(m[1].trim());
  return [...found];
}

/* ---------- what a candidate changed ---------- */

/** `**` any depth, `*` within one folder. */
export function globToRegex(pattern: string): RegExp {
  const escaped = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*\//g, '\u0000')
    .replace(/\*\*/g, '\u0001')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0000/g, '(?:.*/)?')
    .replace(/\u0001/g, '.*');
  return new RegExp(`^${escaped}$`);
}

const TEST_FILE = /(^|\/)(__tests__|tests?|e2e|spec|playwright|cypress)\/|\.(test|spec|e2e)\.[cm]?[jt]sx?$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|(^|\/)(playwright|vitest|jest|cypress)\.config\.[cm]?[jt]s$/;

export function isTestFile(path: string): boolean {
  return TEST_FILE.test(path);
}

const ASSERTION = /\b(assert|expect|should|toBe|toEqual|toMatch|toThrow|toHaveBeenCalled|toContain)\b/;

/**
 * Assertions a candidate took out of test files and didn't put back: the
 * clearest sign of a test weakened to get green. By file.
 */
export function weakenedAssertions(diff: string): string[] {
  const files: string[] = [];
  let file = '';
  let removed = 0;
  let added = 0;
  const flush = () => {
    if (file && isTestFile(file) && removed > added) files.push(file);
  };
  for (const line of diff.split('\n')) {
    const header = /^\+\+\+ b\/(.+)$/.exec(line) ?? /^--- a\/(.+)$/.exec(line);
    if (line.startsWith('diff --git')) {
      flush();
      file = /^diff --git a\/(.+?) b\//.exec(line)?.[1] ?? '';
      removed = added = 0;
    } else if (header) {
      continue;
    } else if (line.startsWith('-') && ASSERTION.test(line)) removed++;
    else if (line.startsWith('+') && ASSERTION.test(line)) added++;
  }
  flush();
  return files;
}

/* ---------- verification ---------- */

export interface ReproArtifact {
  /** Where the repro lives in the repo. */
  path: string;
  /** Its bytes, kept outside every worker's tree. */
  artifact: string;
  hash: string;
}

/** A path inside the repo, safe to hand a command as one argument: no `..`, not absolute, no shell characters. */
export function isSafeRepoPath(path: string): boolean {
  return /^[\w@+.-]+(\/[\w@+.-]+)*$/.test(path) && !path.split('/').some((part) => part === '..' || part === '.');
}

/**
 * How a repro runs: the confirmed QA command with the repro's path as one
 * more argument, and in AGENT_OFFICE_REPRO. A worker's own command line is
 * never run; issue and model text never become shell.
 */
export function reproCommand(confirmed: string, path: string): string {
  if (!isSafeRepoPath(path)) throw new Error(`${path} is not a plain path inside the repo.`);
  return `${confirmed} '${path}'`;
}

export interface VerifyInput {
  repoPath: string;
  sha: string;
  baseSha: string;
  command: string;
  /** A bug fix, a feature, or QA's own test-only change. */
  kind: 'bug' | 'feature' | 'tests';
  repro?: ReproArtifact | null;
  sensitivePatterns: string[];
  exec?: Exec;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export type VerifyOutcome = 'passed' | 'regression' | 'existing_failure' | 'needs_review' | 'blocked';

export interface VerifyResult {
  outcome: VerifyOutcome;
  reasons: string[];
  /** Failures the base had too, listed in the PR and not fixed. */
  existingFailures: string[];
  /** Failures the candidate brought in, for the worker to fix. */
  newFailures: string[];
  changed: string[];
  output: string;
}

/**
 * Verifies a worker's local commit in a fresh checkout of that same SHA.
 *
 * A fix or test change that touches the original repro, takes assertions out
 * of tests, or matches `review.sensitivePatterns` goes to a person and isn't
 * run. A bug's repro, written back from the bytes stored outside the tree,
 * must fail on the base and pass on the candidate. A failing suite is run on
 * the base too: failures the base shares are existing ones, the rest are the
 * worker's to fix.
 */
export async function verifyCandidate(input: VerifyInput): Promise<VerifyResult> {
  const exec = input.exec ?? shellExec;
  const result = (outcome: VerifyOutcome, reasons: string[], extra: Partial<VerifyResult> = {}): VerifyResult => ({
    outcome,
    reasons,
    existingFailures: [],
    newFailures: [],
    changed,
    output: '',
    ...extra,
  });

  const changed = (await run('git', ['diff', '--name-only', input.baseSha, input.sha], { cwd: input.repoPath })).stdout
    .split('\n')
    .map((s) => s.trim())
    .filter(Boolean);
  const diff = (await run('git', ['diff', '--unified=0', input.baseSha, input.sha], { cwd: input.repoPath })).stdout;

  const review: string[] = [];
  const sensitive = input.sensitivePatterns.map(globToRegex);
  for (const path of changed) if (sensitive.some((re) => re.test(path))) review.push(`${path} matches a sensitive path pattern.`);
  if (input.repro && changed.includes(input.repro.path)) {
    // Carrying the repro into the fix unchanged is what it is for; any other change to it is tampering.
    const theirs = await run('git', ['show', `${input.sha}:${input.repro.path}`], { cwd: input.repoPath }).then((r) => r.stdout, () => null);
    if (theirs === null || sha256(theirs) !== input.repro.hash) review.push(`The candidate changed the original repro ${input.repro.path}.`);
  }
  for (const file of weakenedAssertions(diff)) review.push(`${file} lost assertions.`);
  if (input.kind === 'tests') {
    for (const path of changed) if (!isTestFile(path) && path !== COVERAGE_FILE) review.push(`${path} is not a test file, and QA's change may only touch tests.`);
  }
  if (input.kind === 'feature' && !changed.some(isTestFile)) review.push('The feature came with no new tests.');
  if (review.length) return result('needs_review', review);

  let repro: Buffer | null = null;
  if (input.repro) {
    repro = readFileSync(input.repro.artifact);
    if (sha256(repro) !== input.repro.hash) return result('blocked', [`The stored repro for ${input.repro.path} no longer matches its hash.`]);
  }

  const runIn = (sha: string, command: string): Promise<CommandResult> =>
    runAt(input.repoPath, sha, command, {
      file: repro && input.repro ? { path: input.repro.path, bytes: repro } : undefined,
      exec,
      signal: input.signal,
      timeoutMs: input.timeoutMs,
    });

  if (input.repro) {
    if (!isSafeRepoPath(input.repro.path)) return result('blocked', [`${input.repro.path} is not a plain path inside the repo.`]);
    const command = reproCommand(input.command, input.repro.path);
    const onBase = await runIn(input.baseSha, command);
    if (onBase.code === 0) return result('blocked', ['The repro passes on the base, so it proves nothing about the fix.'], { output: onBase.output });
    const onCandidate = await runIn(input.sha, command);
    if (onCandidate.code !== 0) {
      return result('regression', ['The repro still fails on the candidate.'], { newFailures: [input.repro.path], output: onCandidate.output });
    }
  }

  const candidate = await runIn(input.sha, input.command);
  if (candidate.code === 0) return result('passed', [], { output: candidate.output });

  const base = await runIn(input.baseSha, input.command);
  const failing = failingTests(candidate.output);
  if (base.code === 0) {
    return result('regression', ['The suite passes on the base and fails on the candidate.'], { newFailures: failing.length ? failing : ['the suite'], output: candidate.output });
  }
  if (!failing.length) {
    return result('blocked', ['The suite failed on the candidate and on the base without naming a failing test, so the command may not have run any. Check the QA command.'], { output: candidate.output });
  }
  const onBase = new Set(failingTests(base.output));
  const newFailures = failing.filter((f) => !onBase.has(f));
  if (newFailures.length) return result('regression', ['The candidate fails tests the base passes.'], { newFailures, existingFailures: [...onBase], output: candidate.output });
  const existingFailures = failing.length ? failing : ['the suite (fails on the base too)'];
  // Existing failures are only acceptable when the fix itself was checked apart from them.
  if (input.kind === 'bug' && !input.repro) {
    return result('blocked', ['The suite already fails on the base, so the fix cannot be checked through it, and there is no recorded repro to check it by.'], { existingFailures, output: candidate.output });
  }
  return result('existing_failure', [], { existingFailures, output: candidate.output });
}

/**
 * Runs a command in a fresh checkout of `sha` with a private environment,
 * with `file` written over whatever the commit has at its path.
 */
export async function runAt(
  repoPath: string,
  sha: string,
  command: string,
  opts: { file?: { path: string; bytes: Buffer }; exec?: Exec; signal?: AbortSignal; timeoutMs?: number } = {},
): Promise<CommandResult> {
  const checkout = await freshCheckout(repoPath, sha);
  try {
    if (opts.file) {
      const at = join(checkout.dir, opts.file.path);
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, opts.file.bytes);
    }
    const env = await privateEnv(checkout.scratch);
    if (opts.file) env.AGENT_OFFICE_REPRO = opts.file.path;
    return await runInCheckout(command, { cwd: checkout.dir, env, signal: opts.signal, timeoutMs: opts.timeoutMs, exec: opts.exec });
  } finally {
    checkout.cleanup();
  }
}

/* ---------- publishing ---------- */

const PROTECTED = new Set(['main', 'master', 'develop', 'trunk', 'release', 'production']);

export interface PublishInput {
  repoPath: string;
  branch: string;
  sha: string;
  baseBranch: string;
  /** The authority check, asked again right before the push and before the PR. */
  authorize: (action: 'push' | 'pr') => Decision;
  openPr: (head: string, base: string) => Promise<string>;
}

export type PublishResult = { ok: true; prUrl: string } | { ok: false; reason: string; pushed: boolean };

/**
 * Pushes the verified commit's branch and opens its PR, never anything else:
 * no force, no protected branch, no merge. A branch that moved on since the
 * SHA was verified is refused rather than published unverified.
 */
export async function publishVerified(input: PublishInput): Promise<PublishResult> {
  const { repoPath, branch, sha } = input;
  if (PROTECTED.has(branch) || branch === input.baseBranch || branch.startsWith('release/')) {
    return { ok: false, reason: `${branch} is a protected branch, so nothing is pushed to it.`, pushed: false };
  }
  const tip = await run('git', ['rev-parse', `refs/heads/${branch}`], { cwd: repoPath }).then((r) => r.stdout.trim(), () => null);
  if (tip !== sha) {
    return { ok: false, reason: `${branch} is at ${tip?.slice(0, 7) ?? 'nothing'}, not the verified ${sha.slice(0, 7)}, so it was not published.`, pushed: false };
  }
  const push = input.authorize('push');
  if (!push.ok) return { ok: false, reason: push.reason, pushed: false };
  try {
    // The SHA, not the branch name, so a commit landing after the check above is never what goes out.
    await run('git', ['push', '--porcelain', 'origin', `${sha}:refs/heads/${branch}`], { cwd: repoPath, timeoutMs: 120_000 });
  } catch (err) {
    return { ok: false, reason: `Local commit ${sha.slice(0, 7)} is ready, but publishing is blocked: ${(err as Error).message}`, pushed: false };
  }
  const pr = input.authorize('pr');
  if (!pr.ok) return { ok: false, reason: pr.reason, pushed: true };
  try {
    return { ok: true, prUrl: await input.openPr(branch, input.baseBranch) };
  } catch (err) {
    return { ok: false, reason: `${branch} was pushed, but the PR could not be opened: ${(err as Error).message}`, pushed: true };
  }
}
