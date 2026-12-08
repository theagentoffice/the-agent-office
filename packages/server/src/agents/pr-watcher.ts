/**
 * Watches worker PRs for failures, conflicts, and review comments.
 * Polls GitHub REST API and emits events when intervention is needed. A
 * clear poll also says whether the PR could go in, for auto-merge.
 */

import { PR_FOOTER, WORKER_MARK, hasWorkerMark } from '../config.js';

export interface PrWatchConfig {
  enabled: boolean;
  pollSeconds: number;
  maxFixAttempts: number;
  triggers: {
    failedChecks: boolean;
    conflicts: boolean;
    reviewComments: boolean;
  };
}

export const DEFAULT_PR_WATCH_CONFIG: PrWatchConfig = {
  enabled: true,
  pollSeconds: 120,
  maxFixAttempts: 3,
  triggers: {
    failedChecks: true,
    conflicts: true,
    reviewComments: true,
  },
};

/** What went wrong with a PR. */
export type PrProblem =
  | { kind: 'failed_check'; checkName: string; checkUrl: string | null; conclusion: string }
  | { kind: 'conflict'; conflictingFiles: string[] }
  /** Every new comment and review from one poll that asks something of the worker, so it hears once. */
  | { kind: 'review'; authors: string[]; comments: number; changesRequested: boolean; url: string; threads: ReviewThread[] };

/**
 * One person's comment or review on a PR, linked so a worker can save a
 * lesson from it with the reviewer's name and the thread. Bots' comments on
 * the code still count towards the problem but are left out here.
 */
export interface ReviewThread {
  reviewer: string;
  url: string;
}

/** Where watches keep what they have reported, as JSON only the watcher reads. */
export interface PrWatchStore {
  load(prUrl: string): string | null;
  save(prUrl: string, json: string): void;
  drop(prUrl: string): void;
}

/**
 * What a watch has reported and how many fix attempts it has started, saved
 * as it goes so a restart neither sends a worker the same feedback again nor
 * gives it its attempts back.
 */
interface SavedPrWatch {
  /** The worker the watch is for. A watch saved before this was kept has none. */
  agentId: string;
  seenCheckRunIds: number[];
  seenCommentIds: number[];
  seenReviewIds: number[];
  seenIssueCommentIds: number[];
  reportedConflict: boolean;
  fixAttempts: number;
  /** What was found with no fix attempts left, sent once the attempts are reset. */
  heldBack: PrProblem[];
}

export interface PrEvent {
  /** The agent whose PR has a problem. */
  agentId: string;
  agentName: string;
  prUrl: string;
  /** owner/repo from the PR URL. */
  repo: string;
  /** PR number. */
  number: number;
  branch: string | null;
  /** Everything new on the PR since the last poll, so the worker hears once. */
  problems: PrProblem[];
  /** The attempt this event would be: fix attempts so far, plus one. Over the cap, nobody is sent to fix it. */
  attemptNumber: number;
}

export interface PrClosedEvent {
  agentId: string;
  prUrl: string;
  merged: boolean;
}

/** What a poll saw about whether the PR could go in, for the office's auto-merge (issue #574). */
export interface MergeReadiness {
  /** The head commit the readiness is for, so a new push is judged again. */
  sha: string;
  /** Every check run finished and passed, some still running, one failed, or the commit has none. */
  checks: 'green' | 'pending' | 'failed' | 'none';
  /** GitHub's own flag; null while it is still working it out. */
  mergeable: boolean | null;
  /** The branch the PR targets. */
  base: string;
  /** A person's latest review stands at Changes requested. */
  changesRequested: boolean;
  /**
   * People's review comments on the code still open: bots and the workers'
   * own signed replies left out, and so is a comment whose author approved
   * the PR after writing it.
   */
  openComments: number;
}

/**
 * How one poll of a PR ended: nothing new, problems sent on as a PrEvent,
 * GitHub not answering, or the PR dropped because it is closed, gone or not
 * the worker's own.
 */
export type PrPollResult =
  | { kind: 'clear'; ready: MergeReadiness }
  | { kind: 'found'; problems: PrProblem[] }
  /** GitHub's own words for what went wrong, written for people and free of tokens. */
  | { kind: 'error'; message: string }
  | { kind: 'dropped'; reason: 'closed' | 'not_found' | 'not_own' };

