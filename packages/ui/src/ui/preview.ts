/**
 * The Preview tab: the open worker's app, run from its worktree by the office
 * (or a pull request's copy), or any page opened at its address,
 * and shown beside the chat in a <webview>, or popped out into its own window.
 * Select element turns on the picker in the page (packages/desktop/src/preview-preload.cjs);
 * each element pinned there waits as a chip in the chat box until it is sent.
 * Network lists the page's fetch and XHR calls (packages/desktop/src/network.ts);
 * a click puts one in the chat box the same way. Each worker's app opens in
 * tabs (preview-tabs.ts), and Screenshot and Record save the current tab to
 * a file wherever the user picks (preview-record.ts).
 * Popped out (issue #697), the same Preview fills a window of its own
 * (preview-popout.ts), with what waits in the chat box kept in step with the
 * office's, while the office's tab only says where it went.
 * Desktop only: a browser cannot embed the page or reach into it.
 */

import type { Agent, PreviewApps, PreviewChoice, PreviewState, Space } from '@shared';
import { api } from '../net/client.js';
import { spaceOfAgent, type Store } from '../state/store.js';
import { $, clear, closeButton, el } from './dom.js';
import { keepBesideChat } from './diff.js';
import { elementPins, pinLabel, type ElementPin, type PickedElement } from './element-chips.js';
import { callFailed, callLabel, callPath, callStatus, networkChips, type NetworkCall, type NetworkChip } from './network-chips.js';
import { confirmDialog } from './offices.js';
import { mountDockResize, type PopOutPage } from './preview-popout.js';
import { pngBytes, startRecording, type Recording } from './preview-record.js';
import { keepsLoginBar, usernameToSave } from './saved-logins.js';
import { openSecrets } from './secrets.js';
import { afterClose, afterStop, BLANK, drawTabStrip, inSession, isBlank, MAX_TABS, startInto } from './preview-tabs.js';

type PreviewCommand = { kind: 'pick'; on: boolean; next: number } | { kind: 'keep'; numbers: number[] };
type PreviewEvent =
  | { kind: 'pin'; pin: PickedElement }
  | { kind: 'picking'; on: boolean }
  | { kind: 'ready' }
  | { kind: 'request'; call: NetworkCall }
  | { kind: 'console'; line: ConsoleLine }
  /** The worker is taking a step in its page (issue #640), or has finished one. */
  | { kind: 'driving'; on: boolean }
  /** A page opened a window, which opens as a new tab; or a worker's step switched or closed one, by its page's id (issue #693). */
  | { kind: 'tab-open'; url: string }
  | { kind: 'tab-select'; id: number }
  | { kind: 'tab-close'; id: number }
  | { kind: 'login'; origin: string; username: string; password: string };

interface ConsoleLine {
  level: string;
  message: string;
  source: string;
  at: number;
  tab?: number;
}

/** A worker's tabs elsewhere, to show here: the pop-out's, or those it used out of sight. */
interface TabPages {
  urls: string[];
  current: number;
}

/** What waits in the chat box for a worker, as the office and its pop-out hand it to each other. */
interface Waiting {
  pins: readonly ElementPin[];
  calls: readonly NetworkChip[];
  /** The office's answer to a pop-out opening: the calls and console lines from before it. */
  recent?: { calls: readonly NetworkCall[]; console: readonly ConsoleLine[] };
  /** The office sent them to the worker: the pop-out's pin mode ends too. */
  sent?: boolean;
}

/** Two lists as one, each item once, in the first's order and then the second's: what the pop-out heard since it opened and what the office had before. */
export function joinOnce<T>(first: readonly T[], second: readonly T[], key: (item: T) => string): T[] {
  const seen = new Set(first.map(key));
  return [...first, ...second.filter((item) => !seen.has(key(item)))];
}

export function tabsToKeep<T extends { url: string }>(tabs: { agentId: string; list: readonly T[]; current: T } | null, next: string | null): { agentId: string; pages: TabPages } | null {
  if (!tabs || tabs.agentId === next) return null;
  return { agentId: tabs.agentId, pages: { urls: tabs.list.map((t) => t.url), current: tabs.list.indexOf(tabs.current) } };
}

/** What a closed pop-out hands back (packages/desktop/src/main.ts): its pages, the app's address they were opened on, and from its Preview what waits and its Network and Console lists. */
interface HandedBack extends TabPages {
  app?: string | null;
  waiting?: Waiting | null;
}

const lineKey = (line: ConsoleLine): string => `${line.at}|${line.tab ?? 1}|${line.source}|${line.message}`;

/** The most calls the Network list keeps for each worker. */
const CALLS_KEPT = 50;
const CONSOLE_KEPT = 200;
/** How long the strip stays after a worker's step, so a run of them doesn't flicker it. */
const DRIVING_LINGER_MS = 1_500;

/** packages/desktop/src/preload.cjs */
interface PreviewBridge {
  /** The worker's own storage for its app, apart from the office's and every other worker's. */
  partition: (agentId: string) => string;
  own: (webContentsId: number, agentId: string) => Promise<void>;
  /** The tab strip's pages that are ready, in order, and the one in front. */
  tabs: (agentId: string, webContentsIds: number[], current: number | null) => Promise<void>;
  /** Pops the worker's Preview out on these pages, opened while its app ran at `appUrl`. */
  popOut: (agentId: string, urls: string[], current: number, appUrl: string | null) => Promise<void>;
  popIn: (agentId: string) => Promise<void>;
  /** Hands what waits for the worker to its other window, the office's or the pop-out's; null asks the other window for its own. */
  waiting: (agentId: string, waiting: Waiting | null) => Promise<void>;
  /** For an office window, maybe opened again: the workers popped out, and the pages of pop-outs that closed while it was closed. */
  popped: () => Promise<{ out: string[]; back: Array<[string, HandedBack]> } | null>;
  onWaiting: (listener: (agentId: string, waiting: Waiting | null) => void) => void;
  command: (agentId: string, command: PreviewCommand) => Promise<void>;
  shot: (agentId: string) => Promise<string | null>;
  /** Opens the Save window on `name` in Downloads and writes the file there; where it went, or null when cancelled. */
  save: (name: string, bytes: Uint8Array) => Promise<string | null>;
  navigate: (agentId: string, action: NavAction, url?: string) => Promise<{ back: boolean; forward: boolean } | null>;
  /** The worker's page is on screen here, so the desktop closes the tabs it drove out of sight (issue #640), and says what they were. */
  shown: (agentId: string) => Promise<TabPages | null>;
  onEvent: (listener: (agentId: string, event: PreviewEvent) => void) => void;
  onPoppedIn: (listener: (agentId: string, handed?: HandedBack) => void) => void;
}

export function appOptions(found: Pick<PreviewApps, 'apps' | 'chosen'> | undefined): { options: PreviewChoice[]; selected: number } {
  const options = found?.apps.flatMap((app) => app.scripts.map((script) => ({ folder: app.folder, script }))) ?? [];
  const chosen = found?.chosen;
  const index = chosen ? options.findIndex((o) => o.folder === chosen.folder && o.script === chosen.script) : -1;
  const selected = index >= 0 ? index : options.length ? 0 : -1;
  if (found && selected >= 0) found.chosen = options[selected]!;
  return { options, selected };
}

type BackendWorker = Pick<Agent, 'id' | 'name' | 'builtInPam' | 'branch' | 'repoPath' | 'spaceId' | 'reviewingId'>;

