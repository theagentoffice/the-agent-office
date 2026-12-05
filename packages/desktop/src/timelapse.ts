import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { hostname, userInfo } from 'node:os';
import { join } from 'node:path';
import { BrowserWindow, ipcMain, powerMonitor, type IpcMainEvent, type IpcMainInvokeEvent, type NativeImage } from 'electron';

/**
 * The day's timelapse, rendered in the background: a hidden offscreen window
 * loads the office's export page (video/export.html, staged into the UI's
 * folder), which seeks the stage frame by frame, has this side capture the
 * window, and encodes the MP4 itself. One clip renders at a time, each is
 * saved once and reused for a week, and it's low priority: it slows down
 * while workers are working or the Mac is on battery, and a pre-render waits
 * for power instead.
 */

export type Aspect = 'tall' | 'land';

/** What the office asks for: the day, its frame and look, and the stage's template keys for it. */
export interface DayJob {
  date: string;
  aspect: Aspect;
  theme: string;
  titles: boolean;
  /** The signed-in account the day belongs to, so two accounts on one Mac never share a clip. */
  account: string;
  query: string;
  /** A pre-render nobody is waiting for: it waits for power rather than going slowly on battery. */
  background: boolean;
}

/** Why a render is going slowly ('battery', 'workers'), or not at all ('power': a pre-render waiting to be plugged in), for the office to say. */
export type Waiting = 'battery' | 'workers' | 'power' | null;

/** A render's news for the office: how far it is, and what, if anything, it's waiting on. */
export interface DayNews {
  progress: number;
  waiting: Waiting;
}

export interface DayClip {
  /** The clip's name in the cache, which the office can ask to save. */
  name: string;
  cached: boolean;
}