/** A poll of a worker's PR starting, then how it ended, so its chat can say what the watch is doing. */
export type PrPollReport =
  | { agentId: string; prUrl: string; phase: 'start' }
  | { agentId: string; prUrl: string; phase: 'end'; result: PrPollResult };

/** Per-PR tracking state for debouncing. */
interface PrState {
  agentId: string;
  agentName: string;
  prUrl: string;
  repo: string;
  number: number;
  branch: string | null;
  /** Check run IDs we've already reported. */
  seenCheckRunIds: Set<number>;
  /** Comment IDs we've already reported. */
  seenCommentIds: Set<number>;
  /** Review IDs we've already reported. */
  seenReviewIds: Set<number>;
  /** Conversation comment IDs we've already reported. */
  seenIssueCommentIds: Set<number>;
  /** Whether we've reported the current conflict state. */
  reportedConflict: boolean;
  /** How many fix attempts we've triggered. */
  fixAttempts: number;
  /** Problems found with no fix attempts left, so they aren't lost once seen. */
  heldBack: PrProblem[];
  /** The watch as last saved, so a poll that finds nothing new writes nothing. */
  savedJson: string | null;
  /** Last poll time. */
  lastPoll: number;
  /** A poll is in flight, so a check asked for meanwhile doesn't start a second. */
  polling?: boolean;
}

/** GitHub API response types. */
interface GhPull {
  number: number;
  state: 'open' | 'closed';
  merged: boolean;
  mergeable: boolean | null;
  mergeable_state: string;
  head: { sha: string; ref: string };
  base: { ref: string };
  user: { login: string } | null;
  body?: string | null;
}

interface GhCheckRun {
  id: number;
  name: string;
  status: string;
  conclusion: string | null;
  html_url: string | null;
}

interface GhCheckRunsResponse {
  check_runs: GhCheckRun[];
}

interface GhComment {
  id: number;
  user: { login: string; type?: string } | null;
  body: string | null;
  html_url: string;
  created_at: string;
  /** Set on a reply in a thread on the code. */
  in_reply_to_id?: number;
}

interface GhReview {
  id: number;
  user: { login: string; type?: string } | null;
  body: string | null;
  state: string;
  html_url: string;
  submitted_at: string;
}

/** GitHub gave no answer (offline, a 5xx, a used-up rate limit), which says nothing about whether an account may read a repo. */
export class GitHubNoAnswer extends Error {}

export interface GitHubApi {
  /** Fetches JSON from a GitHub API path. Returns null if the resource is not found or auth fails. */
  fetch<T>(path: string): Promise<T | null>;
  /** Sends a PATCH with a JSON body. Throws when GitHub refuses it. */
  patch<T>(path: string, body: unknown): Promise<T>;
  /** Sends a PUT with a JSON body, as a merge is. Throws when GitHub refuses it. A connection without it cannot merge. */
  put?<T>(path: string, body: unknown): Promise<T>;
  /** Sends a POST with a JSON body, as a new comment is. Throws when GitHub refuses it. A connection without it cannot comment. */
  post?<T>(path: string, body: unknown): Promise<T>;
  /** Forgets the account held for a repo (owner/repo), so the next request tries them all again. */
  forget?(repo: string): void;
}

export type PrWatcherListener = (event: PrEvent | PrClosedEvent) => void;
export type PrPollListener = (report: PrPollReport) => void;

/**
 * Watches PRs opened by workers and detects problems that need attention.
 * The AgentManager watches a worker's PR only while the user has it turned on.
 *
 * A worker's PR URL can come from its ticket's linked PRs or any link in its
 * reply, so it may be someone else's PR. Only a PR whose head branch is the
 * worker's branch is followed; any other is dropped on its first poll.
 */
export class PrWatcher {
  private readonly watching = new Map<string, PrState>();
  private timer: NodeJS.Timeout | null = null;
  private readonly listeners: PrWatcherListener[] = [];
  private readonly pollListeners: PrPollListener[] = [];
  private running = false;

  constructor(
    private readonly config: PrWatchConfig,
    private readonly api: GitHubApi,
    private readonly store: PrWatchStore | null = null,
  ) {}

