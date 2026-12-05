import { fitsAssignment, type IssueType, type Ticket, type TicketQuery, type TrackerProject } from '../../protocol.js';
import { expandPath, type Config } from '../../config.js';
import { listRepos } from '../../git/repos.js';
import { run } from '../../util.js';
import { NeedsLoginError } from '../mcp-client.js';
import { hostOf } from '../fetch-error.js';
import type { BriefContext, TicketDetail } from '../work-source.js';
import type { MadeTicket, NewTicket, TrackerSource } from '../tracker.js';
import { buildGitHubBrief } from './brief.js';
import { githubRepoOf, isRepoName, parseIssueKey } from './keys.js';
import { GitHubWorkerTools } from './worker-tools.js';
import { GITHUB_LOGIN_HINT } from './oauth.js';

/** GitHub has no issue types, so every new ticket is one kind. */
const ISSUE: IssueType = { id: 'issue', name: 'Issue' };

/** How far back the outbox reads a repo's issues for its marker, and an issue's timeline for its PRs. */
const MARKER_PAGES = 10;
const TIMELINE_PAGES = 30;

/** Checkouts are found by reading every repo's remote, so the answer is held a while. */
const CHECKOUTS_TTL_MS = 5 * 60_000;

interface GhIssue {
  number: number;
  title?: string;
  body?: string | null;
  html_url?: string;
  state?: string;
  labels?: Array<{ name?: string } | string>;
  assignees?: Array<{ login: string }>;
  updated_at?: string;
  created_at?: string;
  repository_url?: string;
  repository?: { full_name?: string };
  pull_request?: unknown;
}

interface GhComment {
  body?: string | null;
  user?: { login?: string } | null;
}

interface GhTimelineEvent {
  event?: string;
  created_at?: string;
  source?: { issue?: { html_url?: string; pull_request?: unknown } };
}

interface GhRepo {
  full_name: string;
  name: string;
}

export interface GitHubDeps {
  fetch?: typeof fetch;
  /** Local checkouts by lowercased owner/repo. */
  checkouts?: () => Promise<Map<string, string>>;
}

/**
 * GitHub Issues, over the REST API with the token from the office's own
 * GitHub OAuth app (see oauth.ts).
 *
 * Issue keys are owner/repo#12. Issues are only open or closed, so hire and
 * Mark done set labels, and the PR's `Fixes owner/repo#12` closes the issue.
 */
export class GitHubSource implements TrackerSource {
  readonly id = 'github';
  readonly name = 'GitHub Issues';
  private readonly fetchFn: typeof fetch;
  private readonly findCheckouts: () => Promise<Map<string, string>>;
  private token: string | null = null;
  private me: string | null = null;
  /** The repos the last unscoped board read found issues in: where search looks when none are chosen. */
  private boardRepos = new Set<string>();
  private checkoutCache: { at: number; map: Map<string, string> } | null = null;

  constructor(
    private readonly cfg: Config,
    private readonly auth: { token(): string | null },
    deps: GitHubDeps = {},
  ) {
    this.fetchFn = deps.fetch ?? fetch;
    this.findCheckouts = deps.checkouts ?? (() => findCheckouts(cfg));
  }

  host(): string | null {
    return hostOf(this.cfg.github.apiUrl);
  }

  async healthCheck(): Promise<void> {
    await this.login();
  }

  /**
   * Open issues, newest first, with pull requests skipped. Chosen repos have
   * their own issue lists paged; with none chosen, the account's is. Search
   * is left for the board's search box, as its rate limit is far smaller.
   */
  async list(): Promise<Ticket[]> {
    const chosen = this.cfg.github.repos.map((r) => r.key.trim()).filter(Boolean);
    return chosen.length ? this.listChosen(chosen) : this.listVisible();
  }

