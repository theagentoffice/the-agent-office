/**
 * A worker driving its own app in Preview (issue #640), for the office
 * server, which asks over the IPC channel this app opens when it starts it
 * (packages/server/src/preview-drive.ts). Clicks and typing go through the
 * DevTools protocol the Network list already has attached (network.ts), so
 * they are real input events, as a person's are; what is on the page and
 * where comes from the picker's preload (preview-preload.cjs).
 */

import type { NetworkCall } from './network.js';

export type DriveOp = 'snapshot' | 'click' | 'type' | 'goto' | 'wait' | 'shot' | 'tab' | 'scroll' | 'press';

export interface DriveAsk {
  type: 'preview.drive';
  id: number;
  agentId: string;
  /** The app's address, for a page this app has to open itself. */
  url: string;
  op: DriveOp;
  args: Record<string, unknown>;
  /** Every value typed in for the worker so far, masked in the calls its page makes. */
  secrets: string[];
  /** The origins off the app the user has let the worker click, type and go to (issue #693). Missing from an older server. */
  origins?: string[];
}

/** A line a previewed page wrote to its console. */
export interface ConsoleLine {
  level: string;
  message: string;
  source: string;
  at: number;
  /** The worker's tab it came from, from 1. */
  tab?: number;
}

export interface DriveResult {
  snapshot: string;
  version: string;
  /** Where the page is after the step, which may be off the app, as a sign-in page is. */
  url: string;
  target?: string;
  calls: NetworkCall[];
  console: ConsoleLine[];
  found?: boolean;
  shot?: string;
  /** Each open tab, in order, and the one the step ended on, from 1. */
  tabs: Array<{ title: string; url: string }>;
  tab: number;
  /** The tab the step's page opened, which the worker is on now. */
  opened?: number;
  /** The page's origin when it is off the app. */
  offApp?: string;
  /** A scroll: whether anything moved. */
  scrolled?: boolean;
}

export interface DriveReply {
  type: 'preview.drive.reply';
  id: number;
  result?: DriveResult;
  error?: string;
  /** The step wasn't taken: the page is on this origin off the app, which the user hasn't let the worker use yet. */
  offApp?: string;
}

const OPS = new Set<DriveOp>(['snapshot', 'click', 'type', 'goto', 'wait', 'shot', 'tab', 'scroll', 'press']);

export function isDriveAsk(message: unknown): message is DriveAsk {
  const m = message as Partial<DriveAsk> | null;
  return (
    m?.type === 'preview.drive' && typeof m.id === 'number' && typeof m.agentId === 'string' && typeof m.url === 'string' &&
    OPS.has(m.op as DriveOp) && !!m.args && typeof m.args === 'object' && Array.isArray(m.secrets) && m.secrets.every((s) => typeof s === 'string') &&
    (m.origins === undefined || (Array.isArray(m.origins) && m.origins.every((o) => typeof o === 'string')))
  );
}

/** A step the page turned down, with words for the worker. */
export class DriveError extends Error {}

/** A step held until the user lets the worker act on `origin`, a site off its app (issue #693). */
export class OffAppError extends DriveError {
  constructor(readonly origin: string) {
    super(`The page is on ${origin}, off your app.`);
  }
}

/** What the preload answers for a ref: where to click it, or why it can't be. */
type Box =
  | { x: number; y: number; name: string; editable: boolean; password?: boolean }
  | { changed: true }
  | { missing: true };

/** Where a ref of a joined snapshot is, and the frame it is in, if any. */
type Placed = Extract<Box, { x: number }> & { origin?: string };

/** A web address's origin, or null for anything that isn't one. */
export function originOf(url: string): string | null {
  try {
    const { protocol, origin } = new URL(url);
    return /^https?:$/.test(protocol) ? origin : null;
  } catch {
    return null;
  }
}

/** Whether `url` is on the worker's app itself, `app` being its address: the same scheme, host and port. */
export const onApp = (url: string, app: string): boolean => originOf(url) !== null && originOf(url) === originOf(app);

