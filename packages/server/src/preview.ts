import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, realpathSync } from 'node:fs';
import { connect, createServer, type AddressInfo } from 'node:net';
import { homedir } from 'node:os';
import { delimiter, isAbsolute, join, relative, resolve } from 'node:path';
import { promisify } from 'node:util';
import type { EventBus } from './bus.js';
import { loadPreviewSettings, type PreviewSettings } from './preview-settings.js';
import type { PreviewApp, PreviewApps, PreviewCall, PreviewChoice, PreviewConsoleLine, PreviewPr, PreviewState } from './protocol.js';

/** The most network calls kept for each worker, for its preview_network tool. */
export const PREVIEW_CALLS_KEPT = 50;
/** The most console lines kept for each worker, for its preview_console tool (issue #640). */
export const PREVIEW_CONSOLE_KEPT = 200;

/** How long the app has to print its address, or answer, before the office gives up on it. */
export const PREVIEW_READY_MS = 60_000;

/** How long a quiet app has before the office starts knocking on its port, unless preview.json names a ready path. */
export const PREVIEW_PROBE_AFTER_MS = 3_000;
export const PREVIEW_PROBE_EVERY_MS = 500;

const STOPPED: PreviewState = { status: 'stopped', url: null, command: null, error: null };

export function previewPartition(agentId: string, repoPath: string | null, fresh: boolean, account = ''): string {
  if (fresh || !repoPath) return `persist:preview-${agentId}`;
  return `persist:preview-repo-${createHash('sha256').update(`${account}\0${repoPath}`).digest('hex').slice(0, 16)}`;
}

export function scriptsOf(pkg: unknown): string[] {
  const scripts = (pkg as { scripts?: Record<string, unknown> } | null)?.scripts;
  if (!scripts || typeof scripts !== 'object') return [];
  return Object.keys(scripts).filter((name) => typeof scripts[name] === 'string');
}

/** The script that runs the app: "dev", or else "start". */
export function pickScript(pkg: unknown): string | null {
  return preferredScript(scriptsOf(pkg));
}

const preferredScript = (scripts: string[]): string | null => ['dev', 'start'].find((name) => scripts.includes(name)) ?? null;

function readPackage(dir: string): unknown {
  try {
    return JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'));
  } catch {
    return null;
  }
}

export function listApps(root: string): PreviewApp[] {
  const apps: PreviewApp[] = [];
  const visit = (folder: string, depth: number) => {
    const scripts = scriptsOf(readPackage(join(root, folder)));
    if (scripts.length) apps.push({ folder, scripts });
    if (depth === 2) return;
    let names: string[];
    try {
      names = readdirSync(join(root, folder), { withFileTypes: true })
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && e.name !== 'node_modules')
        .map((e) => e.name)
        .sort();
    } catch {
      return;
    }
    for (const name of names) visit(folder ? `${folder}/${name}` : name, depth + 1);
  };
  visit('', 0);
  return apps;
}

const WEB_PACKAGES = /^(react|react-dom|vue|svelte|@sveltejs\/kit|next|nuxt|@angular\/core|solid-js|preact|astro|vite|@remix-run\/react)$/;

/** Whether `root` has a web app the Preview tab can run: one with a dev or start script and a web framework or bundler. */
export function hasWebApp(root: string): boolean {
  return listApps(root).some((app) => {
    if (!preferredScript(app.scripts)) return false;
    const pkg = readPackage(join(root, app.folder)) as { dependencies?: object; devDependencies?: object } | null;
    return Object.keys({ ...pkg?.dependencies, ...pkg?.devDependencies }).some((name) => WEB_PACKAGES.test(name));
  });
}

function lockfileManager(dir: string): string | null {
  if (existsSync(join(dir, 'pnpm-lock.yaml'))) return 'pnpm';
  if (existsSync(join(dir, 'yarn.lock'))) return 'yarn';
  if (existsSync(join(dir, 'bun.lockb')) || existsSync(join(dir, 'bun.lock'))) return 'bun';
  return null;
}

/** The package manager the folder's lockfile says it uses. */
export function packageManager(dir: string): string {
  return lockfileManager(dir) ?? 'npm';
}

/**
 * The first local address in what the app printed, colours and a sentence's
 * full stop taken out. One on
 * 0.0.0.0 or [::] listens everywhere, so it is opened as localhost.
 */