  /** Adds a listener for PR events. */
  onEvent(listener: PrWatcherListener): void {
    this.listeners.push(listener);
  }

  /** Adds a listener for each poll starting and ending. */
  onPoll(listener: PrPollListener): void {
    this.pollListeners.push(listener);
  }

  /**
   * Starts watching a PR for a worker, from where its saved watch left off.
   * The first poll drops it unless it is on the worker's branch. Returns
   * whether the watch is this worker's: false while another worker's watch
   * holds the PR, or for a URL that isn't a PR.
   */
  watch(agentId: string, agentName: string, prUrl: string, branch: string | null): boolean {
    const held = this.watching.get(prUrl);
    if (held) return held.agentId === agentId;
    const parsed = parsePrUrl(prUrl);
    if (!parsed) return false;
    const savedJson = this.store?.load(prUrl) ?? null;
    const saved = this.restore(savedJson);

    this.watching.set(prUrl, {
      agentId,
      agentName,
      prUrl,
      repo: parsed.repo,
      number: parsed.number,
      branch,
      seenCheckRunIds: new Set(saved.seenCheckRunIds),
      seenCommentIds: new Set(saved.seenCommentIds),
      seenReviewIds: new Set(saved.seenReviewIds),
      seenIssueCommentIds: new Set(saved.seenIssueCommentIds),
      reportedConflict: saved.reportedConflict ?? false,
      fixAttempts: saved.fixAttempts ?? 0,
      heldBack: saved.heldBack ?? [],
      savedJson,
      lastPoll: 0,
    });
    return true;
  }

  /** The branch a PR is opened from, or null when GitHub can't say. */
  async headBranch(prUrl: string): Promise<string | null> {
    return (await this.prHead(prUrl)).branch;
  }

  /**
   * The branch a PR is opened from, or why GitHub refused to say: neither
   * when it gave no answer. `fresh` tries every account again first.
   */
  async prHead(prUrl: string, opts: { fresh?: boolean } = {}): Promise<{ branch: string; why: null } | { branch: null; why: string | null }> {
    const parsed = parsePrUrl(prUrl);
    if (!parsed) return { branch: null, why: `${prUrl} is not a GitHub PR link.` };
    if (opts.fresh) this.api.forget?.(parsed.repo);
    try {
      const pr = await this.api.fetch<GhPull>(`/repos/${parsed.repo}/pulls/${parsed.number}`);
      const branch = pr?.head?.ref;
      return branch ? { branch, why: null } : { branch: null, why: `GitHub says it isn't there for the account ${parsed.repo} is read as.` };
    } catch (err) {
      return { branch: null, why: err instanceof GitHubNoAnswer ? null : (err as Error).message };
    }
  }

  /** The worker whose watch holds a PR, or null when nobody's does. */
  watcherOf(prUrl: string): string | null {
    return this.watching.get(prUrl)?.agentId ?? null;
  }

  /**
   * Stops watching a PR. With an agent, only while it is that agent's, so
   * another worker's watch of the same URL stays. What it has reported is
   * kept, so watching it again doesn't send the worker the same feedback.
   */
  unwatch(prUrl: string, agentId?: string): void {
    if (agentId && this.watching.get(prUrl)?.agentId !== agentId) return;
    this.watching.delete(prUrl);
  }

  /** Polls a watched PR now, rather than on the next round. Nothing while the watcher is stopped. */
  checkNow(prUrl: string): void {
    const state = this.watching.get(prUrl);
    if (state && this.running) void this.check(state);
  }

  /** Returns the current fix attempt count for a PR. */
  getAttempts(prUrl: string): number {
    return this.watching.get(prUrl)?.fixAttempts ?? 0;
  }

  /** Increments the fix attempt count. Called after rehiring/messaging. */
  incrementAttempts(prUrl: string): void {
    const state = this.watching.get(prUrl);
    if (!state) return;
    state.fixAttempts += 1;
    this.save(state);
  }

  /** The problems found past the attempt cap and not sent yet. */
  heldBack(prUrl: string): PrProblem[] {
    return this.watching.get(prUrl)?.heldBack ?? [];
  }