/**
 * A captured page's pixels (premultiplied BGRA, as Electron's toBitmap gives
 * them) on white where the page draws nothing, as a browser shows it: a
 * page in the Preview tab is captured clear there, which a video turns black.
 */
export function onWhite(bitmap: Buffer): Buffer {
  const out = Buffer.from(bitmap);
  for (let i = 0; i < out.length; i += 4) {
    const clear = 255 - out[i + 3]!;
    if (!clear) continue;
    out[i] = out[i]! + clear;
    out[i + 1] = out[i + 1]! + clear;
    out[i + 2] = out[i + 2]! + clear;
    out[i + 3] = 255;
  }
  return out;
}

export const PREVIEW_PARTITION_NAME = /^persist:preview-[\w-]+$/;

export function previewSessionOf(message: unknown): { agentId: string; partition: string } | null {
  const m = message as { type?: unknown; agentId?: unknown; partition?: unknown } | null;
  if (m?.type !== 'preview.session' || typeof m.agentId !== 'string' || typeof m.partition !== 'string' || !PREVIEW_PARTITION_NAME.test(m.partition)) return null;
  return { agentId: m.agentId, partition: m.partition };
}

/** The window a worker's page opens out of sight (issue #640): the pop-out's size, the worker's own storage, the picker's preload, never throttled. */
export function hiddenPreviewOptions(preload: string, partition: string) {
  return {
    show: false,
    width: 1280,
    height: 860,
    webPreferences: { preload, sandbox: true, partition, backgroundThrottling: false, nodeIntegrationInSubFrames: true },
  };
}

/** A frame in a previewed page, below its top, with the preload in it too (issue #745). */
export interface DrivenFrame {
  /** The same while the frame shows the same document. */
  key: string;
  /** Where its page is from. */
  origin: string;
  /** A command to its preload, and its answer; null when it gave none in time. */
  ask(command: Record<string, unknown>): Promise<unknown>;
}

/** The part of a previewed page a drive uses. */
export interface DrivenPage {
  /** Where the page is now. */
  url(): string;
  title(): string;
  /** A DevTools protocol command, through the debugger the Network list attached. */
  send(method: string, params?: Record<string, unknown>): Promise<unknown>;
  /** A command to the preload, and its answer. */
  ask(command: Record<string, unknown>): Promise<unknown>;
  /** Every frame below the top, nested ones too. */
  frames(): DrivenFrame[];
  /** The origin of the frame below the top that has the keyboard, or null when the top has it. */
  focused(): string | null;
  load(url: string): Promise<void>;
  /** Fetch and XHR calls on their way, and the page loading. */
  busy(): boolean;
  /** The calls the page has finished since this step began. */
  calls(): NetworkCall[];
  /** What the page has written to its console since this step began. */
  console(): ConsoleLine[];
  shot(): Promise<string | null>;
}

/** A worker's open tabs, the page of each, and which one is in front (issue #693). */
export interface DrivenTabs {
  pages(): DrivenPage[];
  /** The place in pages() of the tab in front. */
  current(): number;
  select(index: number): void;
  close(index: number): Promise<void>;
  /** The place of a tab a page opened since the step began, once it is there, or null. */
  opened(): Promise<number | null>;
}

/** How long a step waits for the page to settle: at least, between looks, and at most. */
const SETTLE_MS = 300;
const LOOK_MS = 100;
const SETTLE_MAX_MS = 5_000;
const WAIT_MAX_MS = 15_000;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** After a click, typing or a new page: until nothing is loading, or SETTLE_MAX_MS. */
async function settle(page: DrivenPage, wait: (ms: number) => Promise<void>): Promise<void> {
  await wait(SETTLE_MS);
  for (let waited = 0; page.busy() && waited < SETTLE_MAX_MS; waited += LOOK_MS) await wait(LOOK_MS);
}

/** A preload's snapshot: its lines, which of them are numbered, and which are frames, by the id each frame gave. */
interface Snap {
  text: string;
  version: string;
  id?: string;
  refs?: number[];
  frames?: Array<{ id: string | null; at: number }>;
}

const asSnap = (snap: unknown): Snap | null => {
  const s = snap as Partial<Snap> | null;
  return typeof s?.text === 'string' && typeof s.version === 'string' ? (s as Snap) : null;
};

