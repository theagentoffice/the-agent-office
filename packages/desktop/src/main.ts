import { spawn, execFile, execFileSync, type ChildProcess, type ChildProcessByStdio } from 'node:child_process';
import { appendFileSync, createWriteStream, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { app, BrowserWindow, dialog, ipcMain, nativeImage, net, powerSaveBlocker, safeStorage, screen, session, shell, systemPreferences, webContents, type IpcMainInvokeEvent, type MessageBoxOptions, type OpenDialogOptions, type WebContents } from 'electron';
import type { AppUpdater } from 'electron-updater';
import { saveCapture } from './capture.js';
import { COMPONENTS, hashComponents, MANIFEST_ASSET, planUpdate, type Asset } from './components.js';
import { crashChoice } from './crash.js';
import { classifyLink, linkInArgs, LINK_PROTOCOL, type Link } from './links.js';
import { linuxFeed, linuxInstall, replaceAppImage, startAfterExit } from './linux-update.js';
import { isLocalPage } from './local-page.js';
import { forwardedEvent, WorkerLogins } from './logins.js';
import { drive, DriveError, hiddenPreviewOptions, isDriveAsk, OffAppError, onWhite, originOf, PREVIEW_PARTITION_NAME, previewSessionOf, type ConsoleLine, type DriveAsk, type DrivenPage, type DrivenTabs, type DriveReply } from './drive.js';
import { maskCall, maskText, watchNetwork, type NetworkCall } from './network.js';
import { popOutAddress, PopOuts } from './popout.js';
import { canReplace, replaceApp } from './replace.js';
import { SeasonIcon, seasonIconHandler } from './season-icon.js';
import { secretsReply } from './secrets.js';
import { MAX_TABS, popupPage, startPages, TabList } from './tabs.js';
import { StayAwake, steppingAwayOf } from './stay-awake.js';
import { cleanJob, Timelapse } from './timelapse.js';
import { fallbackPath, loginShell, parseShellEnv, parseShellPath, SHELL_PATH_TIMEOUT_MS, shellEnvCommand } from './shell-path.js';
import { windowSize } from './window-size.js';
import { graphicsSwitches, isWsl, takesLinks, wslOpener } from './wsl.js';

/** The office's state, where the server keeps it: `AGENT_OFFICE_HOME` moves it, as it does the server's. */
const STATE_DIR = process.env.AGENT_OFFICE_HOME ? resolve(process.env.AGENT_OFFICE_HOME.replace(/^~(?=\/|$)/, homedir())) : join(homedir(), '.agent-office');
const LOG_DIR = join(STATE_DIR, 'logs');
const LOG_FILE = join(LOG_DIR, 'desktop.log');
const READY_LINE = /listening on (http:\/\/127\.0\.0\.1:\d+)/;
const QUIT_GRACE_MS = 10_000;
/** Where the app looks for updates: this repo's latest release. */
const UPDATE_FEED = process.env.AO_UPDATE_FEED || 'https://api.github.com/repos/theagentoffice/the-agent-office/releases/latest';
const UPDATE_EVERY_MS = 6 * 60 * 60 * 1000;
const UPDATE_ASSET = 'The-Agent-Office-mac-arm64.zip';
/** The temp folders updates are put together in. */
const UPDATE_WORK = 'agent-office-update-';
const APP_BUNDLE = 'The Agent Office.app';
const SESSION_TOKEN_FILE = join(STATE_DIR, 'session-token');
const AUTH_PROTOCOL = LINK_PROTOCOL;
const DEV_AUTH_PORT = 4329;
/** The Preview tab's element picker, run in a worker's app. */
const PREVIEW_PRELOAD = join(dirname(fileURLToPath(import.meta.url)), 'preview-preload.cjs');
/**
 * Each worker's app keeps its storage apart from the office's and from every
 * other worker's, which may serve on the same address.
 */
const previewPartition = (agentId: string): string => `persist:preview-${agentId}`;
const previewSessions = new Map<string, string>();
const partitionOf = (agentId: string): string => previewSessions.get(agentId) ?? previewPartition(agentId);

const run = promisify(execFile);

// The window sends app_crashed for this line on its next launch; the server
// writes the same file (tracking/crashes.ts) and scrubs the error's first line
// into a signature before handing it over. The line keeps the process, the
// time, that first line and the top three function names, never a path.
process.on('uncaughtExceptionMonitor', (err) => {
  try {
    mkdirSync(STATE_DIR, { recursive: true });
    const error = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
    const frames = (err instanceof Error ? err.stack ?? '' : '').split('\n')
      .flatMap((line) => /^\s*at (?:async )?(?:new )?([A-Za-z_$][\w$.<>]*) \(/.exec(line)?.[1] ?? [])
      .slice(0, 3);
    const line = { process: 'main', at: new Date().toISOString(), error: error.split('\n')[0]!.slice(0, 500), frames };
    appendFileSync(join(STATE_DIR, 'pending-crashes'), `${JSON.stringify(line)}\n`);
  } catch {
    // Nothing to be done while crashing.
  }
});

type UpdateStatus = 'idle' | 'checking' | 'current' | 'available' | 'downloading' | 'installing' | 'error';

interface UpdateState {
  current: string;
  status: UpdateStatus;
  latest: string | null;
  notes: string;
  progress: number;
  error: string | null;
  canInstall: boolean;
}

interface Release {
  latest: string;
  pageUrl: string | null;
  zipUrl: string | null;
  /** Where electron-updater finds the Linux build (src/linux-update.ts). */
  linuxFeed: string | null;
  /** The release's assets by name, for a component update (src/components.ts). */
  assets: Map<string, Asset>;
}

let server: ChildProcess | null = null;
let officeUrl: string | null = null;
let window: BrowserWindow | null = null;
let quitting = false;
/** Stepping away, as the office server says (ASK-330). */
const stayAwake = new StayAwake(powerSaveBlocker);
let quitPending = false;
let quitConfirmation: ((confirmed: boolean) => void) | null = null;
let recentOutput = '';
const announced = new Set<string>();
let release: Release | null = null;
let update: UpdateState = {
  current: app.getVersion(),
  status: 'idle',
  latest: null,
  notes: '',
  progress: 0,
  error: null,
  canInstall: false,
};
let pendingAuthCallback: string | null = null;
let pendingOfficeLink: string | null = null;
let pendingReportLink: string | null = null;
let devAuthServer: Server | null = null;
/** Each previewed page, in the tab, the pop-out or out of sight, and the worker whose app it is. */
const previewGuests = new Map<number, string>();
/** Each worker's pop-out, the office's page showing only its Preview (issue #697). */
const popOuts = new PopOuts<BrowserWindow>(() => window);
// The season's icon while the office's decorations are on (src/season-icon.ts), from the icons stage.mjs copies in beside this file.
const seasonIcon = new SeasonIcon(join(dirname(fileURLToPath(import.meta.url)), 'icons'), {
  load: (path) => {
    const image = nativeImage.createFromPath(path);
    return image.isEmpty() ? null : image;
  },
  dock: process.platform === 'darwin' ? app.dock : undefined,
});

/** The windows showing the office's page: the office, and each worker's pop-out. */
function officeWindows(): BrowserWindow[] {
  return [...(window && !window.isDestroyed() ? [window] : []), ...popOuts.all()];
}

/**
 * What a closed pop-out hands back to the Preview tab: its pages, the app's
 * address they were opened on, and from the pop-out's own page the pins and
 * calls waiting and its Network and Console lists, which the UI checks.
 */
interface HandedBack {
  urls: string[];
  current: number;
  app: string | null;
  waiting?: unknown;
  recent?: unknown;
}
/** What pop-outs that closed while the office window was closed handed back, for its Preview tab once it opens again. */
const handedBack = new Map<string, HandedBack>();
/** The Preview's pages for each worker, in the tab or its pop-out, in the order its tab strip shows them, and the one in front (issue #693). */
const shownTabs = new Map<string, TabList>();
/** How many tabs each worker's pages have opened, so a step knows when one of its own did. */
const tabOpens = new Map<string, number>();
/** How long a step waits for a tab its page opened to show up. */
const TAB_OPEN_MS = 5_000;
/** Each previewed page's latest fetch and XHR calls, kept until the office knows whose page it is. */
const previewCalls = new Map<number, NetworkCall[]>();
const PREVIEW_CALLS_KEPT = 50;
const previewConsole = new Map<number, ConsoleLine[]>();
const PREVIEW_CONSOLE_KEPT = 200;
const PREVIEW_CONSOLE_CHARS = 4_000;
/** Each previewed page's count of calls on their way, which a worker's step waits on (issue #640). */
const previewBusy = new Map<number, () => number>();
/** The values typed into each worker's page, masked in its calls and console from then on. */
const previewSecrets = new Map<string, string[]>();
const loginPasswords = new Map<string, Set<string>>();
const workerLogins = new WorkerLogins();
const masksOf = (agentId: string): string[] => [...(previewSecrets.get(agentId) ?? []), ...(loginPasswords.get(agentId) ?? [])];
const maskLogin = (agentId: string, password: string) => loginPasswords.set(agentId, (loginPasswords.get(agentId) ?? new Set()).add(password));
/** The calls each worker's pages made, and what they wrote to their consoles, during the step it is taking. */
const stepCalls = new Map<string, NetworkCall[]>();
const stepConsole = new Map<string, ConsoleLine[]>();
/** A worker's tabs opened out of sight, for its steps while its Preview isn't open, and the steps on them now. */
interface HiddenPreview {
  tabs: WindowTabs;
  idle: ReturnType<typeof setTimeout> | null;
  steps: number;
  closing: boolean;
}
const hiddenPreviews = new Map<string, HiddenPreview>();
const HIDDEN_PREVIEW_IDLE_MS = 10 * 60 * 1000;
/** The preload's answers to a step's questions, by question, from the page and the frame asked. */
const pageAnswers = new Map<number, { sender: number; frame: string; done: (answer: unknown) => void }>();
let pageAsks = 0;
const PAGE_ANSWER_MS = 5_000;
/** How long a frame in a page has to answer; one with no preload never does (issue #745). */
const FRAME_ANSWER_MS = 1_500;
const isWebPage = (url: string): boolean => /^https?:\/\//i.test(url);
const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** A worker's open tabs somewhere, as a step takes them (issue #693). */
interface TabSurface {
  readonly list: TabList;
  contents(id: number): WebContents | null;
  select(id: number): void;
  close(id: number): Promise<void>;
}

/** A worker's tabs out of sight, a window of its own for each, for its steps while its Preview isn't open (issue #640). */
class WindowTabs implements TabSurface {
  readonly list = new TabList();
  readonly windows = new Map<number, BrowserWindow>();
  /** Each tab's address. */
  private readonly urls = new Map<number, string>();

  constructor(
    private readonly agentId: string,
    private readonly options: () => Electron.BrowserWindowConstructorOptions,
    private readonly emptied: () => void,
  ) {}

  /** A new tab for `url`, in front, for the caller to load; null when MAX_TABS are open. */
  open(url: string): BrowserWindow | null {
    if (this.list.ids.length >= MAX_TABS) return null;
    const win = new BrowserWindow({ ...this.options(), show: false });
    guardPreview(win.webContents, this.agentId);
    const id = win.webContents.id;
    this.windows.set(id, win);
    this.list.add(id);
    this.urls.set(id, url);
    const went = (_event: unknown, to: string) => this.urls.set(id, to);
    win.webContents.on('did-navigate', went);
    win.webContents.on('did-navigate-in-page', went);
    win.on('closed', () => {
      this.windows.delete(id);
      this.list.remove(id);
      this.urls.delete(id);
      if (!this.windows.size) this.emptied();
    });
    return win;
  }

  contents(id: number): WebContents | null {
    const win = this.windows.get(id);
    return win && !win.isDestroyed() ? win.webContents : null;
  }

  select(id: number): void {
    this.list.select(id);
  }

  close(id: number): Promise<void> {
    const win = this.windows.get(id);
    if (!win || win.isDestroyed()) return Promise.resolve();
    return new Promise((resolve) => {
      win.once('closed', () => resolve());
      win.destroy();
    });
  }

  closeAll(): void {
    for (const win of [...this.windows.values()]) if (!win.isDestroyed()) win.destroy();
  }

  /** Each tab's address and the one in front, to show them elsewhere. */
  pages(): { urls: string[]; current: number } {
    const urls = this.list.ids.map((id) => this.contents(id)?.getURL() || this.urls.get(id) || '');
    return { urls, current: Math.max(0, this.list.ids.indexOf(this.list.current ?? -1)) };
  }
}

function clearOwnPreview(agentId: string): void {
  previewSessions.delete(agentId);
  const partition = previewPartition(agentId);
  if (!PREVIEW_PARTITION_NAME.test(partition) || !existsSync(join(app.getPath('userData'), 'Partitions', partition.slice('persist:'.length)))) return;
  const own = session.fromPartition(partition);
  void Promise.all([own.clearStorageData(), own.clearCache()]).catch((err: Error) => logLine(`could not clear ${partition}: ${err.message}`));
}

/** PATH plus the certificate and proxy settings from the login shell, read in one go. */
function loginShellEnv(): Record<string, string> {
  const started = Date.now();
  try {
    const out = execFileSync(loginShell(process.env.SHELL, userInfo().shell), ['-ilc', shellEnvCommand()], {
      encoding: 'utf8',
      timeout: SHELL_PATH_TIMEOUT_MS,
    });
    const path = parseShellPath(out);
    if (path) return { ...parseShellEnv(out), PATH: path };
    logLine('login shell printed no PATH; using the default one plus the usual install folders');
  } catch (err) {
    logLine(`login shell PATH failed after ${Date.now() - started}ms (${(err as Error).message.split('\n')[0]}); using the default one plus the usual install folders`);
  }
  return { PATH: fallbackPath(process.env.PATH, homedir()) };
}

function logTail(): string {
  return recentOutput.trim().split('\n').slice(-15).join('\n');
}

function startFailure(err: Error): string {
  const busy = /EADDRINUSE[^\n]*:(\d+)/.exec(recentOutput);
  if (busy) {
    return `Port ${busy[1]} is already in use, probably by \`npm run dev\` or another copy of The Agent Office. They share your office data, so only one can run at a time. Quit the other one, then open The Agent Office again.`;
  }
  return `${err.message}\n\n${logTail()}`;
}

function startServer(): Promise<string> {
  mkdirSync(LOG_DIR, { recursive: true });
  const log = createWriteStream(LOG_FILE, { flags: 'a' });
  log.write(`\n--- ${new Date().toISOString()} The Agent Office ${app.getVersion()} ---\n`);

  const child = spawn(process.execPath, [join(app.getAppPath(), 'server', 'dist', 'index.js')], {
    // The app's version is for the feedback Pam drafts; the server's own package has another.
    env: { ...process.env, ...loginShellEnv(), ELECTRON_RUN_AS_NODE: '1', AGENT_OFFICE_APP_VERSION: app.getVersion() },
    // The IPC channel is how the server has check_api's secrets locked and unlocked with safeStorage.
    stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
  }) as ChildProcessByStdio<null, Readable, Readable>;
  server = child;
  child.on('message', (message) => {
    const reply = secretsReply(message, safeStorage);
    if (reply && child.connected) child.send(reply);
    if (isDriveAsk(message)) void drivePreview(message).then((answer) => child.connected && child.send(answer));
    const away = steppingAwayOf(message);
    if (away !== null) stayAwake.set(away);
    const stopped = message as { type?: unknown; agentId?: unknown } | null;
    // The worker's app stopped: its tabs out of sight close; the Preview tab and pop-out close theirs on it themselves.
    if (stopped?.type === 'preview.stopped' && typeof stopped.agentId === 'string') closeHiddenPreview(stopped.agentId);
    if (stopped?.type === 'preview.ended' && typeof stopped.agentId === 'string') clearOwnPreview(stopped.agentId);
    const news = previewSessionOf(message);
    if (news && partitionOf(news.agentId) !== news.partition) closeHiddenPreview(news.agentId);
    if (news) previewSessions.set(news.agentId, news.partition);
  });
  child.stdout.pipe(log, { end: false });
  child.stderr.pipe(log, { end: false });
  const remember = (chunk: Buffer) => {
    recentOutput = (recentOutput + chunk.toString('utf8')).slice(-8_000);
  };
  child.stderr.on('data', remember);

  return new Promise((resolve, reject) => {
    let seen = '';
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      remember(Buffer.from(chunk));
      if (officeUrl) return;
      seen += chunk;
      const match = READY_LINE.exec(seen);
      if (match) resolve(match[1]!);
    });
    child.once('exit', (code, signal) => {
      server = null;
      // With no office there are no workers to stay awake for, whether it stopped or the app is quitting.
      stayAwake.set(false);
      if (!officeUrl) reject(new Error(`The office server stopped before it was ready (${signal ?? `exit ${code}`}).`));
      else if (!quitting) {
        void serverFailed('The Agent Office stopped', `The office server stopped unexpectedly.\n\n${logTail()}\n\nLog: ${LOG_FILE}`);
      }
    });
  });
}

