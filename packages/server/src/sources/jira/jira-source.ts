import type { IssueType, Ticket, TicketQuery, TrackerProject } from '../../protocol.js';
import { expandPath, type Config } from '../../config.js';
import { McpClient } from '../mcp-client.js';
import type { BriefContext, TicketDetail } from '../work-source.js';
import type { MadeTicket, NewTicket, TrackerSource } from '../tracker.js';
import { buildJiraBrief } from './brief.js';
import { jiraAuth, jiraRedirectUri } from './connect.js';

const REQUIRED_TOOLS = [
  'getAccessibleAtlassianResources',
  'searchJiraIssuesUsingJql',
  'getJiraIssue',
  'getTransitionsForJiraIssue',
  'transitionJiraIssue',
  'addCommentToJiraIssue',
];

interface JiraIssue {
  key: string;
  fields: Record<string, unknown>;
}

interface Site {
  cloudId: string;
  url: string;
}

export class JiraSource implements TrackerSource {
  readonly id = 'jira';
  readonly name = 'Jira';
  private readonly mcp: McpClient;
  private site: Site | null = null;

  constructor(private readonly cfg: Config) {
    this.mcp = new McpClient({
      url: cfg.jira.mcpUrl,
      headers: {},
      redirectUri: jiraRedirectUri(cfg),
      label: 'Jira',
    });
  }

  async healthCheck(): Promise<void> {
    const tools = await this.mcp.listToolNames();
    const missing = REQUIRED_TOOLS.filter((t) => !tools.includes(t));
    if (missing.length) throw new Error(`The Atlassian MCP server is missing ${missing.join(', ')}.`);
  }

  async list(): Promise<Ticket[]> {
    const { cloudId, url } = await this.resolveSite();
    const result = await this.json<{ issues?: JiraIssue[] }>('searchJiraIssuesUsingJql', {
      cloudId,
      jql: this.query(),
      maxResults: Math.min(Math.max(this.cfg.jira.limit, 1), 100),
      fields: ['summary', 'status', 'issuetype', 'project', 'assignee', 'description', ...this.cfg.jira.pointsFields],
      responseContentFormat: 'markdown',
    });
    const fetchedAt = new Date().toISOString();
    const me = await this.myAccountId().catch(() => null);
    return (result.issues ?? []).map((issue) => this.toTicket(issue, url, fetchedAt, me));
  }

  async searchTickets(query: TicketQuery): Promise<Ticket[]> {
    const projects = this.cfg.jira.projects.map((p) => p.key);
    const jql = searchQuery(query, projects);
    if (!jql) return [];
    const { cloudId, url } = await this.resolveSite();
    const result = await this.json<{ issues?: JiraIssue[] }>('searchJiraIssuesUsingJql', {
      cloudId,
      jql,
      maxResults: 50,
      fields: ['summary', 'status', 'issuetype', 'project', 'assignee', 'description', ...this.cfg.jira.pointsFields],
      responseContentFormat: 'markdown',
    });
    const fetchedAt = new Date().toISOString();
    const me = await this.myAccountId().catch(() => null);
    const found = (result.issues ?? []).map((issue) => this.toTicket(issue, url, fetchedAt, me));
    const key = query.text.trim().toUpperCase();
    if (!isIssueKey(key) || (projects.length && !projects.includes(key.replace(/-\d+$/, '')))) return found;
    // Looked up on its own (a missing key fails a JQL query), and left out when it is done, like the words search.
    const issue = await this.json<JiraIssue>('getJiraIssue', {
      cloudId,
      issueIdOrKey: key,
      fields: ['summary', 'status', 'issuetype', 'project', 'assignee', 'description', ...this.cfg.jira.pointsFields],
      responseContentFormat: 'markdown',
    }).catch(() => null);
    const category = (issue?.fields['status'] as { statusCategory?: { key?: string } } | undefined)?.statusCategory?.key;
    const byKey = issue && category !== 'done' ? this.toTicket(issue, url, fetchedAt, me) : null;
    return byKey ? [byKey, ...found.filter((t) => t.key !== byKey.key)] : found;
  }