export function findLocalUrl(output: string, names: readonly string[] = []): string | null {
  const plain = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  const hosts = ['localhost', '127\\.0\\.0\\.1', '0\\.0\\.0\\.0', '\\[::1?\\]', ...names.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))].join('|');
  const match = new RegExp(`https?://(?:${hosts})(?![\\w.-])(?::\\d+)?(?:/[^\\s'"\`)\\]]*)?`, 'i').exec(plain);
  return match ? match[0].replace(/[.,;:]+$/, '').replace(/\/\/(?:0\.0\.0\.0|\[::\])/, '//localhost') : null;
}

/**
 * The port in what the app printed, for a backend that says "listening on
 * port 4000" or "running on :4000" rather than an address. Only a line that
 * says the app is listening counts, so a database's "connected on port 5432"
 * doesn't, nor npm's echo of the script ("> vite --port 5173").
 */
export function findLocalPort(output: string): number | null {
  const plain = output.replace(/\u001b\[[0-9;]*[A-Za-z]/g, '');
  const listening =
    /\b(?:listen\w*|serving|running|started|available|ready|bound)\b.*?(?:(?<![-\w])port\b[\s:=]*|(?:^|[\s"'(])(?:localhost|127\.0\.0\.1|0\.0\.0\.0|\[::1?\])?:)(\d{2,5})(?!\d|\.\d)/i;
  for (const line of plain.split('\n')) {
    if (line.trimStart().startsWith('>')) continue;
    const port = Number(listening.exec(line)?.[1] ?? 0);
    if (port > 0 && port < 65536) return port;
  }
  return null;
}

/** A port nothing is listening on now: the OS's pick for 127.0.0.1:0, let go again. */
export function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const server = createServer();
    server.once('error', fail);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      server.close(() => done(port));
    });
  });
}

/** Whether something on this computer takes connections on the port, over IPv4 or IPv6, since localhost may be either. */
export async function inUse(port: number): Promise<boolean> {
  const knock = (host: string) =>
    new Promise<boolean>((done) => {
      const socket = connect({ host, port });
      const end = (open: boolean) => {
        socket.destroy();
        done(open);
      };
      socket.once('connect', () => end(true));
      socket.once('error', () => end(false));
      socket.setTimeout(1_000, () => end(false));
    });
  return (await Promise.all(['127.0.0.1', '::1'].map(knock))).some(Boolean);
}

/** The program listening on a port and the folder it runs in. */
export interface PortOwner {
  command: string;
  cwd: string;
}

const lsof = async (args: string[]): Promise<string> => (await promisify(execFile)('lsof', args, { timeout: 3_000 })).stdout;

/** Who listens on the port, from lsof, or null when lsof can't say (none on this computer, or not this user's). */
export async function portOwner(port: number): Promise<PortOwner | null> {
  try {
    const listening = await lsof(['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-Fpc']);
    const pid = /^p(\d+)$/m.exec(listening)?.[1];
    const command = /^c(.+)$/m.exec(listening)?.[1];
    if (!pid || !command) return null;
    const cwd = /^n(.+)$/m.exec(await lsof(['-a', '-p', pid, '-d', 'cwd', '-Fn']))?.[1];
    return cwd ? { command, cwd } : null;
  } catch {
    return null;
  }
}

export function nvmBin(dir: string, home = homedir()): string | null {
  for (const file of ['.nvmrc', '.node-version']) {
    let wanted: string;
    try {
      wanted = readFileSync(join(dir, file), 'utf8').trim().replace(/^v/, '');
    } catch {
      continue;
    }
    const bin = join(home, '.nvm', 'versions', 'node', `v${wanted}`, 'bin');
    return wanted && existsSync(bin) ? bin : null;
  }
  return null;
}