function isOffice(url: string): boolean {
  return !!officeUrl && new URL(url).origin === new URL(officeUrl).origin;
}

function isAuthRedirect(url: string): boolean {
  const parsed = new URL(url);
  return parsed.origin === 'https://hxqmsyucmccdohamoapl.supabase.co'
    || parsed.hostname === 'accounts.google.com'
    || parsed.hostname.endsWith('.google.com');
}

/**
 * A previewed page stays on web pages and opens no windows: a window it asks
 * for opens as a new tab (openTab, issue #693). Nothing goes to the browser
 * either: the page could do that by script, with no click. It may leave the
 * app, as for a sign-in page; a worker's clicks and typing there wait for the
 * user to let it use that site (drive.ts).
 */
function guardPreview(contents: WebContents, agentId: string | null): void {
  contents.setWindowOpenHandler(({ url }) => {
    const page = popupPage(url);
    if (page) openTab(contents, page);
    return { action: 'deny' };
  });
  const stayOnWeb = (event: Electron.Event, url: string) => {
    if (!isWebPage(url)) event.preventDefault();
  };
  contents.on('will-navigate', stayOnWeb);
  contents.on('will-redirect', stayOnWeb);
  if (agentId) previewGuests.set(contents.id, agentId);
  const id = contents.id;
  const busy = watchNetwork(
    contents.debugger,
    String(id),
    (made) => {
      const owner = previewGuests.get(id);
      const call = { ...(owner ? maskCall(made, masksOf(owner)) : made), tab: tabOf(id) };
      previewCalls.set(id, [...(previewCalls.get(id) ?? []), call].slice(-PREVIEW_CALLS_KEPT));
      if (!owner) return;
      stepCalls.get(owner)?.push(call);
      // With the office window closed, the worker still reads its calls with preview_network.
      if (window && !window.isDestroyed()) window.webContents.send('preview:event', owner, { kind: 'request', call });
      else if (server?.connected) server.send({ type: 'preview.call', agentId: owner, call });
      popOuts.get(owner)?.webContents.send('preview:event', owner, { kind: 'request', call });
    },
    (documentUrl) => isLocalPage(documentUrl),
  );
  if (busy) previewBusy.set(id, busy);
  contents.on('console-message', (event) => {
    const owner = previewGuests.get(id);
    const message = maskText(event.message.slice(0, PREVIEW_CONSOLE_CHARS), owner ? masksOf(owner) : []);
    const line: ConsoleLine = { level: event.level, message, source: event.sourceId ? `${event.sourceId}:${event.lineNumber}` : '', at: Date.now(), tab: tabOf(id) };
    previewConsole.set(id, [...(previewConsole.get(id) ?? []), line].slice(-PREVIEW_CONSOLE_KEPT));
    if (!owner) return;
    stepConsole.get(owner)?.push(line);
    // With the office window closed, the worker still reads it with preview_console.
    if (window && !window.isDestroyed()) window.webContents.send('preview:event', owner, { kind: 'console', line });
    else if (server?.connected) server.send({ type: 'preview.console', agentId: owner, line });
    popOuts.get(owner)?.webContents.send('preview:event', owner, { kind: 'console', line });
  });
  contents.once('destroyed', () => {
    previewGuests.delete(id);
    previewCalls.delete(id);
    previewConsole.delete(id);
    previewBusy.delete(id);
    for (const list of shownTabs.values()) list.remove(id);
  });
}