/**
 * A snapshot that took in its page's frames (issue #745), by its version:
 * where each of its numbers is, and where each frame sits in its parent,
 * `frame` being a frame's key and null the top page.
 */
interface Joined {
  refs: Array<{ frame: string | null; ref: number; version: string }>;
  frames: Map<string, { parent: string | null; id: string }>;
}
const joins = new Map<string, Joined>();
/** The joined snapshots kept, the newest, for workers' steps from their last one. */
const JOINS_KEPT = 50;
/** The most a snapshot with its frames holds, in characters, as a page with many frames would flood the worker. */
export const JOINED_MAX = 12_000;

/**
 * What is on the page, as the worker reads it. A page with frames is read
 * frame by frame and each frame's list goes in where its parent marked it,
 * indented, its numbers following on; a frame that gave none is said to be
 * unread.
 */
async function snapshot(page: DrivenPage): Promise<{ text: string; version: string }> {
  const top = asSnap(await page.ask({ kind: 'snapshot' }));
  if (!top) throw new DriveError('The page did not say what is on it.');
  if (!top.frames?.length) return { text: top.text, version: top.version };
  const read = await Promise.all(page.frames().map(async (frame) => ({ frame, snap: asSnap(await frame.ask({ kind: 'snapshot' }).catch(() => null)) })));
  const byId = new Map(read.flatMap(({ frame, snap }) => (snap?.id ? [[snap.id, { frame, snap }] as const] : [])));
  const joined: Joined = { refs: [], frames: new Map() };
  const out: string[] = [];
  let size = 0;
  // Past JOINED_MAX nothing more goes in, only counted.
  let full = false;
  let dropped = 0;
  let droppedFrames = 0;
  const fits = (line: string) => {
    if (!full && size + line.length <= JOINED_MAX) {
      out.push(line);
      size += line.length + 1;
      return true;
    }
    full = true;
    return false;
  };
  const put = (snap: Snap, frame: string | null, indent: string) => {
    const numbered = new Map((snap.refs ?? []).map((at, i) => [at, i + 1]));
    const marked = new Map((snap.frames ?? []).map((f) => [f.at, f.id]));
    snap.text.split('\n').forEach((line, at) => {
      const ref = numbered.get(at);
      if (ref) {
        if (fits(`${indent}${line.replace(/^\[\d+\]/, `[${joined.refs.length + 1}]`)}`)) joined.refs.push({ frame, ref, version: snap.version });
        else dropped++;
        return;
      }
      if (!marked.has(at)) return void fits(`${indent}${line}`);
      const id = marked.get(at);
      const child = id ? byId.get(id) : undefined;
      if (!id || !child || joined.frames.has(child.frame.key)) return void fits(`${indent}${line} (could not be read)`);
      if (!fits(`${indent}${line} from ${child.frame.origin}${child.snap.text ? ':' : ' (nothing in it yet)'}`)) {
        droppedFrames++;
        dropped += child.snap.refs?.length ?? 0;
        return;
      }
      joined.frames.set(child.frame.key, { parent: frame, id });
      if (child.snap.text) put(child.snap, child.frame.key, `${indent}  `);
    });
  };
  put(top, null, '');
  if (full) out.push(`… and ${dropped} more elements${droppedFrames ? `, with ${droppedFrames} more ${droppedFrames === 1 ? 'frame' : 'frames'},` : ''} past what a snapshot holds. Scroll or take a screenshot for the rest.`);
  // Not the top page's own version, so a number from it is never taken as the top's.
  const version = `${top.version}+frames`;
  joins.set(version, joined);
  for (const old of joins.keys()) if (joins.size > JOINS_KEPT) joins.delete(old);
  return { text: out.join('\n'), version };
}

const CHANGED = 'The page changed; take a new snapshot.';

/** A preload's answer for a ref, or why it can't be used. */
function placed(box: Box | null, ref: unknown): Extract<Box, { x: number }> {
  if (!box || 'changed' in box) throw new DriveError(CHANGED);
  if ('missing' in box) throw new DriveError(`There is no [${String(ref)}] in your last snapshot.`);
  return box;
}

