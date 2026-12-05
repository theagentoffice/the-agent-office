import { fitsAssignment, type IssueType, type Ticket, type TicketQuery, type TrackerProject } from '../../protocol.js';
import { expandPath, type Config } from '../../config.js';
import { McpClient } from '../mcp-client.js';
import { findPullRequestUrl, type BriefContext, type TicketDetail } from '../work-source.js';
import type { MadeTicket, NewTicket, TrackerSource } from '../tracker.js';
import { buildLinearBrief } from './brief.js';
import { linearAuth, linearRedirectUri } from './connect.js';

const REQUIRED_TOOLS = ['list_issues', 'get_issue', 'save_issue', 'list_issue_statuses', 'save_comment', 'list_teams'];

/** Linear's open state types. Completed, canceled and duplicate issues stay off the board. */
const OPEN_STATE_TYPES = ['triage', 'backlog', 'unstarted', 'started'];
/** Search finds issues in every state; these are the finished ones it leaves out. */
const CLOSED_STATE_TYPES = ['completed', 'canceled'];

const SEARCH_LIMIT = 50;
const SEARCH_PAGES = 4;

const LIST_FIELDS = ['id', 'title', 'description', 'status', 'statusType', 'estimate', 'url', 'assignee', 'labels', 'updatedAt'];

/** Linear has no issue types, so every new ticket is one kind. */
const ISSUE: IssueType = { id: 'issue', name: 'Issue' };

/** Draft priorities, in Linear's words or Jira's, as Linear's numbers: 1 Urgent, 2 High, 3 Medium, 4 Low. */
const PRIORITY: Record<string, number> = { highest: 1, urgent: 1, high: 2, medium: 3, low: 4, lowest: 4 };

interface LinearPage {
  issues?: LinearIssue[];
  hasNextPage?: boolean;
  cursor?: string | null;
  nextCursor?: string | null;
  pageInfo?: { hasNextPage?: boolean; endCursor?: string | null };
}

interface LinearIssue {
  id: string;
  title?: string;
  description?: string | null;
  status?: string | null;
  statusType?: string | null;
  estimate?: number | null;
  url?: string | null;
  assignee?: string | null;
  labels?: string[];
  updatedAt?: string;
  attachments?: Array<{ url?: string | null }>;
}

/**
 * Linear, read and updated through Linear's own MCP server, which signs in
 * with OAuth and dynamic client registration like Atlassian's.
 *
 * Issue keys are Linear's identifiers, e.g. ENG-123, whose prefix is the team
 * key. Linear's tools take identifiers and names, not just ids, so statuses
 * and teams are passed by name.
 */
export class LinearSource implements TrackerSource {
  readonly id = 'linear';
  readonly name = 'Linear';
  private readonly mcp: McpClient;
  private workspace: string | null = null;
  private me: string[] | null = null;

  constructor(private readonly cfg: Config) {
    this.mcp = new McpClient({
      url: cfg.linear.mcpUrl,
      headers: {},
      redirectUri: linearRedirectUri(cfg),
      label: 'Linear',
    });
  }

  async healthCheck(): Promise<void> {
    const tools = await this.mcp.listToolNames();
    const missing = REQUIRED_TOOLS.filter((t) => !tools.includes(t));
    if (missing.length) throw new Error(`The Linear MCP server is missing ${missing.join(', ')}.`);
  }

  /**
   * Open issues assigned to the user, one call per open state type: Linear filters
   * on one state at a time, and asking for everything would fill the limit
   * with finished work.
   */
  async list(): Promise<Ticket[]> {
    const limit = Math.min(Math.max(this.cfg.linear.limit, 1), 250);
    const pages = await Promise.all(
      OPEN_STATE_TYPES.map((state) =>
        this.json<{ issues?: LinearIssue[] }>('list_issues', { assignee: 'me', state, limit, orderBy: 'updatedAt', fields: LIST_FIELDS }),
      ),
    );
    const teams = this.cfg.linear.teams.map((t) => t.key);
    const seen = new Set<string>();
    const fetchedAt = new Date().toISOString();
    return pages
      .flatMap((p) => p.issues ?? [])
      .filter((issue) => {
        if (seen.has(issue.id)) return false;
        seen.add(issue.id);
        return !teams.length || teams.includes(teamOf(issue.id));
      })
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
      .map((issue) => this.toTicket(issue, fetchedAt));
  }