/** Every worker's tabs out of sight. */
const windowTabs = (): WindowTabs[] => [...hiddenPreviews.values()].map((h) => h.tabs);

/** The number of the worker's tab a page is, from 1. */
function tabOf(id: number): number {
  for (const list of [...shownTabs.values(), ...windowTabs().map((t) => t.list)]) {
    const n = list.number(id);
    if (n) return n;
  }
  return 1;
}

/**
 * A page asked for a new window, as a link with target=_blank or a sign-in
 * popup does: it becomes a new tab beside it, in front (issue #693). Once
 * MAX_TABS are open it opens nowhere, and the page stays as it was.
 */
function openTab(opener: WebContents, url: string): void {
  const agentId = previewGuests.get(opener.id);
  const opened = () => agentId && tabOpens.set(agentId, (tabOpens.get(agentId) ?? 0) + 1);
  const own = windowTabs().find((t) => t.windows.has(opener.id));
  const win = own?.open(url);
  if (win) {
    void loadPage(win.webContents, url).catch(() => {});
    return void opened();
  }
  // The tab strip of the window the page is in, the office's or the pop-out's.
  const host = opener.hostWebContents;
  const inTab = agentId && !own && host && !host.isDestroyed();
  if (inTab && (shownTabs.get(agentId)?.ids.length ?? 0) < MAX_TABS) {
    host.send('preview:event', agentId, { kind: 'tab-open', url });
    return void opened();
  }
}

/** A worker's tabs in its Preview, the office's or its pop-out's, which that window's tab strip opens, shows and closes. */
function tabsIn(host: WebContents, agentId: string, list: TabList): TabSurface {
  return {
    list,
    contents: (id) => {
      const contents = webContents.fromId(id);
      return contents && !contents.isDestroyed() ? contents : null;
    },
    select: (id) => {
      list.select(id);
      host.send('preview:event', agentId, { kind: 'tab-select', id });
    },
    close: async (id) => {
      host.send('preview:event', agentId, { kind: 'tab-close', id });
      for (let waited = 0; list.ids.includes(id) && waited < TAB_OPEN_MS; waited += 100) await sleep(100);
    },
  };
}

/** The tab in front in the worker's Preview, when that is in `host`'s window. */
function frontIn(host: WebContents | undefined, agentId: unknown): WebContents | null {
  const id = typeof agentId === 'string' ? shownTabs.get(agentId)?.current : null;
  const contents = id ? webContents.fromId(id) : undefined;
  return contents && !contents.isDestroyed() && !!host && contents.hostWebContents === host ? contents : null;
}

/** Each page showing a worker's app in `host`'s window. */
function previewsIn(host: WebContents, agentId: unknown): WebContents[] {
  return [...previewGuests].flatMap(([id, owner]) => {
    const contents = owner === agentId ? webContents.fromId(id) : undefined;
    return contents && !contents.isDestroyed() && contents.hostWebContents === host ? [contents] : [];
  });
}

/** Asks the preload in a previewed page, or in one of its frames, and waits for its answer. */
function askPage(contents: WebContents, command: Record<string, unknown>, frame: Electron.WebFrameMain = contents.mainFrame, ms = PAGE_ANSWER_MS): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const id = ++pageAsks;
    const timer = setTimeout(() => {
      pageAnswers.delete(id);
      reject(new DriveError('The page did not answer. It may still be loading; try again.'));
    }, ms);
    pageAnswers.set(id, { sender: contents.id, frame: frame.frameToken, done: (answer) => (clearTimeout(timer), resolve(answer)) });
    try {
      frame.send('preview:command', { ...command, id });
    } catch {
      // A frame gone since it was listed.
    }
  });
}

/** Where a frame's page is from: its own origin, or its address's when it has an opaque one, as a sandboxed frame does. */
const frameOrigin = (frame: Electron.WebFrameMain): string => originOf(frame.origin) ?? originOf(frame.url) ?? frame.url;

/**
 * The worker's tabs the user can see: in its pop-out, or in the Preview tab
 * while it is open. The tab keeps its pages while it is closed, which still
 * say they are visible but take no clicks or typing, so the window says.
 */
async function shownPreview(agentId: string): Promise<TabSurface | null> {
  const host = popOuts.host(agentId);
  const list = shownTabs.get(agentId);
  if (!list?.ids.length || !host || !host.isVisible() || host.isMinimized()) return null;
  const open = await host.webContents
    .executeJavaScript(`[...document.querySelectorAll('webview')].some((v) => { try { return ${JSON.stringify(list.ids)}.includes(v.getWebContentsId()) && v.checkVisibility(); } catch { return false; } })`)
    .catch(() => false);
  return open === true ? tabsIn(host.webContents, agentId, list) : null;
}

/**
 * The worker's page out of sight (issue #640), in its own storage, so its
 * steps go on while its Preview isn't open. It closes 10 minutes after its
 * last step, or once the user's Preview shows the page.
 */
async function openHiddenPreview(agentId: string, url: string): Promise<WindowTabs> {
  const open = hiddenPreviews.get(agentId);
  if (open?.tabs.windows.size) return open.tabs;
  if (!originOf(url) || !isLocalPage(url) || !PREVIEW_PARTITION_NAME.test(previewPartition(agentId))) throw new DriveError(`${url} is not on this computer.`);
  const entry: HiddenPreview = {
    tabs: new WindowTabs(agentId, () => hiddenPreviewOptions(PREVIEW_PRELOAD, partitionOf(agentId)), () => {
      if (entry.idle) clearTimeout(entry.idle);
      if (hiddenPreviews.get(agentId) === entry) hiddenPreviews.delete(agentId);
    }),
    idle: null,
    steps: 0,
    closing: false,
  };
  hiddenPreviews.set(agentId, entry);
  // The Preview tab's pages while it is closed, the one in front included, so reopening it finds them as they were.
  const shown = shownTabs.get(agentId);
  const pages = (shown?.ids ?? []).flatMap((id) => {
    const contents = webContents.fromId(id);
    return contents && !contents.isDestroyed() ? [{ id, url: contents.getURL() }] : [];
  });
  const { urls, front } = startPages(pages, shown?.current ?? null, url);
  const wins = urls.map((page) => entry.tabs.open(page)!);
  await Promise.all(
    wins.map((win, i) =>
      loadPage(win.webContents, urls[i]!).catch((err: Error) => {
        if (i !== front) return;
        closeHiddenPreview(agentId);
        throw new DriveError(`${urls[i]} did not load: ${err.message}`);
      }),
    ),
  );
  entry.tabs.select(wins[front]!.webContents.id);
  return entry.tabs;
}