const THEMES = ['office', 'future', 'garage', 'scranton', 'imperial', 'cyberpunk'];
/** The frame's pixels, which is also the window in points (a Retina screen captures it at twice that, scaled back by toFrame), and the zoom that lays the stage out at its own size inside it (540×960 or 1280×720). */
const SIZE: Record<Aspect, { w: number; h: number; zoom: number }> = {
  tall: { w: 1080, h: 1920, zoom: 2 },
  land: { w: 1920, h: 1080, zoom: 1.5 },
};
/** Going slowly, while a worker works or the Mac is on battery: this much more per frame. A long render beats a slow office. */
const SLOW_MS = 150;
const BATTERY_WAIT_MS = 5_000;
const BUSY_CHECK_MS = 3_000;
/** Given up on after this long rendering without a frame; time spent waiting doesn't count. */
const STALL_MS = 3 * 60 * 1000;
/** Clips are kept this long, by the day they show, then cleared out when the next one starts. */
const KEEP_DAYS = 7;
/** A clip's name; ones saved before names had a hash still match, so they are cleared out with the rest. */
const CLIP_NAME = /^\d{4}-\d{2}-\d{2}-(?:tall|land)-[a-z]+(?:-titles)?(?:-[0-9a-f]{8})?\.mp4$/;
const ACCOUNT = /^(?:local|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/;

/** The office's request, or null when any of it isn't what the office sends. */
export function cleanJob(raw: unknown): DayJob | null {
  const j = (raw ?? {}) as Partial<Record<keyof DayJob, unknown>>;
  if (typeof j.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(j.date)) return null;
  if (j.aspect !== 'tall' && j.aspect !== 'land') return null;
  // A theme the desktop doesn't know (a user office's own) renders on the built-in office look.
  const theme = typeof j.theme === 'string' && THEMES.includes(j.theme) ? j.theme : 'office';
  if (typeof j.account !== 'string' || !ACCOUNT.test(j.account)) return null;
  if (typeof j.query !== 'string' || j.query.length > 64_000) return null;
  return { date: j.date, aspect: j.aspect, theme, titles: j.titles === true, account: j.account, query: j.query, background: j.background === true };
}

/** The clip's name: its day, frame and look, and a hash of what it shows, so a day whose counts have changed is rendered again. */
export function clipName(job: DayJob): string {
  const shows = createHash('sha256').update(exportQuery(job).toString()).digest('hex').slice(0, 8);
  return `${job.date}-${job.aspect}-${job.theme}${job.titles ? '-titles' : ''}-${shows}.mp4`;
}

/** The export page's address: the template's keys, with the day, frame and look the clip is saved under. */
export function exportQuery(job: DayJob): URLSearchParams {
  const q = new URLSearchParams(job.query);
  for (const own of ['cut', 'render', 't']) q.delete(own);
  // Titles only in a clip saved as having them.
  if (!job.titles) q.delete('titles');
  q.set('aspect', job.aspect);
  q.set('theme', job.theme);
  q.set('recap', 'day');
  q.set('date', job.date);
  return q;
}

interface Running {
  win: BrowserWindow;
  size: { w: number; h: number };
  background: boolean;
  done: (err: Error | null) => void;
  file: string;
  /** How far the page has got, and what the render is waiting on now. */
  progress: number;
  waiting: Waiting;
  tell: (news: DayNews) => void;
  /** The stall watchdog: stopped while waiting, started again after. */
  watch: (on: boolean) => void;
}

export class Timelapse {
  private running: Running | null = null;
  private queue: Promise<unknown> = Promise.resolve();
  /** Renders asked for and not yet finished, by account and clip, with the job each will run. */
  private readonly pending = new Map<string, { made: Promise<DayClip>; job: DayJob }>();
  private busyAt = 0;
  private busy = false;

  constructor(
    private readonly dir: string,
    private readonly office: () => string | null,
    private readonly workersWorking: () => Promise<number>,
    private readonly preload: string,
  ) {
    const own = (event: IpcMainEvent | IpcMainInvokeEvent): Running | null => (this.running && event.sender === this.running.win.webContents ? this.running : null);
    ipcMain.handle('timelapse:capture', async (event) => {
      const r = own(event);
      if (!r) return null;
      await this.mayGoOn(r);
      const image = await r.win.webContents.capturePage({ x: 0, y: 0, width: r.size.w, height: r.size.h });
      r.watch(true);
      return toFrame(image, r.size);
    });
    ipcMain.handle('timelapse:words', (event) => (own(event) ? identityWords() : []));
    ipcMain.on('timelapse:progress', (event, k) => {
      const r = own(event);
      if (!r || typeof k !== 'number') return;
      r.progress = Math.min(1, Math.max(0, k));
      r.tell({ progress: r.progress, waiting: r.waiting });
    });
    ipcMain.handle('timelapse:finish', (event, bytes) => {
      const r = own(event);
      if (!r) return;
      if (!(bytes instanceof Uint8Array) || bytes.length < 1000) return r.done(new Error('The export gave no video.'));
      const part = `${r.file}.part`;
      writeFileSync(part, bytes);
      renameSync(part, r.file);
      r.done(null);
    });
    ipcMain.on('timelapse:fail', (event, message) => own(event)?.done(new Error(typeof message === 'string' ? message.slice(0, 500) : 'The export failed.')));
  }

  /** The day's clip: the saved one, or a fresh render after any already asked for. */
  render(job: DayJob, progress: (news: DayNews) => void): Promise<DayClip> {
    const name = clipName(job);
    const file = this.fileOf(job.account, name);
    if (file && existsSync(file)) return Promise.resolve({ name, cached: true });
    // Someone is waiting now: a pre-render running or queued, this one or one ahead of it, stops waiting for power and goes slowly instead.
    if (!job.background) this.foreground();
    const key = `${job.account}/${name}`;
    const already = this.pending.get(key);
    if (already) return already.made;
    const own = { ...job };
    const made = this.queue.then(() => this.make(own, progress)).finally(() => this.pending.delete(key));
    this.queue = made.catch(() => undefined);
    this.pending.set(key, { made, job: own });
    return made;
  }

  /**
   * Turns every render under way into one somebody is waiting for. Without
   * this, clicking Your day while Pre-render waits on battery would join that
   * paused render, or queue behind it, and never finish.
   */
  private foreground(): void {
    for (const p of this.pending.values()) p.job.background = false;
    if (this.running) this.running.background = false;
  }

  /** A clip in the cache, by the name render() gave; null for anything else. */
  fileOf(account: string, name: string): string | null {
    return ACCOUNT.test(account) && CLIP_NAME.test(name) ? join(this.dir, account, name) : null;
  }

  /** Copies a saved clip to `dest`. */
  copy(account: string, name: string, dest: string): boolean {
    const file = this.fileOf(account, name);
    if (!file || !existsSync(file)) return false;
    copyFileSync(file, dest);
    return true;
  }

  private async make(job: DayJob, progress: (news: DayNews) => void): Promise<DayClip> {
    const name = clipName(job);
    const file = this.fileOf(job.account, name) as string;
    if (existsSync(file)) return { name, cached: true };
    const office = this.office();
    if (!office) throw new Error('The office is not running.');
    mkdirSync(join(this.dir, job.account), { recursive: true });
    this.clearOut(job.account);

    const size = SIZE[job.aspect];
    const win = new BrowserWindow({
      show: false,
      width: size.w,
      height: size.h,
      useContentSize: true,
      frame: false,
      enableLargerThanScreen: true,
      paintWhenInitiallyHidden: true,
      webPreferences: {
        offscreen: true,
        // Its own session, so its zoom never reaches the office's window. One
        // per aspect: Chromium keeps zoom by host, so a tall clip's 2× would
        // otherwise carry over to the next 16:9 one and crop it.
        partition: `timelapse-${job.aspect}`,
        zoomFactor: size.zoom,
        backgroundThrottling: false,
        preload: this.preload,
      },
    });
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (event) => event.preventDefault());
    try {
      await new Promise<void>((resolve, reject) => {
        let timer: ReturnType<typeof setTimeout> | undefined;
        const watch = (on: boolean): void => {
          clearTimeout(timer);
          timer = on ? setTimeout(() => this.running?.done(new Error('The clip stopped rendering.')), STALL_MS) : undefined;
        };
        this.running = {
          win,
          size,
          file,
          background: job.background,
          progress: 0,
          waiting: null,
          tell: progress,
          watch,
          done: (err) => {
            clearTimeout(timer);
            this.running = null;
            if (err) reject(err);
            else resolve();
          },
        };
        watch(true);
        win.webContents.on('render-process-gone', () => this.running?.done(new Error('The export page stopped.')));
        win.webContents.setZoomFactor(size.zoom);
        void win.loadURL(`${office}/video/export.html?${exportQuery(job)}`).catch((e: Error) => this.running?.done(e));
      });
    } finally {
      this.running = null;
      win.destroy();
      rmSync(`${file}.part`, { force: true });
    }
    return { name, cached: false };
  }

  /**
   * Low priority: slows down while any worker is working or the Mac is on
   * battery. A pre-render waits for power instead, with the watchdog stopped,
   * since nobody is waiting for it. Either way the office hears why.
   */
  private async mayGoOn(r: Running): Promise<void> {
    const say = (waiting: Waiting): void => {
      if (r.waiting === waiting) return;
      r.waiting = waiting;
      r.tell({ progress: r.progress, waiting });
    };
    if (r.background && powerMonitor.isOnBatteryPower()) {
      say('power');
      r.watch(false);
      // Checked on every pass: a click on Your day turns the render into one somebody is waiting for (foreground()).
      while (r.background && powerMonitor.isOnBatteryPower() && this.running === r) await sleep(BATTERY_WAIT_MS);
      r.watch(true);
    }
    if (Date.now() - this.busyAt > BUSY_CHECK_MS) {
      this.busyAt = Date.now();
      this.busy = (await this.workersWorking()) > 0;
    }
    const battery = powerMonitor.isOnBatteryPower();
    say(battery ? 'battery' : this.busy ? 'workers' : null);
    if (battery || this.busy) await sleep(SLOW_MS);
  }

  /** Clears out an account's clips of days more than a week ago, and any render left half-written. */
  private clearOut(account: string): void {
    const dir = join(this.dir, account);
    const oldest = new Date(Date.now() - KEEP_DAYS * 86_400_000).toISOString().slice(0, 10);
    for (const f of readdirSync(dir)) {
      const day = /^(\d{4}-\d{2}-\d{2})-/.exec(f)?.[1];
      if (f.endsWith('.part') || (day && day < oldest && CLIP_NAME.test(f))) rmSync(join(dir, f), { force: true });
    }
  }
}