  /** Open issues matching a key or words and the Assignment boxes. */
  async searchTickets(query: TicketQuery): Promise<Ticket[]> {
    const text = query.text.trim();
    const fetchedAt = new Date().toISOString();
    const me = await this.myNames();
    const isOpen = (issue: LinearIssue): boolean => !CLOSED_STATE_TYPES.includes(issue.statusType ?? '');
    const fits = (issue: LinearIssue): boolean => isOpen(issue) && fitsAssignment(this.toTicket(issue, fetchedAt, me), query);
    const words = text ? { query: text } : {};
    const [mine, rest, byKey] = await Promise.all([
      query.mine ? this.searchPages({ ...words, assignee: 'me' }, isOpen) : [],
      !query.mine || query.unassigned ? this.searchPages(words, fits) : [],
      /^[A-Za-z][A-Za-z0-9]*-\d+$/.test(text) ? this.json<LinearIssue>('get_issue', { id: text.toUpperCase() }).catch(() => null) : null,
    ]);
    const found = new Map([...mine, ...rest].filter((i) => i.id !== byKey?.id).map((i) => [i.id, i]));
    const open = [...found.values()]
      .sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? ''))
      .slice(0, SEARCH_LIMIT)
      .map((issue) => this.toTicket(issue, fetchedAt, me));
    return byKey && isOpen(byKey) ? [this.toTicket(byKey, fetchedAt, me), ...open] : open;
  }

  private async searchPages(args: Record<string, unknown>, wanted: (issue: LinearIssue) => boolean): Promise<LinearIssue[]> {
    const found: LinearIssue[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < SEARCH_PAGES && found.length < SEARCH_LIMIT; page++) {
      const result: LinearPage | null = await this.json<LinearPage>('list_issues', {
        ...args,
        limit: 250,
        orderBy: 'updatedAt',
        fields: LIST_FIELDS,
        ...(cursor ? { cursor } : {}),
      }).catch((err: unknown) => {
        if (page === 0) throw err;
        return null;
      });
      if (!result) break;
      found.push(...(result.issues ?? []).filter(wanted));
      cursor = nextCursor(result);
      if (!cursor) break;
    }
    return found;
  }

  async get(key: string): Promise<TicketDetail> {
    const [issue, comments] = await Promise.all([
      this.json<LinearIssue>('get_issue', { id: key }),
      this.json<{ comments?: unknown[] }>('list_comments', { issueId: key, orderBy: 'createdAt', limit: 50 }).catch(() => ({
        comments: [],
      })),
    ]);
    const ticket = this.toTicket(issue, new Date().toISOString());
    const said = commentsOf(comments.comments ?? []);
    const body = [
      ticket.description ? `### Description\n\n${ticket.description}` : '',
      said.length ? `### Comments\n\n${said.map((c) => `**${c.author}:** ${c.body}`).join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    const pullRequestUrls = (issue.attachments ?? [])
      .map((a) => (a.url ? findPullRequestUrl(a.url) : null))
      .filter((u): u is string => !!u);
    return { ticket, body, pullRequestUrls };
  }

  async isFinished(key: string): Promise<boolean> {
    const issue = await this.json<LinearIssue>('get_issue', { id: key });
    return CLOSED_STATE_TYPES.includes(issue.statusType ?? '');
  }

  brief(detail: TicketDetail, ctx: BriefContext): string {
    return buildLinearBrief(this.cfg, { detail, ...ctx });
  }

  async markInProgress(key: string): Promise<void> {
    const state = await this.findStatus(key, this.statuses(key, 'inProgressStatuses'));
    await this.mcp.callText('save_issue', { id: key, state });
  }

  async markDone(key: string, opts: { prUrl: string | null; summary: string | null }): Promise<void> {
    const state = await this.findStatus(key, this.statuses(key, 'reviewStatuses'));
    const lines = [opts.prUrl ? `Pull request: ${opts.prUrl}` : '', opts.summary ?? ''].filter(Boolean);
    if (lines.length) await this.mcp.callText('save_comment', { issueId: key, body: lines.join('\n\n') });
    await this.mcp.callText('save_issue', {
      id: key,
      state,
      ...(opts.prUrl ? { links: [{ url: opts.prUrl, title: 'Pull request' }] } : {}),
    });
  }

  workerTools(): McpClient | null {
    return this.cfg.linear.enabled && linearAuth(this.cfg).hasTokens() ? this.mcp : null;
  }

  /** Teams, which is what a Linear issue belongs to and is mapped to a repo by. */
  async searchProjects(search: string): Promise<TrackerProject[]> {
    const result = await this.json<{ teams?: Array<{ key: string; name: string }> }>('list_teams', {
      limit: 50,
      ...(search.trim() ? { query: search.trim() } : {}),
    });
    return (result.teams ?? []).map((t) => ({ key: t.key, name: t.name }));
  }

  async issueTypes(_team: string): Promise<IssueType[]> {
    return [ISSUE];
  }

  /**
   * Creates an issue in the team, assigned to whoever the office is signed in
   * as. Linear only takes labels the team already has, so draft labels it
   * does not know are left off rather than failing the ticket, and a
   * required one it does not have is reported back.
   */
  async createIssue(input: NewTicket): Promise<MadeTicket> {
    const required = input.required ?? [];
    const wanted = [...new Set([...input.labels, ...required])];
    const labels = wanted.length ? await this.knownLabels(input.project, wanted) : [];
    const unlabelled = required.filter((r) => !labels.some((l) => l.toLowerCase() === r.toLowerCase()));
    const priority = input.priority ? PRIORITY[input.priority.trim().toLowerCase()] : undefined;
    // Read leniently: once Linear has made the issue, failing to read its key
    // would leave the idea in Ready and invite a second, duplicate ticket.
    const text = await this.mcp.callText('save_issue', {
      team: input.project,
      title: input.summary,
      description: input.description,
      assignee: 'me',
      ...(priority ? { priority } : {}),
      ...(labels.length ? { labels } : {}),
    });
    const made = createdIssue(text, input.project);
    if (!made) throw new Error('Linear did not say which issue it created. Check Linear before trying again.');
    return { key: made.key, url: made.url ?? (await this.issueUrl(made.key)), ...(unlabelled.length ? { unlabelled } : {}) };
  }

  async workspaceUrl(): Promise<string | null> {
    if (this.workspace) return this.workspace;
    try {
      this.workspace = (await this.json<{ url?: string }>('get_workspace', {})).url ?? null;
    } catch {
      return null;
    }
    return this.workspace;
  }

  async reset(): Promise<void> {
    this.workspace = null;
    this.me = null;
    await this.mcp.close();
  }

  async close(): Promise<void> {
    await this.mcp.close();
  }

  private statuses(key: string, which: 'inProgressStatuses' | 'reviewStatuses'): string[] {
    const team = this.cfg.linear.teams.find((t) => t.key === teamOf(key));
    return team?.[which] ?? this.cfg.linear[which];
  }

  /** The first of the wanted status names the issue's team has, as the team spells it. */
  private async findStatus(key: string, names: string[]): Promise<string> {
    const statuses = await this.json<Array<{ name: string; type?: string }>>('list_issue_statuses', { team: teamOf(key) });
    const norm = (s: string) => s.trim().toLowerCase();
    const match = names.map((n) => statuses.find((s) => norm(s.name) === norm(n))).find(Boolean);
    if (!match) {
      throw new Error(`${key} has no ${names.join(' or ')} status. Its team has: ${statuses.map((s) => s.name).join(', ') || 'nothing'}.`);
    }
    return match.name;
  }

  private async myNames(): Promise<string[]> {
    if (this.me) return this.me;
    const user = await this.json<Record<string, unknown>>('get_user', { query: 'me' }).catch(() => null);
    const names = ['name', 'displayName', 'email'].map((k) => user?.[k]).filter((v): v is string => typeof v === 'string');
    if (names.length) this.me = names;
    return names;
  }

  private async knownLabels(team: string, wanted: string[]): Promise<string[]> {
    try {
      const result = await this.json<{ labels?: Array<{ name: string }> }>('list_issue_labels', { team, limit: 250 });
      const names = new Map((result.labels ?? []).map((l) => [l.name.toLowerCase(), l.name]));
      return wanted.map((w) => names.get(w.toLowerCase())).filter((n): n is string => !!n);
    } catch {
      return [];
    }
  }

  private async issueUrl(key: string): Promise<string> {
    const issue = await this.json<LinearIssue>('get_issue', { id: key }).catch(() => null);
    if (issue?.url) return issue.url;
    const workspace = await this.workspaceUrl();
    return workspace ? `${workspace.replace(/\/+$/, '')}/issue/${key}` : '';
  }

  private toTicket(issue: LinearIssue, fetchedAt: string, me: string[] = []): Ticket {
    const rule = this.cfg.linear.teams.find((t) => t.key === teamOf(issue.id))?.repo ?? null;
    const description = typeof issue.description === 'string' ? issue.description.trim() : '';
    return {
      key: issue.id,
      source: 'linear',
      summary: issue.title || issue.id,
      description: description || null,
      type: issue.labels?.[0] ?? null,
      status: issue.status ?? null,
      phase: null,
      points: typeof issue.estimate === 'number' ? issue.estimate : null,
      url: issue.url ?? null,
      assignees: issue.assignee ? [issue.assignee] : [],
      assignedToMe: !issue.assignee ? false : me.length ? me.includes(issue.assignee) : null,
      repo: rule ? expandPath(rule.path) : null,
      fetchedAt,
    };
  }

  private async json<T>(tool: string, args: Record<string, unknown>): Promise<T> {
    const text = await this.mcp.callText(tool, args);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`Linear tool ${tool} answered with something other than JSON: ${text.slice(0, 200)}`);
    }
  }
}

function nextCursor(page: LinearPage): string | null {
  if (page.pageInfo) return page.pageInfo.hasNextPage === false ? null : (page.pageInfo.endCursor ?? null);
  return page.hasNextPage === false ? null : (page.cursor ?? page.nextCursor ?? null);
}

/** The team key in an issue identifier: ENG for ENG-123. */
export function teamOf(key: string): string {
  return key.replace(/-\d+$/, '').toUpperCase();
}

function commentsOf(raw: unknown[]): Array<{ author: string; body: string }> {
  return raw.flatMap((c) => {
    const rec = (c ?? {}) as Record<string, unknown>;
    const body = typeof rec['body'] === 'string' ? rec['body'].trim() : '';
    if (!body) return [];
    return [{ author: personName(rec['author'] ?? rec['user'] ?? rec['createdBy']) ?? 'someone', body }];
  });
}

function personName(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (!value || typeof value !== 'object') return null;
  const rec = value as Record<string, unknown>;
  for (const k of ['displayName', 'name', 'email']) if (typeof rec[k] === 'string') return rec[k] as string;
  return null;
}

/** The new issue's identifier and link from save_issue's answer, or a key for that team in the text. */
export function createdIssue(text: string, team: string): { key: string; url: string | null } | null {
  try {
    const parsed = JSON.parse(text) as { id?: unknown; identifier?: unknown; url?: unknown };
    const key = [parsed.identifier, parsed.id].find((k): k is string => typeof k === 'string' && /^[A-Z][A-Z0-9_]*-\d+$/.test(k));
    if (key) return { key, url: typeof parsed.url === 'string' ? parsed.url : null };
  } catch {
    // Not JSON; look for the key in the words.
  }
  const match = new RegExp(`\\b${team}-\\d+\\b`).exec(text);
  return match ? { key: match[0], url: null } : null;
}