function closeHiddenPreview(agentId: string): void {
  const entry = hiddenPreviews.get(agentId);
  if (!entry) return;
  if (entry.steps) {
    entry.closing = true;
    return;
  }
  hiddenPreviews.delete(agentId);
  if (entry.idle) clearTimeout(entry.idle);
  entry.tabs.closeAll();
}

/** A picture of a previewed page, or part of it, as a base64 PNG on white (onWhite); null when it gave none. */
async function pagePng(contents: WebContents, rect?: Electron.Rectangle): Promise<string | null> {
  const image = await contents.capturePage(rect);
  if (image.isEmpty()) return null;
  const size = image.getSize();
  return nativeImage.createFromBitmap(onWhite(image.toBitmap()), { ...size, scaleFactor: image.getScaleFactors()[0] ?? 1 }).toPNG().toString('base64');
}

/** Loads a page; one that redirects on the way, which Electron calls aborted, still loaded. */
function loadPage(contents: WebContents, url: string): Promise<void> {
  return contents.loadURL(url).catch((err: Error) => {
    if (!/ERR_ABORTED/.test(err.message)) throw err;
  });
}

/** A step of a worker's on its own page, which the office server asked for (issue #640). */
async function drivePreview(ask: DriveAsk): Promise<DriveReply> {
  const { id, agentId } = ask;
  previewSecrets.set(agentId, ask.secrets);
  if (ask.op === 'type' && typeof ask.args.onlyOn === 'string' && typeof ask.args.text === 'string') workerLogins.add(agentId, ask.args.onlyOn, ask.args.text);
  let surface: TabSurface;
  try {
    const shown = await shownPreview(agentId);
    // The user's Preview takes over from the tabs out of sight; the storage is the same, so a login carries over.
    if (shown) closeHiddenPreview(agentId);
    surface = shown ?? (await openHiddenPreview(agentId, ask.url));
  } catch (err) {
    return { type: 'preview.drive.reply', id, error: (err as Error).message };
  }
  const hidden = hiddenPreviews.get(agentId);
  const unseen = hidden?.tabs === surface ? hidden : null;
  if (unseen) {
    unseen.steps++;
    if (unseen.idle) clearTimeout(unseen.idle);
  }
  const calls: NetworkCall[] = [];
  stepCalls.set(agentId, calls);
  const lines: ConsoleLine[] = [];
  stepConsole.set(agentId, lines);
  // The strip says so in the window the step is seen in, until it is done.
  const seenIn = popOuts.host(agentId)?.webContents;
  seenIn?.send('preview:event', agentId, { kind: 'driving', on: true });
  const pageOf = (contents: WebContents): DrivenPage => ({
    url: () => contents.getURL(),
    title: () => contents.getTitle(),
    send: (method, params) => contents.debugger.sendCommand(method, params),
    ask: (command) => askPage(contents, command),
    frames: () =>
      contents.mainFrame.framesInSubtree.flatMap((frame) =>
        frame.parent && !frame.detached ? [{ key: frame.frameToken, origin: frameOrigin(frame), ask: (command) => askPage(contents, command, frame, FRAME_ANSWER_MS).catch(() => null) }] : [],
      ),
    focused: () => {
      const frame = contents.focusedFrame;
      return frame?.parent ? frameOrigin(frame) : null;
    },
    load: (url) => loadPage(contents, url),
    busy: () => contents.isLoading() || (previewBusy.get(contents.id)?.() ?? 0) > 0,
    calls: () => [...calls],
    console: () => [...lines],
    shot: () => pagePng(contents),
  });
  const open = () => surface.list.ids.flatMap((tab) => surface.contents(tab) ?? []);
  const before = new Set(surface.list.ids);
  const opens = tabOpens.get(agentId) ?? 0;
  const tabs: DrivenTabs = {
    pages: () => open().map(pageOf),
    current: () => Math.max(0, open().findIndex((c) => c.id === surface.list.current)),
    select: (index) => {
      const contents = open()[index];
      if (contents) surface.select(contents.id);
    },
    close: async (index) => {
      const contents = open()[index];
      if (contents) await surface.close(contents.id);
    },
    // Only a tab the step's own page opened, once it is there.
    opened: async () => {
      if ((tabOpens.get(agentId) ?? 0) === opens) return null;
      for (let waited = 0; waited < TAB_OPEN_MS; waited += 100) {
        const at = open().findIndex((c) => !before.has(c.id));
        if (at >= 0) return at;
        await sleep(100);
      }
      return null;
    },
  };
  try {
    return { type: 'preview.drive.reply', id, result: await drive(tabs, ask.op, ask.args, ask.url, ask.origins ?? []) };
  } catch (err) {
    const why = err instanceof DriveError ? err.message : `The page could not do that: ${(err as Error).message}`;
    return { type: 'preview.drive.reply', id, error: maskText(why, masksOf(agentId)), ...(err instanceof OffAppError ? { offApp: err.origin } : {}) };
  } finally {
    if (stepCalls.get(agentId) === calls) stepCalls.delete(agentId);
    if (stepConsole.get(agentId) === lines) stepConsole.delete(agentId);
    if (seenIn && !seenIn.isDestroyed()) seenIn.send('preview:event', agentId, { kind: 'driving', on: false });
    if (unseen) {
      unseen.steps--;
      if (unseen.closing) closeHiddenPreview(agentId);
      else if (!unseen.steps) unseen.idle = setTimeout(() => closeHiddenPreview(agentId), HIDDEN_PREVIEW_IDLE_MS);
    }
  }
}

/** The office's preload, for its window and each pop-out. */
const OFFICE_PRELOAD = join(dirname(fileURLToPath(import.meta.url)), 'preload.cjs');

/**
 * A window of the office's page: the office's own, or a worker's pop-out,
 * whose Preview tabs are only ever that worker's, in its storage.
 */
function guardOfficePage(contents: WebContents, popOutOf: string | null): void {
  // The Preview tab's <webview>: only a web page, as a tab may open off the app (issue #693), in a worker's own storage, only with the picker as its preload, in each frame too (issue #745), and nothing more.
  contents.on('will-attach-webview', (event, prefs, params) => {
    const partition = params.partition ?? '';
    if (!popupPage(params.src ?? '') || !PREVIEW_PARTITION_NAME.test(partition) || (popOutOf && partition !== partitionOf(popOutOf))) return event.preventDefault();
    Object.assign(prefs, { preload: PREVIEW_PRELOAD, nodeIntegration: false, contextIsolation: true, sandbox: true, nodeIntegrationInSubFrames: true });
  });
  contents.on('did-attach-webview', (_event, guest) => guardPreview(guest, popOutOf));
  contents.setWindowOpenHandler(({ url }) => {
    // mailto: for links in admin messages (packages/ui/src/ui/sanitize.ts).
    if (/^(https?|mailto):/.test(url)) void openExternal(url);
    return { action: 'deny' };
  });
  contents.on('will-navigate', (event, url) => {
    if (isOffice(url) || isAuthRedirect(url)) return;
    event.preventDefault();
    if (/^https?:/.test(url)) void openExternal(url);
  });
}

/** The pages of the worker's tabs in its Preview, in order, and the one in front. */
function shownPages(agentId: string): { urls: string[]; current: number } {
  const list = shownTabs.get(agentId);
  const urls = (list?.ids ?? []).flatMap((id) => {
    const contents = webContents.fromId(id);
    return contents && !contents.isDestroyed() ? [contents.getURL()] : [];
  });
  return { urls, current: Math.max(0, list?.ids.indexOf(list.current ?? -1) ?? 0) };
}

/**
 * A worker's pop-out (issue #697): the office's page showing only its
 * Preview, on the tabs it had. Closing it brings them back to the Preview
 * tab, as Bring back does.
 */