/** The workers whose app this one's can run against, by space in the strip's order: the others at a desk with a folder of their own. */
export function backendChoices(agents: readonly BackendWorker[], spaces: ReadonlyArray<Pick<Space, 'id' | 'name'>>, selfId: string): Array<{ space: string; workers: Array<{ id: string; label: string }> }> {
  const others = agents.filter((a) => a.id !== selfId && !a.builtInPam && a.branch);
  return spaces
    .map((space) => ({
      space: space.name,
      workers: others
        .filter((a) => spaceOfAgent(a, agents) === space.id)
        .map((a) => {
          const repo = a.repoPath?.split('/').filter(Boolean).at(-1);
          return { id: a.id, label: repo ? `${a.name} · ${repo}` : a.name };
        }),
    }))
    .filter((group) => group.workers.length);
}

/** Whether the call went to the backend the app runs against, by its origin. */
export function isApiCall(url: string, backendUrl: string | null | undefined): boolean {
  if (!backendUrl) return false;
  try {
    return new URL(url).origin === new URL(backendUrl).origin;
  } catch {
    return false;
  }
}

/** What a backend worker's tab says it is for, or null when no app runs against it. */
export function servingText(state: PreviewState, nameOf: (agentId: string) => string): string | null {
  return state.servingFor?.length ? `Serving ${state.servingFor.map(nameOf).join(', ')}` : null;
}

/** The other workers whose apps run against this backend now, who lose it too if it stops. */
export function othersUsing(backend: PreviewState, selfId: string, stateOf: (agentId: string) => PreviewState): string[] {
  return (backend.servingFor ?? []).filter((id) => id !== selfId && liveStatus(stateOf(id).status));
}

const liveStatus = (status: PreviewState['status'] | undefined): boolean => status === 'starting' || status === 'running';

/** Whether the app is running without the backend it started with: it stopped, failed or left. */
export function backendLost(state: PreviewState, startedWithBackend: boolean): boolean {
  return state.status === 'running' && startedWithBackend && !liveStatus(state.backend?.status);
}

/** What the tab says about the app's port while it runs: why it got another, or that Stop leaves an app started outside the office running. */
export function portNote(state: PreviewState): string | null {
  if (!liveStatus(state.status)) return null;
  if (state.outside) return 'This worker’s app was already running from its folder, started outside the office. Stop leaves it running.';
  return state.note ?? null;
}

/** The pull request the worker's Preview runs, as owner/repo#12 · its commit, or null for none. */
export function prLabel(state: PreviewState): string | null {
  const pr = state.pr;
  return pr ? `${pr.repo}#${pr.number} · ${pr.sha.slice(0, 7)}` : null;
}

/** What the Port box sends: a number for digits, null for empty, and anything else as typed, for the office to turn down. */
export function portFrom(typed: string): number | string | null {
  const text = typed.trim();
  return !text ? null : /^\d+$/.test(text) ? Number(text) : text;
}

/**
 * Which of Screenshot and Record work: only with the app's page to capture,
 * and Record stops a recording whenever one runs. Each stays off while its
 * last capture is being saved. Popped out, the pop-out's own capture it.
 */
export function captureButtons(at: { showsPage: boolean; page: boolean; shooting: boolean; recording: boolean; saving: boolean }): { shot: boolean; record: boolean } {
  const capturable = at.showsPage && at.page;
  return { shot: capturable && !at.shooting, record: !at.saving && (capturable || at.recording) };
}

