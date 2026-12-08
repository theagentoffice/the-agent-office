/**
 * Toolkit usage: how often workers use the skills, agents and MCP servers in
 * The user's Toolkit, read off what their runners do.
 *
 * Only items in the Toolkit count, each at most once per worker turn. The
 * counts stay in the local database and never go out with the tracking
 * events: the names are the user's own words. They are a lower bound, since a
 * runner can load something without a step anyone sees.
 */

import { basename } from 'node:path';
import type { EventBus } from '../bus.js';
import type { Repositories } from '../db/index.js';
import { mcpServerOf, normalizeTool } from '../agents/events.js';
import { skillMatrixKey, type Agent, type Persona, type ToolkitKind } from '../protocol.js';
import { agentTitle, loadAgentsState } from './agents.js';
import { generalAgentNames } from './general-agents.js';
import { listGlobalSkills, listRepoSkills, loadSkillsState } from './library.js';
import { listMcpServers, mcpRunnerName } from './mcp.js';
import { listCommittedRepoSkills } from './sync.js';

export interface ToolkitUse {
  kind: ToolkitKind;
  itemKey: string;
}

/** The Toolkit as one worker has it: each item by the names a runner calls it, to the key its count is kept under. */
export interface ToolkitNames {
  /** By skill id. A repo's skill wins over a general one with the same id. */
  skills: Map<string, string>;
  /** By the name the tools call an agent, and a repo agent's file name too; to a persona's id, or `<repo>/<id>`. */
  agents: Map<string, string>;
  /** By server name, as written and as runners are given it. */
  mcp: Map<string, string>;
}

/** How long a worker's Toolkit is kept, so tool calls do not read it from disk each time. */
const NAMES_TTL_MS = 30_000;

/** The office's own server and ticket sources, never the user's. */
const OFFICE_SERVER = 'office';