/** Who to ask about a ref of the worker's last snapshot, and by what number there: the top page, or the frame it is in. */
function whereIs(page: DrivenPage, args: Record<string, unknown>): { asker: Pick<DrivenPage, 'ask'>; ref: unknown; version: unknown; frame?: DrivenFrame; joined?: Joined } {
  const joined = typeof args.version === 'string' ? joins.get(args.version) : undefined;
  if (!joined) return { asker: page, ref: args.ref, version: args.version };
  const at = joined.refs[Number(args.ref) - 1];
  if (!at) throw new DriveError(`There is no [${String(args.ref)}] in your last snapshot.`);
  if (at.frame === null) return { asker: page, ref: at.ref, version: at.version };
  const frame = page.frames().find((f) => f.key === at.frame);
  if (!frame) throw new DriveError(CHANGED);
  return { asker: frame, ref: at.ref, version: at.version, frame, joined };
}

/**
 * A point in a frame, x and y in its own page, as a point on the whole page:
 * each frame above it, from the inside out, scrolls the point into view and
 * says where it is in its own page, a scaled frame's scale taken in.
 */
async function onWholePage(page: DrivenPage, joined: Joined, key: string, x: number, y: number): Promise<{ x: number; y: number }> {
  const frames = page.frames();
  for (let at: string | null = key; at !== null; ) {
    const { parent, id }: { parent: string | null; id: string } = joined.frames.get(at)!;
    const asker = parent === null ? page : frames.find((f) => f.key === parent);
    const point = (await asker?.ask({ kind: 'frame', frame: id, x, y })) as { x?: unknown; y?: unknown } | null | undefined;
    if (typeof point?.x !== 'number' || typeof point.y !== 'number') throw new DriveError(CHANGED);
    x = point.x;
    y = point.y;
    at = parent;
  }
  return { x, y };
}

/** The ref's centre on the whole page, scrolled into view, and the origin of the frame it is in, or why it can't be clicked. */
async function boxOf(page: DrivenPage, args: Record<string, unknown>): Promise<Placed> {
  const { asker, ref, version, frame, joined } = whereIs(page, args);
  const box = placed((await asker.ask({ kind: 'box', ref, version })) as Box | null, args.ref);
  if (!frame || !joined) return box;
  // Scrolled into view inside its frame first, then in each frame above it.
  return { ...box, ...(await onWholePage(page, joined, frame.key, box.x, box.y)), origin: frame.origin };
}

/**
 * A point in the worker's last screenshot, in its pixels, as a point on the
 * page now: a Retina screenshot has two pixels to the page's one.
 */
async function pointOf(page: DrivenPage, args: Record<string, unknown>): Promise<{ x: number; y: number }> {
  const shot = args.shot as { width?: unknown; height?: unknown } | undefined;
  if (typeof shot?.width !== 'number' || typeof shot.height !== 'number' || !(shot.width > 0 && shot.height > 0)) throw new DriveError('Take a preview_screenshot first, then click a point in it.');
  const x = Number(args.x);
  const y = Number(args.y);
  if (!(x >= 0 && y >= 0 && x < shot.width && y < shot.height)) {
    throw new DriveError(`(${String(args.x)}, ${String(args.y)}) is off the page: your last screenshot is ${shot.width}×${shot.height} pixels, from (0, 0) at its top left.`);
  }
  const view = (await page.ask({ kind: 'size' })) as { width?: unknown; height?: unknown } | null;
  if (typeof view?.width !== 'number' || typeof view.height !== 'number') throw new DriveError('The page did not say how big it is. It may still be loading; try again.');
  return { x: (x * view.width) / shot.width, y: (y * view.height) / shot.height };
}

/**
 * The origin of the frame at a point of the page, nested frames too, or null
 * for the top page. A frame that never said who it is could be any of them.
 */
