import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AutomationStore } from '../db/repositories.js';
import type { AutomationRun, FindingClass } from '../protocol.js';
import { failingTests, freshCheckout, passingTests, privateEnv, runInCheckout, sha256, type CommandResult, type Exec } from './verify.js';

/** One failing test after the rerun, sorted into what it most likely is. */
export interface ClassifiedFailure {
  test: string;
  classification: FindingClass;
  /** The test failed on the run before this one too: an old failure, not news. */
  known: boolean;
  fingerprint: string;
  evidenceHash: string;
  evidence: string;
}

/** Things in a run's output that say the machine, not the app, broke. */
const ENVIRONMENT = /command not found|ECONNREFUSED|ENOSPC|EADDRINUSE|ENOTFOUND|EAI_AGAIN|Cannot find module|Missing script|No such file or directory|permission denied|Killed: 9|out of memory/i;

const SECRETS: Array<[RegExp, string]> = [
  [/\b(gh[pousr]_[A-Za-z0-9]{20,})\b/g, '[redacted github token]'],
  [/\b(sk-[A-Za-z0-9-_]{16,})\b/g, '[redacted api key]'],
  [/\b(AKIA[0-9A-Z]{16})\b/g, '[redacted aws key]'],
  [/\b(xox[abpr]-[A-Za-z0-9-]{10,})\b/g, '[redacted slack token]'],
  [/(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1[redacted]'],
  [/((?:token|secret|password|passwd|api[_-]?key)\s*[=:]\s*)["']?[^\s"']{6,}/gi, '$1[redacted]'],
  [/eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g, '[redacted jwt]'],
  [/-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g, '[redacted private key]'],
];

/** Evidence with tokens, keys and passwords taken out, before it is stored or filed anywhere. */
export function redact(text: string): string {
  return SECRETS.reduce((out, [re, sub]) => out.replace(re, sub), text);
}

export function findingFingerprint(repo: string, test: string): string {
  return sha256(`${repo}\n${test.replace(/\s+/g, ' ').trim()}`);
}

/**
 * Sorts each failing test, never the suite as a whole, so one red test can't
 * hide a separate real bug:
 *
 * - fails once and passes on the rerun: flaky
 * - the run says the machine broke and names no test: environment
 * - fails twice, and the same test failed on the run before: known, not news
 * - fails twice, with an earlier green run: a bug
 * - fails twice with no green run ever: uncertain, since the history is unknown
 */
export function classifyFailures(
  repo: string,
  first: CommandResult,
  rerun: CommandResult,
  history: { previousFailing: string[]; hadGreen: boolean; passedBefore?: Set<string> },
): Array<Omit<ClassifiedFailure, 'evidenceHash' | 'evidence'>> {
  const named = failingTests(first.output);
  if (!named.length) {
    const test = `the suite (exit ${first.code})`;
    const classification: FindingClass = ENVIRONMENT.test(first.output) || first.code === 127 ? 'environment' : rerun.code === 0 ? 'flaky' : history.hadGreen ? 'bug' : 'uncertain';
    return [{ test, classification, known: history.previousFailing.includes(test), fingerprint: findingFingerprint(repo, test) }];
  }
  const again = new Set(failingTests(rerun.output));
  return named.map((test) => {
    const known = history.previousFailing.includes(test);
    const classification: FindingClass = !again.has(test) ? 'flaky' : history.hadGreen || history.passedBefore?.has(test) ? 'bug' : 'uncertain';
    return { test, classification, known, fingerprint: findingFingerprint(repo, test) };
  });
}

export interface SuiteRunnerDeps {
  /** A getter, since an account switch swaps the database. */
  store: () => AutomationStore;
  /** The confirmed QA command, or null when the repo has none yet. */
  command: (repo: string) => string | null;
  /** Where evidence is kept, outside every repo and worktree. */
  evidenceDir: string;
  exec?: Exec;
  checkout?: typeof freshCheckout;
  /** Hears each finished run, what it found, and the tests it reported passing. */
  onRun?: (repo: string, run: AutomationRun, failures: ClassifiedFailure[], passed: string[]) => void;
  timeoutMs?: number;
}

interface Active {
  sha: string;
  abort: AbortController;
  done: Promise<void>;
}

/**
 * Runs the repo's deterministic suite once for each new base-branch SHA the
 * office sees, with no model anywhere on the path. SHAs arriving while a run
 * is going are coalesced to the newest; the running one keeps its identity.
 * Runs cut off by sleep, a restart or Stop are marked interrupted, and the
 * next observation of the branch runs the latest SHA again.
 */
export class SuiteScheduler {
  private readonly active = new Map<string, Active>();
  private readonly pending = new Map<string, string>();

  constructor(private readonly deps: SuiteRunnerDeps) {}

  /** After a restart or wake: whatever was running was cut off. */
  reconcile(): number {
    return this.deps.store().interruptRunning();
  }

  /** A SHA seen at the tip of the base branch. */
  observe(repo: string, sha: string): 'started' | 'coalesced' | 'duplicate' {
    const active = this.active.get(repo);
    if (active?.sha === sha || this.pending.get(repo) === sha) return 'duplicate';
    if (active) {
      this.pending.set(repo, sha);
      return 'coalesced';
    }
    if (this.deps.store().lastObservedSha(repo) === sha) return 'duplicate';
    this.begin(repo, sha);
    return 'started';
  }

  /** Stop now: kills the run's processes and drops what was waiting. */
  stop(repo: string): void {
    this.pending.delete(repo);
    this.active.get(repo)?.abort.abort();
  }

  activeSha(repo: string): string | null {
    return this.active.get(repo)?.sha ?? null;
  }

  pendingSha(repo: string): string | null {
    return this.pending.get(repo) ?? null;
  }

  /** Resolves once nothing is running or waiting. */
  async idle(): Promise<void> {
    while (this.active.size) await Promise.all([...this.active.values()].map((a) => a.done));
  }

  private begin(repo: string, sha: string): void {
    const abort = new AbortController();
    const done = this.runSuite(repo, sha, abort.signal)
      .catch((err: Error) => console.warn(`[automation] suite on ${repo}@${sha.slice(0, 7)} failed to run: ${err.message}`))
      .finally(() => {
        this.active.delete(repo);
        const next = this.pending.get(repo);
        this.pending.delete(repo);
        if (next && !abort.signal.aborted) this.observe(repo, next);
      });
    this.active.set(repo, { sha, abort, done });
  }

  private async runSuite(repo: string, sha: string, signal: AbortSignal): Promise<void> {
    const store = this.deps.store();
    const id = store.startRun(repo, sha, 'suite');
    const finish = (r: Parameters<AutomationStore['finishRun']>[1], failures: ClassifiedFailure[] = [], passed: string[] = []) => {
      // A routine run never asks a model anything, and says so.
      store.finishRun(id, { ...r, passing: passed, modelCalls: 0 });
      const run = store.listRuns(repo, 50).find((x) => x.id === id);
      if (run) this.deps.onRun?.(repo, run, failures, passed);
    };
    const command = this.deps.command(repo);
    if (!command) return finish({ status: 'blocked', detail: 'Blocked: no harness. No QA command has been confirmed for this repo.' });

    const once = async (): Promise<CommandResult> => {
      const checkout = await (this.deps.checkout ?? freshCheckout)(repo, sha);
      try {
        const env = await privateEnv(checkout.scratch);
        return await runInCheckout(command, { cwd: checkout.dir, env, signal, timeoutMs: this.deps.timeoutMs, exec: this.deps.exec });
      } finally {
        checkout.cleanup();
      }
    };

    let first: CommandResult;
    try {
      first = await once();
    } catch (err) {
      return finish({ status: 'blocked', detail: `Couldn't check out ${sha.slice(0, 7)}: ${(err as Error).message}` });
    }
    if (signal.aborted) return finish({ status: 'interrupted', detail: 'Stopped.' });
    if (first.code === 0) return finish({ status: 'passed', detail: `\`${command}\` passed.` }, [], passingTests(first.output));

    const rerun = await once();
    if (signal.aborted) return finish({ status: 'interrupted', detail: 'Stopped.' });
    const previous = store.previousSuite(repo, id);
    const classified = classifyFailures(repo, first, rerun, {
      previousFailing: previous?.status === 'failed' ? previous.failing : [],
      hadGreen: store.lastGreenSuite(repo) !== null,
      passedBefore: store.passedBefore(repo, id),
    });
    const evidence = redact(first.output.slice(-20_000));
    const evidenceHash = sha256(evidence);
    mkdirSync(this.deps.evidenceDir, { recursive: true });
    writeFileSync(join(this.deps.evidenceDir, `${evidenceHash}.txt`), evidence);
    const failures = classified.map((c) => ({ ...c, evidenceHash, evidence }));
    const environmentOnly = failures.every((f) => f.classification === 'environment');
    finish(
      {
        status: environmentOnly ? 'blocked' : 'failed',
        detail: environmentOnly ? 'The machine, not the app, failed the run.' : `${failures.length} failing: ${failures.map((f) => `${f.test} (${f.classification}${f.known ? ', known' : ''})`).join('; ')}`,
        failing: failures.map((f) => f.test),
        evidenceHash,
      },
      failures,
      environmentOnly ? [] : passingTests(first.output),
    );
  }
}