function popOutPreview(agentId: string, urls: string[], current: number, appUrl: string | null): void {
  const open = popOuts.get(agentId);
  if (open) {
    open.focus();
    return;
  }
  const win = new BrowserWindow({
    title: 'Preview',
    width: 1280,
    height: 860,
    minWidth: 640,
    minHeight: 480,
    backgroundColor: '#1b1d23',
    webPreferences: { preload: OFFICE_PRELOAD, webviewTag: true },
  });
  popOuts.set(agentId, win);
  seasonIcon.dress(win);
  closeHiddenPreview(agentId);
  guardOfficePage(win.webContents, agentId);
  // What it hands back: its pages while they are still there, as the last ones go with the window, and what its Preview holds besides.
  let handed: HandedBack = { urls, current, app: appUrl };
  let asked = false;
  win.on('close', (event) => {
    if (asked) {
      // Closing now, unless a recording still being saved holds it (preview.ts), which asks again once it is.
      asked = false;
      return;
    }
    event.preventDefault();
    const pages = shownTabs.get(agentId)?.ids.some((id) => webContents.fromId(id)?.hostWebContents === win.webContents) ? shownPages(agentId) : null;
    const held = win.webContents.executeJavaScript('globalThis.handBackPopOut?.() ?? null').catch(() => null);
    void Promise.race([held, sleep(PAGE_ANSWER_MS).then(() => null)]).then((state: Partial<HandedBack> | null) => {
      handed = { ...handed, ...(state ?? {}), ...(pages ?? {}) };
      asked = true;
      if (!win.isDestroyed()) win.close();
    });
  });
  win.on('closed', () => {
    popOuts.delete(agentId, win);
    if (window && !window.isDestroyed()) window.webContents.send('preview:popped-in', agentId, handed);
    else handedBack.set(agentId, handed);
  });
  void win.loadURL(popOutAddress(officeUrl!, { agentId, urls, current, app: appUrl }));
}

function openWindow(): void {
  if (window) {
    window.show();
    window.focus();
    return;
  }
  window = new BrowserWindow({
    title: 'The Agent Office',
    // On the screen it opens on, which Electron centres it on: the main one.
    ...windowSize(screen.getPrimaryDisplay().workAreaSize),
    minWidth: 960,
    minHeight: 600,
    backgroundColor: '#1b1d23',
    // On a Mac the page draws the title bar: the window buttons stay, inset, and the page puts its left-pane toggle beside them.
    ...(process.platform === 'darwin' ? { titleBarStyle: 'hiddenInset' as const, trafficLightPosition: { x: 14, y: 12 } } : {}),
    webPreferences: { preload: OFFICE_PRELOAD, webviewTag: true },
  });
  seasonIcon.dress(window);
  guardOfficePage(window.webContents, null);
  // The microphone, for voice input, is the office's alone, and only ever audio. Anything else keeps Electron's default, which is to allow it.
  window.webContents.session.setPermissionRequestHandler((_contents, permission, callback, details) => {
    if (permission !== 'media') return callback(true);
    const types = 'mediaTypes' in details ? (details.mediaTypes ?? []) : [];
    callback(isOffice(details.requestingUrl) && types.length > 0 && types.every((type) => type === 'audio'));
  });
  window.webContents.session.setPermissionCheckHandler((_contents, permission, origin) => {
    if (permission !== 'media') return true;
    return !!officeUrl && origin === new URL(officeUrl).origin;
  });
  window.on('closed', () => {
    window = null;
    // A worker's page out of sight would keep the app from quitting with its last window.
    if (process.platform !== 'darwin') for (const agentId of [...hiddenPreviews.keys()]) closeHiddenPreview(agentId);
  });
  window.webContents.once('did-finish-load', () => {
    if (pendingAuthCallback) window?.webContents.send('auth:callback', pendingAuthCallback);
    if (pendingOfficeLink) window?.webContents.send('office:open', pendingOfficeLink);
    if (pendingReportLink) window?.webContents.send('report:open', pendingReportLink);
    pendingAuthCallback = null;
    pendingOfficeLink = null;
    pendingReportLink = null;
  });
  void window.loadURL(officeUrl!);
}

function deliverAuthCallback(url: string): void {
  if (window && !window.isDestroyed()) window.webContents.send('auth:callback', url);
  else pendingAuthCallback = url;
}

/** A showcase office to install, for the office to offer once it's open. */
function deliverOfficeLink(listingId: string): void {
  if (window && !window.isDestroyed()) window.webContents.send('office:open', listingId);
  else pendingOfficeLink = listingId;
}

/** A bug report from the web viewer, for the office to offer to a worker once it's open. */
function deliverReportLink(url: string): void {
  if (window && !window.isDestroyed()) window.webContents.send('report:open', url);
  else pendingReportLink = url;
}

/** Hands an agent-office:// link to the office, and brings the office forward when it's up. */
function deliverLink(link: Link | null): void {
  if (!link) return;
  if (link.kind === 'auth') deliverAuthCallback(link.url);
  else if (link.kind === 'report') deliverReportLink(link.url);
  else deliverOfficeLink(link.listingId);
  if (officeUrl) openWindow();
}

/** The Linux app under WSL on Windows 11, whose browser is Windows'. */
const wsl = process.platform === 'linux' && isWsl(readOsRelease(), existsSync('/proc/sys/fs/binfmt_misc/WSLInterop'));
const claimsLinks = takesLinks(app.isPackaged, process.env, wsl);

function readOsRelease(): string {
  try {
    return readFileSync('/proc/sys/kernel/osrelease', 'utf8');
  } catch {
    return '';
  }
}

/**
 * Opens a web or mailto: link in the browser: under WSL, Windows' (see
 * wslOpener), or the Linux one when Windows' can't be reached or fails to start.
 */
function openExternal(url: string): Promise<void> {
  const opener = wsl ? wslOpener(url, process.env.PATH) : null;
  if (!opener) return shell.openExternal(url);
  return new Promise((resolve, reject) => {
    spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' })
      .on('error', (err) => {
        logLine(`opening a link with ${opener[0]} failed: ${err.message}`);
        shell.openExternal(url).then(resolve, reject);
      })
      .on('spawn', resolve)
      .unref();
  });
}

function authRedirect(): string {
  if (claimsLinks) return `${AUTH_PROTOCOL}://auth/callback`;
  devAuthServer ??= createServer((req, res) => {
    const url = new URL(req.url ?? '/', `http://127.0.0.1:${DEV_AUTH_PORT}`);
    // In dev the scheme isn't claimed, so /office/<id> here stands in for agent-office://office/<id>.
    const office = url.pathname.startsWith('/office/') ? classifyLink(`${AUTH_PROTOCOL}:/${url.pathname}`) : null;
    if (office) {
      deliverLink(office);
      res.writeHead(200, { 'content-type': 'text/plain' }).end('Opened in The Agent Office. You can close this tab.');
      return;
    }
    if (url.pathname !== '/auth/callback') {
      res.writeHead(404).end();
      return;
    }
    deliverLink({ kind: 'auth', url: `${AUTH_PROTOCOL}://auth/callback${url.search}` });
    res.writeHead(200, { 'content-type': 'text/plain' }).end('Signed in. You can close this tab and return to The Agent Office.');
  })
    .on('error', (err) => logLine(`dev auth callback server failed: ${err.message}`))
    .listen(DEV_AUTH_PORT, '127.0.0.1');
  return `http://127.0.0.1:${DEV_AUTH_PORT}/auth/callback`;
}

function versionParts(version: string): number[] {
  return version.replace(/^v/, '').split('.').map((part) => parseInt(part, 10) || 0);
}

function isNewer(latest: string, current: string): boolean {
  const a = versionParts(latest);
  const b = versionParts(current);
  for (let i = 0; i < 3; i++) {
    if ((a[i] ?? 0) !== (b[i] ?? 0)) return (a[i] ?? 0) > (b[i] ?? 0);
  }
  return false;
}

function logLine(line: string): void {
  appendFileSync(LOG_FILE, `${new Date().toISOString()} ${line}\n`);
}

function setUpdate(next: Partial<UpdateState>): UpdateState {
  update = { ...update, ...next };
  window?.webContents.send('update:state', update);
  return update;
}

function appBundle(): string | null {
  const bundle = resolve(process.execPath, '..', '..', '..');
  return app.isPackaged && bundle.endsWith('.app') ? bundle : null;
}

/** The installed bundle, when this account can replace it with a new version; otherwise updates are downloaded by hand. */
function replaceableBundle(): string | null {
  const bundle = appBundle();
  return bundle && canReplace(bundle, tmpdir()) ? bundle : null;
}

