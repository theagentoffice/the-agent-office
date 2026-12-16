/**
 * The user's own MCP servers: the ones set up in Claude Code, Codex, Cursor and
 * Copilot, shared with workers on every runner.
 *
 * Sync reads each tool's config files into a snapshot, and nothing changes
 * between Syncs. A server found for the first time starts off. The office
 * starts the ones that are on itself and serves them to its workers (see
 * agents/user-mcp.ts), so a config and its secrets stay on this Mac.
 *
 * The user can also add a web server by hand in the office. It is kept with
 * the synced ones as a general server, and Sync leaves it alone.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { parse as parseToml } from 'smol-toml';
import { activeStateDir } from '../config.js';
import type { McpServerInfo, McpServerKind, McpServersInfo, McpSyncInfo } from '../protocol.js';
import { loadSkillsState } from './library.js';
import type { RepoCheckout } from './sync.js';

/** A server as read from a tool's config, before the office names and sorts it. */
interface FoundServer {
  transport: 'stdio' | 'http' | 'sse';
  command: string | null;
  args: string[];
  env: Record<string, string>;
  cwd: string | null;
  url: string | null;
  headers: Record<string, string>;
  note: string | null;
}

/** A server in the snapshot, in full. Only the office reads this; the MCPs tab gets `McpServerInfo`. */
export interface McpServerConfig extends FoundServer {
  key: string;
  name: string;
  scope: 'global' | 'repo';
  repo: string | null;
  repoPath: string | null;
  toolId: string;
  from: string;
  file: string;
  alsoIn: string[];
  kind: McpServerKind;
  /** Added by hand in the office rather than found by Sync. */
  added?: boolean;
}

/** One config file a tool reads servers from. */
interface McpSource {
  toolId: string;
  from: string;
  scope: 'global' | 'repo';
  /** `~/` for the home folder; a repo's file is relative to its checkout. */
  file: string;
  /** The servers in the file by name, given its text and, for a repo's, the checkout. */
  read: (text: string, repoPath: string | null) => Record<string, FoundServer>;
}

/* ---------- reading each tool's format ---------- */

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const strMap = (v: unknown): Record<string, string> =>
  v && typeof v === 'object' && !Array.isArray(v)
    ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === 'string'))
    : {};

/** One server in the JSON shape Claude Code, Cursor and Copilot share; null when it has no command or URL. */
function jsonServer(raw: unknown): FoundServer | null {
  if (!raw || typeof raw !== 'object') return null;
  const r = raw as Record<string, unknown>;
  const command = str(r.command);
  const url = str(r.url) ?? str(r.serverUrl);
  if (!command && !url) return null;
  return {
    transport: command ? 'stdio' : r.type === 'sse' ? 'sse' : 'http',
    command,
    args: strings(r.args),
    env: strMap(r.env),
    cwd: str(r.cwd),
    url: command ? null : url,
    headers: command ? {} : strMap(r.headers),
    note: r.disabled === true || r.enabled === false ? 'Turned off there' : null,
  };
}

function jsonServers(value: unknown): Record<string, FoundServer> {
  const out: Record<string, FoundServer> = {};
  if (!value || typeof value !== 'object') return out;
  for (const [name, raw] of Object.entries(value)) {
    const server = jsonServer(raw);
    if (server) out[name] = server;
  }
  return out;
}

/** The `mcpServers` of a JSON file; with `bare`, a file of servers at the top level counts too, as Copilot reads it. */
function mcpServersKey(bare = false) {
  return (text: string): Record<string, FoundServer> => {
    const doc = JSON.parse(text) as Record<string, unknown>;
    if (doc.mcpServers) return jsonServers(doc.mcpServers);
    return bare ? jsonServers(doc) : {};
  };
}

/** Claude Code's local scope: servers kept in `~/.claude.json` under the repo's path. */
function claudeLocal(text: string, repoPath: string | null): Record<string, FoundServer> {
  if (!repoPath) return {};
  const doc = JSON.parse(text) as { projects?: Record<string, { mcpServers?: unknown }> };
  return jsonServers(doc.projects?.[repoPath]?.mcpServers);
}

