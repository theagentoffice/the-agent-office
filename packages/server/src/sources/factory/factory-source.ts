import { fitsAssignment, type Ticket, type TicketQuery } from '../../protocol.js';
import { resolveRepo, type Config } from '../../config.js';
import type { BriefContext, TicketDetail, WorkSource } from '../work-source.js';
import { buildBrief } from './brief.js';
import { McpClient, NeedsLoginError } from '../mcp-client.js';
import type { WorkerToolProvider } from '../mcp-proxy.js';
import { hostOf } from '../fetch-error.js';
import { factoryRedirectUri } from './connect.js';
import {
  createdWorkOrderKey,
  parseCurrentUser,
  parseFirstUserEmail,
  parseProjectList,
  parseWorkOrderDetail,
  parseWorkOrderList,
  ticketNumber,
  workOrderUrl,
  type FactoryProject,
} from './work-orders.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A work order to make: 8090's own type and priority names, in any case. */
export interface NewWorkOrder {
  title: string;
  description: string;
  type: string | null;
  priority: string | null;
}
/** The organization connection's own project tools, which workers don't get. */
const PROJECT_TOOLS = new Set(['list_projects', 'switch_project']);

/** Caps a project-wide read at 1,000 work orders per poll. */
const MAX_PAGES = 10;

/**
 * 8090 Software Factory, reached through its MCP server.
 *
 * Writes only ever happen from an explicit click by the user, so every mutating
 * method here is called from a REST handler and never from the poller.
 */
export class FactoryWorkSource implements WorkSource {
  readonly id = '8090';
  readonly name = '8090 Software Factory';
  private mcp: McpClient;
  private mcpUrl: string;
  private cachedUser: { name: string; email: string | null } | null = null;

  constructor(private readonly cfg: Config) {
    this.mcpUrl = cfg.factory.mcpUrl;
    this.mcp = this.newClient();
  }

  private newClient(): McpClient {
    return new McpClient({
      url: this.cfg.factory.mcpUrl,
      headers: this.cfg.factory.headers,
      redirectUri: factoryRedirectUri(this.cfg),
      bearerToken: process.env.AGENT_OFFICE_8090_TOKEN,
    });
  }

  /** 8090 scopes every web URL, and every tool call, under the project picked in Settings. */
  private projectId(): string | null {
    return this.cfg.factory.projectId;
  }

  /**
   * The organization connection starts with no project, and a call without one
   * fails, so each names it. Until one is picked the board asks for it.
   */
  private async call(tool: string, args: Record<string, unknown>): Promise<string> {
    const project = this.projectId();
    if (!project) throw new NeedsLoginError(null, 'Pick your 8090 project in Settings.');
    return this.mcp.callText(tool, { ...args, project_id: project });
  }

  host(): string | null {
    return hostOf(this.cfg.factory.mcpUrl);
  }

  async healthCheck(): Promise<void> {
    if (!this.cfg.factory.mcpUrl) throw new NeedsLoginError(null, 'Add your 8090 organization address in Settings.');
    const tools = await this.mcp.listToolNames();
    for (const required of ['list_items', 'read_item', 'edit_item', 'list_projects']) {
      if (!tools.includes(required)) {
        throw new Error(`The 8090 MCP server is missing the ${required} tool; this build needs it.`);
      }
    }
  }

  async currentUser(): Promise<{ name: string; email: string | null } | null> {
    if (this.cachedUser) return this.cachedUser;
    const text = await this.call('list_users', {});
    this.cachedUser = parseCurrentUser(text);
    return this.cachedUser;
  }

  /** The projects this sign-in can use, for the picker in Settings. */
  async listProjects(): Promise<FactoryProject[]> {
    const projects: FactoryProject[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const result = parseProjectList(await this.mcp.callText('list_projects', { page }));
      projects.push(...result.projects);
      if (!result.projects.length || page >= result.pages) break;
    }
    return projects;
  }

  /** `list_items` filters by member email or user id, not display name. */
  private async resolveAssignee(configured: string): Promise<string | null> {
    if (configured.includes('@') || UUID.test(configured)) return configured;
    const text = await this.call('list_users', { name_or_email: configured, page_size: 1 });
    return parseFirstUserEmail(text);
  }

  /**
   * A configured assignee is filtered server-side. Otherwise the list is mine
   * plus unassigned work orders: `list_items` has no "unassigned" filter, so
   * this reads the whole project and drops anything assigned to someone else.
   */
  async list(): Promise<Ticket[]> {
    const { filter } = this.cfg.factory;
    const configured = filter.assignee?.trim();

    const args = this.listArgs();
    if (configured) args['assignee'] = await this.resolveAssignee(configured);

    const fetchedAt = new Date().toISOString();
    let tickets: Ticket[];
    if (configured) {
      const pageSize = Math.min(Math.max(filter.limit, 1), 100);
      const text = await this.call('list_items', { ...args, page_size: pageSize, page: 1 });
      tickets = parseWorkOrderList(text, fetchedAt).tickets;
    } else {
      const me = (await this.currentUser())?.name ?? null;
      const all = await this.listAllPages(args, fetchedAt);
      const mine = all.filter((t) => me !== null && t.assignees.includes(me));
      const unassigned = all.filter((t) => t.assignees.length === 0);
      for (const t of mine) t.assignedToMe = true;
      for (const t of unassigned) t.assignedToMe = false;
      tickets = [...mine, ...unassigned].slice(0, Math.max(filter.limit, 1));
    }
    return this.placed(tickets);
  }