async function checkForUpdate(announce: boolean): Promise<UpdateState> {
  if (update.status === 'downloading' || update.status === 'installing') return update;
  setUpdate({ status: 'checking', error: null });
  try {
    const res = await net.fetch(UPDATE_FEED, { headers: { accept: 'application/vnd.github+json' } });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const body = (await res.json()) as {
      tag_name?: string;
      html_url?: string;
      body?: string | null;
      assets?: Array<{ name?: string; browser_download_url?: string; size?: number }>;
    };
    const latest = (body.tag_name ?? '').replace(/^v/, '');
    if (!latest || !isNewer(latest, app.getVersion())) {
      release = null;
      return setUpdate({ status: 'current', latest: latest || null, notes: '', canInstall: false });
    }
    const assets = new Map<string, Asset>();
    for (const asset of body.assets ?? []) {
      if (asset.name && asset.browser_download_url && isDownload(asset.browser_download_url)) {
        assets.set(asset.name, { url: asset.browser_download_url, size: asset.size ?? 0 });
      }
    }
    release = {
      latest,
      pageUrl: body.html_url?.startsWith('https://') ? body.html_url : null,
      zipUrl: assets.get(UPDATE_ASSET)?.url ?? null,
      linuxFeed: linuxFeed(assets),
      assets,
    };
    const state = setUpdate({
      status: 'available',
      latest,
      notes: (body.body ?? '').slice(0, 1_500),
      canInstall: process.platform === 'linux'
        ? !wsl && !!release.linuxFeed && !!linuxInstall(process.env, process.resourcesPath)
        : !!release.zipUrl && !!replaceableBundle(),
    });
    if (announce && !announced.has(latest)) {
      announced.add(latest);
    }
    return state;
  } catch (err) {
    logLine(`update check failed: ${(err as Error).message}`);
    return setUpdate({ status: 'error', error: (err as Error).message });
  }
}

/** An asset URL the updater will download from: GitHub's, or any when AO_UPDATE_FEED points at a local feed. */
function isDownload(url: string): boolean {
  return url.startsWith('https://') || (!!process.env.AO_UPDATE_FEED && /^http:\/\/(127\.0\.0\.1|localhost)[:/]/.test(url));
}

/** Downloads `url` to `file`, reporting each chunk's size and the response's length. */
async function downloadZip(url: string, file: string, onChunk: (bytes: number, length: number) => void): Promise<void> {
  const res = await net.fetch(url);
  if (!res.ok || !res.body) throw new Error(`download failed: HTTP ${res.status}`);
  const length = Number(res.headers.get('content-length')) || 0;
  const body = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0]);
  body.on('data', (chunk: Buffer) => onChunk(chunk.length, length));
  await pipeline(body, createWriteStream(file));
}

/**
 * Builds the new version at `work`/APP_BUNDLE from the components of the
 * installed `bundle` that haven't changed, cloned (cp -c costs no time or
 * disk on APFS), and downloads of the ones that have. Throws when it can't,
 * and the caller falls back to the full zip.
 */
async function updateComponents(target: Release, bundle: string, work: string): Promise<void> {
  const manifestUrl = target.assets.get(MANIFEST_ASSET)?.url;
  if (!manifestUrl) throw new Error('the release has no component manifest');
  const res = await net.fetch(manifestUrl);
  if (!res.ok) throw new Error(`manifest download failed: HTTP ${res.status}`);
  const manifest: unknown = await res.json();
  const installed = await hashComponents(bundle);
  const plan = planUpdate(manifest, target.latest, installed.hashes, target.assets);
  if (!plan) throw new Error('the manifest is not for this version, or a changed component is missing');
  logLine(`component update: reusing ${plan.clone.join(', ') || 'nothing'}, downloading ${plan.download.map((d) => d.component).join(', ') || 'nothing'}`);

  const fresh = join(work, APP_BUNDLE);
  for (const component of plan.clone) {
    for (const rel of installed.paths[component]) {
      mkdirSync(dirname(join(fresh, rel)), { recursive: true });
      await run('cp', ['-cR', join(bundle, rel), join(fresh, rel)]);
    }
  }
  const total = plan.download.reduce((sum, { asset }) => sum + asset.size, 0);
  let received = 0;
  for (const { component, asset } of plan.download) {
    const zip = join(work, `${component}.zip`);
    await downloadZip(asset.url, zip, (bytes) => {
      received += bytes;
      if (total) setUpdate({ progress: Math.min(1, received / total) });
    });
    await run('ditto', ['-xk', zip, fresh]);
    rmSync(zip);
  }

  setUpdate({ status: 'installing', progress: 1 });
  const { hashes } = await hashComponents(fresh);
  const wrong = COMPONENTS.filter((component) => hashes[component] !== plan.expected[component]);
  if (wrong.length) throw new Error(`${wrong.join(', ')} did not match the manifest`);
}

/** The Developer ID team every release is signed by. */
const TEAM_ID = 'K8ZYRS6BAP';

/**
 * Throws unless the app at `fresh` is version `version` with an intact
 * signature from our Developer ID team. A local feed (AO_UPDATE_FEED) may
 * serve unsigned test builds, so it only needs an intact signature.
 */