/** The `.mcp.json` servers Claude Code was told to leave off, in the repo's settings or the user's. */
function claudeDisabled(repoPath: string): Set<string> {
  const off = new Set<string>();
  const read = (path: string, pick: (doc: Record<string, unknown>) => unknown) => {
    try {
      for (const name of strings(pick(JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>))) off.add(name);
    } catch {
      // No such file, or not JSON: nothing turned off there.
    }
  };
  read(join(repoPath, '.claude/settings.json'), (d) => d.disabledMcpjsonServers);
  read(join(repoPath, '.claude/settings.local.json'), (d) => d.disabledMcpjsonServers);
  read(join(home(), '.claude.json'), (d) => (d.projects as Record<string, Record<string, unknown>> | undefined)?.[repoPath]?.disabledMcpjsonServers);
  return off;
}

function claudeProject(text: string, repoPath: string | null): Record<string, FoundServer> {
  const servers = mcpServersKey()(text);
  if (!repoPath) return servers;
  const off = claudeDisabled(repoPath);
  for (const [name, server] of Object.entries(servers)) if (off.has(name)) server.note = 'Turned off in Claude Code';
  return servers;
}

/** Codex's `[mcp_servers.<name>]` tables. Values it takes from the environment become `${VAR}`. */
function codexServers(text: string): Record<string, FoundServer> {
  const doc = parseToml(text) as { mcp_servers?: Record<string, Record<string, unknown>> };
  const out: Record<string, FoundServer> = {};
  for (const [name, s] of Object.entries(doc.mcp_servers ?? {})) {
    if (!s || typeof s !== 'object') continue;
    const command = str(s.command);
    const url = str(s.url);
    if (!command && !url) continue;
    const env = strMap(s.env);
    const passed = Array.isArray(s.env_vars) ? s.env_vars : [];
    for (const v of passed) {
      const varName = typeof v === 'string' ? v : str((v as { name?: unknown })?.name);
      if (varName) env[varName] ??= `\${${varName}}`;
    }
    const headers = strMap(s.http_headers);
    for (const [header, varName] of Object.entries(strMap(s.env_http_headers))) headers[header] = `\${${varName}}`;
    const bearer = str(s.bearer_token_env_var);
    if (bearer) headers['Authorization'] = `Bearer \${${bearer}}`;
    out[name] = {
      transport: command ? 'stdio' : 'http',
      command,
      args: strings(s.args),
      env,
      cwd: str(s.cwd),
      url: command ? null : url,
      headers: command ? {} : headers,
      note: s.enabled === false ? 'Turned off in Codex' : null,
    };
  }
  return out;
}

/**
 * Every file a server can come from, in the order a name is taken in: the
 * first file with a server of that name in a scope gives it, and the rest are
 * listed as also having it. Add a tool here.
 */
export const MCP_SOURCES: readonly McpSource[] = [
  { toolId: 'claude', from: 'Claude Code', scope: 'global', file: '~/.claude.json', read: mcpServersKey() },
  { toolId: 'cursor', from: 'Cursor', scope: 'global', file: '~/.cursor/mcp.json', read: mcpServersKey() },
  { toolId: 'codex', from: 'Codex', scope: 'global', file: '~/.codex/config.toml', read: codexServers },
  { toolId: 'copilot', from: 'Copilot', scope: 'global', file: '~/.copilot/mcp-config.json', read: mcpServersKey() },
  { toolId: 'claude', from: 'Claude Code (local)', scope: 'repo', file: '~/.claude.json', read: claudeLocal },
  { toolId: 'claude', from: 'Claude Code (settings.local.json)', scope: 'repo', file: '.claude/settings.local.json', read: mcpServersKey() },
  { toolId: 'claude', from: 'Claude Code (settings.json)', scope: 'repo', file: '.claude/settings.json', read: mcpServersKey() },
  { toolId: 'claude', from: 'Claude Code (.mcp.json)', scope: 'repo', file: '.mcp.json', read: claudeProject },
  { toolId: 'cursor', from: 'Cursor (project)', scope: 'repo', file: '.cursor/mcp.json', read: mcpServersKey() },
  { toolId: 'codex', from: 'Codex (project)', scope: 'repo', file: '.codex/config.toml', read: codexServers },
  { toolId: 'copilot', from: 'Copilot (project)', scope: 'repo', file: '.github/mcp.json', read: mcpServersKey(true) },
];