async function originAt(page: DrivenPage, x: number, y: number): Promise<string | string[] | null> {
  const frames = page.frames();
  let origin: string | null = null;
  let asker: Pick<DrivenPage, 'ask'> = page;
  for (let depth = 0; depth < 10; depth++) {
    const at = (await asker.ask({ kind: 'at', x, y })) as { id?: unknown; x: number; y: number } | null;
    if (!at) return origin;
    const { id } = at;
    const frame = typeof id === 'string' ? (await Promise.all(frames.map(async (f) => ((await f.ask({ kind: 'id' }).catch(() => null)) === id ? f : null)))).find((f) => f) : undefined;
    if (!frame) return frames.map((f) => f.origin);
    // The point in the frame's own page, a scaled frame's scale taken in.
    [origin, asker, x, y] = [frame.origin, frame, at.x, at.y];
  }
  return origin;
}

async function click(page: DrivenPage, x: number, y: number): Promise<void> {
  await page.send('Input.dispatchMouseEvent', { type: 'mouseMoved', x, y });
  await page.send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', buttons: 1, clickCount: 1 });
  await page.send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', buttons: 0, clickCount: 1 });
}

/** A key with the editing command it runs, so a page reacts as to a person's. */
const key = (page: DrivenPage, k: { key: string; code: string; keyCode: number; text?: string; modifiers?: number; commands?: string[] }) =>
  page.send('Input.dispatchKeyEvent', { type: k.text ? 'keyDown' : 'rawKeyDown', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, ...(k.text ? { text: k.text, unmodifiedText: k.text } : {}), ...(k.modifiers ? { modifiers: k.modifiers } : {}), ...(k.commands ? { commands: k.commands } : {}) })
    .then(() => page.send('Input.dispatchKeyEvent', { type: 'keyUp', key: k.key, code: k.code, windowsVirtualKeyCode: k.keyCode, ...(k.modifiers ? { modifiers: k.modifiers } : {}) }));

/** Meta on a Mac, Control elsewhere, as the DevTools protocol numbers them. */
const SELECT_ALL_MODIFIER = process.platform === 'darwin' ? 4 : 2;