  /** Gives a PR its fix attempts back, so the next poll sends what was held back. */
  resetAttempts(prUrl: string): void {
    const state = this.watching.get(prUrl);
    if (!state) return;
    state.fixAttempts = 0;
    this.save(state);
  }

  /** The worker a PR's saved watch is for, or null when nothing says. */
  savedOwner(prUrl: string): string | null {
    return this.restore(this.store?.load(prUrl) ?? null).agentId ?? null;
  }

  /** What a saved watch had reported, or nothing for a PR not watched before. */
  private restore(savedJson: string | null): Partial<SavedPrWatch> {
    try {
      return JSON.parse(savedJson ?? '{}') as Partial<SavedPrWatch>;
    } catch {
      return {};
    }
  }

  private save(state: PrState): void {
    if (!this.store) return;
    const saved: SavedPrWatch = {
      agentId: state.agentId,
      seenCheckRunIds: [...state.seenCheckRunIds],
      seenCommentIds: [...state.seenCommentIds],
      seenReviewIds: [...state.seenReviewIds],
      seenIssueCommentIds: [...state.seenIssueCommentIds],
      reportedConflict: state.reportedConflict,
      fixAttempts: state.fixAttempts,
      heldBack: state.heldBack,
    };
    const json = JSON.stringify(saved);
    if (json === state.savedJson) return;
    state.savedJson = json;
    this.store.save(state.prUrl, json);
  }

  /** Stops watching a PR for good, its saved watch with it. */
  private forget(prUrl: string): void {
    this.watching.delete(prUrl);
    this.store?.drop(prUrl);
  }

  /**
   * Ends the PR description with PR_FOOTER, unless it already says so. The
   * brief asks the worker for it; this catches the ones who forget.
   *
   * Only the worker's own PR is edited: the URL comes from the worker's reply,
   * which may link someone else's PR, so the PR's head branch has to be the
   * worker's branch. A worker without a branch has no PR of its own.
   *
   * An edit made between the read and the PATCH, such as a `gh pr edit` right
   * after the link was posted, is lost. The window is a few hundred
   * milliseconds, and GitHub offers no conditional PATCH to close it.
   */
  async ensurePrFooter(prUrl: string, branch: string | null): Promise<'added' | 'present' | 'unknown'> {
    const parsed = parsePrUrl(prUrl);
    if (!parsed || !branch) return 'unknown';
    const path = `/repos/${parsed.repo}/pulls/${parsed.number}`;
    const pr = await this.api.fetch<GhPull>(path);
    if (!pr || pr.head?.ref !== branch) return 'unknown';
    const body = pr.body ?? '';
    if (hasPrFooter(body)) return 'present';
    await this.api.patch(path, { body: body.trim() ? `${body.trimEnd()}\n\n${PR_FOOTER}\n` : `${PR_FOOTER}\n` });
    return 'added';
  }

  /**
   * Squash-merges a watched PR, for the office's auto-merge (issue #574).
   * The PR is read again first, so one that is gone, closed, or no longer on
   * the worker's branch is refused in plain words rather than merged. With
   * `sha`, only that head commit goes in: one pushed since it was judged is
   * refused. With `why`, the squash commit's message says why it merged.
   * The guard rails themselves are the caller's.
   */
  async merge(prUrl: string, sha?: string, why?: string): Promise<{ merged: boolean; message: string }> {
    const state = this.watching.get(prUrl);
    if (!state) return { merged: false, message: 'This PR is not being watched.' };
    if (!this.api.put) return { merged: false, message: 'This GitHub connection cannot merge.' };
    const path = `/repos/${state.repo}/pulls/${state.number}`;
    try {
      const pr = await this.api.fetch<GhPull>(path);
      if (!pr) return { merged: false, message: 'The PR could not be found on GitHub.' };
      if (pr.head?.ref !== state.branch) return { merged: false, message: `The PR is not on ${state.agentName}'s branch.` };
      if (pr.state === 'closed') return { merged: false, message: pr.merged ? 'The PR is already merged.' : 'The PR is closed.' };
      if (sha && pr.head.sha !== sha) return { merged: false, message: 'A new commit was pushed since the checks passed.' };
      await this.api.put(`${path}/merge`, { merge_method: 'squash', ...(sha ? { sha } : {}), ...(why ? { commit_message: why } : {}) });
      return { merged: true, message: 'Squash-merged.' };
    } catch (err) {
      return { merged: false, message: (err as Error).message };
    }
  }