/** Servers the office connects itself, as ticket sources and Pam's tools. A tool's own copy of one is left out. */
const OFFICE_NAMES = /^(jira|atlassian|linear|github|office|8090|figma)$/i;
const OFFICE_HOSTS = /(^|\.)(atlassian\.com|linear\.app|githubcopilot\.com|figma\.com)$/i;

function connectedByOffice(name: string, server: FoundServer): boolean {
  if (OFFICE_NAMES.test(name)) return true;
  if (!server.url) return false;
  try {
    return OFFICE_HOSTS.test(new URL(server.url).hostname);
  } catch {
    return false;
  }
}

const SECRET_PARAM = /(key|token|secret|password|passwd|auth|sig)/i;

/** Whether a remote server carries its own key, in a header or the URL, rather than a sign-in kept in the tool. */
export function kindOf(server: Pick<FoundServer, 'command' | 'url' | 'headers'>): McpServerKind {
  if (server.command) return 'local';
  if (Object.keys(server.headers).length) return 'key';
  try {
    if ([...new URL(server.url ?? '').searchParams.keys()].some((k) => SECRET_PARAM.test(k))) return 'key';
  } catch {
    // Not a URL the office could reach anyway.
  }
  return 'signin';
}

function home(): string {
  return process.env.HOME || homedir();
}

function sourcePath(source: McpSource, repoPath: string | null): string | null {
  if (source.file.startsWith('~/')) return join(home(), source.file.slice(2));
  return repoPath ? join(repoPath, source.file) : null;
}

/** The servers of one scope: the user's general ones with no checkout, else the repo's. */
export function readMcpScope(checkout: RepoCheckout | null): McpServerConfig[] {
  const scope = checkout ? 'repo' : 'global';
  const byName = new Map<string, McpServerConfig>();
  for (const source of MCP_SOURCES) {
    if (source.scope !== scope) continue;
    const path = sourcePath(source, checkout?.path ?? null);
    if (!path) continue;
    let found: Record<string, FoundServer>;
    try {
      found = source.read(readFileSync(path, 'utf8'), checkout?.path ?? null);
    } catch {
      // Missing or unreadable: the tool would find nothing there either.
      continue;
    }
    for (const [name, server] of Object.entries(found)) {
      if (connectedByOffice(name, server)) continue;
      const taken = byName.get(name);
      if (taken) {
        if (!taken.alsoIn.includes(source.from)) taken.alsoIn.push(source.from);
        continue;
      }
      byName.set(name, {
        ...server,
        key: `${checkout?.name ?? 'global'}/${name}`,
        name,
        scope,
        repo: checkout?.name ?? null,
        repoPath: checkout?.path ?? null,
        toolId: source.toolId,
        from: source.from,
        file: source.file,
        alsoIn: [],
        kind: kindOf(server),
      });
    }
  }
  return [...byName.values()].sort((a, b) => a.name.localeCompare(b.name));
}

/* ---------- the snapshot and the user's choices ---------- */

interface McpSetting {
  on: boolean;
  askFirst: boolean;
}

interface McpState {
  syncedAt: string | null;
  servers: McpServerConfig[];
  /** Keys the last Sync added or changed. */
  updated: string[];
  settings: Record<string, McpSetting>;
  errors: Record<string, { message: string; at: string }>;
}

function stateFile(): string {
  return join(activeStateDir(), 'mcp-state.json');
}

function loadMcpState(): McpState {
  try {
    const raw = JSON.parse(readFileSync(stateFile(), 'utf8')) as Partial<McpState>;
    return { syncedAt: raw.syncedAt ?? null, servers: raw.servers ?? [], updated: raw.updated ?? [], settings: raw.settings ?? {}, errors: raw.errors ?? {} };
  } catch {
    return { syncedAt: null, servers: [], updated: [], settings: {}, errors: {} };
  }
}