/** The keys preview_press takes by name, as the DevTools protocol has them. */
const NAMED_KEYS: Record<string, { key: string; code: string; keyCode: number; text?: string }> = {
  Enter: { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' },
  Tab: { key: 'Tab', code: 'Tab', keyCode: 9 },
  Escape: { key: 'Escape', code: 'Escape', keyCode: 27 },
  Space: { key: ' ', code: 'Space', keyCode: 32, text: ' ' },
  Backspace: { key: 'Backspace', code: 'Backspace', keyCode: 8 },
  Delete: { key: 'Delete', code: 'Delete', keyCode: 46 },
  ArrowUp: { key: 'ArrowUp', code: 'ArrowUp', keyCode: 38 },
  ArrowDown: { key: 'ArrowDown', code: 'ArrowDown', keyCode: 40 },
  ArrowLeft: { key: 'ArrowLeft', code: 'ArrowLeft', keyCode: 37 },
  ArrowRight: { key: 'ArrowRight', code: 'ArrowRight', keyCode: 39 },
  PageUp: { key: 'PageUp', code: 'PageUp', keyCode: 33 },
  PageDown: { key: 'PageDown', code: 'PageDown', keyCode: 34 },
  Home: { key: 'Home', code: 'Home', keyCode: 36 },
  End: { key: 'End', code: 'End', keyCode: 35 },
};
const KEY_ALIASES: Record<string, string> = { esc: 'Escape', return: 'Enter', up: 'ArrowUp', down: 'ArrowDown', left: 'ArrowLeft', right: 'ArrowRight', del: 'Delete' };
const MODIFIER_BITS: Record<string, { name: string; bit: number }> = {
  alt: { name: 'Alt', bit: 1 }, option: { name: 'Alt', bit: 1 },
  ctrl: { name: 'Ctrl', bit: 2 }, control: { name: 'Ctrl', bit: 2 },
  cmd: { name: 'Cmd', bit: 4 }, command: { name: 'Cmd', bit: 4 }, meta: { name: 'Cmd', bit: 4 },
  shift: { name: 'Shift', bit: 8 },
};
/**
 * The editing command a Mac runs for a key, which a key sent through the
 * DevTools protocol needs to move the caret or edit, as Playwright sends
 * them; elsewhere the page's own handling does it.
 */
const MAC_COMMANDS: Record<string, string> = {
  Backspace: 'deleteBackward', Delete: 'deleteForward',
  ArrowUp: 'moveUp', ArrowDown: 'moveDown', ArrowLeft: 'moveLeft', ArrowRight: 'moveRight',
  'Shift+ArrowUp': 'moveUpAndModifySelection', 'Shift+ArrowDown': 'moveDownAndModifySelection', 'Shift+ArrowLeft': 'moveLeftAndModifySelection', 'Shift+ArrowRight': 'moveRightAndModifySelection',
  PageUp: 'scrollPageUp', PageDown: 'scrollPageDown', Home: 'scrollToBeginningOfDocument', End: 'scrollToEndOfDocument',
  'Cmd+A': 'selectAll', 'Cmd+C': 'copy', 'Cmd+X': 'cut', 'Cmd+V': 'paste', 'Cmd+Z': 'undo', 'Shift+Cmd+Z': 'redo',
};
export const KEY_LIST = `${Object.keys(NAMED_KEYS).join(', ')}, a letter or a digit, each with any of Shift, Ctrl, Alt and Cmd before it, such as Shift+Tab or Cmd+A`;

/** A key or combination a worker named, such as Shift+Tab, as the key to send and what it is called, or why it is none. */
export function keyOf(given: unknown, platform: NodeJS.Platform = process.platform): Parameters<typeof key>[1] & { name: string } {
  const unknown = () => new DriveError(`${typeof given === 'string' && given.trim() ? given : 'That'} is not a key preview_press knows. It takes ${KEY_LIST}.`);
  const parts = typeof given === 'string' ? given.split('+').map((p) => p.trim()) : [];
  const last = parts.pop() ?? '';
  let modifiers = 0;
  const held: string[] = [];
  for (const part of parts) {
    const modifier = MODIFIER_BITS[part.toLowerCase()];
    if (!modifier || modifiers & modifier.bit) throw unknown();
    modifiers |= modifier.bit;
    held.push(modifier.name);
  }
  const named = Object.keys(NAMED_KEYS).find((k) => k.toLowerCase() === last.toLowerCase().replace(/\s+/g, '')) ?? KEY_ALIASES[last.toLowerCase()];
  let k: { key: string; code: string; keyCode: number; text?: string };
  if (named) k = NAMED_KEYS[named]!;
  else if (/^[a-z0-9]$/i.test(last)) {
    const letter = /[a-z]/i.test(last);
    const char = letter ? (modifiers & 8 ? last.toUpperCase() : last.toLowerCase()) : last;
    k = { key: char, code: letter ? `Key${last.toUpperCase()}` : `Digit${last}`, keyCode: last.toUpperCase().charCodeAt(0), text: char };
  } else throw unknown();
  // Shift first, as a person says it; a combination types nothing.
  const name = [...['Shift', 'Ctrl', 'Alt', 'Cmd'].filter((m) => held.includes(m)), named ?? last.toUpperCase()].join('+');
  const typed = modifiers & 7 ? undefined : k.text;
  const command = platform === 'darwin' ? MAC_COMMANDS[name] : undefined;
  return { key: k.key, code: k.code, keyCode: k.keyCode, ...(typed ? { text: typed } : {}), ...(modifiers ? { modifiers } : {}), ...(command ? { commands: [command] } : {}), name };
}

/**
 * Holds a click, typing or a new page off the app until the user has let the
 * worker use that site: a saved password typed there leaves the app. Anything
 * that isn't a web page is refused.
 */
function mayUse(url: string, app: string, origins: readonly string[]): void {
  if (onApp(url, app)) return;
  const origin = originOf(url);
  if (!origin) throw new DriveError(`${url || 'The page'} is not a web page, so you can't click, type or go there.`);
  if (!origins.includes(origin)) throw new OffAppError(origin);
}

/** The tab a worker named, as a place in pages(), or why there's none. */
function tabAt(tabs: DrivenTabs, tab: unknown): number {
  const n = Number(tab);
  const count = tabs.pages().length;
  if (!Number.isInteger(n) || n < 1 || n > count) throw new DriveError(`There is no tab ${String(tab)}. ${count === 1 ? 'Only tab 1 is open.' : `Tabs 1 to ${count} are open.`}`);
  return n - 1;
}

/**
 * Takes one step on the worker's current tab and reads it after. `app` is the
 * worker's app's address. Clicks, typing and new pages off the app wait for
 * the user to let the worker use that site, `origins` being those they have
 * (issue #693). A page a step opens in a new tab becomes current, and the
 * result says so. `args.tab` picks the tab first, but only names the tab a
 * picture is of.
 */
export async function drive(tabs: DrivenTabs, op: DriveOp, args: Record<string, unknown>, app: string, origins: readonly string[] = [], wait: (ms: number) => Promise<void> = sleep): Promise<DriveResult> {
  let target: string | undefined;
  let found: boolean | undefined;
  let shot: string | undefined;
  let opened: number | null = null;
  if (op === 'tab') {
    const index = tabAt(tabs, args.tab);
    if (args.close === true) {
      if (tabs.pages().length === 1) throw new DriveError('That is your only tab.');
      await tabs.close(index);
    } else tabs.select(index);
  } else if (args.tab !== undefined && op !== 'shot') tabs.select(tabAt(tabs, args.tab));
  // A picture of another tab leaves the worker where it is, and its snapshot's numbers with it.
  let page = tabs.pages()[op === 'shot' && args.tab !== undefined ? tabAt(tabs, args.tab) : tabs.current()];
  if (!page) throw new DriveError('No tab is open.');
  const acts = op === 'click' || op === 'type' || op === 'press';
  if (acts) mayUse(page.url(), app, origins);
  let scrolled: boolean | undefined;
  if (op === 'click' && args.ref === undefined) {
    const point = await pointOf(page, args);
    // A frame from another site at that point is asked about as a page there is.
    const at = await originAt(page, point.x, point.y);
    for (const origin of [at ?? []].flat()) mayUse(origin, app, origins);
    target = `the point (${String(args.x)}, ${String(args.y)})`;
    await click(page, point.x, point.y);
    await settle(page, wait);
  } else if (op === 'click') {
    const box = await boxOf(page, args);
    if (box.origin) mayUse(box.origin, app, origins);
    target = box.name;
    await click(page, box.x, box.y);
    await settle(page, wait);
  } else if (op === 'type') {
    const box = await boxOf(page, args);
    if (!box.editable) throw new DriveError(`${box.name} is not a field you can type in.`);
    if (box.origin) mayUse(box.origin, app, origins);
    const onlyOn = typeof args.onlyOn === 'string' ? args.onlyOn : null;
    const ownSite = (url: string) => {
      if (onlyOn && originOf(url) !== onlyOn) throw new DriveError(`The saved password is for ${onlyOn}, and ${box.name} is on ${originOf(url) ?? 'another page'}, so nothing was typed.`);
    };
    ownSite(box.origin ?? page.url());
    if (onlyOn && box.password !== true) throw new DriveError(`${box.name} is not a password field, so the saved password was not typed.`);
    target = box.name;
    const text = typeof args.text === 'string' ? args.text : '';
    // Clicked to focus it, then all of it chosen, so the new text replaces it.
    await click(page, box.x, box.y);
    /**
     * The keys go where the focus is, which may still be the page around a
     * frame: nothing is pressed until the field has it. A click or a key may
     * also have sent the page, or the field's frame, elsewhere, or the
     * keyboard to a frame from another site, so this is asked again before
     * the text itself, and before Enter.
     */
    const typing = page;
    const stillThere = async () => {
      const { asker, ref, version, frame } = whereIs(typing, args);
      const focus = (await asker.ask({ kind: 'focus', ref, version })) as { focused?: unknown; password?: unknown } | null;
      if (focus?.focused !== true) throw new DriveError(`${box.name} did not take the keyboard, so nothing was typed. Take a new snapshot and try again.`);
      if (onlyOn && focus.password !== true) throw new DriveError(`${box.name} is no longer a password field, so the saved password was not typed.`);
      mayUse(typing.url(), app, origins);
      ownSite(typing.url());
      if (frame) {
        mayUse(frame.origin, app, origins);
        ownSite(frame.origin);
      }
      const focused = typing.focused();
      if (focused) {
        mayUse(focused, app, origins);
        ownSite(focused);
      }
    };
    await stillThere();
    await key(page, { key: 'a', code: 'KeyA', keyCode: 65, modifiers: SELECT_ALL_MODIFIER, commands: ['selectAll'] });
    await stillThere();
    if (text) await page.send('Input.insertText', { text });
    else await key(page, { key: 'Backspace', code: 'Backspace', keyCode: 8, commands: ['deleteBackward'] });
    // The page may react to the text itself, as by sending the frame elsewhere: Enter goes only where the text did.
    if (args.submit === true) {
      await stillThere();
      await key(page, { key: 'Enter', code: 'Enter', keyCode: 13, text: '\r' });
    }
    await settle(page, wait);
  } else if (op === 'press') {
    const k = keyOf(args.key);
    const focused = page.focused();
    if (focused) mayUse(focused, app, origins);
    target = k.name;
    await key(page, k);
    await settle(page, wait);
  } else if (op === 'scroll') {
    if (!['up', 'down', 'top', 'bottom'].includes(String(args.to))) throw new DriveError(`${String(args.to)} is not a way to scroll. Use up, down, top or bottom.`);
    const { asker, ref, version } = args.ref === undefined ? { asker: page, ref: undefined, version: undefined } : whereIs(page, args);
    const answer = (await asker.ask({ kind: 'scroll', to: args.to, ...(ref === undefined ? {} : { ref, version }) })) as { moved?: unknown } | null;
    if (typeof answer?.moved !== 'boolean') placed(answer as Box | null, args.ref);
    scrolled = answer?.moved === true;
    await wait(SETTLE_MS);
  } else if (op === 'goto') {
    const url = typeof args.url === 'string' ? args.url : '';
    if (!originOf(url)) throw new DriveError(`${url || 'That'} is not a web address. preview_goto goes to http and https pages only.`);
    mayUse(url, app, origins);
    await page.load(url).catch((err: Error) => {
      throw new DriveError(`${url} did not load: ${err.message}`);
    });
    await settle(page, wait);
  } else if (op === 'wait') {
    const ms = Math.min(WAIT_MAX_MS, Math.max(0, Number(args.ms) || 0));
    const text = typeof args.text === 'string' && args.text ? args.text : null;
    if (text) {
      found = false;
      for (let waited = 0; ; waited += LOOK_MS * 2) {
        if ((await page.ask({ kind: 'has', text })) === true) {
          found = true;
          break;
        }
        if (waited >= ms) break;
        await wait(LOOK_MS * 2);
      }
    } else await wait(ms);
  } else if (op === 'shot' || args.screenshot === true) {
    shot = (await page.shot()) ?? undefined;
  }
  if (acts) {
    opened = await tabs.opened();
    if (opened !== null) {
      tabs.select(opened);
      page = tabs.pages()[opened]!;
      await settle(page, wait);
    }
  }
  // A picture alone keeps the worker's last snapshot, and the numbers in it, good.
  const { text, version } = op === 'shot' ? { text: '', version: '' } : await snapshot(page);
  const acted = acts || op === 'goto';
  const offApp = onApp(page.url(), app) ? undefined : (originOf(page.url()) ?? undefined);
  return {
    snapshot: text,
    version,
    url: page.url(),
    calls: acted ? page.calls() : [],
    console: acted ? page.console() : [],
    tabs: tabs.pages().map((p) => ({ title: p.title(), url: p.url() })),
    tab: tabs.current() + 1,
    ...(target !== undefined ? { target } : {}),
    ...(found !== undefined ? { found } : {}),
    ...(shot ? { shot } : {}),
    ...(opened !== null ? { opened: opened + 1 } : {}),
    ...(offApp ? { offApp } : {}),
    ...(scrolled !== undefined ? { scrolled } : {}),
  };
}