const SKILL_FILE = /(?:^|[/\\])skills[/\\]([^/\\\s'"`]+)[/\\]SKILL\.md\b/g;
const AGENT_FILE = /(?:^|[/\\])agents[/\\](?:[^/\\\s'"`]+[/\\])*([^/\\\s'"`]+?)(?:\.agent\.md|\.md|\.toml)\b/g;
const SLASH_COMMAND = /^\/([a-z0-9]+(?:-[a-z0-9]+)*)(?=\s|$)/;

/** The input keys that name an agent a call sends work to. */
const AGENT_TYPE_KEYS = ['subagent_type', 'agent_type', 'agentType'];

/**
 * The Toolkit items a tool call used: a skill loaded by name or read from
 * its SKILL.md, an agent sent work or read from its file, and a call to a
 * server. Never throws, whatever the input.
 */
export function usesInToolCall(tool: unknown, input: unknown, label: unknown, names: ToolkitNames): ToolkitUse[] {
  const uses = new Map<string, ToolkitUse>();
  const add = (kind: ToolkitKind, itemKey: string | undefined) => {
    if (itemKey) uses.set(`${kind}:${itemKey}`, { kind, itemKey });
  };
  try {
    const name = typeof tool === 'string' ? tool : '';
    const title = typeof label === 'string' ? label : '';
    const args = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};

    // Claude Code's skill tool, shown as "Load skill: <id>".
    const skill = typeof args['skill'] === 'string' ? args['skill'] : /^Load skill: (\S+)$/.exec(title.trim())?.[1];
    if (skill) add('skill', names.skills.get(skill.trim().replace(/^\//, '')));

    for (const key of AGENT_TYPE_KEYS) {
      if (typeof args[key] === 'string') add('agent', names.agents.get(args[key].trim()));
    }
    // An agent Claude Code started, named for its type when it has no description.
    if (name === 'agent' && typeof args['description'] === 'string') add('agent', names.agents.get(args['description'].trim()));

    // Codex and others load a skill or agent by reading its file, often with a shell command.
    const kind = normalizeTool(name);
    if (kind === 'read' || kind === 'shell') {
      for (const text of [...stringsIn(input), title]) {
        for (const m of text.matchAll(SKILL_FILE)) add('skill', names.skills.get(m[1]!));
        for (const m of text.matchAll(AGENT_FILE)) add('agent', names.agents.get(m[1]!));
      }
    }

    const server = mcpServerOf(name, input, title);
    if (server && server !== OFFICE_SERVER) add('mcp', names.mcp.get(server) ?? names.mcp.get(mcpRunnerName(server)));
  } catch {
    // Counting must never get in the way of the work.
  }
  return [...uses.values()];
}

/** The skill a message the user typed runs as a slash command, `/<id>`, if it is one of the Toolkit's. */
export function usesInMessage(text: unknown, names: ToolkitNames): ToolkitUse[] {
  if (typeof text !== 'string') return [];
  const id = SLASH_COMMAND.exec(text.trim())?.[1];
  const itemKey = id ? names.skills.get(id) : undefined;
  return itemKey ? [{ kind: 'skill', itemKey }] : [];
}

/** Every string in a call's input, a few levels down, for the paths and commands in it. */
function stringsIn(value: unknown, depth = 0, out: string[] = []): string[] {
  if (out.length >= 64) return out;
  if (typeof value === 'string') out.push(value.slice(0, 20_000));
  else if (value && typeof value === 'object' && depth < 4) {
    for (const v of Object.values(value)) stringsIn(v, depth + 1, out);
  }
  return out;
}

/**
 * The Toolkit a worker in `repoPath` has, as the Toolkit tab lists it: the
 * general skills, agents and servers, and its repo's own when the repo is in
 * the library.
 */
export function readToolkitNames(repoPath: string | null, personas: Persona[]): ToolkitNames {
  const library = new Set(loadSkillsState().libraryRepos ?? []);
  const checkout = repoPath && library.has(repoPath) ? { name: basename(repoPath), path: repoPath } : null;

  const skills = new Map<string, string>();
  for (const s of listGlobalSkills()) skills.set(s.id, skillMatrixKey(s));
  if (checkout) {
    for (const s of [...listCommittedRepoSkills(checkout), ...listRepoSkills(checkout.name)]) skills.set(s.id, skillMatrixKey(s));
  }

  // A persona's count is kept under its id: the name its files go by is renumbered when another takes it.
  const agents = new Map<string, string>();
  for (const a of generalAgentNames(personas)) agents.set(a.agentName, a.personaId);
  const synced = checkout ? Object.entries(loadAgentsState().repos).find(([, r]) => r.path === checkout.path) : undefined;
  if (synced) {
    const [repo, { agents: found }] = synced;
    for (const a of found) {
      agents.set(a.id, `${repo}/${a.id}`);
      agents.set(a.name, `${repo}/${a.id}`);
    }
  }

  const mcp = new Map<string, string>();
  for (const s of [...listMcpServers(null).servers, ...(checkout ? listMcpServers(checkout.name).servers : [])]) {
    mcp.set(s.name, s.key);
    mcp.set(mcpRunnerName(s.name), s.key);
  }
  mcp.delete(OFFICE_SERVER);

  return { skills, agents, mcp };
}

/**
 * A counted item's name as the Toolkit tab shows it: a skill's id, a
 * persona's name or a repo agent's title, a server's name. One since deleted
 * goes by what its key says.
 */
export function toolkitItemName(kind: ToolkitKind, itemKey: string, personas: Array<Pick<Persona, 'id' | 'name'>>): string {
  const slash = itemKey.indexOf('/');
  const rest = slash < 0 ? itemKey : itemKey.slice(slash + 1);
  if (kind === 'agent') {
    const persona = personas.find((p) => p.id === itemKey);
    if (persona) return persona.name;
    if (slash < 0) return itemKey;
    const repo = loadAgentsState().repos[itemKey.slice(0, slash)];
    return repo?.agents.find((a) => a.id === rest)?.title ?? agentTitle(rest);
  }
  // A skill's key is its id, or `<repo>/<id>`; a server's is `global/<name>` or `<repo>/<name>`.
  return rest;
}

type Worker = Pick<Agent, 'id' | 'repoPath'>;

/**
 * Counts each worker's uses of the Toolkit, once per item per turn, for the
 * office and for the worker, and says so on the bus as `toolkit.used` and
 * `worker.usage.changed`, Pam's too. Nothing here throws:
 * like the office's day record, it must not get in the way of the work.
 */
export class ToolkitUsage {
  /** What each worker has used this turn, as `kind:key`. */
  private readonly turns = new Map<string, Set<string>>();
  private readonly cache = new Map<string, { at: number; names: ToolkitNames }>();
  /** The keys of the servers the office serves each worker's session, which count only when a call reaches the office. */
  private readonly served = new Map<string, Set<string>>();

  constructor(
    private readonly repos: Pick<Repositories, 'recordToolkitUse' | 'recordWorkerToolkitUse'>,
    private readonly bus: Pick<EventBus, 'emit'>,
    private readonly personas: () => Persona[],
    private readonly readNames: (repoPath: string | null, personas: Persona[]) => ToolkitNames = readToolkitNames,
  ) {}

  /**
   * A step a worker's runner took. A call to a server the office serves is
   * left to `mcpCall`: the runner reports it before an Ask first server has
   * asked the user, and they may refuse it.
   */
  toolCall(worker: Worker, tool: unknown, input: unknown, label: unknown): void {
    const served = this.served.get(worker.id);
    this.count(worker, (names) => usesInToolCall(tool, input, label, names).filter((u) => u.kind !== 'mcp' || !served?.has(u.itemKey)));
  }

  /** The servers the office serves a worker's new session, by key. */
  serving(workerId: string, serverKeys: string[]): void {
    this.served.set(workerId, new Set(serverKeys));
  }

  /** What the user typed to a worker. */
  message(worker: Worker, text: unknown): void {
    this.count(worker, (names) => usesInMessage(text, names));
  }

  /** An agent Claude Code started, by its type, e.g. `Explore` or one of the user's. */
  subagent(worker: Worker, agentType: unknown): void {
    this.count(worker, (names) => {
      const itemKey = typeof agentType === 'string' ? names.agents.get(agentType.trim()) : undefined;
      return itemKey ? [{ kind: 'agent', itemKey }] : [];
    });
  }

  /** A call through the office to one of the worker's servers, by the server's key. */
  mcpCall(worker: Worker, serverKey: string): void {
    this.count(worker, () => [{ kind: 'mcp', itemKey: serverKey }]);
  }

  /** A skill the office's brief told a worker to follow, such as a repo's review skill, by its key. */
  briefed(worker: Worker, itemKey: string): void {
    this.count(worker, () => [{ kind: 'skill', itemKey }]);
  }

  /** The worker's turn is over: what it uses next counts again. */
  endTurn(workerId: string): void {
    this.turns.delete(workerId);
  }

  /** Forgets every worker and the Toolkit read for them, when the office closes or moves to another account. */
  reset(): void {
    this.turns.clear();
    this.cache.clear();
    this.served.clear();
  }

  private count(worker: Worker, find: (names: ToolkitNames) => ToolkitUse[]): void {
    try {
      for (const use of find(this.names(worker.repoPath))) this.record(worker.id, use);
    } catch (err) {
      console.warn('[toolkit] could not count a use:', (err as Error).message);
    }
  }

  private names(repoPath: string | null): ToolkitNames {
    const key = repoPath ?? '';
    const cached = this.cache.get(key);
    if (cached && Date.now() - cached.at < NAMES_TTL_MS) return cached.names;
    const names = this.readNames(repoPath, this.personas());
    this.cache.set(key, { at: Date.now(), names });
    return names;
  }

  private record(workerId: string, use: ToolkitUse): void {
    const seen = this.turns.get(workerId) ?? new Set<string>();
    this.turns.set(workerId, seen);
    const key = `${use.kind}:${use.itemKey}`;
    if (seen.has(key)) return;
    seen.add(key);
    this.repos.recordToolkitUse(use.kind, use.itemKey);
    this.repos.recordWorkerToolkitUse(workerId, use.kind, use.itemKey);
    this.bus.emit({ type: 'toolkit.used', kind: use.kind, itemKey: use.itemKey });
    this.bus.emit({ type: 'worker.usage.changed', workerId });
  }
}