async function checkBundle(fresh: string, version: string): Promise<void> {
  const { stdout } = await run('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(fresh, 'Contents', 'Info.plist')]);
  if (stdout.trim() !== version) throw new Error(`the download is version ${stdout.trim()}, expected ${version}`);
  const requirement = process.env.AO_UPDATE_FEED
    ? []
    : [`-R=anchor apple generic and certificate leaf[subject.OU] = "${TEAM_ID}"`];
  await run('codesign', ['--verify', '--deep', ...requirement, fresh]);
}

async function installUpdate(confirm: boolean): Promise<void> {
  const target = release;
  const bundle = replaceableBundle();
  if (!target || update.status === 'downloading' || update.status === 'installing') return;
  if (process.platform === 'linux') return installLinuxUpdate(target);
  if (!target.zipUrl || !bundle) {
    if (target.pageUrl) void openExternal(target.pageUrl);
    return;
  }
  if (confirm) {
    const options: MessageBoxOptions = {
      type: 'question',
      message: `Update to The Agent Office ${target.latest} and restart?`,
      detail: 'Running workers stop, and come back as idle with Resume after the restart.',
      buttons: ['Update and restart', 'Cancel'],
      defaultId: 0,
      cancelId: 1,
    };
    const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    if (response !== 0) return;
  }

  const work = mkdtempSync(join(tmpdir(), UPDATE_WORK));
  const fresh = join(work, APP_BUNDLE);
  try {
    setUpdate({ status: 'downloading', progress: 0, error: null });
    try {
      await updateComponents(target, bundle, work);
      await checkBundle(fresh, target.latest);
    } catch (err) {
      logLine(`component update failed, downloading the whole app: ${(err as Error).message}`);
      rmSync(fresh, { recursive: true, force: true });
      setUpdate({ status: 'downloading', progress: 0 });
      const zip = join(work, UPDATE_ASSET);
      let received = 0;
      await downloadZip(target.zipUrl, zip, (bytes, length) => {
        received += bytes;
        if (length) setUpdate({ progress: Math.min(1, received / length) });
      });
      setUpdate({ status: 'installing', progress: 1 });
      await run('ditto', ['-xk', zip, work]);
      await checkBundle(fresh, target.latest);
    }
  } catch (err) {
    rmSync(work, { recursive: true, force: true });
    logLine(`update failed: ${(err as Error).message}`);
    setUpdate({ status: 'error', error: (err as Error).message, progress: 0 });
    return;
  }

  logLine(`updating ${app.getVersion()} -> ${target.latest}`);
  quitting = true;
  await stopServer();
  try {
    await replaceApp(fresh, bundle, work);
  } catch (err) {
    logLine(`update failed while swapping the app: ${(err as Error).message}`);
  }
  app.relaunch();
  app.exit(0);
}

let linuxUpdater: Promise<AppUpdater> | null = null;

/** electron-updater's updater for this install, set up once: downloads only when asked, in full, with its progress on the update screen. */
function getLinuxUpdater(): Promise<AppUpdater> {
  linuxUpdater ??= import('electron-updater').then(({ default: { autoUpdater } }) => {
    autoUpdater.logger = { info: (m) => logLine(`updater: ${m}`), warn: (m) => logLine(`updater: ${m}`), error: (m) => logLine(`updater: ${m}`) };
    autoUpdater.autoDownload = false;
    autoUpdater.autoInstallOnAppQuit = false;
    autoUpdater.disableDifferentialDownload = true;
    autoUpdater.on('download-progress', ({ percent }) => setUpdate({ progress: Math.min(1, percent / 100) }));
    // Failures also reject the call that hit them; without a listener, electron-updater's emit would throw.
    autoUpdater.on('error', () => undefined);
    return autoUpdater;
  });
  return linuxUpdater;
}

/**
 * The Linux update, through electron-updater: the new AppImage replaces this
 * one with no password, or the new .deb goes through dpkg behind the admin
 * password prompt. The office keeps running until the new version is in, so
 * a failure (the prompt cancelled) leaves it open on this version with the
 * error on the update screen. Then the app relaunches as the new version.
 */
async function installLinuxUpdate(target: Release): Promise<void> {
  // Under WSL there's usually no prompt for dpkg's admin password, so the .deb updates by hand, as /windows on the site says.
  if (wsl || !target.linuxFeed || !linuxInstall(process.env, process.resourcesPath)) {
    if (target.pageUrl) void openExternal(target.pageUrl);
    return;
  }
  let updater: AppUpdater;
  let downloads: string[];
  try {
    setUpdate({ status: 'downloading', progress: 0, error: null });
    updater = await getLinuxUpdater();
    updater.setFeedURL({ provider: 'generic', url: target.linuxFeed });
    const found = (await updater.checkForUpdates())?.updateInfo.version;
    if (found !== target.latest) throw new Error(`the Linux feed has ${found ?? 'no update'}, expected ${target.latest}`);
    // Checks the download's SHA-512 against latest-linux.yml.
    downloads = await updater.downloadUpdate();
  } catch (err) {
    logLine(`update failed: ${(err as Error).message}`);
    setUpdate({ status: 'error', error: (err as Error).message, progress: 0 });
    return;
  }

  setUpdate({ status: 'installing', progress: 1 });
  const appImage = process.env.APPIMAGE;
  try {
    if (appImage) {
      const download = downloads.find((file) => file.endsWith('.AppImage'));
      if (!download) throw new Error('the download has no AppImage');
      replaceAppImage(download, appImage);
    } else {
      // dpkg behind the password prompt, synchronously. On success it queues app.relaunch() and a quit, which before-quit holds off (quitting is set below, before it fires) until the server has stopped. A failure only emits 'error'.
      const failures: Error[] = [];
      updater.once('error', (err: Error) => failures.push(err));
      updater.quitAndInstall(true, true);
      if (failures.length) throw failures[0]!;
    }
  } catch (err) {
    logLine(`update failed while installing: ${(err as Error).message}`);
    setUpdate({ status: 'error', error: (err as Error).message, progress: 0 });
    return;
  }

  logLine(`updating ${app.getVersion()} -> ${target.latest}`);
  quitting = true;
  await stopServer();
  // The AppImage's new file starts once this process has let go of the single-instance lock; the .deb's relaunch is already queued.
  if (appImage) startAfterExit(appImage, process.argv.slice(1));
  app.exit(0);
}

/** Says the office server failed, then quits, offering an update first when there is one: a newer version may be what the office's data needs. */
async function serverFailed(title: string, message: string): Promise<void> {
  const choice = crashChoice(await checkForUpdate(false), !!release?.pageUrl);
  if (choice.action === 'quit') {
    dialog.showErrorBox(title, message);
    app.quit();
    return;
  }
  if (choice.action !== 'wait') {
    const options: MessageBoxOptions = { type: 'error', message: title, detail: message, buttons: choice.buttons, defaultId: 0, cancelId: 1 };
    const { response } = window ? await dialog.showMessageBox(window, options) : await dialog.showMessageBox(options);
    if (response !== 0) {
      app.quit();
      return;
    }
    void installUpdate(false);
  }
  // The update, this one or one started from the office, relaunches the app when it's done. There may be no window to show it in, so the Dock icon shows it.
  await new Promise<void>((resolve) => {
    const badge = setInterval(() => {
      const busy = update.status === 'downloading' || update.status === 'installing';
      app.dock?.setBadge(busy ? `${Math.round(update.progress * 100)}%` : '');
      if (busy) return;
      clearInterval(badge);
      resolve();
    }, 500);
  });
  if (update.status === 'error') dialog.showErrorBox('The Agent Office could not update', `${update.error}\n\nLog: ${LOG_FILE}`);
  app.quit();
}

function fromOffice(event: IpcMainInvokeEvent): boolean {
  return isOffice(event.senderFrame?.url ?? '');
}

function stopServer(): Promise<void> {
  const child = server;
  if (!child) return Promise.resolve();
  return new Promise((resolve) => {
    const force = setTimeout(() => child.kill('SIGKILL'), QUIT_GRACE_MS);
    child.once('exit', () => {
      clearTimeout(force);
      resolve();
    });
    child.kill('SIGTERM');
  });
}

async function runningAgentCount(): Promise<number> {
  return agentCount(['starting', 'working', 'needs_you']);
}

/** How many workers are in any of `statuses`, from the office's own state. */
async function agentCount(statuses: string[]): Promise<number> {
  if (!officeUrl) return 0;
  try {
    const token = readFileSync(SESSION_TOKEN_FILE, 'utf8').trim();
    const res = await net.fetch(`${officeUrl}/api/state`, { headers: { 'x-agent-office-token': token } });
    if (!res.ok) return 0;
    const state = (await res.json()) as { agents?: Array<{ status?: string }> };
    return state.agents?.filter((agent) => statuses.includes(agent.status ?? '')).length ?? 0;
  } catch {
    return 0;
  }
}

async function requestQuitConfirmation(): Promise<boolean> {
  const count = await runningAgentCount();
  if (!count) return true;
  if (!window || window.isDestroyed()) return true;
  return new Promise((resolve) => {
    quitConfirmation = resolve;
    window?.webContents.send('quit:request', count);
  });
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Only the packaged app claims the link; a dev or worktree Electron would
  // otherwise take over agent-office:// and swallow the sign-in callback.
  if (claimsLinks) app.setAsDefaultProtocolClient(AUTH_PROTOCOL);
  app.on('open-url', (event, url) => {
    event.preventDefault();
    deliverLink(classifyLink(url));
  });
  app.on('second-instance', (_event, commandLine) => {
    deliverLink(linkInArgs(commandLine));
    if (officeUrl) openWindow();
  });

  app.on('activate', () => {
    if (officeUrl) openWindow();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });

  app.on('before-quit', (event) => {
    if (!server) return;
    event.preventDefault();
    if (quitting || quitPending) return;
    quitPending = true;
    void requestQuitConfirmation().then((confirmed) => {
      quitPending = false;
      if (!confirmed) {
        return;
      }
      quitting = true;
      // A pop-out holds its close for a recording's Save window, which would stop the quit after the server had.
      for (const popOut of popOuts.all()) popOut.destroy();
      return stopServer().then(() => app.quit());
    });
  });

  ipcMain.handle('update:state', (event) => (fromOffice(event) ? update : null));
  ipcMain.handle('open-external', (event, url) => {
    if (!fromOffice(event) || typeof url !== 'string' || !/^(?:https:\/\/|mailto:)/.test(url)) return;
    return openExternal(url);
  });
  ipcMain.handle('auth:redirect', (event) => (fromOffice(event) ? authRedirect() : null));
  ipcMain.handle('update:check', (event) => (fromOffice(event) ? checkForUpdate(false) : null));
  ipcMain.handle('update:install', async (event) => {
    if (fromOffice(event)) await installUpdate(false);
  });
  // The day's timelapse: rendered in a hidden window, saved once under the state folder, and copied out on request.
  const timelapse = new Timelapse(join(STATE_DIR, 'timelapse'), () => officeUrl, () => agentCount(['starting', 'working']), join(dirname(fileURLToPath(import.meta.url)), 'export-preload.cjs'));
  ipcMain.handle('day:render', async (event, raw) => {
    const job = fromOffice(event) ? cleanJob(raw) : null;
    if (!job) return { error: 'That isn’t a day the office can render.' };
    try {
      return await timelapse.render(job, (news) => window?.webContents.send('day:progress', { date: job.date, aspect: job.aspect, ...news }));
    } catch (err) {
      logLine(`timelapse failed: ${(err as Error).message}`);
      return { error: (err as Error).message };
    }
  });
  ipcMain.handle('day:save', async (event, account, name) => {
    if (!fromOffice(event) || typeof account !== 'string' || typeof name !== 'string' || !timelapse.fileOf(account, name)) return null;
    const options = { defaultPath: join(app.getPath('downloads'), `my-office-${name}`), filters: [{ name: 'Video', extensions: ['mp4'] }] };
    const { canceled, filePath } = window ? await dialog.showSaveDialog(window, options) : await dialog.showSaveDialog(options);
    if (canceled || !filePath) return null;
    return timelapse.copy(account, name, filePath) ? filePath : null;
  });
  // The system's own folder picker, for adding repos. In a browser the server opens the Mac's instead (packages/server/src/git/choose-folder.ts).
  ipcMain.handle('folder:choose', async (event, prompt) => {
    if (!fromOffice(event)) return null;
    const text = typeof prompt === 'string' && prompt.trim() ? prompt.trim() : 'Choose a folder';
    // The title on Linux, the message on a Mac, where open panels have no title.
    const options: OpenDialogOptions = { title: text, message: text, properties: ['openDirectory', 'createDirectory'] };
    const { canceled, filePaths } = window ? await dialog.showOpenDialog(window, options) : await dialog.showOpenDialog(options);
    return canceled ? null : (filePaths[0] ?? null);
  });
  // The app's icon for the season decorating the office, or the normal one (src/season-icon.ts).
  ipcMain.handle('season:icon', seasonIconHandler(isOffice, seasonIcon, officeWindows));
  // Voice input: asks macOS for the microphone, once, when the user turns voice on. Says where it stands without asking when `ask` is false.
  ipcMain.handle('mic:access', async (event, ask) => {
    if (!fromOffice(event)) return null;
    if (process.platform !== 'darwin') return 'granted';
    const status = systemPreferences.getMediaAccessStatus('microphone');
    if (status !== 'not-determined' || ask !== true) return status;
    return (await systemPreferences.askForMediaAccess('microphone')) ? 'granted' : 'denied';
  });
  ipcMain.handle('quit:resolve', (event, confirmed) => {
    if (!fromOffice(event) || !quitConfirmation) return;
    const resolve = quitConfirmation;
    quitConfirmation = null;
    resolve(confirmed === true);
  });

  // The Preview tab. The office says whose app each <webview> shows; a pop-out's are its worker's from the start.
  ipcMain.handle('preview:own', (event, id, agentId) => {
    const contents = typeof id === 'number' ? webContents.fromId(id) : undefined;
    if (!fromOffice(event) || typeof agentId !== 'string' || !contents || contents.hostWebContents !== event.sender) return;
    if (previewGuests.get(contents.id) === agentId) return;
    previewGuests.set(contents.id, agentId);
    // The calls the page made while it loaded, before the office said whose it is.
    for (const call of previewCalls.get(contents.id) ?? []) event.sender.send('preview:event', agentId, { kind: 'request', call: maskCall(call, masksOf(agentId)) });
    for (const line of previewConsole.get(contents.id) ?? []) event.sender.send('preview:event', agentId, { kind: 'console', line });
  });
  // The order of the tab strip's pages, as each becomes ready, and the one in front (issue #693): from the window the worker's Preview is in.
  ipcMain.handle('preview:tabs', (event, agentId, ids, current) => {
    if (!fromOffice(event) || typeof agentId !== 'string' || !Array.isArray(ids) || popOuts.host(agentId)?.webContents !== event.sender) return;
    const own = ids.filter((id): id is number => typeof id === 'number' && previewGuests.get(id) === agentId && webContents.fromId(id)?.hostWebContents === event.sender);
    const list = shownTabs.get(agentId) ?? new TabList();
    list.set(own, typeof current === 'number' ? current : null);
    if (list.ids.length) shownTabs.set(agentId, list);
    else shownTabs.delete(agentId);
  });
  ipcMain.handle('preview:popout', (event, agentId, urls, current, appUrl) => {
    if (!fromOffice(event) || event.sender !== window?.webContents || typeof agentId !== 'string' || !Array.isArray(urls) || !urls.length || urls.length > MAX_TABS) return;
    const shown = new Set(previewsIn(event.sender, agentId).map((contents) => contents.getURL()));
    const showing = urls.every((url) => typeof url === 'string' && (isLocalPage(url) || shown.has(url)));
    const app = typeof appUrl === 'string' && isWebPage(appUrl) ? appUrl : null;
    if (showing && PREVIEW_PARTITION_NAME.test(previewPartition(agentId))) popOutPreview(agentId, urls as string[], Number.isInteger(current) ? current : 0, app);
  });
  // An office window, maybe opened again while pop-outs stayed: which workers are popped out, and the pages of those that closed meanwhile.
  ipcMain.handle('preview:popped', (event) => {
    if (!fromOffice(event) || event.sender !== window?.webContents) return null;
    const back = [...handedBack];
    handedBack.clear();
    return { out: popOuts.agents(), back };
  });
  // The pins and calls waiting for a worker changed in its pop-out or the office: the other window shows the same (issue #697). Null asks the other window for its own.
  ipcMain.handle('preview:waiting', (event, agentId, waiting) => {
    if (!fromOffice(event) || typeof agentId !== 'string') return;
    popOuts.mirror(agentId, event.sender.id)?.webContents.send('preview:waiting', agentId, waiting);
  });
  ipcMain.handle('preview:navigate', (event, agentId, action, url) => {
    if (!fromOffice(event)) return null;
    const contents = frontIn(event.sender, agentId);
    if (!contents) return null;
    const history = contents.navigationHistory;
    if (action === 'back' && history.canGoBack()) history.goBack();
    else if (action === 'forward' && history.canGoForward()) history.goForward();
    else if (action === 'reload') contents.reload();
    else if (action === 'load' && typeof url === 'string' && isWebPage(url)) void contents.loadURL(url).catch(() => {});
    return { back: history.canGoBack(), forward: history.canGoForward() };
  });
  // The worker's page is on screen in the Preview tab: it takes over from the tabs out of sight, whose storage it shares (issue #640), and shows them (issue #693).
  ipcMain.handle('preview:shown', (event, agentId) => {
    if (!fromOffice(event) || typeof agentId !== 'string') return null;
    const hidden = hiddenPreviews.get(agentId)?.tabs;
    const pages = hidden?.windows.size ? hidden.pages() : null;
    closeHiddenPreview(agentId);
    return pages;
  });
  // Bring back, or the pop-out's own: it closes as its close button does, so a recording still running is saved first.
  ipcMain.handle('preview:popin', (event, agentId) => {
    if (!fromOffice(event) || typeof agentId !== 'string') return;
    const popOut = popOuts.get(agentId);
    // With none open (one that never opened), the office's tab stops saying it popped out.
    if (popOut) popOut.close();
    else event.sender.send('preview:popped-in', agentId);
  });
  ipcMain.handle('preview:command', (event, agentId, command) => {
    if (!fromOffice(event)) return;
    for (const contents of previewsIn(event.sender, agentId)) contents.send('preview:command', command);
  });
  // The tab in front, whole, with its numbered pins: the pop-out's when there is one.
  ipcMain.handle('preview:shot', async (event, agentId) => {
    if (!fromOffice(event) || typeof agentId !== 'string') return null;
    const contents = frontIn(popOuts.host(agentId)?.webContents, agentId);
    return contents ? pagePng(contents) : null;
  });
  // Screenshot or Record from the Preview tab or a pop-out, saved wherever the user picks in the Save window, over the window it came from.
  ipcMain.handle('preview:save', (event, name, bytes) => {
    if (!fromOffice(event)) return null;
    const over = BrowserWindow.fromWebContents(event.sender) ?? window;
    return saveCapture(name, bytes, app.getPath('downloads'), (options) => (over ? dialog.showSaveDialog(over, options) : dialog.showSaveDialog(options)));
  });
  ipcMain.on('preview:partition', (event, agentId) => {
    event.returnValue = fromOffice(event) && typeof agentId === 'string' ? partitionOf(agentId) : null;
  });
  // A previewed page's answer to a worker's step (issue #640): what is on it, or where an element is.
  ipcMain.on('preview:reply', (event, id, answer) => {
    const waiting = typeof id === 'number' ? pageAnswers.get(id) : undefined;
    if (!waiting || waiting.sender !== event.sender.id || waiting.frame !== event.senderFrame?.frameToken) return;
    pageAnswers.delete(id);
    waiting.done(answer);
  });
  // From the picker in a previewed page: an element it pinned, or picking turned off. It goes to the window the page is in.
  ipcMain.on('preview:event', (event, message) => {
    // The picker is the top page's alone; a frame in it has no say.
    if (event.senderFrame?.parent) return;
    const agentId = previewGuests.get(event.sender.id);
    const host = event.sender.hostWebContents;
    const forward = forwardedEvent(message, event.senderFrame?.url ?? '');
    if (!forward || !agentId || (forward.password && workerLogins.take(agentId, (forward.message as { origin: string }).origin, forward.password))) return;
    if (forward.password) maskLogin(agentId, forward.password);
    if (host && !host.isDestroyed()) host.send('preview:event', agentId, forward.message);
  });

  ipcMain.handle('preview:capture', (event, rect) => {
    if (!previewGuests.has(event.sender.id) || event.senderFrame?.parent || !rect || typeof rect !== 'object') return null;
    const { x, y, width, height } = rect as Record<string, unknown>;
    if (![x, y, width, height].every((n) => typeof n === 'number' && Number.isFinite(n))) return null;
    return pagePng(event.sender, { x, y, width, height } as Electron.Rectangle);
  });

  app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
  for (const [name, value] of graphicsSwitches(wsl)) app.commandLine.appendSwitch(name, value);

  void app.whenReady().then(async () => {
    deliverLink(linkInArgs(process.argv));
    const bundle = appBundle();
    if (bundle) rmSync(`${bundle}.old`, { recursive: true, force: true });
    // Each holds a failed update's download, or the version an update replaced.
    for (const name of readdirSync(tmpdir())) {
      if (name.startsWith(UPDATE_WORK)) void rm(join(tmpdir(), name), { recursive: true, force: true });
    }
    try {
      officeUrl = await startServer();
    } catch (err) {
      void serverFailed('The Agent Office could not start', `${startFailure(err as Error)}\n\nLog: ${LOG_FILE}`);
      return;
    }
    openWindow();
    void checkForUpdate(true);
    setInterval(() => void checkForUpdate(true), UPDATE_EVERY_MS);
  });
}