  async get(key: string): Promise<TicketDetail> {
    const { cloudId, url } = await this.resolveSite();
    const issue = await this.json<JiraIssue>('getJiraIssue', {
      cloudId,
      issueIdOrKey: key,
      fields: ['summary', 'status', 'issuetype', 'project', 'assignee', 'description', 'comment', ...this.cfg.jira.pointsFields],
      responseContentFormat: 'markdown',
    });
    const ticket = this.toTicket(issue, url, new Date().toISOString(), await this.myAccountId().catch(() => null));
    const comments = commentsOf(issue);
    const body = [
      ticket.description ? `### Description\n\n${ticket.description}` : '',
      comments.length ? `### Comments\n\n${comments.map((c) => `**${c.author}:** ${c.body}`).join('\n\n')}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    return { ticket, body, pullRequestUrls: [] };
  }

  async isFinished(key: string): Promise<boolean> {
    const { cloudId } = await this.resolveSite();
    const issue = await this.json<JiraIssue>('getJiraIssue', { cloudId, issueIdOrKey: key, fields: ['status'] });
    const status = issue.fields['status'] as { statusCategory?: { key?: string } } | undefined;
    return status?.statusCategory?.key === 'done';
  }

  brief(detail: TicketDetail, ctx: BriefContext): string {
    return buildJiraBrief(this.cfg, { detail, ...ctx });
  }

  async markInProgress(key: string): Promise<void> {
    await this.transition(key, await this.findTransition(key, this.statuses(key, 'inProgressStatuses')));
  }

  async markDone(key: string, opts: { prUrl: string | null; summary: string | null }): Promise<void> {
    const { cloudId } = await this.resolveSite();
    const toReview = await this.findTransition(key, this.statuses(key, 'reviewStatuses'));
    const lines = [opts.prUrl ? `Pull request: ${opts.prUrl}` : '', opts.summary ?? ''].filter(Boolean);
    if (lines.length) {
      await this.mcp.callText('addCommentToJiraIssue', {
        cloudId,
        issueIdOrKey: key,
        commentBody: lines.join('\n\n'),
        contentFormat: 'markdown',
      });
    }
    await this.transition(key, toReview);
  }

  workerTools(): McpClient | null {
    return this.cfg.jira.enabled && jiraAuth(this.cfg).hasTokens() ? this.mcp : null;
  }

  async close(): Promise<void> {
    await this.mcp.close();
  }

  async reset(): Promise<void> {
    this.site = null;
    this.accountId = null;
    await this.mcp.close();
  }

  async siteUrl(): Promise<string | null> {
    try {
      return (await this.resolveSite()).url;
    } catch {
      return null;
    }
  }

  /** Every project this account can see. Jira returns at most 50 per call, so the rest are read page by page. */
  async searchProjects(search: string): Promise<TrackerProject[]> {
    const { cloudId } = await this.resolveSite();
    const q = search.trim();
    const found: TrackerProject[] = [];
    const seen = new Set<string>();
    for (let startAt = 0, page = 0; page < 40; page++) {
      const result = await this.json<{
        values?: Array<{ key?: string; name?: string }>;
        isLast?: boolean;
        total?: number;
      }>('getVisibleJiraProjects', {
        cloudId,
        maxResults: 50,
        startAt,
        ...(q ? { searchString: q } : {}),
      });
      const values = result.values ?? [];
      let added = 0;
      for (const project of values) {
        if (!project.key) continue;
        const id = project.key.toLowerCase();
        if (seen.has(id)) continue;
        seen.add(id);
        added++;
        found.push({ key: project.key, name: project.name || project.key });
      }
      startAt += values.length;
      const last = result.isLast === true || (result.isLast == null && values.length < 50);
      if (!values.length || added === 0 || last) break;
      if (typeof result.total === 'number' && startAt >= result.total) break;
    }
    return found;
  }

  /** The types a new ticket in this project can have. Sub-tasks need a parent, so they are left out. */
  async issueTypes(projectKey: string): Promise<IssueType[]> {
    const { cloudId } = await this.resolveSite();
    const result = await this.json<{ issueTypes?: Array<{ id: string; name: string; subtask?: boolean }> }>(
      'getJiraProjectIssueTypesMetadata',
      { cloudId, projectIdOrKey: projectKey, maxResults: 100 },
    );
    return (result.issueTypes ?? []).filter((t) => !t.subtask).map((t) => ({ id: t.id, name: t.name }));
  }

  /**
   * Creates a ticket assigned to whoever the office is signed in as, so it
   * lands on their board. The description is sent as Markdown. Jira takes
   * any label, so a required one simply goes with the draft's.
   */
  async createIssue(input: NewTicket): Promise<MadeTicket> {
    const { cloudId, url } = await this.resolveSite();
    const additional: Record<string, unknown> = {};
    const labels = [...new Set([...input.labels, ...(input.required ?? [])])];
    if (labels.length) additional['labels'] = labels;
    if (input.priority) additional['priority'] = { name: input.priority };
    // Read leniently: once Jira has made the ticket, failing to read its key
    // would leave the idea in Ready and invite a second, duplicate ticket.
    const text = await this.mcp.callText('createJiraIssue', {
      cloudId,
      projectKey: input.project,
      issueTypeName: input.issueType,
      summary: input.summary,
      description: input.description,
      contentFormat: 'markdown',
      assignee_account_id: await this.myAccountId(),
      ...(Object.keys(additional).length ? { additional_fields: additional } : {}),
    });
    const key = createdKey(text, input.project);
    if (!key) throw new Error('Jira did not say which ticket it created. Check Jira before trying again.');
    return { key, url: `${url.replace(/\/+$/, '')}/browse/${key}` };
  }

  private accountId: string | null = null;

  private async myAccountId(): Promise<string> {
    if (this.accountId) return this.accountId;
    const me = await this.json<{ account_id?: string; accountId?: string }>('atlassianUserInfo', {});
    const id = me.account_id ?? me.accountId;
    if (!id) throw new Error('Could not tell which Jira user is signed in, so the ticket could not be assigned.');
    this.accountId = id;
    return id;
  }

  private statuses(key: string, which: 'inProgressStatuses' | 'reviewStatuses'): string[] {
    const project = this.cfg.jira.projects.find((p) => key.startsWith(`${p.key}-`));
    return project?.[which] ?? this.cfg.jira[which];
  }

  private async findTransition(key: string, statusNames: string[]): Promise<string> {
    const { cloudId } = await this.resolveSite();
    const { transitions = [] } = await this.json<{
      transitions?: Array<{ id: string; name: string; to?: { name?: string } }>;
    }>('getTransitionsForJiraIssue', { cloudId, issueIdOrKey: key });

    const norm = (s: string | undefined) => s?.trim().toLowerCase();
    const match = statusNames
      .map((name) => transitions.find((t) => norm(t.to?.name) === norm(name)) ?? transitions.find((t) => norm(t.name) === norm(name)))
      .find(Boolean);
    if (!match) {
      const options = transitions.map((t) => t.to?.name ?? t.name).join(', ');
      throw new Error(`${key} has no move to ${statusNames.join(' or ')}. Its workflow offers: ${options || 'nothing'}.`);
    }
    return match.id;
  }

  private async transition(key: string, id: string): Promise<void> {
    const { cloudId } = await this.resolveSite();
    await this.mcp.callText('transitionJiraIssue', { cloudId, issueIdOrKey: key, transition: { id } });
  }

  query(): string {
    return this.cfg.jira.jql?.trim() || this.defaultQuery();
  }

  defaultQuery(): string {
    const keys = this.cfg.jira.projects.map((p) => p.key);
    const scope = keys.length ? `project in (${keys.join(', ')}) AND ` : '';
    return `${scope}assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC`;
  }

  private async resolveSite(): Promise<Site> {
    if (this.site) return this.site;
    const sites = await this.json<Array<{ id: string; url: string; scopes?: string[] }>>(
      'getAccessibleAtlassianResources',
      {},
    );
    const jiraSites = sites.filter((s) => s.scopes?.some((scope) => scope.includes('jira')));
    const chosen =
      sites.find((s) => s.id === this.cfg.jira.cloudId) ?? (this.cfg.jira.cloudId ? undefined : (jiraSites[0] ?? sites[0]));
    if (!chosen) throw new Error(`Jira site ${this.cfg.jira.cloudId ?? ''} is not one this account can reach.`);
    this.site = { cloudId: chosen.id, url: chosen.url };
    return this.site;
  }

  private toTicket(issue: JiraIssue, siteUrl: string, fetchedAt: string, me: string | null): Ticket {
    const f = issue.fields;
    const project = nested(f['project'], 'key');
    const rule = this.cfg.jira.projects.find((p) => p.key === project)?.repo ?? null;
    const description = typeof f['description'] === 'string' ? f['description'].trim() : '';
    const assignee = nested(f['assignee'], 'displayName');
    const assigneeId = nested(f['assignee'], 'accountId');
    return {
      key: issue.key,
      source: 'jira',
      summary: typeof f['summary'] === 'string' ? f['summary'] : issue.key,
      description: description || null,
      type: nested(f['issuetype'], 'name'),
      status: nested(f['status'], 'name'),
      phase: null,
      points: this.points(f),
      url: `${siteUrl.replace(/\/+$/, '')}/browse/${issue.key}`,
      assignees: assignee ? [assignee] : [],
      assignedToMe: !assignee && !assigneeId ? false : me && assigneeId ? assigneeId === me : null,
      repo: rule ? expandPath(rule.path) : null,
      fetchedAt,
    };
  }

  private points(fields: Record<string, unknown>): number | null {
    for (const id of this.cfg.jira.pointsFields) {
      const v = fields[id];
      if (typeof v === 'number') return v;
    }
    return null;
  }

  private async json<T>(tool: string, args: Record<string, unknown>): Promise<T> {
    const text = await this.mcp.callText(tool, args);
    try {
      return JSON.parse(text) as T;
    } catch {
      throw new Error(`Jira tool ${tool} answered with something other than JSON: ${text.slice(0, 200)}`);
    }
  }
}

function nested(value: unknown, key: string): string | null {
  if (!value || typeof value !== 'object') return null;
  const v = (value as Record<string, unknown>)[key];
  return typeof v === 'string' ? v : null;
}

function commentsOf(issue: JiraIssue): Array<{ author: string; body: string }> {
  const comment = issue.fields['comment'] as { comments?: unknown[] } | undefined;
  return (comment?.comments ?? []).flatMap((c) => {
    const rec = c as Record<string, unknown>;
    const body = typeof rec['body'] === 'string' ? rec['body'].trim() : '';
    if (!body) return [];
    return [{ author: nested(rec['author'], 'displayName') ?? 'someone', body }];
  });
}

/** The new ticket's key from createJiraIssue's answer: its JSON `key`, or a key for that project in the text. */
export function createdKey(text: string, project: string): string | null {
  try {
    const parsed = JSON.parse(text) as { key?: unknown };
    if (typeof parsed.key === 'string') return parsed.key;
  } catch {
    // Not JSON; look for the key in the words.
  }
  const match = new RegExp(`\\b${project}-\\d+\\b`).exec(text);
  return match ? match[0] : null;
}

/**
 * Open issues in the chosen projects whose text and assignee match. A key such
 * as AUTH-142 is looked up on its own: in JQL a key that does not exist fails
 * the whole query.
 */
export function searchQuery({ text, mine, unassigned }: TicketQuery, projects: string[]): string | null {
  const words = text.trim();
  if (!words && !projects.length) return null;
  const clauses = [
    projects.length ? `project in (${projects.join(', ')})` : '',
    assigneeClause(mine, unassigned),
    words ? `text ~ "${words.replace(/[\\"]/g, '\\$&')}"` : '',
    'statusCategory != Done',
  ];
  return `${clauses.filter(Boolean).join(' AND ')} ORDER BY updated DESC`;
}

function assigneeClause(mine: boolean, unassigned: boolean): string {
  if (mine) return unassigned ? '(assignee = currentUser() OR assignee is EMPTY)' : 'assignee = currentUser()';
  return unassigned ? 'assignee is EMPTY' : '';
}

/** Whether what was typed is an issue key, such as AUTH-142. */
export function isIssueKey(search: string): boolean {
  return /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(search.trim());
}