  async searchTickets(query: TicketQuery): Promise<Ticket[]> {
    const me = (await this.currentUser())?.name ?? null;
    const words = query.text.trim().toLowerCase().split(/\s+/).filter(Boolean);
    const found = (await this.listAllPages(this.listArgs(), new Date().toISOString())).filter((t) => {
      t.assignedToMe = !t.assignees.length ? false : me === null ? null : t.assignees.includes(me);
      const text = `${t.key} ${t.summary}`.toLowerCase();
      return fitsAssignment(t, query) && words.every((w) => text.includes(w));
    });
    return this.placed(found.slice(0, 50));
  }

  private listArgs(): Record<string, unknown> {
    const { filter } = this.cfg.factory;
    const args: Record<string, unknown> = { entity_type: 'work_order' };
    if (filter.statuses.length) args['status'] = filter.statuses;
    if (filter.phase) args['phase_number'] = [Number(filter.phase)];
    return args;
  }

  private placed(tickets: Ticket[]): Ticket[] {
    const repo = resolveRepo(this.cfg, this.cfg.factory.filter.project);
    for (const t of tickets) {
      t.repo = repo?.path ?? null;
      t.url = workOrderUrl(this.cfg.factory.webBaseUrl, this.projectId(), t.key);
    }
    return tickets;
  }

  private async listAllPages(args: Record<string, unknown>, fetchedAt: string): Promise<Ticket[]> {
    const tickets: Ticket[] = [];
    for (let page = 1; page <= MAX_PAGES; page++) {
      const text = await this.call('list_items', { ...args, page_size: 100, page });
      const result = parseWorkOrderList(text, fetchedAt);
      tickets.push(...result.tickets);
      if (!result.tickets.length || tickets.length >= result.total) break;
    }
    return tickets;
  }

  async get(key: string): Promise<TicketDetail> {
    const text = await this.call('read_item', { entity_type: 'work_order', id: ticketNumber(key) });
    const detail = parseWorkOrderDetail(text, new Date().toISOString());
    detail.ticket.repo = resolveRepo(this.cfg, this.cfg.factory.filter.project)?.path ?? null;
    detail.ticket.url = workOrderUrl(this.cfg.factory.webBaseUrl, this.projectId(), key);
    return detail;
  }

  brief(detail: TicketDetail, ctx: BriefContext): string {
    return buildBrief(this.cfg, { detail, ...ctx });
  }

  async markInProgress(key: string): Promise<void> {
    await this.call('edit_item', {
      entity_type: 'work_order',
      id: ticketNumber(key),
      status: 'in_progress',
    });
  }

  /**
   * 8090 rejects `link_pull_request_url` combined with any other field, so the
   * PR link, the summary comment, and the status move are three calls.
   */
  async markDone(key: string, opts: { prUrl: string | null; summary: string | null }): Promise<void> {
    const id = ticketNumber(key);

    if (opts.prUrl) {
      await this.call('edit_item', {
        entity_type: 'work_order',
        id,
        link_pull_request_url: opts.prUrl,
      });
    }
    if (opts.summary) {
      await this.call('add_comment', {
        entity_type: 'work_order',
        entity_id: String(id),
        message: opts.summary,
      });
    }
    await this.call('edit_item', { entity_type: 'work_order', id, status: 'in_review' });
  }

  /**
   * A work order in the project the office reads, from QA's File ticket on an
   * issue report (issue #687). 8090 takes lowercase types and priorities.
   */
  async createWorkOrder(input: NewWorkOrder): Promise<{ key: string; url: string | null }> {
    const text = await this.call('create_item', {
      entity_type: 'work_order',
      title: input.title,
      description: input.description,
      ...(input.type ? { type: input.type.toLowerCase() } : {}),
      ...(input.priority ? { priority: input.priority.toLowerCase() } : {}),
    });
    const key = createdWorkOrderKey(text);
    if (key) return { key, url: workOrderUrl(this.cfg.factory.webBaseUrl, this.projectId(), key) };
    // Made all the same: QA finds it in 8090's list, rather than filing it twice.
    const base = this.cfg.factory.webBaseUrl.replace(/\/+$/, '');
    const project = this.projectId();
    return { key: 'a new work order', url: base && project ? `${base}/project/${project}/work-orders` : null };
  }

  /**
   * Workers reach 8090 only in the project picked in Settings, as the old
   * project connection did: every call is pinned to it, whatever project_id
   * the worker passed, and the tools that look at or change projects are kept back.
   */
  workerTools(): WorkerToolProvider | null {
    if (!this.cfg.factory.enabled || !this.cfg.factory.mcpUrl || !this.projectId()) return null;
    return {
      listTools: async () => (await this.mcp.listTools()).filter((t) => !PROJECT_TOOLS.has(t.name)),
      callTool: async (name, args) => {
        const project = this.projectId();
        if (PROJECT_TOOLS.has(name) || !project) {
          return { content: [{ type: 'text', text: `The office keeps workers in its 8090 project, so ${name} is not available.` }], isError: true };
        }
        return this.mcp.callTool(name, { ...args, project_id: project });
      },
    };
  }

  async close(): Promise<void> {
    await this.mcp.close();
  }

  /** Also picks up an address changed in Settings: its sign-in is kept apart, under its own folder. */
  async reset(): Promise<void> {
    this.cachedUser = null;
    await this.mcp.close();
    if (this.mcpUrl !== this.cfg.factory.mcpUrl) {
      this.mcpUrl = this.cfg.factory.mcpUrl;
      this.mcp = this.newClient();
    }
  }

  /** Exposed so the auth CLI and health check can reuse the same connection. */
  get client(): McpClient {
    return this.mcp;
  }
}