  /**
   * Posts the office's note on a watched PR, or edits the one it posted
   * before under the same `key`, so each kind of note stays one comment.
   * Signed with WORKER_MARK, so the watcher never reads it as feedback.
   */
  async upsertNote(prUrl: string, key: string, body: string): Promise<void> {
    const state = this.watching.get(prUrl);
    if (!state || !this.api.post) return;
    const marker = `<!-- agent-office:${key} -->`;
    const text = `${body}\n\n${marker}\n${WORKER_MARK}`;
    let mine: { id: number } | undefined;
    // Oldest first, a page at a time, so a busy PR's note is still found and edited rather than posted again.
    for (let page = 1; !mine && page <= 20; page++) {
      const comments = (await this.api.fetch<Array<{ id: number; body?: string }>>(`/repos/${state.repo}/issues/${state.number}/comments?per_page=100&page=${page}`)) ?? [];
      mine = comments.find((c) => c.body?.includes(marker));
      if (comments.length < 100) break;
    }
    if (mine) await this.api.patch(`/repos/${state.repo}/issues/comments/${mine.id}`, { body: text });
    else await this.api.post(`/repos/${state.repo}/issues/${state.number}/comments`, { body: text });
  }

  /** Starts the polling loop. */
  start(): void {
    if (!this.config.enabled || this.running) return;
    this.running = true;
    this.scheduleNext();
  }

  /** Stops the polling loop. */
  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /** The PRs currently being watched. */
  get watchedPrs(): string[] {
    return [...this.watching.keys()];
  }

  private scheduleNext(): void {
    if (!this.running) return;
    this.timer = setTimeout(() => void this.pollAll(), this.config.pollSeconds * 1000);
    // A background poll should never keep the process alive on its own.
    this.timer.unref();
  }

  private async pollAll(): Promise<void> {
    if (!this.running) return;
    const now = Date.now();

    for (const [prUrl, state] of this.watching) {
      // Stagger polls to avoid rate limits
      if (now - state.lastPoll < this.config.pollSeconds * 1000 * 0.9) continue;
      if (this.watching.get(prUrl) === state) await this.check(state);
    }

    this.scheduleNext();
  }

  /**
   * One poll of a PR, reported as it starts and ends. A poll whose watch was
   * dropped while it ran reports no end: what it found is nobody's now.
   */
  private async check(state: PrState): Promise<void> {
    if (state.polling) return;
    state.polling = true;
    state.lastPoll = Date.now();
    this.report({ agentId: state.agentId, prUrl: state.prUrl, phase: 'start' });
    let result: PrPollResult | null;
    try {
      result = await this.pollOne(state);
    } catch (err) {
      // Log but continue with other PRs
      console.warn(`PR watcher: error polling ${state.prUrl}:`, (err as Error).message);
      result = { kind: 'error', message: (err as Error).message };
    } finally {
      state.polling = false;
    }
    if (result) this.report({ agentId: state.agentId, prUrl: state.prUrl, phase: 'end', result });
  }

  private report(report: PrPollReport): void {
    for (const listener of this.pollListeners) {
      try {
        listener(report);
      } catch (err) {
        console.warn('PR watcher: poll listener error:', (err as Error).message);
      }
    }
  }