/**
 * A capture at the frame's size, in BGRA. The window is sized in points, so a
 * screen at 2× (or 1.5×) captures it at that many times the pixels; it's
 * scaled back so the clip is the same on any screen.
 */
export function toFrame(image: Pick<NativeImage, 'getSize' | 'resize' | 'toBitmap'>, size: { w: number; h: number }): { data: Buffer; width: number; height: number } {
  const { width, height } = image.getSize();
  const fit = width === size.w && height === size.h ? image : image.resize({ width: size.w, height: size.h, quality: 'best' });
  const got = fit.getSize();
  return { data: fit.toBitmap(), width: got.width, height: got.height };
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The Mac's user and host names, for the frame audit: a clip must never show who made it. */
function identityWords(): string[] {
  const generic = new Set(['com', 'net', 'org', 'local', 'lan', 'home', 'mac', 'macbook', 'pro', 'air', 'mini', 'imac', 'studio', 'user', 'users', 'admin', 'root']);
  let user = '';
  try {
    user = userInfo().username;
  } catch {
    // No user name to hide.
  }
  const words = [user, hostname()].flatMap((s) => s.split(/[^\p{L}\p{N}]+/u)).filter((w) => w.length >= 3 && !generic.has(w.toLowerCase()));
  return [...new Set(words.map((w) => w.toLowerCase()))];
}