export function loopbackNames(hosts?: string): string[] {
  let text = hosts;
  if (text === undefined) {
    try {
      text = readFileSync('/etc/hosts', 'utf8');
    } catch {
      return [];
    }
  }
  return text.split('\n').flatMap((line) => {
    const [ip, ...names] = line.replace(/#.*/, '').trim().split(/\s+/);
    return ip && (ip.startsWith('127.') || ip === '::1') ? names.map((n) => n.toLowerCase()) : [];
  });
}

const tail = (output: string): string => output.trim().split('\n').slice(-8).join('\n');

interface Running {
  /** Null for an app started outside the office, which the office never stops. */
  child: ChildProcess | null;
  port: number;
  state: PreviewState;
}

/** What to run and where: a package.json script with its manager, or preview.json's command for the shell (no manager). */
interface Launch {
  folder: string;
  manager: string | null;
  script: string;
}

/** What Previews asks the office about other workers, to run one's app against another's. */
export interface PreviewWorkers {
  /** The worker's own folder to run its app from, or null when it has none. */
  dir: (agentId: string) => string | null;
  name: (agentId: string) => string;
  /** Where the pairings are kept between runs of the office: JSON, frontend to backend. */
  saved?: { get: () => string | null; set: (json: string) => void };
  /** The ports set in the Preview tab for the worker's repo, by app folder. */
  ports?: (agentId: string) => Record<string, number>;
  repo?: (agentId: string) => string | null;
  account?: () => string;
  savedFresh?: { get: () => string | null; set: (json: string) => void };
}

const NO_WORKERS: PreviewWorkers = { dir: () => null, name: (agentId) => agentId };

/** The address as Preview opens it, or null for anything but an http or https one, or one with a user name or password in it. */
export function webAddress(text: string): string | null {
  try {
    const url = new URL(text.trim());
    if (url.username || url.password) return null;
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null;
  } catch {
    return null;
  }
}

const originOf = (url: string): string | null => {
  try {
    return new URL(url).origin;
  } catch {
    return null;
  }
};

/**
 * Each worker's app, run from its worktree for the Preview tab: one per
 * worker, stopped when asked, when the worker leaves, and with the office.
 * A worker's app can run against another worker's as its backend: the
 * backend starts first, and its address goes in the frontend's apiUrlEnv.
 */
export class Previews {
  private running = new Map<string, Running>();
  private states = new Map<string, PreviewState>();
  /** Each worker's app's latest calls, oldest first, as the desktop app recorded them. */
  private calls = new Map<string, PreviewCall[]>();
  /** Each worker's app's latest console lines, oldest first. */
  private consoleLines = new Map<string, PreviewConsoleLine[]>();
  private chosen = new Map<string, PreviewChoice>();
  /** Each worker's start that is still finding its port. */
  private starting = new Map<string, { done: Promise<PreviewState> }>();
  /** Frontend worker to the backend worker its app runs against. One backend each, and a backend has none of its own. */
  private pairs = new Map<string, string>();
  private freshInMemory = new Set<string>();

  constructor(
    private readonly bus: EventBus,
    private readonly workers: PreviewWorkers = NO_WORKERS,
    private readonly ownerOf: (port: number) => Promise<PortOwner | null> = portOwner,
  ) {
    try {
      const saved = JSON.parse(workers.saved?.get() ?? '{}') as Record<string, unknown>;
      for (const [frontend, backend] of Object.entries(saved)) if (typeof backend === 'string') this.pairs.set(frontend, backend);
    } catch {
      // None kept.
    }
    bus.subscribe((event) => {
      if (event.type === 'agent.removed') this.leave(event.agentId);
      else if (event.type === 'agent.ended') this.leave(event.agent.id);
    });
  }

  private leave(agentId: string): void {
    this.chosen.delete(agentId);
    this.setFresh(agentId, false);
    this.stop(agentId);
    const gone = [...this.pairs].filter((pair) => pair.includes(agentId));
    if (!gone.length) return;
    for (const [frontend] of gone) this.pairs.delete(frontend);
    this.save();
    for (const [frontend, backend] of gone) this.emit(frontend === agentId ? backend : frontend);
  }

  state(agentId: string): PreviewState {
    const state = this.states.get(agentId) ?? STOPPED;
    const backendId = this.pairs.get(agentId);
    const backend = backendId ? (this.states.get(backendId) ?? STOPPED) : null;
    const servingFor = this.frontendsOf(agentId);
    return {
      ...state,
      partition: previewPartition(agentId, this.workers.repo?.(agentId) ?? null, this.freshIds().has(agentId), this.workers.account?.()),
      ...(backendId && backend ? { backend: { agentId: backendId, url: backend.url, status: backend.status, error: backend.error } } : {}),
      ...(servingFor.length ? { servingFor } : {}),
    };
  }

  /**
   * Runs `agentId`'s app against `backendId`'s from its next start, or on
   * its own for null. Says why not when the pairing would make a chain.
   */
  pair(agentId: string, backendId: string | null): string | null {
    const old = this.pairs.get(agentId) ?? null;
    if (old === backendId) return null;
    if (backendId === agentId) return 'A worker can’t be its own backend.';
    if (backendId && this.pairs.has(backendId)) return `${this.workers.name(backendId)} runs against a backend of its own, so it can’t be one.`;
    if (backendId && this.frontendsOf(agentId).length) return `${this.workers.name(agentId)} is a backend for another worker’s app, so it can’t use one.`;
    if (backendId) this.pairs.set(agentId, backendId);
    else this.pairs.delete(agentId);
    this.save();
    for (const id of [agentId, old, backendId]) if (id) this.emit(id);
    return null;
  }

  useFresh(agentId: string, fresh: boolean): void {
    if (!this.setFresh(agentId, fresh)) return;
    const status = this.states.get(agentId)?.status;
    if (status === 'starting' || status === 'running') this.halt(agentId);
    else this.emit(agentId);
  }

  private frontendsOf(backendId: string): string[] {
    return [...this.pairs].filter(([, backend]) => backend === backendId).map(([frontend]) => frontend);
  }

  private save(): void {
    this.workers.saved?.set(JSON.stringify(Object.fromEntries(this.pairs)));
  }

  private freshIds(): Set<string> {
    const saved = this.workers.savedFresh;
    if (!saved) return this.freshInMemory;
    try {
      const ids = JSON.parse(saved.get() ?? '[]') as unknown;
      return new Set(Array.isArray(ids) ? ids.filter((id): id is string => typeof id === 'string') : []);
    } catch {
      return new Set();
    }
  }

  private setFresh(agentId: string, fresh: boolean): boolean {
    const ids = this.freshIds();
    if (ids.has(agentId) === fresh) return false;
    if (fresh) ids.add(agentId);
    else ids.delete(agentId);
    this.workers.savedFresh?.set(JSON.stringify([...ids]));
    return true;
  }

  /**
   * A call the worker's app made in the Preview tab. Only while the app runs: a stopped one makes none.
   * One to its backend's origin is the backend worker's too. A call the
   * frontend's own dev server passes on (a Vite proxy) has the frontend's
   * origin, so it is not told apart.
   */
  record(agentId: string, call: PreviewCall): void {
    if (this.states.get(agentId)?.status !== 'running') return;
    this.keep(agentId, call);
    const backendId = this.pairs.get(agentId);
    const backend = backendId ? this.states.get(backendId) : undefined;
    if (backendId && backend?.status === 'running' && backend.url && originOf(backend.url) === originOf(call.url)) this.keep(backendId, call);
  }

  private keep(agentId: string, call: PreviewCall): void {
    const kept = (this.calls.get(agentId) ?? []).filter((c) => c.id !== call.id);
    this.calls.set(agentId, [...kept, call].slice(-PREVIEW_CALLS_KEPT));
  }

  /** The worker's app's latest calls, newest first, or null when its app isn't running. */
  recent(agentId: string): readonly PreviewCall[] | null {
    if (this.state(agentId).status !== 'running') return null;
    return [...(this.calls.get(agentId) ?? [])].reverse();
  }

  /** A line the worker's app wrote to its console in Preview. Only while the app runs. */
  recordConsole(agentId: string, line: PreviewConsoleLine): void {
    if (this.state(agentId).status !== 'running') return;
    this.consoleLines.set(agentId, [...(this.consoleLines.get(agentId) ?? []), line].slice(-PREVIEW_CONSOLE_KEPT));
  }

  /** The worker's app's latest console lines, newest first, or null when its app isn't running. */
  recentConsole(agentId: string): readonly PreviewConsoleLine[] | null {
    if (this.state(agentId).status !== 'running') return null;
    return [...(this.consoleLines.get(agentId) ?? [])].reverse();
  }

  apps(agentId: string, dir: string): PreviewApps {
    const apps = listApps(dir);
    let defaultPort: number | null = null;
    try {
      defaultPort = loadPreviewSettings(dir, () => {}).port.default;
    } catch {
      // Start says what is wrong with the file.
    }
    return { apps, chosen: this.choose(agentId, apps), ports: this.workers.ports?.(agentId) ?? {}, defaultPort };
  }

  private choose(agentId: string, apps: PreviewApp[]): PreviewChoice | null {
    const last = this.chosen.get(agentId);
    if (last && apps.some((a) => a.folder === last.folder && a.scripts.includes(last.script))) return last;
    for (const pick of [preferredScript, (scripts: string[]) => scripts.find((s) => /^(dev|start|serve)\b/.test(s)) ?? null]) {
      for (const app of apps) {
        const script = pick(app.scripts);
        if (script) return { folder: app.folder, script };
      }
    }
    return null;
  }

  /**
   * Opens a page at `url` in the worker's Preview, with nothing run locally,
   * in place of whatever it ran. It counts as running, so the page's calls
   * and console lines are kept for the worker, until it is stopped.
   */
  open(agentId: string, url: string): PreviewState {
    this.stop(agentId);
    return this.set(agentId, { ...STOPPED, status: 'running', url, address: true });
  }

  /**
   * Says the worker's Preview is getting a pull request ready to run (preview-pr.ts),
   * in place of whatever it ran, until start runs it or stop cancels it.
   */
  preparing(agentId: string, pr: PreviewPr): PreviewState {
    this.stop(agentId);
    return this.set(agentId, { ...STOPPED, status: 'starting', pr });
  }

  /** Says why the pull request could not be got ready, unless the worker's Preview has moved on since. */
  prepareFailed(agentId: string, pr: PreviewPr, error: string): PreviewState {
    const now = this.state(agentId);
    if (now.status !== 'starting' || now.pr?.number !== pr.number || now.pr.repo !== pr.repo) return now;
    return this.set(agentId, { ...STOPPED, status: 'error', error, pr });
  }

  /**
   * Runs the app in `dir` on its set port, or a free one when it has none or
   * another app has it, or says what it is already doing.
   * A second ask while the first is still finding its port gets the first's
   * answer. `env` goes over everything else the app is given; `pr` says it
   * is a pull request's copy.
   */
  start(agentId: string, dir: string, choice: Partial<PreviewChoice> & { env?: NodeJS.ProcessEnv; pr?: PreviewPr } = {}): Promise<PreviewState> {
    if (this.running.has(agentId)) return Promise.resolve(this.state(agentId));
    const pending = this.starting.get(agentId);
    if (pending) return pending.done;
    const ticket = {} as { done: Promise<PreviewState> };
    this.starting.set(agentId, ticket);
    ticket.done = this.launch(agentId, dir, choice, ticket).finally(() => {
      if (this.starting.get(agentId) === ticket) this.starting.delete(agentId);
    });
    return ticket.done;
  }

  private async launch(agentId: string, dir: string, choice: Partial<PreviewChoice> & { env?: NodeJS.ProcessEnv; pr?: PreviewPr }, ticket: object): Promise<PreviewState> {
    this.calls.delete(agentId);
    this.consoleLines.delete(agentId);
    const pr = choice.pr ? { pr: choice.pr } : {};
    let settings: PreviewSettings;
    try {
      settings = loadPreviewSettings(dir);
    } catch (err) {
      return this.set(agentId, { ...STOPPED, status: 'error', error: (err as Error).message, ...pr });
    }
    const launch = settings.command ? { folder: settings.cwd, manager: null, script: settings.command } : this.script(agentId, dir, choice);
    if (typeof launch === 'string') return this.set(agentId, { ...STOPPED, status: 'error', error: launch, ...pr });
    let env = choice.env;
    if (this.pairs.has(agentId)) {
      const backend = await this.backendUrl(agentId);
      if (this.starting.get(agentId) !== ticket) return this.state(agentId);
      if ('error' in backend) return this.set(agentId, { ...STOPPED, status: 'error', error: backend.error, ...pr });
      env = { ...Object.fromEntries(settings.apiUrlEnv.map((name) => [name, backend.url])), ...choice.env };
    }
    // The port set in the Preview tab or preview.json first, unless another app has it.
    const wanted = this.workers.ports?.(agentId)[launch.folder] ?? settings.port.default;
    const user = wanted ? await this.portUser(agentId, dir, wanted) : null;
    const port = wanted && (!user || user.own) ? wanted : await freePort();
    // Stopped while the port was found.
    if (this.starting.get(agentId) !== ticket) return this.state(agentId);
    // This worker's own app, already running from its folder: used as it is, and left running on Stop.
    if (user?.own) {
      const outside: Running = { child: null, port, state: { status: 'running', url: `http://localhost:${port}/`, command: 'started outside the office', error: null, outside: true } };
      this.running.set(agentId, outside);
      return this.set(agentId, outside.state);
    }
    const note = user ? `Port ${wanted} is in use by ${user.who}, so the app runs on ${port} instead.` : undefined;

    const appDir = resolve(dir, launch.folder);
    const line = launch.manager ? `${launch.manager} run ${launch.script}` : launch.script.replace(/\$(?:\{PORT\}|PORT\b)/g, String(port));
    const command = launch.folder ? `${line} (in ${launch.folder})` : line;
    const bin = nvmBin(appDir) ?? nvmBin(dir);
    const path = bin ? [bin, process.env.PATH].filter(Boolean).join(delimiter) : process.env.PATH;
    const options = {
      cwd: appDir,
      // Its own process group, so stopping it stops the dev server it starts too.
      detached: true,
      stdio: ['ignore', 'pipe', 'pipe'] as ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, PATH: path, BROWSER: 'none', FORCE_COLOR: '0', [settings.port.env]: String(port), ...env },
    };
    const child = launch.manager ? spawn(launch.manager, ['run', launch.script], options) : spawn(line, { ...options, shell: true });
    const run: Running = { child, port, state: { status: 'starting', url: null, command, error: null, ...(note ? { note } : {}), ...pr } };
    this.running.set(agentId, run);
    this.set(agentId, run.state);

    let output = '';
    const names = loopbackNames();
    const starting = () => run.state.status === 'starting' && this.running.get(agentId) === run;
    const ready = (url: string) => {
      if (!starting()) return;
      clearTimeout(timer);
      clearTimeout(probing);
      run.state = { ...run.state, status: 'running', url };
      this.set(agentId, run.state);
    };
    const timer = setTimeout(() => {
      if (run.state.status !== 'starting') return;
      this.fail(agentId, run, `The app did not print a local address or answer on port ${port} within a minute.\n\n${tail(output)}`);
    }, PREVIEW_READY_MS);
    // Any answer at all means something is listening on the port it was given.
    const probe = async () => {
      while (starting()) {
        try {
          const res = await fetch(`http://127.0.0.1:${port}${settings.ready.path ?? '/'}`, { redirect: 'manual', signal: AbortSignal.timeout(2_000) });
          await res.body?.cancel();
          return ready(`http://localhost:${port}/`);
        } catch {
          await new Promise((r) => setTimeout(r, PREVIEW_PROBE_EVERY_MS));
        }
      }
    };
    const probing = setTimeout(() => void probe(), settings.ready.path ? 0 : PREVIEW_PROBE_AFTER_MS);
    const read = (chunk: Buffer) => {
      output = (output + chunk.toString('utf8')).slice(-8_000);
      if (run.state.status !== 'starting') return;
      const found = findLocalPort(output);
      const url = findLocalUrl(output, names) ?? (found ? `http://localhost:${found}/` : null);
      if (url) ready(url);
    };
    child.stdout?.on('data', read);
    child.stderr?.on('data', read);
    child.once('error', (err) => {
      clearTimeout(timer);
      clearTimeout(probing);
      this.fail(agentId, run, `${command} could not start: ${err.message}`);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      clearTimeout(probing);
      if (this.running.get(agentId) !== run) return;
      this.running.delete(agentId);
      this.set(agentId, { ...run.state, status: 'error', url: null, error: `${command} stopped (${signal ?? `exit ${code}`}).\n\n${tail(output)}` });
    });
    return this.state(agentId);
  }

  /**
   * Who has the port now, or null when it is free: another worker's app the
   * office runs, or a program listening on it. One running from this worker's
   * own folder is its own.
   */
  private async portUser(agentId: string, dir: string, port: number): Promise<{ own: boolean; who: string } | null> {
    for (const [id, other] of this.running) if (id !== agentId && other.port === port) return { own: false, who: `${this.workers.name(id)}’s app` };
    if (!(await inUse(port))) return null;
    const owner = await this.ownerOf(port);
    if (!owner) return { own: false, who: 'another program' };
    // lsof says where the program runs with symlinks resolved, as /private/var for /var on a Mac.
    const inside = relative(realpathSync(dir), owner.cwd);
    return { own: !inside.startsWith('..') && !isAbsolute(inside), who: `${owner.command} in ${owner.cwd}` };
  }

  /** Starts the frontend's backend if it isn't running and waits for it: its address, without a trailing slash, or why there is none. */
  private async backendUrl(agentId: string): Promise<{ url: string } | { error: string }> {
    const backendId = this.pairs.get(agentId)!;
    const name = this.workers.name(backendId);
    const dir = this.workers.dir(backendId);
    if (!dir) return { error: `${name}, the backend this app runs against, has no folder of its own to run from.` };
    // So the tab says what it is waiting for.
    this.set(agentId, { ...STOPPED, status: 'starting' });
    await this.start(backendId, dir);
    const backend = await this.settled(backendId);
    if (backend.status === 'running' && backend.url) return { url: backend.url.replace(/\/$/, '') };
    return { error: `${name}’s app, the backend this one runs against, did not start, so this one did not either.\n\n${backend.error ?? `${name}’s app was stopped.`}` };
  }

  /** The package.json script to run, as chosen or the folder's own, or why there is none. */
  private script(agentId: string, dir: string, choice: Partial<PreviewChoice>): Launch | string {
    const given = choice.folder !== undefined || choice.script !== undefined;
    const target: Partial<PreviewChoice> = given ? choice : (this.choose(agentId, listApps(dir)) ?? {});
    const appDir = resolve(dir, target.folder ?? '');
    const folder = relative(dir, appDir);
    if (folder.startsWith('..') || isAbsolute(folder)) return `${target.folder} is not inside this worker’s folder.`;
    const pkg = readPackage(appDir);
    if (!pkg) return folder ? `${folder} has no package.json, so there is no app to run there.` : 'This worker’s folder has no package.json, so there is no app to run.';
    const script = target.script ?? pickScript(pkg);
    if (!script) return 'The package.json has no "dev" or "start" script to run the app with.';
    if (!scriptsOf(pkg).includes(script)) return `The package.json${folder ? ` in ${folder}` : ''} has no "${script}" script.`;
    this.chosen.set(agentId, { folder, script });
    return { folder, manager: lockfileManager(appDir) ?? packageManager(dir), script };
  }

  settled(agentId: string): Promise<PreviewState> {
    return new Promise((done) => {
      const check = () => {
        const state = this.state(agentId);
        if (state.status === 'starting') return;
        unsubscribe();
        done(state);
      };
      const unsubscribe = this.bus.subscribe((event) => {
        if (event.type === 'preview' && event.agentId === agentId) check();
      });
      check();
    });
  }

  /**
   * Stops the worker's app, and with `alsoBackend` the one it runs against.
   * A backend stopped on purpose is no longer one: its frontends' pairings
   * go, and they are told.
   */
  stop(agentId: string, alsoBackend = false): PreviewState {
    const backendId = this.pairs.get(agentId);
    if (alsoBackend && backendId) this.stop(backendId);
    const frontends = this.frontendsOf(agentId);
    const state = this.halt(agentId);
    if (!frontends.length) return state;
    for (const frontend of frontends) this.pairs.delete(frontend);
    this.save();
    for (const id of [agentId, ...frontends]) this.emit(id);
    return this.state(agentId);
  }

  /** Stops the worker's app, keeping its pairings, as when the office closes. */
  private halt(agentId: string): PreviewState {
    this.starting.delete(agentId);
    const run = this.running.get(agentId);
    if (run) {
      this.running.delete(agentId);
      if (run.child) kill(run.child);
    }
    this.calls.delete(agentId);
    this.consoleLines.delete(agentId);
    if (!run && !this.states.has(agentId)) return this.state(agentId);
    this.states.delete(agentId);
    this.emit(agentId);
    for (const frontend of this.frontendsOf(agentId)) this.emit(frontend);
    return this.state(agentId);
  }

  stopAll(): void {
    for (const id of new Set([...this.running.keys(), ...this.starting.keys()])) this.halt(id);
  }

  private fail(agentId: string, run: Running, error: string): void {
    if (this.running.get(agentId) !== run) return;
    this.running.delete(agentId);
    if (run.child) kill(run.child);
    this.set(agentId, { ...run.state, status: 'error', url: null, error });
  }

  /** Keeps the worker's app's new state and tells the office, and the frontends it is a backend for. */
  private set(agentId: string, state: PreviewState): PreviewState {
    this.states.set(agentId, state);
    this.emit(agentId);
    for (const frontend of this.frontendsOf(agentId)) this.emit(frontend);
    return this.state(agentId);
  }

  private emit(agentId: string): void {
    this.bus.emit({ type: 'preview', agentId, preview: this.state(agentId) });
  }
}

function kill(child: ChildProcess): void {
  try {
    if (child.pid) process.kill(-child.pid, 'SIGTERM');
  } catch {
    // Already gone.
  }
}
