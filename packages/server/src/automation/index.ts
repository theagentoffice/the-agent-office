import { mkdirSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { expandPath, PR_FOOTER, repoAutomation, reviewsBeforePr, saveRepoAutomation, type Config, type CoverageCadence, type RepoAutomation } from '../config.js';
import type { AutomationStore, Repositories, StoredClaim, StoredRepro } from '../db/repositories.js';
import type { Agent, AutomationRun, CoverageState, HireRequest, RepoAutomationView, ReviewSkillChoice } from '../protocol.js';
import { displayKey, isMidTurn } from '../protocol.js';
import { skillsFor } from '../skills/sync.js';
import { run } from '../util.js';
import type { AutomationHooks } from '../agents/manager.js';
import { buildQaBrief } from '../sources/github/brief.js';
import { canWrite, decide, type AutomationFlow } from './authority.js';
import { COVERAGE_FILE, parseCoverage, serializeCoverage } from './coverage-file.js';
import { AutoIntake, type IntakeRepo, type IntakeTracker } from './intake.js';
import { IssueOutbox, markerComment, outboxMarker, type IssueTracker } from './outbox.js';
import { findingFingerprint, redact, SuiteScheduler, type ClassifiedFailure } from './qa.js';
import { isSafeRepoPath, isTestFile, publishVerified, reproCommand, runAt, sha256, verifyCandidate, type Exec } from './verify.js';

/** The GitHub Issues calls automation makes, for filing and intake; `GitHubSource` has them all. */
export interface AutomationGitHub extends IntakeTracker {
  createAutomationIssue: IssueTracker['createIssue'];
  findIssueByMarker: IssueTracker['findByMarker'];
  openAutomationIssues: IssueTracker['openIssues'];
  labelExists(repo: string, label: string): Promise<boolean | null>;
  branchSha(repo: string, branch: string): Promise<string>;
}

/**
 * Pull requests, through the repo's own GitHub connection (Settings → Repos),
 * never the GitHub Issues app: that token is for issues, not repo writes.
 */
export interface RepoPulls {
  createPullRequest(repo: string, pr: { head: string; base: string; title: string; body: string }): Promise<string>;
  /** Whether a PR is still open. Throws when GitHub can't say. */
  isOpen(prUrl: string): Promise<boolean>;
}

/** What the coordinator needs from the agent manager. */
export interface AutomationOffice {
  hire(req: HireRequest, opts: { noQueue: true }): Promise<Agent>;
  deskFree(): boolean;
  /** Whether the space the user last viewed, where an automated hire goes, has no free desk. */
  viewedSpaceFull(): boolean;
  hasWorkerOn(ticketKey: string): boolean;
  listAgents(): Agent[];
  sendMessage(agentId: string, text: string): Promise<void>;
  stopNow(agentId: string): Promise<void>;
  linkPr(agentId: string, prUrl: string): void;
  requestReview(agentId: string): Promise<unknown>;
  /** Its job is waiting on the user: the worker shows Needs you too, and `jobHold` says why. */
  jobNeedsYou(agentId: string): void;
}

export interface AutomationDeps {
  office: AutomationOffice;
  /** Null until GitHub Issues is connected; no issue is filed or taken without it. */
  github: () => AutomationGitHub | null;
  /** The repos' own GitHub connections, which open PRs; null where there are none. */
  pulls: () => RepoPulls | null;
  /** owner/repo for a checkout, or null. */
  githubName: (path: string) => Promise<string | null>;
  /** The branch new work is based on. */
  baseBranch: (path: string) => Promise<string>;
  /** Whether a worktree for the ticket is already on disk, as one started by hand. */
  worktreeExists?: (ticketKey: string, repoPath: string) => Promise<boolean>;
  /** Where evidence and repro bytes are kept, outside every repo: the signed-in account's folder. */
  stateDir: () => string;
  toast?: (text: string, kind: 'info' | 'needs_you' | 'done') => void;
  onChange?: () => void;
  exec?: Exec;
}

function claimLabel(issueKey: string): string {
  return issueKey.startsWith('qa:') ? `The QA worker on ${basename(issueKey.slice(3))}` : displayKey(issueKey);
}

const NO_COMMAND = 'Local commit ready, waiting for a QA command. Confirm one in Settings → Repos and the office verifies this commit then.';

const WAITING_FOR_COMMAND = [NO_COMMAND, 'Local commit ready, but no QA command is confirmed for this repo, so it cannot be verified.'];

/** Stages a worker's claim is in while it holds a desk for the work. */
const ACTIVE = ['working', 'discovery', 'tests', 'local_commit', 'verification'] as const;

/** Stages where the worker is still on its own, before it hands a commit over. */
const WORKING = ['working', 'discovery', 'tests'] as const;

/** Stages Publish the PR can start from: not while a commit is being checked, and not once stopped or let go. */
const PUBLISHABLE = [...WORKING, 'needs_you', 'blocked'] as const;

/** How long after a coverage round the next one may start; a commit cadence starts one whenever the app changed. */
const CADENCE_MS: Record<Exclude<CoverageCadence, 'manual'>, number> = {
  commit: 0,
  day: 24 * 60 * 60_000,
  week: 7 * 24 * 60 * 60_000,
  month: 30 * 24 * 60 * 60_000,
};

/** A change to these can add, alter or remove what the app does; tests and docs can't. */
function isAppFile(path: string): boolean {
  return !isTestFile(path) && !/\.(md|mdx|txt)$/i.test(path) && !/(^|\/)docs?\//.test(path);
}

export type QaMode = 'discovery' | 'gaps' | 'changes';

/** The QA worker's claim, one per repo, keyed apart from any issue. */
export function qaClaimKey(path: string): string {
  return `qa:${path}`;
}

/**
 * Automatic QA and Auto-development (issue #418), per repo, each off until
 * The user turns it on. Runs in the open office app on this Mac and nowhere else:
 * work that sleep, a closed app or a missing login cut off is picked back up
 * on the next poll, never assumed done.
 *
 * Every issue, commit, push and PR goes through `decide()` right before it
 * happens, and nothing is ever merged.
 */
export class Automation implements AutomationHooks {
  readonly scheduler: SuiteScheduler;
  private readonly intake: AutoIntake;
  private readonly chains = new Map<string, Promise<void>>();
  /** Each repo's runs (verification, repros) listen to its controller; Stop now aborts it. */
  private readonly aborts = new Map<string, AbortController>();
  /** Bumped by Stop now, so hand-offs already queued for the repo are dropped. */
  private readonly epochs = new Map<string, number>();
  private ticking: Promise<void> | null = null;
  private flushing: Promise<void> = Promise.resolve();
  /** The account database last reconciled; a restart or account switch reconciles again. */
  private reconciled = -1;

  constructor(
    private readonly cfg: Config,
    private readonly repos: Repositories,
    private readonly deps: AutomationDeps,
  ) {
    this.scheduler = new SuiteScheduler({
      store: () => this.store,
      command: (repo) => repoAutomation(cfg, repo).qaCommand,
      evidenceDir: this.evidenceDir,
      exec: deps.exec,
      onRun: (repo, r, failures, passed) => void this.onSuiteRun(repo, r, failures, passed),
    });
    const intakeTracker: IntakeTracker = {
      listLabeled: (repo, label) => this.need().listLabeled(repo, label),
      issueNow: (key) => this.need().issueNow(key),
      linkedOpenPrs: (key) => this.need().linkedOpenPrs(key),
      reopenedAfter: (key, at) => this.need().reopenedAfter(key, at),
    };
    this.intake = new AutoIntake(cfg, () => this.store, intakeTracker, {
      hasCapacity: () => deps.office.deskFree() && !deps.office.viewedSpaceFull(),
      isOwned: async (key, path, opts) => deps.office.hasWorkerOn(key) || (!opts?.ignoreWorktree && ((await deps.worktreeExists?.(key, path)) ?? false)),
      hire: (req) => deps.office.hire({ ticketKey: req.ticketKey, repo: req.repo, note: req.note }, { noQueue: true }),
    }, this.reproDir);
  }

  private get store(): AutomationStore {
    return this.repos.automation;
  }

  private get evidenceDir(): string {
    return join(this.deps.stateDir(), 'automation', 'evidence');
  }

  private get reproDir(): string {
    return join(this.deps.stateDir(), 'automation', 'repros');
  }

  private need(): AutomationGitHub {
    const gh = this.deps.github();
    if (!gh) throw new Error('GitHub Issues is not connected.');
    return gh;
  }

  /** Repos with either flow on. */
  enabledRepos(): string[] {
    return Object.keys(this.cfg.repos.automation ?? {}).filter((p) => {
      const a = repoAutomation(this.cfg, p);
      return a.qa || a.autoDev;
    });
  }

  /** At start, and after a wake: runs left running were cut off, and claims left mid-flight are put right. */
  reconcile(): void {
    this.scheduler.reconcile();
    const agents = new Map(this.deps.office.listAgents().map((a) => [a.id, a]));
    for (const c of this.store.listClaims()) {
      const worker = c.agentId ? agents.get(c.agentId) : undefined;
      // A worker comes back idle, so its job waiting on the user shows on it again.
      if (c.stage === 'needs_you' && worker) this.deps.office.jobNeedsYou(worker.id);
      if (!(ACTIVE as readonly string[]).includes(c.stage)) continue;
      // Its worker is gone (done or fired): nobody is on it any more.
      if (c.agentId && !worker) {
        this.store.advanceClaim(c.issueKey, [c.stage], { stage: 'released', detail: 'Its worker left before the work was published.' });
      } else if (worker && (WORKING as readonly string[]).includes(c.stage) && !isMidTurn(worker.status)) {
        // A turn that stalled before this office ran, or before an update that could tell, is only found now.
        this.queue(worker.id, c.repo, () => this.checkStall(worker));
      } else if (c.stage === 'verification') {
        // A verification the restart cut off runs again on the next CANDIDATE_READY; until then it's blocked, not passed.
        this.store.advanceClaim(c.issueKey, ['verification'], { stage: 'blocked', detail: 'Verification was cut off by a restart. Ask the worker to print CANDIDATE_READY again.' });
      }
    }
  }

  /** After each GitHub poll: new base SHAs, QA discovery, the outbox, then intake. Overlapping calls share one round. */
  tick(): Promise<void> {
    this.ticking ??= this.round().finally(() => (this.ticking = null));
    return this.ticking;
  }

  private async round(): Promise<void> {
    if (this.reconciled !== this.repos.generation) {
      this.reconciled = this.repos.generation;
      this.reconcile();
    }
    this.releaseLeftQa();
    const gh = this.deps.github();
    if (!gh) return;
    const devRepos: IntakeRepo[] = [];
    for (const path of this.enabledRepos()) {
      const a = repoAutomation(this.cfg, path);
      const name = await this.deps.githubName(path);
      if (!name || a.stopped) continue;
      if (a.qa && !a.paused) {
        let head: string | null = null;
        try {
          head = await gh.branchSha(name, await this.deps.baseBranch(path));
          this.scheduler.observe(path, head);
        } catch (err) {
          console.warn(`[automation] couldn't read ${name}'s base branch: ${(err as Error).message}`);
        }
        if (head) await this.importCoverage(path, head).catch((err: Error) => console.warn(`[automation] couldn't read ${COVERAGE_FILE} in ${name}: ${err.message}`));
        if (!a.qaCommand && !a.proposedQaCommand) await this.startQa(path).catch(() => undefined);
        else if (head) await this.coverageRound(path, head, a.coverageCadence);
      }
      if (a.autoDev) devRepos.push({ path, github: name });
    }
    await this.flushOutbox();
    const events = await this.intake.tick(devRepos);
    for (const e of events) {
      if (e.outcome === 'hired') this.deps.toast?.(`Auto-development took ${e.key}.`, 'info');
      if (e.outcome === 'needs_you') this.deps.toast?.(`${e.key} carries Ready but is too unclear to start on.`, 'needs_you');
    }
    this.deps.onChange?.();
  }

  /** A QA worker that left (done or fired) frees its repo for the next one. */
  private releaseLeftQa(): void {
    const live = new Set(this.deps.office.listAgents().map((a) => a.id));
    for (const c of this.store.listClaims()) {
      if (flowOf(c) === 'qa' && c.stage !== 'released' && c.agentId && !live.has(c.agentId)) {
        this.store.advanceClaim(c.issueKey, [c.stage], { stage: 'released', detail: 'The QA worker left.' });
      }
    }
  }

  /**
   * Starts a coverage round when the repo's cadence says one is due and the
   * app itself changed since the last. A change to tests or docs alone moves
   * the mark on without hiring anyone. A map never made is left to discovery.
   */
  private async coverageRound(path: string, head: string, cadence: CoverageCadence): Promise<void> {
    if (cadence === 'manual' || this.store.isHeld(qaClaimKey(path))) return;
    const last = this.store.lastCoverageRound(path);
    if (!last) {
      if (this.store.listCoverage(path).length) this.store.recordCoverageRound(path, head);
      return;
    }
    if (last.sha === head || Date.now() - Date.parse(last.at) < CADENCE_MS[cadence]) return;
    await this.startQa(path, 'changes', head).catch(() => undefined);
  }

  /**
   * The repo's own coverage file, as the base branch holds it, becomes the
   * map whenever that file changes, so anyone's office starts from what was
   * merged. A repo that has never mapped coverage takes the file's mark too.
   */
  private async importCoverage(path: string, head: string): Promise<void> {
    const have = await run('git', ['cat-file', '-e', `${head}^{commit}`], { cwd: path }).then(() => true, () => false);
    if (!have) await run('git', ['fetch', '--quiet', 'origin'], { cwd: path, timeoutMs: 120_000 });
    const blob = await run('git', ['rev-parse', '--verify', `${head}:${COVERAGE_FILE}`], { cwd: path }).then((r) => r.stdout.trim(), () => null);
    if (!blob || this.store.lastCoverageImport(path) === blob) return;
    const file = parseCoverage((await run('git', ['cat-file', 'blob', blob], { cwd: path })).stdout);
    if (!file) throw new Error('it is not a coverage file this office can read');
    this.store.replaceCoverage(path, file.journeys.map((j) => ({ ...j, environment: `from ${COVERAGE_FILE} at ${head.slice(0, 7)}` })));
    if (file.mappedAt && !this.store.lastCoverageRound(path)) this.store.recordCoverageRound(path, file.mappedAt);
    this.store.recordCoverageImport(path, blob);
    this.deps.onChange?.();
  }

  /**
   * Puts the map, as this office holds it now, in the repo's coverage file on
   * top of QA's commit, so the PR carries it. Only that file is committed, and
   * only when the worker's branch is still at the commit it announced.
   */
  private async commitCoverage(record: Agent, repo: string, sha: string): Promise<string> {
    const wt = record.worktreePath;
    const at = await run('git', ['rev-parse', 'HEAD'], { cwd: wt }).then((r) => r.stdout.trim(), () => null);
    if (at !== sha) return sha;
    const journeys = this.store.listCoverage(repo);
    if (!journeys.length) return sha;
    const text = serializeCoverage({ mappedAt: this.store.lastCoverageRound(repo)?.sha ?? null, journeys });
    try {
      mkdirSync(dirname(join(wt, COVERAGE_FILE)), { recursive: true });
      writeFileSync(join(wt, COVERAGE_FILE), text);
      await run('git', ['add', '--', COVERAGE_FILE], { cwd: wt });
      const same = await run('git', ['diff', '--cached', '--quiet', '--', COVERAGE_FILE], { cwd: wt }).then(() => true, () => false);
      if (same) return sha;
      await run('git', ['commit', '--quiet', '--no-verify', '-m', 'chore(qa): update the coverage map', '--', COVERAGE_FILE], { cwd: wt });
      return (await run('git', ['rev-parse', 'HEAD'], { cwd: wt })).stdout.trim();
    } catch (err) {
      console.warn(`[automation] couldn't commit ${COVERAGE_FILE} for ${record.name}: ${(err as Error).message}`);
      return sha;
    }
  }

  /** The base branch's tip: from GitHub when it's connected, else the local remote-tracking branch. */
  private async headSha(path: string): Promise<string | null> {
    const base = await this.deps.baseBranch(path);
    const gh = this.deps.github();
    const name = await this.deps.githubName(path);
    if (gh && name) return gh.branchSha(name, base).catch(() => null);
    return run('git', ['rev-parse', '--verify', `origin/${base}^{commit}`], { cwd: path }).then((r) => r.stdout.trim(), () => null);
  }

  /** The app files that changed between two base SHAs, fetching them first when the local repo lacks one. */
  private async appChanges(path: string, from: string, to: string): Promise<string[]> {
    const have = (sha: string) => run('git', ['cat-file', '-e', `${sha}^{commit}`], { cwd: path }).then(() => true, () => false);
    if (!(await have(from)) || !(await have(to))) await run('git', ['fetch', '--quiet', 'origin'], { cwd: path, timeoutMs: 120_000 });
    const out = (await run('git', ['diff', '--name-only', from, to], { cwd: path })).stdout;
    return out.split('\n').map((f) => f.trim()).filter((f) => f && isAppFile(f));
  }

  /**
   * Hires the QA worker for a repo, one at a time. Discovery maps the app and
   * adds missing tests; gaps works only through the journeys that are blocked
   * or not yet tested; changes brings the map up to date with what changed on
   * the base branch since the last round.
   */
  async startQa(path: string, mode: QaMode = 'discovery', knownHead?: string): Promise<Agent | null> {
    const key = qaClaimKey(path);
    if (this.store.isHeld(key)) return null;
    const rows = this.store.listCoverage(path);
    const gaps = mode === 'gaps'
      ? rows.filter((c) => c.state === 'blocked' || c.state === 'not_tested').map((c) => `${c.feature} / ${c.journey}: ${c.state === 'blocked' ? `blocked${c.evidence ? ` (${c.evidence})` : ''}` : 'not yet tested'}`)
      : [];
    if (mode === 'gaps' && !gaps.length) throw new Error('No journey is blocked or untested, so there is no gap to close.');
    const head = mode === 'gaps' ? null : (knownHead ?? (await this.headSha(path)));
    let changes: { from: string; to: string; files: string[] } | undefined;
    if (mode === 'changes') {
      const last = this.store.lastCoverageRound(path);
      if (!last) throw new Error('Coverage has not been mapped here yet. Run QA discovery first.');
      if (!head) throw new Error("Couldn't read the base branch, so there is nothing to compare with.");
      if (head === last.sha) throw new Error(`Coverage is already up to date with ${head.slice(0, 7)}.`);
      const files = await this.appChanges(path, last.sha, head);
      if (!files.length) {
        this.store.recordCoverageRound(path, head);
        throw new Error(`Only tests or docs changed since ${last.sha.slice(0, 7)}, so coverage is already up to date.`);
      }
      changes = { from: last.sha, to: head, files };
    }
    const allowed = decide(this.cfg, this.store, path, 'qa', 'start', 'QA worker');
    if (!allowed.ok) throw new Error(allowed.reason);
    if (!this.deps.office.deskFree()) throw new Error('Every desk is taken.');
    const stage = mode === 'gaps' ? 'tests' : 'discovery';
    const detail = changes ? `Covering what changed in the app since ${changes.from.slice(0, 7)}.` : '';
    if (!this.store.claim(key, path, 60_000) || !this.store.advanceClaim(key, ['queued'], { stage, kind: 'tests', detail })) return null;
    const a = repoAutomation(this.cfg, path);
    const coverage = rows.map((c) => `${c.feature} / ${c.journey}: ${c.state}`);
    try {
      const hired = await this.deps.office.hire(
        {
          task: buildQaBrief({ repoName: basename(path), baseBranch: await this.deps.baseBranch(path), qaCommand: a.qaCommand, coverage, gaps, changes }),
          kind: 'ask',
          repo: path,
          persona: this.cfg.personas.some((p) => p.id === 'qa') ? 'qa' : undefined,
        },
        { noQueue: true },
      );
      this.store.advanceClaim(key, [stage], { agentId: hired.id });
      if (head) this.store.recordCoverageRound(path, head);
      return hired;
    } catch (err) {
      this.store.advanceClaim(key, [stage], { stage: 'released', detail: (err as Error).message });
      throw err;
    }
  }

  /* ---------- the manager's hooks ---------- */

  /** Why its job waits on the user, while it does. */
  jobHold(agentId: string): string | null {
    const claim = this.store.claimForAgent(agentId);
    return claim?.stage === 'needs_you' ? claim.detail || 'Its automated job needs you.' : null;
  }

  autoStarts(record: Agent): boolean {
    const claim = this.store.claimForAgent(record.id);
    return !!claim && canWrite(this.cfg, claim.repo, flowOf(claim), 'commit').ok;
  }

  mayResume(record: Agent): boolean {
    const claim = this.store.claimForAgent(record.id);
    if (!claim) return true;
    return canWrite(this.cfg, claim.repo, flowOf(claim), 'commit').ok;
  }

  fixBudget(agentId: string): { max: number; used: number; take(): void } | null {
    const claim = this.store.claimForAgent(agentId);
    if (!claim) return null;
    const max = repoAutomation(this.cfg, claim.repo).maxFixAttempts;
    if (claim.fixAttempts >= max) this.needsYou(claim, `Used all ${max} fix attempts.`);
    return {
      max,
      used: claim.fixAttempts,
      take: () => {
        const now = this.store.getClaim(claim.issueKey);
        if (now) this.store.advanceClaim(now.issueKey, [now.stage], { fixAttempts: now.fixAttempts + 1 });
      },
    };
  }

  /** Its PR stays the repo's to count against the cap; anything earlier is let go. */
  onWorkerLeft(agentId: string, how: 'fired' | 'done'): void {
    let moved = false;
    const what = how === 'fired' ? 'was fired' : 'was marked done';
    for (const c of this.store.listClaims()) {
      if (c.agentId !== agentId || c.stage === 'released' || c.stage === 'pr') continue;
      moved = this.store.advanceClaim(c.issueKey, [c.stage], { stage: 'released', detail: flowOf(c) === 'qa' ? `The QA worker ${what}.` : `Its worker ${what}.` }) || moved;
    }
    if (moved) this.deps.onChange?.();
  }

  onTurnEnd(record: Agent, text: string): void {
    const claim = this.store.claimForAgent(record.id);
    if (!claim) return;
    const lines = text.split('\n').map((l) => l.trim());
    const value = (tag: string) => lines.filter((l) => l.startsWith(`${tag}:`)).map((l) => l.slice(tag.length + 1).trim());
    const json = (tag: string) => value(tag).flatMap((v) => {
      try {
        return [JSON.parse(v) as Record<string, string>];
      } catch {
        return [];
      }
    });

    for (const command of value('QA_COMMAND').slice(-1)) {
      saveRepoAutomation(this.cfg, claim.repo, { proposedQaCommand: command });
      this.deps.toast?.(`QA proposes \`${command}\` as ${basename(claim.repo)}'s suite. Confirm it in Settings → Repos.`, 'needs_you');
    }
    for (const c of json('QA_COVERAGE')) {
      if (c.feature && c.journey && c.state === 'removed') {
        this.store.removeCoverage(claim.repo, { feature: c.feature, screen: c.screen ?? '', role: c.role ?? '', journey: c.journey });
        continue;
      }
      if (!c.feature || !c.journey || !isCoverageState(c.state)) continue;
      this.store.saveCoverage(claim.repo, {
        feature: c.feature, screen: c.screen ?? '', role: c.role ?? '', journey: c.journey,
        state: c.state, sha: claim.baseSha, environment: 'local Mac, private home', evidence: redact(c.evidence ?? ''),
      });
    }
    const repros = json('QA_REPRO');
    const devRepro = json('REPRO_READY').at(-1);
    const candidate = value('CANDIDATE_READY').at(-1)?.match(/^[0-9a-f]{7,40}/i)?.[0];
    this.queue(record.id, claim.repo, async () => {
      for (const r of repros) await this.qaRepro(record, claim, r);
      if (devRepro) await this.devRepro(record, claim, devRepro);
      if (candidate) await this.candidate(record, candidate);
      // A repro handed over is a step along the way: the office answers it, and the worker carries on.
      else if (!repros.length && !devRepro) await this.checkStall(record);
    });
    this.deps.onChange?.();
  }

  /**
   * A worker that ended its turn with commits on its branch but no
   * CANDIDATE_READY left nothing to verify or publish, so it would sit idle
   * for good. Its job waits on the user instead, saying why. One already waiting
   * keeps its worker at Needs you past a turn that did not hand anything over.
   */
  private async checkStall(record: Agent): Promise<void> {
    const claim = this.store.claimForAgent(record.id);
    if (claim?.stage === 'needs_you') return this.deps.office.jobNeedsYou(record.id);
    if (!claim || !(WORKING as readonly string[]).includes(claim.stage) || !record.branch) return;
    const head = await this.worktreeHead(record);
    if (!head || head === claim.candidateSha) return;
    const ahead = await this.commitsAhead(record, claim.repo, head);
    if (!ahead) return;
    this.needsYou(claim, `Finished with ${ahead === 1 ? 'a commit' : `${ahead} commits`} (latest ${head.slice(0, 7)}) but never handed the work over with CANDIDATE_READY, so nothing was verified or published.`);
  }

  private async worktreeHead(record: Agent): Promise<string | null> {
    return run('git', ['rev-parse', 'HEAD'], { cwd: record.worktreePath }).then((r) => r.stdout.trim(), () => null);
  }

  /** The base the worker's branch grew from: the remote's tip where there is one, else the local branch. */
  private async baseRef(repo: string, record: Agent): Promise<string> {
    const baseBranch = record.baseBranch ?? 'main';
    return run('git', ['rev-parse', '--verify', `origin/${baseBranch}`], { cwd: repo }).then(() => `origin/${baseBranch}`, () => baseBranch);
  }

  /** How many commits the worker's branch holds past its base. */
  private async commitsAhead(record: Agent, repo: string, head: string): Promise<number> {
    const base = await this.baseRef(repo, record);
    return run('git', ['rev-list', '--count', `${base}..${head}`], { cwd: record.worktreePath }).then((r) => Number(r.stdout.trim()) || 0, () => 0);
  }

  /** One worker's hand-offs, one at a time and in order. Stop now drops the ones not yet started. */
  private queue(agentId: string, repo: string, work: () => Promise<void>): void {
    const epoch = this.epochs.get(repo) ?? 0;
    const guarded = async () => {
      if ((this.epochs.get(repo) ?? 0) !== epoch) return;
      await work();
    };
    const next = (this.chains.get(agentId) ?? Promise.resolve()).then(guarded).catch((err: Error) => {
      console.warn(`[automation] ${agentId}: ${err.message}`);
    });
    this.chains.set(agentId, next);
  }

  /** Resolves when every worker's hand-offs so far are handled. */
  async settled(): Promise<void> {
    await Promise.all(this.chains.values());
    await this.scheduler.idle();
  }

  /** The repo's current abort signal, which Stop now fires. */
  private signal(repo: string): AbortSignal {
    let c = this.aborts.get(repo);
    if (!c || c.signal.aborted) {
      c = new AbortController();
      this.aborts.set(repo, c);
    }
    return c.signal;
  }

  /* ---------- repros ---------- */

  /** Keeps a repro's bytes from a commit, by hash, outside every tree. */
  private async keepRepro(worktree: string, path: string): Promise<{ repro: StoredRepro; bytes: Buffer; sha: string }> {
    const sha = (await run('git', ['rev-parse', 'HEAD'], { cwd: worktree })).stdout.trim();
    const bytes = Buffer.from((await run('git', ['show', `${sha}:${path}`], { cwd: worktree })).stdout);
    const hash = sha256(bytes);
    mkdirSync(this.reproDir, { recursive: true });
    const artifact = join(this.reproDir, hash);
    writeFileSync(artifact, bytes);
    return { repro: { path, artifact, hash }, bytes, sha };
  }

  /**
   * The confirmed QA command that runs just this repro, or null after telling
   * the worker why it can't run. Whatever command a worker printed is ignored.
   */
  private async reproRun(record: Agent, repo: string, path: string): Promise<string | null> {
    const confirmed = repoAutomation(this.cfg, repo).qaCommand;
    const tell = (text: string) => this.deps.office.sendMessage(record.id, text).catch(() => undefined);
    if (!confirmed) {
      await tell(`${path} can't be checked yet: no QA command is confirmed for this repo. The office only ever runs the confirmed command, with the repro's path as its argument.`);
      return null;
    }
    if (!isSafeRepoPath(path)) {
      await tell(`${path} is not a plain path inside the repo, so it can't be run.`);
      return null;
    }
    return reproCommand(confirmed, path);
  }

  /** QA's failing test for an app bug: confirmed on the base twice, then filed once. */
  private async qaRepro(record: Agent, claim: StoredClaim, r: Record<string, string>): Promise<void> {
    if (!r.path || !r.title) return;
    const repo = claim.repo;
    const command = await this.reproRun(record, repo, r.path);
    if (!command) return;
    const gh = this.deps.github();
    const name = await this.deps.githubName(repo);
    const base = gh && name ? await gh.branchSha(name, await this.deps.baseBranch(repo)).catch(() => null) : null;
    const baseSha = base ?? (await run('git', ['rev-parse', await this.deps.baseBranch(repo)], { cwd: repo })).stdout.trim();
    const { repro, bytes } = await this.keepRepro(record.worktreePath, r.path);
    const signal = this.signal(repo);
    const once = () => runAt(repo, baseSha, command, { file: { path: r.path!, bytes }, exec: this.deps.exec, signal });
    const first = await once();
    if (signal.aborted) return;
    const second = await once();
    if (signal.aborted) return;
    const tell = (text: string) => this.deps.office.sendMessage(record.id, text).catch(() => undefined);
    if (first.code === 0 && second.code === 0) {
      await tell(`Your repro ${r.path} passes on ${baseSha.slice(0, 7)}, so it shows no bug. Check what the requirement says, or drop it.`);
      return;
    }
    const classification = first.code !== 0 && second.code !== 0 ? 'bug' : 'flaky';
    const evidence = redact(first.output.slice(-8_000));
    const fingerprint = findingFingerprint(repo, `repro:${r.path}:${r.title}`);
    const isNew = this.store.saveFinding(repo, {
      fingerprint, classification, title: r.title, sha: baseSha, test: r.path,
      reproPath: r.path, reproHash: repro.hash, reproCommand: command, evidence,
    });
    this.store.saveCoverage(repo, {
      feature: r.title, screen: '', role: '', journey: r.path, state: 'failing', sha: baseSha,
      environment: 'local Mac, private home', evidence: `Regression repro, failing on purpose until fixed. sha256 ${repro.hash}`,
    });
    if (classification !== 'bug') {
      await tell(`Your repro ${r.path} failed once and passed once on ${baseSha.slice(0, 7)}: flaky, so nothing was filed. Find what makes it flaky.`);
      return;
    }
    if (isNew) this.enqueueIssue(repo, fingerprint, {
      title: r.title,
      expected: r.expected ?? '', actual: r.actual ?? '',
      sha: baseSha, test: r.path, command, hash: repro.hash, evidence,
    });
    await this.flushOutbox();
    await tell(isNew ? `Confirmed ${r.path} fails on ${baseSha.slice(0, 7)} twice. The repro is kept (sha256 ${repro.hash.slice(0, 12)}) and the bug is being filed.` : `${r.path} is a bug already on file; nothing new was filed.`);
  }

  /** Auto-development's own repro for a bug issue with none: kept before the fix, and must fail on the base. */
  private async devRepro(record: Agent, claim: StoredClaim, r: Record<string, string>): Promise<void> {
    if (!r.path || claim.repro) return;
    const command = await this.reproRun(record, claim.repo, r.path);
    if (!command) return;
    const { repro, bytes } = await this.keepRepro(record.worktreePath, r.path);
    const base = (await run('git', ['rev-parse', record.baseBranch ?? 'main'], { cwd: claim.repo })).stdout.trim();
    const signal = this.signal(claim.repo);
    const onBase = await runAt(claim.repo, base, command, { file: { path: r.path, bytes }, exec: this.deps.exec, signal });
    if (signal.aborted) return;
    if (onBase.code === 0) {
      await this.deps.office.sendMessage(record.id, `${r.path} passes on ${base.slice(0, 7)} without your fix, so it doesn't reproduce the bug. Make it fail first.`).catch(() => undefined);
      return;
    }
    this.store.advanceClaim(claim.issueKey, [claim.stage], { repro, baseSha: base });
    await this.deps.office.sendMessage(record.id, `Repro recorded (sha256 ${repro.hash.slice(0, 12)}). Now fix the bug without changing ${r.path}.`).catch(() => undefined);
  }

  /* ---------- issues ---------- */

  /** Queued whether or not the repo's GitHub name is known yet: the flush works it out at POST time. */
  private enqueueIssue(
    repo: string,
    fingerprint: string,
    f: { title: string; expected: string; actual: string; sha: string; test: string; command: string; hash: string; evidence: string },
  ): void {
    const a = repoAutomation(this.cfg, repo);
    const marker = outboxMarker(fingerprint);
    const body = [
      `Automatic QA found this on \`${f.sha}\`.`,
      '',
      `**Expected:** ${f.expected || 'see the repro'}`,
      `**Actual:** ${f.actual || 'see the evidence'}`,
      '',
      `**Repro:** \`${f.test}\`, run with \`${f.command}\` (sha256 \`${f.hash}\`)`,
      '**Environment:** the open Agent Office app on a Mac, private home, scratch data, fresh checkout',
      '',
      '<details><summary>Evidence (redacted)</summary>',
      '',
      '```',
      f.evidence.slice(-6_000),
      '```',
      '</details>',
      '',
      markerComment(marker),
    ].join('\n');
    // Ready goes on only while Auto-development is on, which is what lets it take the bug.
    this.store.enqueueIssue({ fingerprint, repo, marker, title: f.title, body, labels: a.autoDev ? [a.readyLabel] : [] });
  }

  /** One flush at a time: each reads the outbox once up front, so two at once would both post the same entry. */
  flushOutbox(): Promise<void> {
    const next = this.flushing.then(() => this.flushNow());
    this.flushing = next.catch(() => undefined);
    return next;
  }

  private async flushNow(): Promise<void> {
    const gh = this.deps.github();
    if (!gh) return;
    const names = new Map<string, string | null>();
    const tracker: IssueTracker = {
      createIssue: async (repo, issue) => {
        const name = names.get(repo) ?? (await this.deps.githubName(repo));
        if (!name) throw new Error(`${repo} has no GitHub repo.`);
        return gh.createAutomationIssue(name, issue);
      },
      findByMarker: async (repo, marker, since) => {
        const name = names.get(repo) ?? (await this.deps.githubName(repo));
        if (!name) throw new Error(`${repo} has no GitHub repo.`);
        return gh.findIssueByMarker(name, marker, since);
      },
      openIssues: async (repo) => {
        const name = names.get(repo) ?? (await this.deps.githubName(repo));
        if (!name) throw new Error(`${repo} has no GitHub repo.`);
        return gh.openAutomationIssues(name);
      },
    };
    const outbox = new IssueOutbox(this.store, tracker, (e) => decide(this.cfg, this.store, e.repo, 'qa', 'issue', e.title));
    for (const r of await outbox.flush()) {
      if (r.state === 'done' && r.issueKey && !r.linked) this.deps.toast?.(`QA filed ${r.issueKey}.`, 'info');
      if (r.state === 'uncertain') this.deps.toast?.(`QA couldn't tell whether an issue was filed: ${r.note}`, 'needs_you');
    }
  }

  /* ---------- routine suite results ---------- */

  /**
   * Updates only the journeys this run exercised: one whose test the run
   * reported failing or passing. A blocked journey (no driver, no display) or
   * one this suite never ran keeps its state; a green suite is not evidence
   * for a journey it didn't run.
   */
  private onSuiteRun(repo: string, r: AutomationRun, failures: ClassifiedFailure[], passed: string[]): void {
    const ran = (names: string[], journey: string) => names.some((t) => t === journey || t.includes(journey));
    for (const row of this.store.listCoverage(repo)) {
      const state: CoverageState | null = ran(r.failing, row.journey) ? 'failing' : ran(passed, row.journey) ? 'covered' : null;
      if (state) this.store.saveCoverage(repo, { ...row, state, sha: r.sha, environment: 'routine suite, fresh checkout, private home', evidence: r.detail });
    }
    void (async () => {
      for (const f of failures) {
        const isNew = this.store.saveFinding(repo, {
          fingerprint: f.fingerprint, classification: f.classification, title: `${f.test} fails`, sha: r.sha, test: f.test,
          reproPath: null, reproHash: f.evidenceHash, reproCommand: repoAutomation(this.cfg, repo).qaCommand, evidence: f.evidence,
        });
        // Only a confirmed bug that is news is filed; the rest stay in the review list here.
        if (isNew && f.classification === 'bug' && !f.known) {
          this.enqueueIssue(repo, f.fingerprint, {
            title: `${f.test} fails on ${r.sha.slice(0, 7)}`, expected: 'The test passes, as it did on the last green run.', actual: 'It fails twice in a row.',
            sha: r.sha, test: f.test, command: repoAutomation(this.cfg, repo).qaCommand ?? '', hash: f.evidenceHash, evidence: f.evidence,
          });
        }
      }
      await this.flushOutbox();
      this.deps.onChange?.();
    })().catch((err: Error) => console.warn(`[automation] couldn't record the run on ${repo}: ${err.message}`));
  }

  /* ---------- candidates ---------- */

  private needsYou(claim: StoredClaim, why: string): void {
    this.store.advanceClaim(claim.issueKey, [claim.stage], { stage: 'needs_you', detail: why });
    this.deps.toast?.(`${claimLabel(claim.issueKey)} needs you: ${why}`, 'needs_you');
    if (claim.agentId) this.deps.office.jobNeedsYou(claim.agentId);
  }

  /** A worker's local commit: verified in a fresh checkout of that SHA, then published, sent back, or handed to the user. */
  private async candidate(record: Agent, shaPrefix: string): Promise<void> {
    let claim = this.store.claimForAgent(record.id);
    if (!claim || !record.repoPath || !record.branch) return;
    const flow = flowOf(claim);
    const repo = claim.repo;
    const announced = (await run('git', ['rev-parse', `${shaPrefix}^{commit}`], { cwd: record.worktreePath }).catch(() => null))?.stdout.trim();
    if (!announced) return this.needsYou(claim, `${shaPrefix} is not a commit in the worktree.`);
    const commit = decide(this.cfg, this.store, repo, flow, 'commit', `${claim.issueKey}@${announced.slice(0, 7)}`);
    if (!commit.ok) {
      this.store.advanceClaim(claim.issueKey, [claim.stage], { stage: repoAutomation(this.cfg, repo).stopped ? 'stopped' : 'blocked', detail: commit.reason });
      return;
    }
    const sha = flow === 'qa' ? await this.commitCoverage(record, repo, announced) : announced;
    const a = repoAutomation(this.cfg, repo);
    const baseSha = claim.baseSha ?? (await run('git', ['merge-base', sha, await this.baseRef(repo, record)], { cwd: repo })).stdout.trim();
    this.store.advanceClaim(claim.issueKey, [claim.stage], { stage: 'local_commit', candidateSha: sha, baseSha });
    if (!a.qaCommand) {
      this.store.advanceClaim(claim.issueKey, ['local_commit'], { stage: 'blocked', detail: NO_COMMAND });
      this.deps.onChange?.();
      return;
    }
    this.store.advanceClaim(claim.issueKey, ['local_commit'], { stage: 'verification' });
    this.deps.onChange?.();
    const signal = this.signal(repo);
    let result;
    try {
      result = await verifyCandidate({
        repoPath: repo, sha, baseSha, command: a.qaCommand,
        kind: claim.kind === 'feature' ? 'feature' : claim.kind === 'tests' ? 'tests' : 'bug',
        repro: claim.repro, sensitivePatterns: this.cfg.agents.review.sensitivePatterns,
        exec: this.deps.exec, signal,
      });
    } catch (err) {
      result = { outcome: 'blocked' as const, reasons: [(err as Error).message], existingFailures: [], newFailures: [], changed: [], output: '' };
    }
    claim = this.store.getClaim(claim.issueKey)!;
    const summary = JSON.stringify({ outcome: result.outcome, reasons: result.reasons, existing: result.existingFailures, new: result.newFailures });
    this.store.advanceClaim(claim.issueKey, ['verification'], { verification: summary });
    claim = this.store.getClaim(claim.issueKey)!;
    if (claim.stage !== 'verification') return; // Stop came in while it ran.

    if (result.outcome === 'needs_review' || result.outcome === 'blocked') {
      return this.needsYou(claim, result.reasons.join(' '));
    }
    if (result.outcome === 'regression') {
      if (claim.fixAttempts >= a.maxFixAttempts) return this.needsYou(claim, `Verification still fails after ${a.maxFixAttempts} fix attempts: ${result.newFailures.join(', ')}.`);
      this.store.advanceClaim(claim.issueKey, ['verification'], { stage: 'working', fixAttempts: claim.fixAttempts + 1, detail: `Fix attempt ${claim.fixAttempts + 1} of ${a.maxFixAttempts}.` });
      await this.deps.office.sendMessage(record.id, [
        `Verification of ${sha.slice(0, 7)} in a fresh checkout failed (fix attempt ${claim.fixAttempts + 1} of ${a.maxFixAttempts}).`,
        `These pass on the base ${baseSha.slice(0, 7)} and fail with your change: ${result.newFailures.join(', ')}.`,
        result.existingFailures.length ? `These fail on the base too; leave them alone: ${result.existingFailures.join(', ')}.` : '',
        'Fix only what your change broke, commit, and print CANDIDATE_READY: <sha> again.',
        '',
        '```',
        redact(result.output.slice(-3_000)),
        '```',
      ].filter(Boolean).join('\n'));
      return;
    }

    // passed, or existing failures only, with the fix itself checked apart from them.
    if (reviewsBeforePr(this.cfg, repo)) {
      const worker = this.deps.office.listAgents().find((x) => x.id === record.id) ?? record;
      if (worker.approvedSha !== sha) {
        this.store.advanceClaim(claim.issueKey, ['verification'], { detail: `Verified ${sha.slice(0, 7)}; waiting for a review before the PR.` });
        this.deps.onChange?.();
        // A worker fixing findings is already in review: its reviewer's approval publishes this commit.
        if (worker.reviewerId) return;
        await this.deps.office.requestReview(record.id).catch((err: Error) => this.needsYou(claim!, `Verified, but no reviewer could be hired: ${err.message}`));
        return;
      }
    }
    await this.publish(record, claim);
  }

  /**
   * The automatic-development half of a reviewer's verdict: an approval of the
   * verified commit publishes it, one of a later commit has that commit
   * verified first, and anything else needs a person.
   */
  onReviewed(record: Agent, outcome: 'approved' | 'dismissed' | 'needs_user'): boolean {
    const claim = this.store.claimForAgent(record.id);
    if (!claim) return false;
    // The review's end parked the worker; a job still waiting on the user keeps it at Needs you.
    if (claim.stage === 'needs_you') this.deps.office.jobNeedsYou(record.id);
    if (claim.stage !== 'verification' || !claim.candidateSha) return true;
    if (outcome !== 'approved') {
      this.needsYou(claim, outcome === 'needs_user' ? 'The reviewer wants your call before the PR.' : 'The review ended before it approved the change.');
      return true;
    }
    const sha = claim.candidateSha;
    if (record.approvedSha === sha) {
      this.queue(record.id, claim.repo, () => this.publish(record, this.store.getClaim(claim.issueKey) ?? claim));
      return true;
    }
    void this.deps.office.sendMessage(record.id, `The review passed, but not on the verified ${sha.slice(0, 7)}. Commit your work and print CANDIDATE_READY: <sha> again.`).catch(() => undefined);
    return true;
  }

  /** A verified, and where it applies reviewed, commit: pushed and opened as a PR. */
  private async publish(record: Agent, claim: StoredClaim): Promise<void> {
    if (claim.stage !== 'verification' || !claim.candidateSha || !claim.baseSha || !record.branch) return;
    const flow = flowOf(claim);
    const repo = claim.repo;
    const a = repoAutomation(this.cfg, repo);
    const sha = claim.candidateSha;
    const baseSha = claim.baseSha;
    const baseBranch = record.baseBranch ?? 'main';
    const { existing: existingFailures = [], saidSo } = JSON.parse(claim.verification || '{}') as { existing?: string[]; saidSo?: string };
    const name = await this.deps.githubName(repo);
    const pulls = this.deps.pulls();
    if (!name || !pulls) {
      this.store.advanceClaim(claim.issueKey, ['verification'], { stage: 'blocked', detail: `${saidSo ? 'Publishing' : 'Verified locally; publishing'} is blocked until this repo has a GitHub connection in Settings → Repos.` });
      return;
    }
    // One cap on the open PRs automation holds in this repo, whichever flow opened them.
    const open = await this.openPrs(repo, claim.issueKey, pulls);
    if (open >= a.maxOpenPrs) {
      return this.needsYou(claim, `${saidSo ? 'Ready to publish' : 'Verified'}, but ${open} automated PRs are already open in this repo (the cap is ${a.maxOpenPrs}), so this one was not opened.`);
    }
    const issue = flow === 'dev' ? claim.issueKey : null;
    const body = [
      issue ? `Fixes ${issue}` : `End-to-end tests from Automatic QA for ${basename(repo)}, with the coverage map in \`${COVERAGE_FILE}\`.`,
      '',
      saidSo
        ? `Published on request from the office, without its own verification of \`${sha}\` passing. Why it stopped: ${saidSo}`
        : `Verified by the office in a fresh checkout of exactly \`${sha}\` with \`${a.qaCommand}\`${claim.repro ? `, with the original repro restored from sha256 \`${claim.repro.hash}\`` : ''}.`,
      existingFailures.length ? `\nAlready failing on the base \`${baseSha.slice(0, 7)}\`, and not touched here: ${existingFailures.join(', ')}.` : '',
      '',
      PR_FOOTER,
    ].join('\n');
    const title = issue ? record.ticketSummary || displayKey(issue) : `QA: end-to-end tests for ${basename(repo)}`;
    const published = await publishVerified({
      repoPath: repo, branch: record.branch, sha, baseBranch,
      authorize: (action) => decide(this.cfg, this.store, repo, flow, action, `${claim.issueKey}@${sha.slice(0, 7)}`),
      openPr: (head, base) => pulls.createPullRequest(name, { head, base, title, body }),
    });
    if (!published.ok) {
      this.store.advanceClaim(claim.issueKey, ['verification'], { stage: 'blocked', detail: published.reason });
      this.deps.toast?.(`${claimLabel(claim.issueKey)}: ${published.reason}`, 'needs_you');
      return;
    }
    this.store.advanceClaim(claim.issueKey, ['verification'], { stage: 'pr', prUrl: published.prUrl, detail: '' });
    this.deps.office.linkPr(record.id, published.prUrl);
    this.deps.toast?.(`Opened ${published.prUrl} for the verified ${sha.slice(0, 7)}.`, 'done');
    this.deps.onChange?.();
  }

  /**
   * Publish the PR, on the user's say-so, for work automation stopped short of
   * publishing. The worker's latest commit becomes the job's candidate,
   * unverified, and the PR says why. It goes up now if it is already approved
   * or review before the PR is off, else once its review approves it. Every
   * write still asks `decide()`, and the open-PR cap still holds.
   */
  async publishNow(agentId: string): Promise<{ prUrl: string | null }> {
    const record = this.deps.office.listAgents().find((a) => a.id === agentId);
    let claim = this.store.claimForAgent(agentId);
    if (!record || !claim) throw new Error('This worker is not on automated work.');
    if (record.prUrl || claim.stage === 'pr') throw new Error(`${record.name} already has a PR.`);
    if (!record.branch) throw new Error(`${record.name} has no branch to publish.`);
    if (!(PUBLISHABLE as readonly string[]).includes(claim.stage)) {
      throw new Error(claim.stage === 'stopped' ? 'Automation for this repo is stopped.' : `${record.name}'s work is already being checked.`);
    }
    const flow = flowOf(claim);
    const repo = claim.repo;
    const head = await this.worktreeHead(record);
    if (!head) throw new Error(`${record.name}'s latest commit could not be read.`);
    if (!(await this.commitsAhead(record, repo, head))) throw new Error(`${record.name} has no commits to publish.`);
    let sha = head;
    if (head !== claim.candidateSha) {
      const commit = decide(this.cfg, this.store, repo, flow, 'commit', `${claim.issueKey}@${head.slice(0, 7)}`);
      if (!commit.ok) throw new Error(commit.reason);
      if (flow === 'qa') sha = await this.commitCoverage(record, repo, head);
    }
    const baseSha = claim.baseSha ?? (await run('git', ['merge-base', sha, await this.baseRef(repo, record)], { cwd: repo })).stdout.trim();
    const why = claim.stage === 'needs_you' || claim.stage === 'blocked' ? claim.detail : '';
    const verification = JSON.stringify({ ...JSON.parse(claim.verification || '{}'), saidSo: why || 'Its worker never handed the work over with CANDIDATE_READY.' });
    this.store.advanceClaim(claim.issueKey, [claim.stage], { stage: 'verification', candidateSha: sha, baseSha, verification, detail: `Publishing ${sha.slice(0, 7)} on your say-so.` });
    claim = this.store.getClaim(claim.issueKey)!;
    this.deps.onChange?.();

    if (reviewsBeforePr(this.cfg, repo) && record.approvedSha !== sha) {
      this.store.advanceClaim(claim.issueKey, ['verification'], { detail: `Publishing ${sha.slice(0, 7)} on your say-so once its review approves it.` });
      // A worker already in review: its reviewer's approval publishes this commit.
      if (!record.reviewerId) {
        await this.deps.office.requestReview(agentId).catch((err: Error) => {
          this.needsYou(claim!, `No reviewer could be hired: ${err.message}`);
          throw err;
        });
      }
      return { prUrl: null };
    }
    await this.publish(record, claim);
    const after = this.store.getClaim(claim.issueKey);
    if (after?.stage !== 'pr' || !after.prUrl) throw new Error(after?.detail || 'The PR was not opened.');
    return { prUrl: after.prUrl };
  }

  /**
   * PRs automation opened in this repo that are still open, apart from this
   * claim's. One GitHub can't answer for counts as open, so the cap errs shut.
   */
  private async openPrs(repo: string, except: string, pulls: RepoPulls): Promise<number> {
    let open = 0;
    for (const c of this.store.listClaims(repo)) {
      if (c.issueKey === except || c.stage !== 'pr' || !c.prUrl) continue;
      if (await pulls.isOpen(c.prUrl).catch(() => true)) open++;
    }
    return open;
  }

  /* ---------- Settings ---------- */

  /** Saves a repo's switches. Stop now also cancels its owned work right away; clearing it lets that work be taken again. */
  async update(path: string, patch: Partial<RepoAutomation>): Promise<RepoAutomation> {
    const before = repoAutomation(this.cfg, path);
    // Turning a flow on clears a pause or stop left from before, which Settings no longer shows.
    const turningOn = (patch.qa === true && !before.qa) || (patch.autoDev === true && !before.autoDev);
    const next = saveRepoAutomation(this.cfg, path, turningOn ? { paused: false, stopped: false, ...patch } : patch);
    if (patch.stopped === true) await this.stopRepo(path);
    if (before.stopped && !next.stopped) this.releaseStopped(path);
    if (before.qa && !next.qa) await this.stopFlow(path, 'qa');
    if (before.autoDev && !next.autoDev) await this.stopFlow(path, 'dev');
    if (next.qaCommand && next.qaCommand !== before.qaCommand) this.verifyWaiting(path);
    this.deps.onChange?.();
    return next;
  }

  /** Commits held only for want of a QA command are verified once one is confirmed. */
  private verifyWaiting(path: string): void {
    const agents = new Map(this.deps.office.listAgents().map((a) => [a.id, a]));
    for (const claim of this.store.listClaims(expandPath(path))) {
      const record = claim.agentId ? agents.get(claim.agentId) : undefined;
      if (claim.stage !== 'blocked' || !WAITING_FOR_COMMAND.includes(claim.detail) || !claim.candidateSha || !record) continue;
      const sha = claim.candidateSha;
      this.queue(record.id, claim.repo, () => this.candidate(record, sha));
    }
  }

  /**
   * A flow switched off: its workers are stopped mid-turn and its claims let
   * go, and for QA the suite run in flight is cancelled. The other flow's
   * work carries on. Nothing more is committed, pushed, filed or opened for
   * it, since every write asks `decide()` and the flow is off.
   */
  private async stopFlow(path: string, flow: AutomationFlow): Promise<void> {
    const key = expandPath(path);
    if (flow === 'qa') this.scheduler.stop(key);
    const name = flow === 'qa' ? 'Automatic QA' : 'Auto-development';
    for (const claim of this.store.listClaims(key)) {
      if (flowOf(claim) !== flow || claim.stage === 'released') continue;
      if (claim.agentId && (ACTIVE as readonly string[]).includes(claim.stage)) await this.deps.office.stopNow(claim.agentId);
      this.store.advanceClaim(claim.issueKey, [claim.stage], { stage: 'released', detail: `${name} was turned off.` });
    }
  }

  private async stopRepo(path: string): Promise<void> {
    const key = expandPath(path);
    this.epochs.set(key, (this.epochs.get(key) ?? 0) + 1);
    this.aborts.get(key)?.abort();
    this.scheduler.stop(key);
    for (const claim of this.store.listClaims(key)) {
      if (!(ACTIVE as readonly string[]).includes(claim.stage) && claim.stage !== 'queued') continue;
      if (claim.agentId) await this.deps.office.stopNow(claim.agentId);
      this.store.advanceClaim(claim.issueKey, [claim.stage], { stage: claim.stage === 'queued' ? 'released' : 'stopped', detail: 'Stopped from Settings.' });
    }
  }

  /** Stop cleared: its claims are let go, so the issues and QA discovery can be taken again, freshly checked. */
  private releaseStopped(path: string): void {
    for (const claim of this.store.listClaims(expandPath(path))) {
      if (claim.stage === 'stopped') this.store.advanceClaim(claim.issueKey, ['stopped'], { stage: 'released', detail: 'Stop was cleared.' });
    }
  }

  /**
   * Lets go of a claim from Settings, so its issue or the repo's QA can be
   * taken again. A worker still at its desk stays; it is not fired.
   */
  release(path: string, issueKey: string): boolean {
    const claim = this.store.getClaim(issueKey);
    if (!claim || claim.repo !== expandPath(path) || claim.stage === 'released') return false;
    const moved = this.store.advanceClaim(issueKey, [claim.stage], { stage: 'released', detail: 'Released from Settings.' });
    this.deps.onChange?.();
    return moved;
  }

  async view(path: string): Promise<RepoAutomationView> {
    const key = expandPath(path);
    const settings = repoAutomation(this.cfg, key);
    const github = await this.deps.githubName(key);
    const gh = this.deps.github();
    // Asked only while Auto-development is on, so Settings doesn't spend GitHub's rate limit on every repo.
    const readyLabelExists = gh && github && settings.autoDev ? await gh.labelExists(github, settings.readyLabel).catch(() => null) : null;
    const coverageRound = this.store.lastCoverageRound(key);
    const commitsSinceCoverage = coverageRound
      ? await run('git', ['rev-list', '--count', `${coverageRound.sha}..origin/${await this.deps.baseBranch(key)}`], { cwd: key }).then((r) => Number(r.stdout.trim()), () => null)
      : null;
    const blocked = !gh
      ? 'GitHub Issues is not connected, so nothing is filed or taken.'
      : !github
        ? "This repo's origin isn't on GitHub."
        : null;
    const reviewSkills = reviewSkillChoices(key);
    return {
      path: key,
      name: basename(key),
      github,
      settings,
      reviewSkills,
      reviewSkillMissing: !!settings.reviewSkill && !reviewSkills.some((s) => s.id === settings.reviewSkill),
      readyLabelExists,
      blocked,
      runs: this.store.listRuns(key, 10),
      coverage: this.store.listCoverage(key),
      findings: this.store.listFindings(key),
      claims: this.store.listClaims(key),
      coverageRound,
      commitsSinceCoverage,
    };
  }
}

/** The skills a reviewer can follow in a repo, for its Review skill dropdown. */
function reviewSkillChoices(path: string): ReviewSkillChoice[] {
  try {
    return skillsFor({ name: basename(path), path }).map((s) => ({ id: s.id, name: s.name, from: s.fromRepo ? 'committed' : s.scope === 'repo' ? 'repo' : 'global' }));
  } catch {
    return [];
  }
}

function flowOf(claim: StoredClaim): AutomationFlow {
  return claim.issueKey.startsWith('qa:') ? 'qa' : 'dev';
}

function isCoverageState(s: unknown): s is CoverageState {
  return s === 'covered' || s === 'failing' || s === 'blocked' || s === 'not_tested';
}