/** What the Save window suggests for a capture: the worker's ticket and the local time, as in preview-ASK-263-2026-11-23-14.05.png. */
export function captureName(ticketKey: string | undefined, ext: 'png' | 'mp4', now: Date): string {
  const ticket = (ticketKey ?? '').replace(/[^A-Za-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  const two = (n: number) => String(n).padStart(2, '0');
  const when = `${now.getFullYear()}-${two(now.getMonth() + 1)}-${two(now.getDate())}-${two(now.getHours())}.${two(now.getMinutes())}`;
  return `${['preview', ticket, when].filter(Boolean).join('-')}.${ext}`;
}

type NavAction = 'back' | 'forward' | 'reload' | 'state' | 'load';

export function addressFrom(typed: string, current: string): string | null {
  const text = typed.trim();
  if (!text) return null;
  if (/^https?:\/\//i.test(text)) return text;
  if (text.startsWith('/')) {
    try {
      return new URL(text, current).href;
    } catch {
      return null;
    }
  }
  return /^(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test(text) ? `http://${text}` : `https://${text}`;
}

type Webview = HTMLElement & {
  src: string;
  getWebContentsId: () => number;
  getURL: () => string;
};

/** One of the worker's tabs: its page, its id in the desktop once it is ready, and what it shows. */
interface PageTab {
  node: Webview;
  id: number | null;
  ready: boolean;
  title: string;
  url: string;
  /** Why its last address didn't open, until it loads another. */
  failed: string | null;
  partition: string;
}

const bridge = (globalThis as { desktop?: { preview?: PreviewBridge } }).desktop?.preview;

const STOPPED: PreviewState = { status: 'stopped', url: null, command: null, error: null };

/**
 * Each worker's app as the panel last heard of it. A live event and the
 * answer to a request can cross, so an answer only counts when no event came
 * while it was on its way: Start answers "starting" after the app may already
 * have said where it is.
 */
export class PreviewStates {
  private states = new Map<string, PreviewState>();
  private heard = new Map<string, number>();

  get(agentId: string): PreviewState {
    return this.states.get(agentId) ?? STOPPED;
  }

  /** Whether the panel has heard how the worker's app is at all, rather than taking it as stopped until it does. */
  known(agentId: string): boolean {
    return this.states.has(agentId);
  }

  /** From the live connection, so always the newest. */
  event(agentId: string, state: PreviewState): void {
    this.states.set(agentId, state);
    this.heard.set(agentId, (this.heard.get(agentId) ?? 0) + 1);
  }

  async ask(agentId: string, request: () => Promise<PreviewState>): Promise<void> {
    const before = this.heard.get(agentId) ?? 0;
    const state = await request();
    if ((this.heard.get(agentId) ?? 0) === before) this.states.set(agentId, state);
  }
}

/** The page with its numbered pins, base64 PNG, for the message they go in; null when it is not showing. */
export async function previewPageShot(agentId: string): Promise<string | null> {
  return bridge ? bridge.shot(agentId).catch(() => null) : null;
}

/** Set by the Preview panel once mounted: ends the worker's pin mode. */
let endPinMode: (agentId: string) => void = () => {};
let stopPicking: () => boolean = () => false;

/** The chat box sent a message to the worker, so pin mode in its Preview ends, in the pop-out too. */
export function messageSent(agentId: string): void {
  endPinMode(agentId);
}

export function escapePicking(): boolean {
  return stopPicking();
}

/** The pins and network calls waiting in the chat box for `agentId`, each with a remove button. */
export function drawPreviewChips(list: HTMLElement, agentId: string | null): void {
  clear(list);
  const pins = agentId ? elementPins.get(agentId) : [];
  const calls = agentId ? networkChips.get(agentId) : [];
  list.hidden = !pins.length && !calls.length;
  const chip = (label: string, title: string, remove: () => void) => {
    const node = el('span', 'attach-chip diff-chip');
    node.title = title;
    node.appendChild(el('span', 'attach-name', label));
    const close = closeButton('attach-remove', `Remove ${label}`);
    close.addEventListener('click', remove);
    node.appendChild(close);
    list.appendChild(node);
  };
  for (const pin of pins) chip(pinLabel(pin), pin.note ? `${pin.selector}\n${pin.note}` : pin.selector, () => elementPins.remove(agentId!, pin.id));
  for (const call of calls) chip(callLabel(call), `${call.method} ${call.url}`, () => networkChips.remove(agentId!, call.id));
}

/** The Preview tab, or with `popOut` the whole of a worker's pop-out (issue #697). */
export function mountPreviewPanel(store: Store, popOut: PopOutPage | null = null): void {
  if (!bridge) return;
  const preview = bridge;
  const panel = $<HTMLElement>('previewPanel');
  const button = $<HTMLButtonElement>('viewPreview');
  const appSelect = $<HTMLSelectElement>('previewApp');
  const portInput = $<HTMLInputElement>('previewPort');
  const portNoteLine = $<HTMLElement>('previewPortNote');
  const backendSelect = $<HTMLSelectElement>('previewBackend');
  const backendLine = $<HTMLElement>('previewBackendLine');
  const banner = $<HTMLElement>('previewBanner');
  const runBtn = $<HTMLButtonElement>('previewRun');
  const pickBtn = $<HTMLButtonElement>('previewPick');
  const networkBtn = $<HTMLButtonElement>('previewNetwork');
  const callList = $<HTMLElement>('previewCalls');
  const backBtn = $<HTMLButtonElement>('previewBack');
  const forwardBtn = $<HTMLButtonElement>('previewForward');
  const reloadBtn = $<HTMLButtonElement>('previewReload');
  const consoleBtn = $<HTMLButtonElement>('previewConsole');
  const shotBtn = $<HTMLButtonElement>('previewShot');
  const loginsBtn = $<HTMLButtonElement>('previewLogins');
  const recordBtn = $<HTMLButtonElement>('previewRecord');
  const strip = $<HTMLElement>('previewTabs');
  const pages = $<HTMLElement>('previewPages');
  const consoleList = $<HTMLElement>('previewConsoleList');
  const urlInput = $<HTMLInputElement>('previewUrl');
  const popOutBtn = $<HTMLButtonElement>('previewPopOut');
  const popInBtn = $<HTMLButtonElement>('previewPopIn');
  const sendBtn = $<HTMLButtonElement>('previewSend');
  const waitingList = $<HTMLElement>('previewWaiting');
  const dock = $<HTMLElement>('previewDock');
  const dockGrip = $<HTMLElement>('previewDockGrip');
  const body = $<HTMLElement>('previewBody');
  const note = $<HTMLElement>('previewNote');
  const drivingStrip = $<HTMLElement>('previewDriving');
  const loginBar = $<HTMLElement>('previewLogin');
  // A pop-out has no chat beside it: the panel fills the window.
  const besideChat = popOut ? () => {} : keepBesideChat(panel);
  popOutBtn.hidden = !!popOut;
  popInBtn.hidden = !popOut;
  dockGrip.hidden = !popOut;
  if (popOut) mountDockResize(dock, dockGrip);

  /** The worker the button and panel are for: any on the floor but Pam, and a reviewer only with a worktree. */
  let agentId: string | null = null;
  /** Whether that worker has a folder of its own to run an app from; without one, Preview opens addresses. */
  let hasFolder = false;
  const states = new PreviewStates();
  const poppedOut = new Set<string>();
  let picking = false;
  let showCalls = false;
  let showConsole = false;
  const consoleLines = new Map<string, ConsoleLine[]>();
  let loginOffer: { agentId: string; origin: string; username: string; password: string } | null = null;
  let drawnOffer: object | null = null;
  let history = { back: false, forward: false };
  /** The tabs to show for a worker next, handed over from the pop-out or from out of sight. */
  const resumeAt = new Map<string, TabPages>();
  /** The app's address each worker's tabs last opened it on, which Stop closes the tabs on, even those handed back after. */
  const appAt = new Map<string, string>();
  if (popOut) {
    resumeAt.set(popOut.agentId, { urls: popOut.urls, current: popOut.current });
    if (popOut.app) appAt.set(popOut.agentId, popOut.app);
  }
  /** While the other window's waiting pins and calls are being taken in, so they don't go straight back. */
  let mirroring = false;
  /** A pop-out closing while its recording is saved: it closes once the Save window does. */
  let closeWhenSaved = false;
  /** Each worker's app's latest calls, newest first. */
  const calls = new Map<string, NetworkCall[]>();
  const apps = new Map<string, PreviewApps>();
  /** Each worker's Backend pick, until Start sends it; '' for none. */
  const backendPicks = new Map<string, string>();
  /** The backend address each running app started with: its calls' API tags, and the banner when that backend goes. */
  const backendUrls = new Map<string, string>();
  let backendOptions = '';
  let busy = false;
  /** The shown worker's tabs, in the strip's order, the one in front, and the app's address while it runs. */
  let tabs: { agentId: string; appUrl: string | null; list: PageTab[]; current: PageTab } | null = null;
  let shooting = false;
  let recording: { agentId: string; run: Recording } | null = null;
  /** A stopped recording being made into its MP4 and saved: Record waits for it. */
  let savingRecording = false;
  /** The workers taking steps in their pages, each until its strip goes. */
  const driving = new Map<string, number | null>();
  /** The worker whose page the tab last showed on screen, so the desktop hears of each showing once. */
  let shownTo: string | null = null;

  /** Tells the page what to pick and which pins are still waiting. */
  const sync = (id: string) => {
    const numbers = elementPins.get(id).map((p) => p.number);
    void preview.command(id, { kind: 'keep', numbers });
    void preview.command(id, { kind: 'pick', on: picking && id === agentId, next: elementPins.nextNumber(id) });
  };

  stopPicking = () => {
    if (!agentId || !picking) return false;
    picking = false;
    sync(agentId);
    draw();
    return true;
  };

  endPinMode = (id) => {
    if (id === agentId) stopPicking();
    if (!popOut && poppedOut.has(id)) void preview.waiting(id, { pins: elementPins.get(id), calls: networkChips.get(id), sent: true }).catch(() => {});
  };

  /** Tells the desktop the tabs that are ready, in order, and which is in front. */
  const report = () => {
    if (!tabs) return;
    const ready = tabs.list.flatMap((t) => (t.id === null ? [] : [t.id]));
    void preview.tabs(tabs.agentId, ready, tabs.current.id).catch(() => {});
  };

  /** Hands what waits for the worker to its other window, while one is open: the office's to the pop-out, the pop-out's to the office. */
  const share = (id: string, withRecent = false) => {
    if (mirroring || !(popOut ? id === popOut.agentId : poppedOut.has(id))) return;
    const recent = withRecent ? { calls: calls.get(id) ?? [], console: consoleLines.get(id) ?? [] } : undefined;
    void preview.waiting(id, { pins: elementPins.get(id), calls: networkChips.get(id), recent }).catch(() => {});
  };

  /** In a pop-out, the pins and calls waiting in the office's chat box, each with a remove button. */
  const drawWaiting = () => {
    if (popOut) drawPreviewChips(waitingList, agentId);
  };

  const drawTabs = () => {
    const shown = tabs && tabs.agentId === agentId ? tabs : null;
    strip.hidden = !shown;
    if (shown) {
      drawTabStrip(strip, shown.list, shown.list.indexOf(shown.current), {
        select: (i) => selectTab(shown.list[i]!),
        close: (i) => closeTab(shown.list[i]!),
        add: () => addTab(shown.appUrl ?? BLANK),
      });
    }
  };

  const markCurrent = () => {
    for (const tab of tabs?.list ?? []) tab.node.classList.toggle('current', tab === tabs!.current);
    drawTabs();
  };

  const dropTabs = () => {
    for (const tab of tabs?.list ?? []) tab.node.remove();
    tabs = null;
    pages.hidden = true;
  };

  const keepTabs = (next: string | null) => {
    const kept = tabsToKeep(tabs, next);
    if (kept) resumeAt.set(kept.agentId, kept.pages);
  };

  const partitionFor = (id: string): string => states.get(id).partition ?? preview.partition(id);

  const newTab = (id: string, url: string): PageTab => {
    const node = document.createElement('webview') as Webview;
    const partition = partitionFor(id);
    node.setAttribute('partition', partition);
    // Without it a page's new windows vanish; the desktop turns each into a tab here instead (issue #693).
    node.setAttribute('allowpopups', '');
    const tab: PageTab = { node, id: null, ready: false, title: '', url, failed: null, partition };
    // Each page it loads, as the old one's picker went with it.
    node.addEventListener('dom-ready', () => {
      tab.ready = true;
      tab.id = node.getWebContentsId();
      void preview.own(tab.id, id).then(() => {
        sync(id);
        report();
        // Open in new window waits for every tab's first page.
        if (tabs?.current === tab) navigate(id, 'state');
        else if (id === agentId) draw();
      });
    });
    node.addEventListener('did-start-loading', () => {
      tab.failed = null;
    });
    node.addEventListener('did-fail-load', (event) => {
      const failed = event as Event & { errorCode: number; errorDescription: string; validatedURL: string; isMainFrame: boolean };
      // -3 is a load another one replaced, as a redirect does.
      if (!failed.isMainFrame || failed.errorCode === -3) return;
      tab.failed = failed.errorDescription || `Error ${failed.errorCode}`;
      if (failed.validatedURL) tab.url = failed.validatedURL;
      if (tabs?.current === tab) draw();
    });
    node.addEventListener('page-title-updated', (event) => {
      tab.title = (event as Event & { title: string }).title;
      drawTabs();
    });
    for (const name of ['did-navigate', 'did-navigate-in-page']) {
      node.addEventListener(name, (event) => {
        tab.url = (event as Event & { url: string }).url;
        if (tabs?.current === tab) navigate(id, 'state');
        drawTabs();
      });
    }
    node.src = url;
    pages.appendChild(node);
    return tab;
  };

  /**
   * The worker's tabs, whether or not its app runs (ASK-265): those handed
   * over from the pop-out or from out of sight, else a blank one. Start opens
   * the app's page in front of the others; Stop closes the tabs still on it,
   * and leaves a blank one if that was all of them. True when Stop did.
   */
  const showTabs = (id: string, appUrl: string | null): boolean => {
    if (tabs?.agentId === id && !inSession(tabs.list, partitionFor(id))) dropTabs();
    if (tabs?.agentId === id && tabs.appUrl === appUrl) return false;
    if (tabs?.agentId !== id) {
      keepTabs(id);
      dropTabs();
      const resume = resumeAt.get(id);
      resumeAt.delete(id);
      const urls = resume?.urls.filter(Boolean).slice(0, MAX_TABS) ?? [];
      const list = (urls.length ? urls : [BLANK]).map((url) => newTab(id, url));
      // Pages handed back were opened while the app was at its last address; a fresh tab has none open on it.
      tabs = { agentId: id, appUrl: urls.length ? (appAt.get(id) ?? null) : null, list, current: list[Math.min(resume?.current ?? 0, list.length - 1)]! };
      pages.hidden = false;
    }
    const shown = tabs!;
    let stopped = false;
    if (shown.appUrl && shown.appUrl !== appUrl) {
      stopped = true;
      const { keep, current } = afterStop(shown.list.map((t) => t.url), shown.list.indexOf(shown.current), shown.appUrl);
      const kept = keep.map((i) => shown.list[i]!);
      for (const tab of shown.list) if (!kept.includes(tab)) tab.node.remove();
      shown.list = kept.length ? kept : [newTab(id, BLANK)];
      shown.current = shown.list[kept.length ? current : 0]!;
    }
    if (appUrl && shown.appUrl !== appUrl) {
      const at = startInto(shown.list.map((t) => t.url), shown.list.indexOf(shown.current));
      if (at === null) shown.list.push((shown.current = newTab(id, appUrl)));
      else replaceTab(shown.list[at]!, appUrl);
      history = { back: false, forward: false };
    }
    shown.appUrl = appUrl;
    if (appUrl) appAt.set(id, appUrl);
    else appAt.delete(id);
    markCurrent();
    report();
    return stopped;
  };

  /** A new page on `url` in the tab's place, in front. */
  const replaceTab = (tab: PageTab, url: string) => {
    if (!tabs) return;
    const fresh = newTab(tabs.agentId, url);
    tab.node.remove();
    tabs.list[tabs.list.indexOf(tab)] = fresh;
    tabs.current = fresh;
  };

  /**
   * Opens an address in the tab in front. A blank tab, or one still loading
   * as one just back from the pop-out is, gives way to a new page on it, so
   * the address shows from the start rather than once the page commits.
   */
  const loadInFront = (url: string) => {
    if (!tabs) return;
    if (tabs.current.ready && !isBlank(tabs.current.url)) return navigate(tabs.agentId, 'load', url);
    replaceTab(tabs.current, url);
    markCurrent();
    draw();
  };

  /** A new tab in front; once MAX_TABS are open, none, and the current page stays. */
  const addTab = (url: string) => {
    if (!tabs || tabs.list.length >= MAX_TABS) return;
    const tab = newTab(tabs.agentId, url);
    tabs.list.push(tab);
    tabs.current = tab;
    history = { back: false, forward: false };
    markCurrent();
    draw();
  };

  const selectTab = (tab: PageTab) => {
    if (!tabs || tabs.current === tab || !tabs.list.includes(tab)) return;
    tabs.current = tab;
    markCurrent();
    report();
    navigate(tabs.agentId, 'state');
  };

  const closeTab = (tab: PageTab) => {
    if (!tabs || tabs.list.length < 2) return;
    const at = tabs.list.indexOf(tab);
    if (at < 0) return;
    const current = afterClose(tabs.list.length, at, tabs.list.indexOf(tabs.current));
    tab.node.remove();
    tabs.list.splice(at, 1);
    tabs.current = tabs.list[current]!;
    markCurrent();
    report();
    navigate(tabs.agentId, 'state');
  };

  const tabWith = (id: number) => tabs?.list.find((t) => t.id === id);

  /** Opens the Save window for a capture of `id`'s page; cancelling it saves nothing. */
  const save = async (id: string, ext: 'png' | 'mp4', bytes: Uint8Array) => {
    const name = captureName(store.state.agents.find((a) => a.id === id)?.ticketKey, ext, new Date());
    await preview.save(name, bytes).catch(() => store.fail('worker', `The ${ext === 'png' ? 'screenshot' : 'recording'} could not be saved.`));
  };

  /** Saves the current tab as a picture. */
  const screenshot = async (id: string) => {
    shooting = true;
    draw();
    try {
      const png = await previewPageShot(id);
      if (png) await save(id, 'png', pngBytes(png));
      else store.fail('worker', 'The page gave no picture. It may still be loading; try again.');
    } finally {
      shooting = false;
      if (id === agentId) draw();
    }
  };

  /** Ends the recording and saves its video; Record stays off until the Save window closes. */
  const stopRecording = async () => {
    const ended = recording;
    if (!ended) return;
    recording = null;
    savingRecording = true;
    draw();
    try {
      const mp4 = await ended.run.stop();
      if (mp4) await save(ended.agentId, 'mp4', mp4);
    } catch (err) {
      store.fail('worker', `The recording couldn’t be made. ${(err as Error).message}`);
    } finally {
      savingRecording = false;
      draw();
      if (closeWhenSaved && popOut) void preview.popIn(popOut.agentId);
    }
  };

  /** The Network list: each call's method, path, status and time; a click picks it for the chat box. */
  const drawCalls = () => {
    clear(callList);
    if (!agentId) return;
    const id = agentId;
    const list = calls.get(id) ?? [];
    if (!list.length) callList.appendChild(el('li', 'empty', 'No calls yet. Fetch and XHR calls the page makes show here.'));
    const picked = new Set(networkChips.get(id).map((c) => c.call));
    const backendUrl = states.get(id).backend?.url ?? backendUrls.get(id);
    const tabTag = (tab: number | undefined) => {
      const tag = el('span', 'preview-tab-number', `Tab ${tab}`);
      tag.title = `From tab ${tab}`;
      return tag;
    };
    for (const call of list) {
      const row = el('button', `preview-call${callFailed(call) ? ' failed' : ''}${picked.has(call.id) ? ' picked' : ''}`);
      row.type = 'button';
      row.title = `${call.method} ${call.url}`;
      row.setAttribute('aria-pressed', String(picked.has(call.id)));
      for (const [cls, text] of [['method', call.method], ['path', callPath(call.url)], ['status', callStatus(call)], ['ms', `${call.ms} ms`]]) {
        row.appendChild(el('span', cls!, text!));
      }
      if (isApiCall(call.url, backendUrl)) {
        const tag = el('span', 'api-tag', 'API');
        tag.title = 'A call to the backend this app runs against';
        row.querySelector('.path')!.prepend(tag);
      }
      // A second tab's calls say which; a single tab's need no label.
      if (call.tab && call.tab > 1) row.querySelector('.path')!.prepend(tabTag(call.tab));
      row.addEventListener('click', () => networkChips.toggle(id, call));
      const item = el('li');
      item.appendChild(row);
      callList.appendChild(item);
    }
  };

  const drawApps = () => {
    clear(appSelect);
    const found = agentId ? apps.get(agentId) : undefined;
    const { options, selected } = appOptions(found);
    appSelect.hidden = options.length < 2;
    options.forEach((option, i) => {
      const node = el('option', null, option.folder ? `${option.folder} · ${option.script}` : option.script);
      node.value = String(i);
      node.selected = i === selected;
      appSelect.appendChild(node);
    });
    appSelect.onchange = () => {
      const picked = options[Number(appSelect.value)];
      if (found && picked) found.chosen = picked;
      drawPort();
    };
    drawPort();
  };

  /** The Port box: the port set for the chosen app, or what preview.json says under it. */
  const drawPort = () => {
    const found = agentId ? apps.get(agentId) : undefined;
    portInput.hidden = !found?.chosen;
    if (!found?.chosen || document.activeElement === portInput) return;
    portInput.value = String(found.ports[found.chosen.folder] ?? '');
    portInput.placeholder = found.defaultPort ? String(found.defaultPort) : 'Any port';
  };

  /** The Backend select: rebuilt only when its choices change, so an open one stays open through the office's updates. */
  const drawBackends = () => {
    const state = agentId ? states.get(agentId) : STOPPED;
    const groups = agentId ? backendChoices(store.state.agents, store.state.spaces, agentId) : [];
    const current = agentId ? (backendPicks.get(agentId) ?? state.backend?.agentId ?? '') : '';
    // A backend can't have one of its own, nor a worker with no app to run.
    backendSelect.hidden = !groups.length || !!state.servingFor?.length || !hasFolder;
    const key = JSON.stringify([agentId, groups]);
    if (key !== backendOptions) {
      backendOptions = key;
      clear(backendSelect);
      backendSelect.appendChild(el('option', null, 'No backend')).value = '';
      for (const group of groups) {
        const node = el('optgroup');
        node.label = group.space;
        for (const worker of group.workers) node.appendChild(el('option', null, worker.label)).value = worker.id;
        backendSelect.appendChild(node);
      }
    }
    backendSelect.value = current;
    // A pick that has left goes back to none.
    if (backendSelect.value !== current) backendSelect.value = '';
  };

  const workerName = (id: string) => store.state.agents.find((a) => a.id === id)?.name ?? 'Its backend worker';

  /** Under the address: the backend this app runs against and how it is doing, or who this one is the backend for. */
  const drawBackendLine = (state: PreviewState) => {
    clear(backendLine);
    const backend = state.backend;
    const serving = servingText(state, workerName);
    const pr = liveStatus(state.status) ? prLabel(state) : null;
    if (pr) {
      backendLine.hidden = false;
      backendLine.appendChild(el('span', null, 'Pull request'));
      backendLine.appendChild(el('span', 'preview-backend-url', pr));
      return;
    }
    if (serving) {
      backendLine.hidden = false;
      backendLine.appendChild(el('span', null, serving));
      return;
    }
    backendLine.hidden = !backend;
    if (!backend) return;
    const dot = { running: 'green', starting: 'amber', error: 'red', stopped: 'grey' }[backend.status];
    backendLine.appendChild(el('span', `dot dot-${dot}`)).title = `Backend ${backend.status}`;
    const name = el('button', 'preview-backend-name', workerName(backend.agentId));
    name.type = 'button';
    name.title = 'Open this worker';
    name.addEventListener('click', () => store.selectAgent(backend.agentId));
    backendLine.appendChild(name);
    if (backend.url) backendLine.appendChild(el('span', 'preview-backend-url', backend.url));
    else backendLine.appendChild(el('span', 'preview-backend-url', backend.status === 'starting' ? 'starting…' : 'not running'));
    if (backend.status === 'error' && backend.error) {
      const tail = backend.error.trim().split('\n').filter(Boolean).at(-1) ?? '';
      const error = el('span', 'preview-backend-error', tail);
      error.title = backend.error;
      backendLine.appendChild(error);
    }
  };

  const navigate = (id: string, action: NavAction, url?: string) => {
    void preview.navigate(id, action, url).then((state) => {
      if (id !== agentId) return;
      history = state ?? { back: false, forward: false };
      draw();
    });
  };

  const drawConsole = () => {
    clear(consoleList);
    if (!agentId) return;
    const lines = consoleLines.get(agentId) ?? [];
    if (!lines.length) consoleList.appendChild(el('li', 'empty', 'Nothing logged yet. What the page writes to its console shows here.'));
    for (const line of lines) {
      const item = el('li', line.level);
      const message = el('span', 'message', line.message);
      if (line.tab && line.tab > 1) message.prepend(el('span', 'preview-tab-number', `Tab ${line.tab}`));
      item.appendChild(message);
      const source = el('span', 'source', line.source);
      source.title = line.source;
      item.appendChild(source);
      consoleList.appendChild(item);
    }
    consoleList.scrollTop = consoleList.scrollHeight;
  };

  const drawLogin = () => {
    const offer = loginOffer?.agentId === agentId ? loginOffer : null;
    if (keepsLoginBar(drawnOffer, offer)) return;
    drawnOffer = offer;
    clear(loginBar);
    loginBar.hidden = !offer;
    if (!offer) return;
    const host = new URL(offer.origin).host;
    const text = el('span', 'preview-login-text', offer.username ? `Save the login for ${offer.username} on ${host}? Workers will sign in with it when a page asks.` : `Save this login on ${host}? Add its email or username:`);
    const user = el('input', 'ask-input preview-login-user');
    user.type = 'text';
    user.placeholder = 'Email or username';
    user.setAttribute('aria-label', `The email or username of the login on ${host}`);
    const save = el('button', 'btn small primary', 'Save');
    save.type = 'button';
    save.addEventListener('click', () => {
      save.disabled = true;
      api.saveLogin(offer.agentId, offer.origin, usernameToSave(offer.username, user.value), offer.password).then(
        () => {
          if (loginOffer === offer) loginOffer = null;
          drawLogin();
        },
        (err: unknown) => {
          save.disabled = false;
          store.fail('worker', err);
        },
      );
    });
    const later = el('button', 'btn small ghost', 'Not now');
    later.type = 'button';
    later.addEventListener('click', () => {
      loginOffer = null;
      drawLogin();
    });
    loginBar.append(text, ...(offer.username ? [] : [user]), save, later);
  };

  const draw = () => {
    // A pop-out is its worker's Preview and nothing else, open while it is.
    const open = (!!popOut || store.state.previewOpen) && !!agentId;
    button.hidden = !agentId;
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('selected', open);
    if (!agentId) {
      panel.hidden = true;
      shownTo = null;
      keepTabs(null);
      dropTabs();
      drawTabs();
      return;
    }
    const state = states.get(agentId);
    const running = state.status === 'running' && !!state.url;
    // A backend's app is for its frontends' pages, so it opens no tab of its own.
    const serving = !!state.servingFor?.length;
    // Popped out, the worker's tabs are in its own window, and this tab only says so.
    const out = poppedOut.has(agentId);
    panel.classList.toggle('popped', out);
    let stopped = false;
    // Until the office hears how the app is, tabs handed back on its address stay as they were (issue #697): taking it as stopped would close them.
    const appUrl = !states.known(agentId) ? (appAt.get(agentId) ?? null) : running && !serving ? state.url! : null;
    if (!out) stopped = showTabs(agentId, appUrl);
    else if (tabs) {
      dropTabs();
      drawTabs();
    }
    const front = tabs?.agentId === agentId ? tabs.current : null;
    // A blank tab in front shows what Start does in its place.
    const blank = out || !front || isBlank(front.url);
    pages.classList.toggle('blank', blank);
    const showsPage = !blank;
    if (!showsPage) picking = false;
    // Stop ends a recording, as does a blank tab with nothing to capture; what was recorded can still be saved.
    if ((stopped || !showsPage) && recording?.agentId === agentId) void stopRecording();

    panel.hidden = !open;
    if (open && !popOut) besideChat();
    const live = liveStatus(state.status);
    runBtn.classList.toggle('live', live);
    runBtn.setAttribute('aria-label', live ? 'Stop preview' : 'Start preview');
    runBtn.title = live ? 'Stop preview' : 'Start preview';
    runBtn.disabled = busy;
    // With no folder of its own there is no app to start, only an address to stop.
    runBtn.hidden = !hasFolder && !live;
    appSelect.disabled = busy || live;
    portInput.disabled = busy || live;
    const aboutPort = portNote(state);
    portNoteLine.hidden = !aboutPort;
    portNoteLine.textContent = aboutPort ?? '';
    drawBackends();
    backendSelect.disabled = busy || live;
    drawBackendLine(state);
    banner.hidden = !backendLost(state, backendUrls.has(agentId));
    drawLogin();
    pickBtn.disabled = !showsPage;
    pickBtn.setAttribute('aria-pressed', String(picking));
    pickBtn.classList.toggle('selected', picking);
    // The pop-out opens on each tab's page, so it waits for every one to have loaded its first.
    const loading = !!tabs && tabs.agentId === agentId && tabs.list.some((t) => !t.ready && !isBlank(t.url));
    popOutBtn.disabled = blank || loading;
    networkBtn.disabled = !running;
    networkBtn.setAttribute('aria-pressed', String(showCalls));
    networkBtn.classList.toggle('selected', showCalls);
    callList.hidden = !showCalls || !running;
    consoleBtn.disabled = !showsPage;
    consoleBtn.setAttribute('aria-pressed', String(showConsole));
    consoleBtn.classList.toggle('selected', showConsole);
    consoleList.hidden = !showConsole || !showsPage;
    dock.hidden = callList.hidden && consoleList.hidden;
    const page = front?.ready && !blank ? front.node : null;
    const rec = recording?.agentId === agentId;
    const can = captureButtons({ showsPage, page: !!page, shooting, recording: rec, saving: savingRecording });
    shotBtn.disabled = !can.shot;
    recordBtn.disabled = !can.record;
    recordBtn.classList.toggle('recording', rec);
    recordBtn.setAttribute('aria-pressed', String(rec));
    recordBtn.setAttribute('aria-label', rec ? 'Stop recording' : 'Record');
    recordBtn.title = rec ? 'Stop recording' : 'Record';
    const onScreen = open && page ? agentId : null;
    if (onScreen && onScreen !== shownTo) {
      // The tabs the worker used while Preview was closed take the place of these (issue #693).
      void preview.shown(onScreen).then((handed) => {
        if (!handed?.urls.length || tabs?.agentId !== onScreen) return;
        // The same pages: only the one in front may have changed.
        if (handed.urls.join('\n') === tabs.list.map((t) => t.url).join('\n')) {
          const front = tabs.list[handed.current];
          if (front) selectTab(front);
          return;
        }
        resumeAt.set(onScreen, handed);
        dropTabs();
        if (onScreen === agentId) draw();
      }).catch(() => {});
    }
    shownTo = onScreen;
    backBtn.disabled = !page || !history.back;
    forwardBtn.disabled = !page || !history.forward;
    reloadBtn.disabled = !page;
    if (document.activeElement !== urlInput) {
      const at = page?.getURL();
      const url = at && !isBlank(at) ? at : (front?.url ?? '');
      urlInput.value = isBlank(url) ? '' : url;
    }
    const picks = elementPins.get(agentId).length + networkChips.get(agentId).length;
    // A pop-out's picks are sent from the office's chat box.
    sendBtn.hidden = !picks || !!popOut;
    sendBtn.textContent = `Send ${picks} picked`;

    const backendName = state.backend ? workerName(state.backend.agentId) : '';
    drivingStrip.hidden = !showsPage || !driving.has(agentId);
    drivingStrip.textContent = `${store.state.agents.find((a) => a.id === agentId)?.name ?? 'The worker'} is using this page`;
    // Over a page, only how the app is starting or why it stopped; in a blank tab, what Start does too.
    clear(note);
    if (out) {
      note.appendChild(el('p', null, 'Popped out'));
      const back = el('button', 'btn small', 'Bring back');
      back.type = 'button';
      back.addEventListener('click', () => void preview.popIn(agentId!));
      note.appendChild(back);
    } else if (serving && (blank || state.status === 'error')) {
      const names = state.servingFor!.map(workerName).join(' and ');
      note.appendChild(
        el('p', null, running ? `${names}’s preview runs against this app. The calls it makes here show under Network.` : `${names}’s preview runs against this app. It starts when theirs does, or with Start here.`),
      );
      if (state.status === 'error') note.appendChild(el('p', 'preview-error', state.error ?? 'The app stopped.'));
    } else if (state.status === 'starting' && state.pr && !state.command) note.appendChild(el('p', null, `Preparing ${prLabel(state)}: copying it and installing its packages…`));
    else if (state.status === 'starting') note.appendChild(el('p', null, state.command ? `Running ${state.command}. Waiting for the app to say where it is…` : `Waiting for ${backendName}’s app, the backend this one runs against, to start…`));
    else if (state.status === 'error') note.appendChild(el('p', 'preview-error', state.error ?? 'The app stopped.'));
    else if (state.status === 'stopped' && blank && hasFolder) note.appendChild(el('p', null, 'Start runs this worker’s app from its folder, so you can click around it here and pin the elements you want to ask about. Or type an address above to open any page.'));
    else if (state.status === 'stopped' && blank) note.appendChild(el('p', null, 'Type an address above to open any page, local or on the web, so you can click around it here and pin the elements you want to ask about.'));
    if (!out && front?.failed) note.appendChild(el('p', 'preview-error', `Couldn’t open ${front.url}: ${front.failed}`));
    note.hidden = !note.childElementCount;
  };

  const load = async (id: string) => {
    try {
      await states.ask(id, () => api.preview(id));
      if (id === agentId) draw();
    } catch {
      // The panel says it is stopped, and Start finds out.
    }
  };

  const loadApps = async (id: string) => {
    try {
      apps.set(id, await api.previewApps(id));
      if (id === agentId) drawApps();
    } catch {}
  };

  button.addEventListener('click', () => store.patch({ previewOpen: !store.state.previewOpen, diffOpen: false, terminalOpen: false }));
  $('closePreview').addEventListener('click', () => store.patch({ previewOpen: false }));

  runBtn.addEventListener('click', async () => {
    const id = agentId;
    if (!id) return;
    const state = states.get(id);
    const live = liveStatus(state.status);
    const backend = state.backend;
    let alsoBackend = false;
    if (live && backend && liveStatus(backend.status)) {
      // Who else runs against it, as the office knows now.
      await load(backend.agentId);
      await Promise.all((states.get(backend.agentId).servingFor ?? []).map(load));
      const others = othersUsing(states.get(backend.agentId), id, (other) => states.get(other)).map(workerName);
      const name = workerName(backend.agentId);
      alsoBackend = await confirmDialog({
        title: `Stop ${name}’s backend too?`,
        lines: [
          `This preview runs against ${name}’s app.`,
          ...(others.length ? [`${others.join(' and ')}’s ${others.length > 1 ? 'previews run' : 'preview runs'} against it too, and would lose it.`] : []),
        ],
        confirm: 'Stop both',
        cancel: 'Only this one',
      });
    }
    busy = true;
    draw();
    // A fresh run's calls are the only ones worth listing.
    if (!live) {
      calls.delete(id);
      consoleLines.delete(id);
    }
    try {
      const chosen = apps.get(id)?.chosen ?? undefined;
      const backendId = backendSelect.hidden ? undefined : backendSelect.value || null;
      await states.ask(id, () => (live ? api.previewStop(id, alsoBackend) : api.previewStart(id, chosen, backendId)));
      backendPicks.delete(id);
    } catch (err) {
      store.fail('worker', err);
    } finally {
      busy = false;
      if (id === agentId) draw();
    }
  });

  const openAddress = async (id: string, url: string) => {
    busy = true;
    calls.delete(id);
    consoleLines.delete(id);
    draw();
    try {
      await states.ask(id, () => api.previewOpen(id, url));
    } catch (err) {
      store.fail('worker', err);
    } finally {
      busy = false;
      if (id === agentId) draw();
    }
  };

  backendSelect.addEventListener('change', () => {
    if (agentId) backendPicks.set(agentId, backendSelect.value);
  });

  // Kept for the repo, so every worker on it starts this app there.
  portInput.addEventListener('change', async () => {
    const id = agentId;
    const found = id ? apps.get(id) : undefined;
    if (!id || !found?.chosen) return;
    const chosen = found.chosen;
    try {
      const saved = await api.previewPort(id, chosen.folder, portFrom(portInput.value));
      apps.set(id, { ...saved, chosen });
    } catch (err) {
      store.fail('worker', err);
    }
    portInput.blur();
    if (id === agentId) drawPort();
  });

  networkBtn.addEventListener('click', () => {
    showCalls = !showCalls;
    // A pop-out stacks them in its panel under the page; the tab has room for one.
    if (showCalls && !popOut) showConsole = false;
    drawCalls();
    draw();
  });

  consoleBtn.addEventListener('click', () => {
    showConsole = !showConsole;
    if (showConsole && !popOut) showCalls = false;
    drawConsole();
    draw();
  });

  backBtn.addEventListener('click', () => agentId && navigate(agentId, 'back'));
  forwardBtn.addEventListener('click', () => agentId && navigate(agentId, 'forward'));
  reloadBtn.addEventListener('click', () => agentId && navigate(agentId, 'reload'));
  urlInput.addEventListener('focus', () => urlInput.select());
  urlInput.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      urlInput.blur();
      draw();
    }
    if (event.key !== 'Enter' || !agentId) return;
    const front = tabs?.agentId === agentId ? tabs.current : null;
    // A path opens on the page in front's site, or on the app's when the tab is blank.
    const at = front?.ready ? front.node.getURL() : front?.url;
    const url = addressFrom(urlInput.value, at && !isBlank(at) ? at : (states.get(agentId).url ?? ''));
    if (!url) return;
    urlInput.blur();
    // With no app of its own, the page is the worker's preview, so its calls reach the worker.
    if (!hasFolder && !liveStatus(states.get(agentId).status)) return void openAddress(agentId, url);
    loadInFront(url);
  });

  pickBtn.addEventListener('click', () => {
    if (!agentId) return;
    picking = !picking;
    sync(agentId);
    draw();
  });

  popOutBtn.addEventListener('click', () => {
    const id = agentId;
    if (!id) return;
    // Every tab with a page has loaded its first (the button waits for it), so these are all of them.
    const ready = tabs?.agentId === id ? tabs.list.filter((t) => t.ready && !isBlank(t.url)) : [];
    const urls = ready.map((t) => t.node.getURL() || t.url);
    if (!tabs || !urls.length || !urls.every(Boolean)) return;
    poppedOut.add(id);
    void preview.popOut(id, urls, Math.max(0, ready.indexOf(tabs.current)), tabs.appUrl);
    draw();
  });

  popInBtn.addEventListener('click', () => popOut && void preview.popIn(popOut.agentId));

  shotBtn.addEventListener('click', () => agentId && void screenshot(agentId));
  loginsBtn.addEventListener('click', () => agentId && openSecrets(store, agentId));

  recordBtn.addEventListener('click', () => {
    const id = agentId;
    if (!id || savingRecording) return;
    // A recording running, this worker's or (just switched away from) another's, only stops: its Save window comes next.
    if (recording) return void stopRecording();
    recording = { agentId: id, run: startRecording(() => previewPageShot(id), () => void stopRecording()) };
    draw();
  });

  // The chat box's Send, which takes the pins with whatever is typed.
  sendBtn.addEventListener('click', () => $<HTMLButtonElement>('sendBtn').click());

  preview.onEvent((id, event) => {
    if (event.kind === 'pin') elementPins.add(id, event.pin);
    else if (event.kind === 'picking' && id === agentId) {
      picking = event.on;
      draw();
    } else if (event.kind === 'ready') sync(id);
    else if (event.kind === 'request') {
      calls.set(id, [event.call, ...(calls.get(id) ?? [])].slice(0, CALLS_KEPT));
      // The backend's Network lists the calls to it too, as the office keeps them for its worker.
      const backend = states.get(id).backend;
      if (backend && liveStatus(backend.status) && isApiCall(event.call.url, backend.url)) {
        calls.set(backend.agentId, [event.call, ...(calls.get(backend.agentId) ?? [])].slice(0, CALLS_KEPT));
        if (backend.agentId === agentId && showCalls) drawCalls();
      }
      // The worker reads them too, with its preview_network tool; the office hands on a pop-out's.
      if (!popOut) api.previewCall(id, event.call).catch(() => {});
      if (id === agentId && showCalls) drawCalls();
    } else if (event.kind === 'console') {
      consoleLines.set(id, [...(consoleLines.get(id) ?? []), event.line].slice(-CONSOLE_KEPT));
      // The worker reads them too, with its preview_console tool.
      if (!popOut) api.previewConsole(id, event.line).catch(() => {});
      if (id === agentId && showConsole) drawConsole();
    } else if (event.kind === 'tab-open' && id === tabs?.agentId) addTab(event.url);
    else if (event.kind === 'tab-select' && id === tabs?.agentId) {
      const tab = tabWith(event.id);
      if (tab) selectTab(tab);
    } else if (event.kind === 'tab-close' && id === tabs?.agentId) {
      const tab = tabWith(event.id);
      if (tab) closeTab(tab);
    } else if (event.kind === 'login') {
      loginOffer = { agentId: id, origin: event.origin, username: event.username, password: event.password };
      if (id === agentId) drawLogin();
    } else if (event.kind === 'driving') {
      const linger = driving.get(id);
      if (linger) clearTimeout(linger);
      driving.set(id, event.on ? null : window.setTimeout(() => {
        driving.delete(id);
        if (id === agentId) draw();
      }, DRIVING_LINGER_MS));
      if (id === agentId) draw();
    }
  });
  /** The other window's pins and calls, which this one shows the same, and with them any Network and Console lists it had before. */
  const takeWaiting = (id: string, waiting: Waiting) => {
    if (waiting.recent) {
      calls.set(id, joinOnce(calls.get(id) ?? [], waiting.recent.calls, (c) => c.id).slice(0, CALLS_KEPT));
      consoleLines.set(id, joinOnce(waiting.recent.console, consoleLines.get(id) ?? [], lineKey).slice(-CONSOLE_KEPT));
      if (id === agentId) {
        drawCalls();
        drawConsole();
      }
    }
    if (waiting.sent && id === agentId && picking) {
      picking = false;
      sync(id);
      draw();
    }
    mirroring = true;
    try {
      elementPins.set(id, waiting.pins);
      networkChips.set(id, waiting.calls);
    } finally {
      mirroring = false;
    }
  };
  /** A closed pop-out's pages, on the app's address they were opened on, and what its Preview held, back in this tab. */
  const takeBack = (id: string, handed: HandedBack | undefined) => {
    poppedOut.delete(id);
    if (handed?.urls.length) resumeAt.set(id, { urls: handed.urls, current: handed.current });
    if (handed?.app) appAt.set(id, handed.app);
    if (handed?.waiting) takeWaiting(id, handed.waiting);
  };
  preview.onPoppedIn((id, handed) => {
    // Bring back, or the pop-out closed: its pages come back here.
    takeBack(id, handed);
    if (id === agentId) draw();
  });
  // Each window tells the other, opening or opened again, what its page did before too, so Network and Console start from there.
  preview.onWaiting((id, waiting) => (waiting ? takeWaiting(id, waiting) : share(id, true)));
  // An office window opened again while workers stayed popped out: it says so for them, takes in what waits there, and the pages of those that closed meanwhile.
  if (!popOut) {
    void preview.popped().then((found) => {
      for (const [id, handed] of found?.back ?? []) takeBack(id, handed);
      for (const id of found?.out ?? []) {
        poppedOut.add(id);
        void preview.waiting(id, null).catch(() => {});
      }
      draw();
    }).catch(() => {});
  }
  if (popOut) {
    void preview.waiting(popOut.agentId, null).catch(() => {});
    // Read by the desktop as the window closes, for the Preview tab, which may not be open to hear it until later.
    (globalThis as { handBackPopOut?: () => Partial<HandedBack> }).handBackPopOut = () => {
      const id = popOut.agentId;
      return {
        app: tabs?.agentId === id ? tabs.appUrl : (appAt.get(id) ?? null),
        waiting: { pins: elementPins.get(id), calls: networkChips.get(id), recent: { calls: calls.get(id) ?? [], console: consoleLines.get(id) ?? [] } },
      };
    };
    // Closing the window while it records saves the recording first, then closes it (preview:popin).
    window.addEventListener('beforeunload', (event) => {
      if (!recording && !savingRecording) return;
      event.preventDefault();
      closeWhenSaved = true;
      void stopRecording();
    });
  }
  store.onPreview((id, state) => {
    states.event(id, state);
    // The pop-out's tabs open on the app's address and close on it there; this tab knows it for when they come back.
    if (poppedOut.has(id)) {
      if (state.status === 'running' && state.url && !state.servingFor?.length) appAt.set(id, state.url);
      else if (!liveStatus(state.status)) appAt.delete(id);
    }
    // A fresh run, this worker's own or as another's backend: only its calls are worth listing.
    if (state.status === 'starting') {
      calls.delete(id);
      consoleLines.delete(id);
      if (id === agentId) {
        drawCalls();
        drawConsole();
      }
    }
    if (state.status === 'running' && state.backend?.status === 'running' && state.backend.url) backendUrls.set(id, state.backend.url);
    else if (!liveStatus(state.status)) backendUrls.delete(id);
    if (id === agentId) draw();
  });
  store.onPreviewOpen((id) => {
    void loadApps(id);
    if (id === agentId) store.patch({ previewOpen: true, diffOpen: false, terminalOpen: false });
  });
  elementPins.onChange((id) => {
    share(id);
    sync(id);
    if (id !== agentId) return;
    drawWaiting();
    draw();
  });
  networkChips.onChange((id) => {
    share(id);
    if (id !== agentId) return;
    drawWaiting();
    drawCalls();
    draw();
  });

  store.subscribe(() => {
    // A pop-out's worker is the one it opened for; the tab's, the one picked.
    const agent = popOut ? (store.state.agents.find((a) => a.id === popOut.agentId) ?? store.state.previous.find((a) => a.id === popOut.agentId) ?? null) : store.selectedAgent();
    // A worker who has left has no app running, and no button to start one from.
    const previous = !!agent && store.state.previous.some((a) => a.id === agent.id);
    const next = agent && !previous && !agent.builtInPam && (agent.branch || !agent.reviewingId) ? agent.id : null;
    hasFolder = !!agent?.branch;
    loginsBtn.hidden = !agent?.repoPath;
    if (popOut && agent) document.title = `${agent.name} · Preview`;
    // Its worker has left: its tabs go back to the office, where they close with the worker.
    if (popOut && previous) void preview.popIn(popOut.agentId);
    if (next !== agentId) {
      if (agentId && picking) {
        picking = false;
        sync(agentId);
      }
      // A recording is of the worker it was started for: it ends with that worker's page.
      if (recording) void stopRecording();
      agentId = next;
      history = { back: false, forward: false };
      drawCalls();
      drawConsole();
      drawApps();
      drawWaiting();
      if (next) {
        void load(next);
        void loadApps(next);
      }
    }
    draw();
  });
}