  /**
   * Polls a single PR for problems. Exported for testing.
   *
   * A PR that isn't the worker's own, by the same rule as `ensurePrFooter`, is
   * unwatched without a word: it was only linked from the ticket or the reply.
   *
   * A watch dropped while the poll waits on GitHub, as when Watch PR is turned
   * off mid-check, ends it with null: nothing is saved or sent, so turning it
   * back on reports the same feedback rather than having swallowed it.
   */
  async pollOne(state: PrState): Promise<PrPollResult | null> {
    const current = () => this.watching.get(state.prUrl) === state;
    // 1. Check if PR is still open
    const pr = await this.api.fetch<GhPull>(`/repos/${state.repo}/pulls/${state.number}`);
    if (!current()) return null;
    if (!pr) {
      // PR not found or no access—stop watching
      this.forget(state.prUrl);
      return { kind: 'dropped', reason: 'not_found' };
    }

    if (!state.branch || pr.head?.ref !== state.branch) {
      this.forget(state.prUrl);
      return { kind: 'dropped', reason: 'not_own' };
    }

    if (pr.state === 'closed') {
      this.emit({ agentId: state.agentId, prUrl: state.prUrl, merged: pr.merged });
      this.forget(state.prUrl);
      return { kind: 'dropped', reason: 'closed' };
    }

    // Everything new on the PR goes in one event, so one poll costs one fix attempt.
    const problems: PrProblem[] = [];

    // 2. Check for merge conflicts
    if (this.config.triggers.conflicts && pr.mergeable === false && !state.reportedConflict) {
      state.reportedConflict = true;
      problems.push({ kind: 'conflict', conflictingFiles: [] });
    } else if (pr.mergeable === true) {
      state.reportedConflict = false;
    }

    // 3. Check runs: read on every poll, as the merge readiness needs them;
    // failures are reported only while that trigger is on.
    const checks = await this.api.fetch<GhCheckRunsResponse>(
      `/repos/${state.repo}/commits/${pr.head.sha}/check-runs?per_page=100`,
    );
    const runs = checks?.check_runs ?? [];
    if (this.config.triggers.failedChecks) {
      for (const run of runs) {
        if (state.seenCheckRunIds.has(run.id)) continue;
        // Only report completed failures
        if (run.status !== 'completed') continue;
        if (failedCheck(run.conclusion)) {
          state.seenCheckRunIds.add(run.id);
          problems.push({
            kind: 'failed_check',
            checkName: run.name,
            checkUrl: run.html_url,
            conclusion: run.conclusion,
          });
        }
      }
    }

    // 4. Review feedback. Comments on the code and reviews are read on every
    // poll, as the merge readiness needs them. While the trigger is on, what
    // is new is reported together as one problem: comments on the code,
    // reviews that request changes or say something, and people's comments
    // on the conversation.
    const comments = (await this.api.fetch<GhComment[]>(
      `/repos/${state.repo}/pulls/${state.number}/comments?per_page=100&sort=created&direction=desc`,
    )) ?? [];
    const reviews = (await this.api.fetch<GhReview[]>(
      `/repos/${state.repo}/pulls/${state.number}/reviews?per_page=100`,
    )) ?? [];
    if (this.config.triggers.reviewComments) {
      const authors = new Set<string>();
      const threads: ReviewThread[] = [];
      let commentCount = 0;
      let changesRequested = false;
      let onlyOnCode = true;
      // A worker posts on GitHub as the account it uses there, usually the user's
      // own, so the account can't tell its replies from his feedback. Workers
      // sign what they post with WORKER_MARK, and only signed comments are
      // skipped: anything else from that account is the user's.
      const heard = (user: GhComment['user'], url: string) => {
        authors.add(user?.login ?? 'someone');
        if (user?.login && url && !isBot(user)) threads.push({ reviewer: user.login, url });
      };

      // PR review comments (inline on code)
      for (const comment of comments) {
        if (state.seenCommentIds.has(comment.id)) continue;
        state.seenCommentIds.add(comment.id);
        if (hasWorkerMark(comment.body)) continue;
        heard(comment.user, comment.html_url);
        commentCount += 1;
      }

      // PR reviews: "changes requested", or a person's review with something to say
      for (const review of reviews) {
        if (state.seenReviewIds.has(review.id)) continue;
        const requested = review.state === 'CHANGES_REQUESTED';
        const said = review.state === 'COMMENTED' && !!review.body?.trim() && !!review.user && !isBot(review.user);
        if ((!requested && !said) || hasWorkerMark(review.body)) continue;
        state.seenReviewIds.add(review.id);
        heard(review.user, review.html_url);
        if (requested) changesRequested = true;
        else commentCount += 1;
        onlyOnCode = false;
      }

      // Comments on the conversation, from people
      const talk = await this.api.fetch<GhComment[]>(
        `/repos/${state.repo}/issues/${state.number}/comments?per_page=100`,
      );
      for (const comment of talk ?? []) {
        if (state.seenIssueCommentIds.has(comment.id)) continue;
        state.seenIssueCommentIds.add(comment.id);
        if (!comment.user || isBot(comment.user) || hasWorkerMark(comment.body)) continue;
        heard(comment.user, comment.html_url);
        commentCount += 1;
        onlyOnCode = false;
      }

      if (commentCount || changesRequested) {
        // The PR's own host, so a GitHub Enterprise PR links to itself.
        const page = /^.*?\/pull\/\d+/.exec(state.prUrl)?.[0] ?? state.prUrl;
        problems.push({
          kind: 'review',
          authors: [...authors],
          comments: commentCount,
          changesRequested,
          // A PR's files show only the comments on its code.
          url: onlyOnCode ? `${page}/files` : page,
          threads,
        });
      }
    }

    if (!current()) return null;
    // Past the attempt cap the event is still sent, with an attempt number over
    // the cap, so the manager can say a person is needed instead of going quiet.
    // What it found is held back too, and sent with the next poll that has an attempt.
    if (state.fixAttempts >= this.config.maxFixAttempts) {
      state.heldBack = joinReviews([...state.heldBack, ...problems]);
    } else if (state.heldBack.length) {
      problems.splice(0, problems.length, ...joinReviews([...state.heldBack, ...problems]));
      state.heldBack = [];
    }
    this.save(state);
    if (!problems.length) {
      return {
        kind: 'clear',
        ready: {
          sha: pr.head.sha,
          checks: checksState(runs),
          mergeable: pr.mergeable,
          base: pr.base?.ref ?? '',
          changesRequested: changesRequestedBy(reviews),
          openComments: openComments(comments, reviews),
        },
      };
    }
    this.emit({
      agentId: state.agentId,
      agentName: state.agentName,
      prUrl: state.prUrl,
      repo: state.repo,
      number: state.number,
      branch: state.branch,
      problems,
      attemptNumber: state.fixAttempts + 1,
    });
    return { kind: 'found', problems };
  }