/** Only the user's account can read it: the configs hold their keys. */
function saveMcpState(state: McpState): void {
  mkdirSync(dirname(stateFile()), { recursive: true });
  writeFileSync(stateFile(), JSON.stringify(state, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
}

/** What a worker would get from the server: a change to any of it is a change to the server. */
export function mcpFingerprint(s: McpServerConfig): string {
  return JSON.stringify([s.transport, s.command, s.args, s.env, s.cwd, s.url, s.headers]);
}

/** Matched as whole words in a name, command or URL; the longer names anywhere in them. */
const RISKY_WORDS = new Set(['db', 'sql', 'pg', 'prod', 'production', 'fly', 'render', 'deploy', 'aws', 'gcp']);
const RISKY = /(postgres|mysql|maria|mssql|sqlserver|sqlite|oracle|mongo|redis|dynamo|cassandra|supabase|prisma|neon|planetscale|snowflake|bigquery|clickhouse|elastic|neo4j|database|deploy|vercel|netlify|heroku|railway|terraform|pulumi|kubectl|kubernetes|k8s|helm|gcloud|azure|cloudflare)/i;

/** Whether a server looks like a database or deploy tool, which start with Ask first on. */
export function guessAskFirst(s: Pick<McpServerConfig, 'name' | 'command' | 'args' | 'url'>): boolean {
  const text = [s.name, s.command, ...s.args, s.url].filter(Boolean).join(' ');
  return RISKY.test(text) || text.toLowerCase().split(/[^a-z0-9]+/).some((w) => RISKY_WORDS.has(w));
}

/** The general servers in the user's configs, but for one with the name of a server added in the office. */
function readGeneral(state: McpState): McpServerConfig[] {
  const added = new Set(state.servers.filter((s) => s.added).map((s) => s.name));
  return readMcpScope(null).filter((s) => !added.has(s.name));
}

/**
 * Reads the servers of the user's general configs and of each checkout, noting
 * what is new, changed and gone. With `general` false only the checkouts'
 * are read, and the rest of the snapshot is kept.
 */
export function syncMcpServers(checkouts: RepoCheckout[], opts: { general?: boolean } = {}): McpSyncInfo[] {
  const general = opts.general ?? true;
  const state = loadMcpState();
  const synced = new Set(checkouts.map((c) => c.name));
  const scopes: Array<{ name: string | null; servers: McpServerConfig[] }> = [
    ...(general ? [{ name: null, servers: readGeneral(state) }] : []),
    ...checkouts.map((c) => ({ name: c.name, servers: readMcpScope(c) })),
  ];
  const kept = state.servers.filter((s) => s.added || (s.scope === 'global' ? !general : !general && !synced.has(s.repo!)));
  const before = new Map(state.servers.map((s) => [s.key, s]));
  const summary: McpSyncInfo[] = [];
  const updated: string[] = [];

  for (const { name, servers } of scopes) {
    const added = servers.filter((s) => !before.has(s.key));
    const changed = servers.filter((s) => before.has(s.key) && mcpFingerprint(before.get(s.key)!) !== mcpFingerprint(s));
    const keys = new Set(servers.map((s) => s.key));
    const removed = state.servers.filter((s) => !s.added && (s.repo ?? null) === name && !keys.has(s.key));
    for (const s of added) state.settings[s.key] ??= { on: false, askFirst: guessAskFirst(s) };
    for (const s of changed) delete state.errors[s.key];
    updated.push(...[...added, ...changed].map((s) => s.key));
    summary.push({ name, total: servers.length, added: added.length, updated: changed.length, removed: removed.length });
  }

  state.servers = [...kept, ...scopes.flatMap((s) => s.servers)];
  // A server that is gone takes the user's choices for it along, so one that comes back starts off again.
  const known = new Set(state.servers.map((s) => s.key));
  for (const key of Object.keys(state.settings)) if (!known.has(key)) delete state.settings[key];
  for (const key of Object.keys(state.errors)) if (!known.has(key)) delete state.errors[key];
  state.updated = updated;
  state.syncedAt = new Date().toISOString();
  saveMcpState(state);
  return summary;
}

/** Whether the configs say something other than the snapshot: a server added, removed or changed. */
export function mcpOutOfDate(checkouts: RepoCheckout[]): boolean {
  const state = loadMcpState();
  const now = [readGeneral(state), ...checkouts.map((c) => readMcpScope(c))].flat();
  const then = new Map(
    state.servers
      .filter((s) => !s.added && (s.scope === 'global' || checkouts.some((c) => c.name === s.repo)))
      .map((s) => [s.key, mcpFingerprint(s)]),
  );
  return now.length !== then.size || now.some((s) => then.get(s.key) !== mcpFingerprint(s));
}

/** Whether workers can get it: not one signed in inside its tool. One added in the office is the user's to judge. */
function shareable(s: McpServerConfig): boolean {
  return !!s.added || s.kind !== 'signin';
}

export function setMcpServerSetting(key: string, patch: Partial<McpSetting>): void {
  const state = loadMcpState();
  const server = state.servers.find((s) => s.key === key);
  if (!server) throw new Error('That server is not in the last Sync. Press Sync to read it again.');
  if (patch.on && !shareable(server)) throw new Error(`${server.name} signs in inside ${server.from}, so it cannot be shared with workers.`);
  const current = state.settings[key] ?? { on: false, askFirst: guessAskFirst(server) };
  state.settings[key] = { on: patch.on ?? current.on, askFirst: patch.askFirst ?? current.askFirst };
  saveMcpState(state);
}

/** Notes why a server failed to start for a worker, or clears it once it starts. */
export function recordMcpError(key: string, message: string | null): void {
  const state = loadMcpState();
  if (message === null && !state.errors[key]) return;
  if (message === null) delete state.errors[key];
  else state.errors[key] = { message, at: new Date().toISOString() };
  saveMcpState(state);
}

/** A server's name as a runner is given it, and puts in its tool names: `mcp__<name>__<tool>`. */
export function mcpRunnerName(name: string): string {
  return name.replace(/[^A-Za-z0-9_-]/g, '_');
}

/** A server that is on, with whether it asks first. */
export interface EnabledMcpServer extends McpServerConfig {
  askFirst: boolean;
}

/**
 * The servers that are on for a worker in `repoPath`, or in no repo: the
 * general ones, and the repo's own when its repo is in the library. The
 * repo's wins over a general one of the same name.
 */
export function enabledMcpServers(repoPath: string | null): EnabledMcpServer[] {
  const state = loadMcpState();
  const library = new Set(loadSkillsState().libraryRepos ?? []);
  const inRepo = repoPath && library.has(repoPath);
  const on = state.servers.filter((s) => shareable(s) && state.settings[s.key]?.on);
  const own = inRepo ? on.filter((s) => s.scope === 'repo' && s.repoPath === repoPath) : [];
  const names = new Set(own.map((s) => s.name));
  return [...own, ...on.filter((s) => s.scope === 'global' && !names.has(s.name))].map((s) => ({
    ...s,
    askFirst: state.settings[s.key]!.askFirst,
  }));
}

/* ---------- what the MCPs tab may show ---------- */

export const MASK = '••••••';

/** A value written as an environment reference, e.g. `${DB_URL}` or `Bearer ${TOKEN}`, names no secret. */
function isReference(value: string): boolean {
  return /^(Bearer\s+)?\$\{[^}]+\}$/.test(value.trim());
}

function maskValue(value: string): string {
  return isReference(value) ? value : MASK;
}

/** A URL with its password and secret-looking query values masked. */
export function maskUrl(text: string): string {
  return text
    .replace(/(\w+:\/\/[^:/@\s]+:)[^@\s]+@/g, `$1${MASK}@`)
    .replace(/([?&])([^=&\s]+)=([^&\s]*)/g, (whole, sep: string, k: string, v: string) => (SECRET_PARAM.test(k) && v && !isReference(v) ? `${sep}${k}=${MASK}` : whole));
}

/** Arguments with passwords in URLs, and the values of key, token and password flags, masked. */
export function maskArgs(args: string[]): string[] {
  const flag = /^--?[\w-]*(key|token|secret|password|passwd)[\w-]*$/i;
  return args.map((arg, i) => {
    const prev = args[i - 1];
    if (prev && flag.test(prev) && !arg.startsWith('-')) return maskValue(arg);
    const inline = /^(--?[\w-]*(?:key|token|secret|password|passwd)[\w-]*=)(.+)$/i.exec(arg);
    if (inline) return `${inline[1]}${maskValue(inline[2]!)}`;
    return maskUrl(arg);
  });
}

/** The literal secrets of a server, to take out of any text that might echo them, such as an error. */
export function secretsOf(s: McpServerConfig): string[] {
  const values = [...Object.values(s.env), ...Object.values(s.headers)].filter((v) => !isReference(v));
  const masked = maskArgs(s.args);
  s.args.forEach((arg, i) => {
    if (masked[i] !== arg) values.push(arg);
  });
  for (const m of [...s.args, s.url ?? ''].join(' ').matchAll(/\w+:\/\/[^:/@\s]+:([^@\s]+)@/g)) values.push(m[1]!);
  return values.filter((v) => v.length >= 4);
}

/** Text with a server's secrets taken out. */
export function scrubSecrets(text: string, s: McpServerConfig): string {
  let out = text;
  for (const secret of secretsOf(s).sort((a, b) => b.length - a.length)) out = out.split(secret).join(MASK);
  return maskUrl(out);
}

function toInfo(s: McpServerConfig, state: McpState, replacesGeneral: boolean): McpServerInfo {
  const setting = state.settings[s.key] ?? { on: false, askFirst: guessAskFirst(s) };
  return {
    key: s.key,
    name: s.name,
    scope: s.scope,
    repo: s.repo,
    from: s.from,
    file: s.file,
    alsoIn: s.alsoIn,
    kind: s.kind,
    transport: s.transport,
    command: s.command,
    args: maskArgs(s.args),
    url: s.url ? maskUrl(s.url) : null,
    env: Object.entries(s.env).map(([name, value]) => ({ name, value: maskValue(value) })),
    headers: Object.entries(s.headers).map(([name, value]) => ({ name, value: maskValue(value) })),
    on: shareable(s) && setting.on,
    askFirst: setting.askFirst,
    updated: state.updated.includes(s.key),
    replacesGeneral,
    added: !!s.added,
    note: s.note,
    error: state.errors[s.key] ?? null,
  };
}

/** The general servers, or a repo's own. */
export function listMcpServers(repo: string | null): Omit<McpServersInfo, 'outOfDate'> {
  const state = loadMcpState();
  const general = state.servers.filter((s) => s.scope === 'global');
  const names = new Set(general.map((s) => s.name));
  const listed = repo ? state.servers.filter((s) => s.scope === 'repo' && s.repo === repo) : general;
  return {
    syncedAt: state.syncedAt,
    servers: listed.map((s) => toInfo(s, state, s.scope === 'repo' && names.has(s.name))),
  };
}

/* ---------- servers added in the office ---------- */

/** What the user gives for a server added in the office. On an edit, a header value of MASK keeps the saved one. */
export interface AddedMcpServerInput {
  name?: unknown;
  url?: unknown;
  headers?: unknown;
}

/** A server added in the office that the user gave wrongly, as against the office failing to save it. */
export class McpInputError extends Error {}

const LOOPBACK = /^(localhost|127(\.\d{1,3}){3}|\[::1\])$/i;
const HEADER_NAME = /^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/;

/** The server the input describes, checked; `saved` is the one being edited. Throws with a message for the user. */
function addedServer(input: AddedMcpServerInput, state: McpState, saved: McpServerConfig | null): McpServerConfig {
  const name = input.name === undefined && saved ? saved.name : typeof input.name === 'string' ? input.name.trim() : '';
  if (!name) throw new McpInputError('Give the server a name.');
  if (name.length > 64) throw new McpInputError('Keep the name to 64 characters.');
  if (name.includes('/')) throw new McpInputError('A name cannot have a / in it.');
  if (OFFICE_NAMES.test(name)) throw new McpInputError(`${name} is a name the office uses for its own tools. Pick another.`);
  if (state.servers.some((s) => s.added && s.name === name && s !== saved)) throw new McpInputError(`There is already a server called ${name}.`);
  // Workers reach a server by its runner name, so two names that differ only in spaces or symbols would be one server to them.
  const twin = state.servers.find((s) => s !== saved && s.name !== name && mcpRunnerName(s.name) === mcpRunnerName(name));
  if (twin) throw new McpInputError(`Workers would mix ${name} up with ${twin.name}, as the names differ only in spaces or symbols. Pick another name.`);

  const url = input.url === undefined && saved ? saved.url! : typeof input.url === 'string' ? input.url.trim() : '';
  let parsed: URL;
  try {
    parsed = new URL(url);
  } catch {
    throw new McpInputError('Give the server a web address, starting with https://.');
  }
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') throw new McpInputError('The address must start with https:// or http://.');
  // Over plain http its headers, keys and all, would cross the network unencrypted. Only this Mac may use it.
  if (parsed.protocol === 'http:' && !LOOPBACK.test(parsed.hostname)) throw new McpInputError('Use https:// for a server that is not on this Mac.');
  // A key before the @, such as https://ghp_…@host, would be shown in the list as it is; headers are masked.
  if (parsed.username || parsed.password) throw new McpInputError('Leave the key out of the address, before the @, and add it as a header instead, such as Authorization.');

  let headers: Record<string, string> = saved?.headers ?? {};
  if (input.headers !== undefined) {
    if (!Array.isArray(input.headers)) throw new McpInputError('headers must be a list of names and values.');
    headers = {};
    for (const raw of input.headers as unknown[]) {
      const h = (raw ?? {}) as { name?: unknown; value?: unknown };
      const hName = typeof h.name === 'string' ? h.name.trim() : '';
      if (!HEADER_NAME.test(hName)) throw new McpInputError(`"${hName}" is not a header name a server would accept.`);
      if (typeof h.value !== 'string' || /[\r\n]/.test(h.value)) throw new McpInputError(`Give ${hName} a value on one line.`);
      if (Object.keys(headers).some((k) => k.toLowerCase() === hName.toLowerCase())) throw new McpInputError(`${hName} is in the list twice.`);
      let value = h.value.trim();
      if (value === MASK) {
        const kept = Object.entries(saved?.headers ?? {}).find(([k]) => k.toLowerCase() === hName.toLowerCase());
        if (!kept) throw new McpInputError(`Give ${hName} a value.`);
        value = kept[1];
      }
      headers[hName] = value;
    }
  }

  const found: FoundServer = { transport: 'http', command: null, args: [], env: {}, cwd: null, url, headers, note: null };
  return {
    ...found,
    key: `global/${name}`,
    name,
    scope: 'global',
    repo: null,
    repoPath: null,
    toolId: 'office',
    from: 'Added in the office',
    file: '',
    alsoIn: [],
    kind: kindOf(found),
    added: true,
  };
}

/** Adds a web server by hand, off at first, in place of a synced general one of the same name. Returns its key. */
export function addMcpServer(input: AddedMcpServerInput): string {
  const state = loadMcpState();
  const server = addedServer(input, state, null);
  state.servers = [...state.servers.filter((s) => s.key !== server.key), server];
  state.settings[server.key] = { on: false, askFirst: guessAskFirst(server) };
  delete state.errors[server.key];
  state.updated = state.updated.filter((k) => k !== server.key);
  saveMcpState(state);
  return server.key;
}

function savedAdded(state: McpState, key: string): McpServerConfig {
  const saved = state.servers.find((s) => s.key === key && s.added);
  if (!saved) throw new McpInputError('That server is not one added in the office.');
  return saved;
}

/** Changes a server added in the office, keeping On and Ask first. Returns its key, which a new name changes. */
export function updateMcpServer(key: string, input: AddedMcpServerInput): string {
  const state = loadMcpState();
  const saved = savedAdded(state, key);
  const server = addedServer(input, state, saved);
  const setting = state.settings[key];
  state.servers = [...state.servers.filter((s) => s !== saved && s.key !== server.key), server];
  delete state.settings[key];
  delete state.errors[key];
  state.settings[server.key] = setting ?? { on: false, askFirst: guessAskFirst(server) };
  saveMcpState(state);
  return server.key;
}

/** Removes a server added in the office. A synced one of the same name comes back at the next Sync. */
export function removeMcpServer(key: string): void {
  const state = loadMcpState();
  const saved = savedAdded(state, key);
  state.servers = state.servers.filter((s) => s !== saved);
  delete state.settings[key];
  delete state.errors[key];
  saveMcpState(state);
}