  private async listChosen(repos: string[]): Promise<Ticket[]> {
    const limit = Math.min(Math.max(this.cfg.github.limit, 1), 500);
    const me = await this.login();
    const found = new Map<string, GhIssue>();
    for (const repo of new Set(repos.map((r) => r.toLowerCase()))) {
      let taken = 0;
      for (let page = 1; taken < limit && page <= 30; page++) {
        const batch = await this.api<GhIssue[]>(
          `/repos/${repo}/issues?state=open&sort=updated&direction=desc&per_page=100&page=${page}`,
        );
        for (const issue of batch) {
          if (issue.pull_request) continue;
          found.set(`${(repoOf(issue) || repo).toLowerCase()}#${issue.number}`, issue);
          if (++taken >= limit) break;
        }
        if (batch.length < 100) break;
      }
    }
    const open = [...found.values()].sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? '')).slice(0, limit);
    const checkouts = await this.checkouts();
    const fetchedAt = new Date().toISOString();
    return open.map((i) => this.toTicket(i, fetchedAt, checkouts, me));
  }

  /**
   * Open issues matching a key or words and the Assignment boxes, in the repos
   * the board reads: the chosen ones, or the ones its issues came from. The
   * board holds only the newest few hundred, so older ones are found here.
   */
  async searchTickets(query: TicketQuery): Promise<Ticket[]> {
    const text = query.text.trim().replace(/^#(?=\d+$)/, '');
    const chosen = this.cfg.github.repos.map((r) => r.key.trim()).filter(Boolean);
    const repos = chosen.length ? chosen : [...this.boardRepos];
    if (!repos.length) return [];
    const me = await this.login();
    const found = new Map<string, GhIssue>();
    for (const q of githubIssueQueries(repos)) {
      for (const qualifier of assigneeQualifiers(query, me)) {
        const terms = [q, qualifier, text].filter(Boolean).join(' ');
        const result = await this.api<{ items?: GhIssue[] }>(
          `/search/issues?q=${encodeURIComponent(terms)}&sort=updated&order=desc&per_page=50`,
        );
        for (const issue of result.items ?? []) if (!issue.pull_request) found.set(`${repoOf(issue)}#${issue.number}`, issue);
      }
    }
    const checkouts = await this.checkouts();
    const fetchedAt = new Date().toISOString();
    return [...found.values()]
      .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''))
      .map((i) => this.toTicket(i, fetchedAt, checkouts, me))
      .filter((t) => fitsAssignment(t, query))
      .slice(0, 50);
  }

  private async listVisible(): Promise<Ticket[]> {
    const limit = Math.min(Math.max(this.cfg.github.limit, 1), 500);
    const me = await this.login();
    const open: GhIssue[] = [];
    for (let page = 1; page <= 30 && open.length < limit; page++) {
      const batch = await this.api<GhIssue[]>(`/issues?filter=all&state=open&sort=updated&direction=desc&per_page=100&page=${page}`);
      for (const issue of batch) {
        if (issue.pull_request) continue;
        open.push(issue);
        if (open.length >= limit) break;
      }
      if (batch.length < 100) break;
    }
    this.boardRepos = new Set(open.map(repoOf).filter(Boolean));
    const checkouts = await this.checkouts();
    const fetchedAt = new Date().toISOString();
    return open.map((i) => this.toTicket(i, fetchedAt, checkouts, me));
  }

  async get(key: string): Promise<TicketDetail> {
    const base = this.issuePath(key);
    const [issue, comments, timeline] = await Promise.all([
      this.api<GhIssue>(base),
      this.api<GhComment[]>(`${base}/comments?per_page=50`).catch(() => []),
      this.api<GhTimelineEvent[]>(`${base}/timeline?per_page=100`).catch(() => []),
    ]);
    const ticket = this.toTicket(issue, new Date().toISOString(), await this.checkouts(), await this.login());
    const said = comments.flatMap((c) => {
      const body = c.body?.trim();
      return body ? [`**${c.user?.login ?? 'someone'}:** ${body}`] : [];
    });
    const body = [
      ticket.description ? `### Description\n\n${ticket.description}` : '',
      said.length ? `### Comments\n\n${said.join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const pullRequestUrls = [
      ...new Set(
        timeline
          .filter((e) => e.event === 'cross-referenced' && e.source?.issue?.pull_request && e.source.issue.html_url)
          .map((e) => e.source!.issue!.html_url!),
      ),
    ];
    return { ticket, body, pullRequestUrls };
  }

  async isFinished(key: string): Promise<boolean> {
    return (await this.api<GhIssue>(this.issuePath(key))).state === 'closed';
  }

  brief(detail: TicketDetail, ctx: BriefContext): string {
    return buildGitHubBrief(this.cfg, { detail, ...ctx });
  }

  /** Assigns the user and adds the in-progress label, which GitHub makes if the repo does not have it yet. */
  async markInProgress(key: string): Promise<void> {
    const base = this.issuePath(key);
    await this.api(`${base}/assignees`, { method: 'POST', body: { assignees: [await this.login()] } });
    const label = this.cfg.github.inProgressStatuses[0];
    if (label) await this.api(`${base}/labels`, { method: 'POST', body: { labels: [label] } });
  }

  /** Comments the PR and summary and swaps the in-progress label for the review one. The issue stays open for the PR to close. */
  async markDone(key: string, opts: { prUrl: string | null; summary: string | null }): Promise<void> {
    const base = this.issuePath(key);
    const lines = [opts.prUrl ? `Pull request: ${opts.prUrl}` : '', opts.summary ?? ''].filter(Boolean);
    if (lines.length) await this.api(`${base}/comments`, { method: 'POST', body: { body: lines.join('\n\n') } });
    const issue = await this.api<GhIssue>(base);
    const working = labelNames(issue).filter((l) => this.cfg.github.inProgressStatuses.some((s) => same(s, l)));
    for (const label of working) await this.api(`${base}/labels/${encodeURIComponent(label)}`, { method: 'DELETE' });
    const review = this.cfg.github.reviewStatuses[0];
    if (review) await this.api(`${base}/labels`, { method: 'POST', body: { labels: [review] } });
  }

  /** GitHub tools for workers to create and read issues without needing `gh` CLI. */
  workerTools(): GitHubWorkerTools | null {
    if (!this.cfg.github.enabled) return null;
    if (!this.auth.token()) return null;
    return new GitHubWorkerTools(this);
  }

  /** Repos this account can reach, most recently pushed first. An exact owner/repo is looked up even when it is not among them. */
  async searchProjects(search: string): Promise<TrackerProject[]> {
    const q = search.trim().toLowerCase();
    const repos: GhRepo[] = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await this.api<GhRepo[]>(
        `/user/repos?sort=pushed&per_page=100&page=${page}&affiliation=owner,collaborator,organization_member`,
      );
      repos.push(...batch);
      if (batch.length < 100) break;
    }
    let found = repos.filter((r) => !q || r.full_name.toLowerCase().includes(q) || r.name.toLowerCase().includes(q));
    if (isRepoName(q) && !found.some((r) => same(r.full_name, q))) {
      const exact = await this.api<GhRepo>(`/repos/${q}`).catch(() => null);
      if (exact) found = [exact, ...found];
    }
    return found.map((r) => ({ key: r.full_name, name: r.name }));
  }

  async issueTypes(_repo: string): Promise<IssueType[]> {
    return [ISSUE];
  }

  /**
   * Creates an issue in the repo, assigned to the user. Draft labels the repo does
   * not have are left off rather than made, and GitHub has no priority. A
   * required label is added to the issue afterwards, which GitHub makes if
   * the repo does not have it yet.
   */
  async createIssue(input: NewTicket): Promise<MadeTicket> {
    if (!isRepoName(input.project)) throw new Error(`"${input.project}" is not a repo. Pick one as owner/repo.`);
    const labels = input.labels.length ? await this.knownLabels(input.project, input.labels) : [];
    const made = await this.api<GhIssue>(`/repos/${input.project}/issues`, {
      method: 'POST',
      body: {
        title: input.summary,
        body: input.description,
        assignees: [await this.login()],
        ...(labels.length ? { labels } : {}),
      },
    });
    const key = `${repoOf(made) || input.project}#${made.number}`;
    const missing = (input.required ?? []).filter((r) => !labels.some((l) => same(l, r)));
    let unlabelled: string[] = [];
    if (missing.length) {
      // The issue is made either way: a label GitHub would not add is reported, not thrown.
      await this.api(`${this.issuePath(key)}/labels`, { method: 'POST', body: { labels: missing } }).catch(() => (unlabelled = missing));
    }
    return { key, url: made.html_url ?? '', ...(unlabelled.length ? { unlabelled } : {}) };
  }

  /* ---------- Automatic QA and Auto-development (issue #418) ---------- */

  /**
   * Files an automated issue, unassigned so Auto-development may take it.
   * Unlike `createIssue`, a label the repo doesn't have is reported back
   * rather than silently dropped.
   */
  async createAutomationIssue(repo: string, issue: { title: string; body: string; labels: string[] }): Promise<{ key: string; url: string; missingLabels: string[] }> {
    if (!isRepoName(repo)) throw new Error(`"${repo}" is not a repo. Pick one as owner/repo.`);
    const known = issue.labels.length ? await this.knownLabels(repo, issue.labels) : [];
    const missingLabels = issue.labels.filter((l) => !known.some((k) => same(k, l)));
    const made = await this.api<GhIssue>(`/repos/${repo}/issues`, {
      method: 'POST',
      body: { title: issue.title, body: issue.body, ...(known.length ? { labels: known } : {}) },
    });
    return { key: `${repoOf(made) || repo}#${made.number}`, url: made.html_url ?? '', missingLabels };
  }

  /**
   * The issue whose body carries the outbox's marker, read from the repo's
   * issue list, newest first, back to `since`. Search is left out: its index
   * lags, so a miss there proves nothing. Null only once the list has been
   * read back past `since`; anything less certain throws, so the outbox stays
   * uncertain rather than filing twice.
   */
  async findIssueByMarker(repo: string, marker: string, since: string): Promise<{ key: string; url: string } | null> {
    // A little before, for a clock that runs behind GitHub's.
    const floor = Date.parse(since) - 10 * 60_000;
    for (let page = 1; page <= MARKER_PAGES; page++) {
      const batch = await this.api<GhIssue[]>(`/repos/${repo}/issues?state=all&sort=created&direction=desc&per_page=100&page=${page}`);
      for (const i of batch) {
        if (!i.pull_request && (i.body ?? '').includes(marker)) return { key: `${repoOf(i) || repo}#${i.number}`, url: i.html_url ?? '' };
      }
      const oldest = batch.at(-1)?.created_at;
      if (batch.length < 100 || (oldest && Date.parse(oldest) < floor)) return null;
    }
    throw new Error(`Read ${MARKER_PAGES * 100} issues in ${repo} without reaching ${since}.`);
  }

  /** Open issues in a repo that any office's QA filed: those carrying an outbox marker (see `outboxMarker`). */
  async openAutomationIssues(repo: string): Promise<Array<{ key: string; url: string; body: string }>> {
    const out: Array<{ key: string; url: string; body: string }> = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await this.api<GhIssue[]>(`/repos/${repo}/issues?state=open&sort=created&direction=desc&per_page=100&page=${page}`);
      for (const i of batch) {
        if (!i.pull_request && (i.body ?? '').includes('agent-office-finding-')) out.push({ key: `${repoOf(i) || repo}#${i.number}`, url: i.html_url ?? '', body: i.body ?? '' });
      }
      if (batch.length < 100) break;
    }
    return out;
  }

  /** Open issues in a repo carrying a label, oldest first. */
  async listLabeled(repo: string, label: string): Promise<Array<{ key: string; title: string; body: string; labels: string[]; assignees: string[] }>> {
    const out: Array<{ key: string; title: string; body: string; labels: string[]; assignees: string[] }> = [];
    for (let page = 1; page <= 10; page++) {
      const batch = await this.api<GhIssue[]>(
        `/repos/${repo}/issues?state=open&labels=${encodeURIComponent(label)}&sort=created&direction=asc&per_page=100&page=${page}`,
      );
      for (const i of batch) if (!i.pull_request) out.push(automationIssue(i, repo));
      if (batch.length < 100) break;
    }
    return out;
  }

  /** An issue as GitHub has it right now. */
  async issueNow(key: string): Promise<{ key: string; title: string; body: string; labels: string[]; assignees: string[]; open: boolean }> {
    const issue = await this.api<GhIssue>(this.issuePath(key));
    return { ...automationIssue(issue, parseIssueKey(key)?.repo ?? ''), open: issue.state !== 'closed' };
  }

  /** Open PRs that mention the issue, from every page of its timeline. Throws rather than answer from part of it. */
  async linkedOpenPrs(key: string): Promise<string[]> {
    const found = new Set<string>();
    for (let page = 1; ; page++) {
      if (page > TIMELINE_PAGES) throw new Error(`${key}'s timeline is longer than ${TIMELINE_PAGES * 100} events.`);
      const batch = await this.api<Array<GhTimelineEvent & { source?: { issue?: { state?: string } } }>>(`${this.issuePath(key)}/timeline?per_page=100&page=${page}`);
      for (const e of batch) {
        if (e.event === 'cross-referenced' && e.source?.issue?.pull_request && e.source.issue.state === 'open' && e.source.issue.html_url) found.add(e.source.issue.html_url);
      }
      if (batch.length < 100) return [...found];
    }
  }

  /** Whether the issue was reopened after `at`, from every page of its timeline. */
  async reopenedAfter(key: string, at: string): Promise<boolean> {
    const after = Date.parse(at);
    for (let page = 1; page <= TIMELINE_PAGES; page++) {
      const batch = await this.api<GhTimelineEvent[]>(`${this.issuePath(key)}/timeline?per_page=100&page=${page}`);
      if (batch.some((e) => e.event === 'reopened' && Date.parse(e.created_at ?? '') > after)) return true;
      if (batch.length < 100) return false;
    }
    throw new Error(`${key}'s timeline is longer than ${TIMELINE_PAGES * 100} events.`);
  }

  /** Whether the repo has this label: null when GitHub couldn't be asked. */
  async labelExists(repo: string, label: string): Promise<boolean | null> {
    try {
      await this.api(`/repos/${repo}/labels/${encodeURIComponent(label)}`);
      return true;
    } catch (err) {
      return /could not find/.test((err as Error).message) ? false : null;
    }
  }

  /** The SHA at the tip of a branch on GitHub. */
  async branchSha(repo: string, branch: string): Promise<string> {
    return (await this.api<{ sha: string }>(`/repos/${repo}/commits/${encodeURIComponent(branch)}`)).sha;
  }

  /** Who the office is signed in to GitHub as. */
  async login(): Promise<string> {
    if (this.me) return this.me;
    const user = await this.api<{ login: string }>('/user');
    this.me = user.login;
    return this.me;
  }

  async reset(): Promise<void> {
    this.token = null;
    this.me = null;
    this.checkoutCache = null;
    this.boardRepos = new Set();
  }

  async close(): Promise<void> {}

  /**
   * Public API access for the PR watcher. Returns null if not authenticated
   * or the resource is not found.
   */
  async fetchApi<T>(path: string): Promise<T | null> {
    try {
      return await this.api<T>(path);
    } catch {
      return null;
    }
  }

  /** Patches a GitHub API path for the PR watcher. Unlike `fetchApi`, it throws, so the caller can say why. */
  async patchApi<T>(path: string, body: unknown): Promise<T> {
    return this.api<T>(path, { method: 'PATCH', body });
  }

  private issuePath(key: string): string {
    const issue = parseIssueKey(key);
    if (!issue) throw new Error(`${key} is not a GitHub issue. Issues look like owner/repo#12.`);
    return `/repos/${issue.repo}/issues/${issue.number}`;
  }

  private async knownLabels(repo: string, wanted: string[]): Promise<string[]> {
    try {
      const labels = await this.api<Array<{ name: string }>>(`/repos/${repo}/labels?per_page=100`);
      const names = new Map(labels.map((l) => [l.name.toLowerCase(), l.name]));
      return wanted.map((w) => names.get(w.toLowerCase())).filter((n): n is string => !!n);
    } catch {
      return [];
    }
  }

  private isStatusLabel(label: string): boolean {
    return [...this.cfg.github.inProgressStatuses, ...this.cfg.github.reviewStatuses].some((s) => same(s, label));
  }

  private toTicket(issue: GhIssue, fetchedAt: string, checkouts: Map<string, string>, me: string): Ticket {
    const repo = repoOf(issue);
    const labels = labelNames(issue);
    const rule = this.cfg.github.repos.find((r) => same(r.key, repo))?.repo ?? null;
    const description = issue.body?.trim() ?? '';
    return {
      key: `${repo}#${issue.number}`,
      source: 'github',
      summary: issue.title || `${repo}#${issue.number}`,
      description: description || null,
      type: labels.find((l) => !this.isStatusLabel(l)) ?? null,
      status: issue.state === 'closed' ? 'Closed' : (labels.find((l) => this.isStatusLabel(l)) ?? 'Open'),
      phase: null,
      points: null,
      url: issue.html_url ?? null,
      assignees: (issue.assignees ?? []).map((a) => a.login),
      assignedToMe: (issue.assignees ?? []).some((a) => same(a.login, me)),
      repo: rule ? expandPath(rule.path) : (checkouts.get(repo.toLowerCase()) ?? null),
      fetchedAt,
    };
  }

  private async checkouts(): Promise<Map<string, string>> {
    if (this.checkoutCache && Date.now() - this.checkoutCache.at < CHECKOUTS_TTL_MS) return this.checkoutCache.map;
    const map = await this.findCheckouts().catch(() => new Map<string, string>());
    this.checkoutCache = { at: Date.now(), map };
    return map;
  }

  /** One REST call. A token GitHub refuses is read again once, in case the user connected again since. */
  private async api<T = unknown>(path: string, init: { method?: string; body?: unknown } = {}): Promise<T> {
    const method = init.method ?? 'GET';
    const url = `${this.cfg.github.apiUrl.replace(/\/+$/, '')}${path}`;
    for (const retry of [false, true]) {
      this.token ??= this.auth.token();
      if (!this.token) throw new NeedsLoginError(null, GITHUB_LOGIN_HINT);
      const res = await this.fetchFn(url, {
        method,
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${this.token}`,
          'x-github-api-version': '2022-11-28',
          ...(init.body !== undefined ? { 'content-type': 'application/json' } : {}),
        },
        ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}),
      });
      if (res.status === 401) {
        this.token = null;
        if (!retry) continue;
        throw new NeedsLoginError(null, GITHUB_LOGIN_HINT);
      }
      if (!res.ok) throw new Error(await refusal(res, method, path));
      if (res.status === 204) return undefined as T;
      return (await res.json()) as T;
    }
    throw new NeedsLoginError(null, GITHUB_LOGIN_HINT);
  }
}

/** Local checkouts of GitHub repos, by lowercased owner/repo, read from each repo's origin remote. */
export async function findCheckouts(cfg: Config): Promise<Map<string, string>> {
  const repos = await listRepos(cfg);
  const found = await Promise.all(
    repos.map(async (r) => {
      try {
        const { stdout } = await run('git', ['remote', 'get-url', 'origin'], { cwd: r.path, timeoutMs: 5_000 });
        const name = githubRepoOf(stdout, cfg.github.host);
        return name ? ([name.toLowerCase(), r.path] as const) : null;
      } catch {
        return null;
      }
    }),
  );
  const map = new Map<string, string>();
  for (const pair of found) if (pair && !map.has(pair[0])) map.set(pair[0], pair[1]);
  return map;
}

function repoOf(issue: GhIssue): string {
  return issue.repository?.full_name ?? /\/repos\/([^/]+\/[^/]+)$/.exec(issue.repository_url ?? '')?.[1] ?? '';
}

export function assigneeQualifiers({ mine, unassigned }: Omit<TicketQuery, 'text'>, me: string): string[] {
  if (mine) return unassigned ? [`assignee:${me}`, 'no:assignee'] : [`assignee:${me}`];
  return unassigned ? ['no:assignee'] : [''];
}

/** Search queries for open issues in these repos, short enough for GitHub's query limit. */
export function githubIssueQueries(repos: string[]): string[] {
  const queries: string[] = [];
  let batch: string[] = [];
  let length = 'is:issue is:open'.length;
  for (const repo of repos) {
    const piece = ` repo:${repo}`;
    if (batch.length && length + piece.length > 220) {
      queries.push(`is:issue is:open${batch.join('')}`);
      batch = [];
      length = 'is:issue is:open'.length;
    }
    batch.push(piece);
    length += piece.length;
  }
  if (batch.length) queries.push(`is:issue is:open${batch.join('')}`);
  return queries;
}

function automationIssue(i: GhIssue, repo: string): { key: string; title: string; body: string; labels: string[]; assignees: string[] } {
  return {
    key: `${repoOf(i) || repo}#${i.number}`,
    title: i.title ?? '',
    body: i.body ?? '',
    labels: labelNames(i),
    assignees: (i.assignees ?? []).map((a) => a.login),
  };
}

function labelNames(issue: GhIssue): string[] {
  return (issue.labels ?? []).map((l) => (typeof l === 'string' ? l : (l.name ?? ''))).filter(Boolean);
}

function same(a: string, b: string): boolean {
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

async function refusal(res: Response, method: string, path: string): Promise<string> {
  let message = '';
  try {
    message = ((await res.json()) as { message?: string }).message ?? '';
  } catch {
    // No JSON body.
  }
  const what = `${method} ${path.split('?')[0]}`;
  if (res.status === 404) return `GitHub could not find ${what}, or this account cannot see it.`;
  if ((res.status === 403 || res.status === 429) && /rate limit/i.test(message)) {
    return `GitHub's rate limit is used up. It resets ${resetsIn(res.headers)}. (${what})`;
  }
  return `GitHub refused ${what} (${res.status})${message ? `: ${message}` : ''}.`;
}

function resetsIn(headers: Headers): string {
  const retryAfter = Number(headers.get('retry-after'));
  const resetAt = Number(headers.get('x-ratelimit-reset'));
  const waitMs = retryAfter > 0 ? retryAfter * 1000 : resetAt > 0 ? resetAt * 1000 - Date.now() : NaN;
  if (Number.isNaN(waitMs)) return 'within the hour';
  const minutes = Math.ceil(waitMs / 60_000);
  return minutes <= 1 ? 'within a minute' : `in about ${minutes} minutes`;
}