  private emit(event: PrEvent | PrClosedEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        console.warn('PR watcher: listener error:', (err as Error).message);
      }
    }
  }
}

/** Whether a PR body already carries the footer, linked or not, in any case. */
export function hasPrFooter(body: string): boolean {
  return /created by \[?the agent office\b/i.test(body);
}

/** Parses a GitHub PR URL into repo and number. */
export function parsePrUrl(url: string): { repo: string; number: number } | null {
  // https://github.com/owner/repo/pull/123
  const match = /github\.com\/([^/]+\/[^/]+)\/pull\/(\d+)/.exec(url);
  if (!match) return null;
  return { repo: match[1]!, number: parseInt(match[2]!, 10) };
}

/** Formats a problem for display to a worker. */
export function describeProblem(problem: PrProblem): string {
  switch (problem.kind) {
    case 'failed_check':
      return `CI check "${problem.checkName}" failed (${problem.conclusion})${problem.checkUrl ? `. See: ${problem.checkUrl}` : ''}`;
    case 'conflict':
      return problem.conflictingFiles.length
        ? `The PR has merge conflicts in: ${problem.conflictingFiles.join(', ')}`
        : 'The PR has merge conflicts with the base branch.';
    case 'review':
      return `${reviewSummary(problem)}. Please review ${problem.comments + Number(problem.changesRequested) > 1 ? 'them' : 'it'}: ${problem.url}`;
  }
}

/** "ari-home left 3 review comments and requested changes", without the bodies: the worker reads them on GitHub. */
export function reviewSummary(problem: Extract<PrProblem, { kind: 'review' }>): string {
  const who = listNames(problem.authors);
  const left = problem.comments
    ? `left ${problem.comments === 1 ? 'a review comment' : `${problem.comments} review comments`}`
    : '';
  const requested = problem.changesRequested ? 'requested changes' : '';
  return `${who} ${[left, requested].filter(Boolean).join(' and ')}`;
}

/** A GitHub App or bot account: CI, Copilot, Dependabot and the like teach no repo lessons. */
export function isBot(user: { login: string; type?: string }): boolean {
  return user.type === 'Bot' || /\[bot\]$/i.test(user.login);
}

/** A person's comment or review: not a bot's, and not one of the workers' own signed posts. */
export function fromPerson(item: { user: { login: string; type?: string } | null; body: string | null }): boolean {
  return !!item.user && !isBot(item.user) && !hasWorkerMark(item.body);
}

/** A finished check run that went wrong; the rest is a pass or something to wait on. */
function failedCheck(conclusion: string | null): conclusion is string {
  return conclusion === 'failure' || conclusion === 'timed_out' || conclusion === 'cancelled';
}

const PASSED_CONCLUSIONS = new Set(['success', 'neutral', 'skipped']);

/**
 * A commit's check runs as one word. A failure outweighs runs still going:
 * waiting won't turn that commit green. `action_required` and anything else
 * GitHub may add wait too, rather than pass by default.
 */
function checksState(runs: GhCheckRun[]): MergeReadiness['checks'] {
  if (!runs.length) return 'none';
  const done = runs.filter((r) => r.status === 'completed');
  if (done.some((r) => failedCheck(r.conclusion))) return 'failed';
  if (done.length < runs.length || done.some((r) => !PASSED_CONCLUSIONS.has(r.conclusion ?? ''))) return 'pending';
  return 'green';
}

/**
 * People's comments on the code that still stand. One its author approved
 * the PR after counts as answered: they read the PR again and let it go.
 * GitHub's REST API does not say whether a thread was resolved, so an
 * approval is the sign used.
 */
function openComments(comments: GhComment[], reviews: GhReview[]): number {
  const approvedAt = new Map<string, string>();
  for (const review of reviews) {
    const login = review.user?.login;
    if (!login || review.state !== 'APPROVED') continue;
    if (review.submitted_at > (approvedAt.get(login) ?? '')) approvedAt.set(login, review.submitted_at);
  }
  return comments.filter((c) => fromPerson(c) && !(c.created_at < (approvedAt.get(c.user!.login) ?? ''))).length;
}

/**
 * Whether a person's latest word on the PR is Changes requested. Only reviews
 * that take a stance count: a comment doesn't lift a request, as on GitHub,
 * and only an approval or dismissal from the same person does.
 */
function changesRequestedBy(reviews: GhReview[]): boolean {
  const latest = new Map<string, GhReview>();
  for (const review of reviews) {
    const login = review.user?.login;
    if (!login || !fromPerson(review) || !['APPROVED', 'CHANGES_REQUESTED', 'DISMISSED'].includes(review.state)) continue;
    const held = latest.get(login);
    if (!held || review.submitted_at > held.submitted_at) latest.set(login, review);
  }
  return [...latest.values()].some((r) => r.state === 'CHANGES_REQUESTED');
}

/**
 * What a worker fixing review feedback is told about Office Memory: save the
 * comments that state a rule for the repo, credited to their reviewer. Empty
 * when no person left one.
 */
export function reviewLessonNote(threads: ReviewThread[]): string {
  if (!threads.length) return '';
  const seen = new Set<string>();
  const lines = threads
    .filter((t) => !seen.has(t.url) && seen.add(t.url))
    .map((t) => `- ${t.reviewer}: ${t.url}`);
  return [
    'If a review comment states a rule for this repo that goes beyond this PR, save it with `remember`, passing the comment\'s link below as `thread_url` so it is credited to the reviewer. Skip comments that only apply to this change.',
    '',
    ...lines,
  ].join('\n');
}

/** Problems with their review feedback as one review, as one poll would have found it. */
function joinReviews(problems: PrProblem[]): PrProblem[] {
  const reviews = problems.filter((p): p is Extract<PrProblem, { kind: 'review' }> => p.kind === 'review');
  if (reviews.length < 2) return problems;
  const joined: PrProblem = {
    kind: 'review',
    authors: [...new Set(reviews.flatMap((r) => r.authors))],
    comments: reviews.reduce((n, r) => n + r.comments, 0),
    changesRequested: reviews.some((r) => r.changesRequested),
    // The files page only while every one of them was on the code.
    url: reviews.every((r) => r.url === reviews[0]!.url) ? reviews[0]!.url : reviews.find((r) => !r.url.endsWith('/files'))!.url,
    threads: reviews.flatMap((r) => r.threads),
  };
  return [...problems.filter((p) => p.kind !== 'review'), joined];
}

function listNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? 'someone';
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}
