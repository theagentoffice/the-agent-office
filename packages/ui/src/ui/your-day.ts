/**
 * Your day on the standup card: yesterday's timelapse, rendered by the
 * desktop app in the background, saved as an MP4 with a post to go with it.
 * In a browser, without the desktop app, it says the clip needs the app.
 */
import { XP } from '@shared';
import { api } from '../net/client.js';
import { baseRoom, type Store } from '../state/store.js';
import { getInviteLink, getInviteStats, signedInUserId } from './auth.js';
import { dayTemplate, isDayPrerender, isDayTitles, postText, progressText, xPostUrl, yesterday, type ClipAspect, type DayNews, type DayTotals } from './day.js';
import { el, iconText, TEXT_ICONS } from './dom.js';

interface DayJob {
  date: string;
  aspect: ClipAspect;
  theme: string;
  titles: boolean;
  account: string;
  query: string;
  background: boolean;
}

interface DayBridge {
  renderDay?: (job: DayJob) => Promise<{ name: string; cached: boolean } | { error: string }>;
  saveDay?: (account: string, name: string) => Promise<string | null>;
  onDayProgress?: (listener: (news: DayNews & { date: string; aspect: ClipAspect }) => void) => void;
  openExternal?: (url: string) => Promise<void>;
}

// globalThis rather than window: this module loads in node tests too, where
// there is no window.
const desktop = (globalThis as { desktop?: DayBridge }).desktop;
const ASPECTS: Array<{ aspect: ClipAspect; label: string; hint: string }> = [
  { aspect: 'tall', label: '9:16', hint: 'for Reels, TikTok and Shorts' },
  { aspect: 'land', label: '16:9', hint: 'for X and LinkedIn' },
];

/** Whoever is listening for a clip's progress, by its day and frame. */
const listeners = new Map<string, (news: DayNews) => void>();
desktop?.onDayProgress?.((news) => listeners.get(`${news.date}/${news.aspect}`)?.({ progress: news.progress, waiting: news.waiting ?? null }));

/** Whether this is the desktop app, which can render the clip. */
export function canRenderDay(): boolean {
  return !!desktop?.renderDay;
}

interface Clip {
  date: string;
  account: string;
  name: string;
  totals: DayTotals;
  link: string;
  fresh: boolean;
}

/** Yesterday's clip in one frame: the saved one, or a fresh render. */
async function renderDay(store: Store, aspect: ClipAspect, progress: (news: DayNews) => void, background = false): Promise<Clip> {
  if (!desktop?.renderDay) throw new Error('The clip needs the desktop app.');
  const day = yesterday();
  const titles = isDayTitles();
  const [record, invite] = await Promise.all([api.day(day.from, day.to, titles), getInviteStats().catch(() => null)]);
  const code = invite?.inviteCode ?? null;
  // The timelapse knows only the built-in rooms, so a generated office is shown in its base.
  const theme = baseRoom(store.state.room, store.state.offices);
  const { query, totals } = dayTemplate(record, { date: day.date, start: day.start, theme, code, titles });
  const account = signedInUserId() ?? 'local';
  const key = `${day.date}/${aspect}`;
  listeners.set(key, progress);
  try {
    const clip = await desktop.renderDay({ date: day.date, aspect, theme, titles, account, query, background });
    if ('error' in clip) throw new Error(clip.error);
    return { date: day.date, account, name: clip.name, totals, link: code ? getInviteLink(code) : 'https://theagentoffice.app', fresh: !clip.cached };
  } finally {
    listeners.delete(key);
  }
}

/** The Your day block, for the standup card and Settings' Share & Earn card. */
export function yourDaySection(store: Store): HTMLElement {
  const section = el('div', 'standup-section standup-day');
  section.appendChild(iconText(el('h4'), TEXT_ICONS.film, 'Your day'));
  section.appendChild(el('p', 'm', `A 15-second clip of yesterday in the office, to share. It shows workers, desks and counts, never your code or tickets. Share it for ${XP.shareDay} XP.`));
  const row = el('div', 'standup-day-actions');
  const status = el('span', 'msg-line m');
  status.setAttribute('role', 'status');
  const result = el('div', 'standup-day-result');
  result.hidden = true;

  const buttons = ASPECTS.map(({ aspect, label, hint }) => {
    const b = el('button', 'btn small', label);
    b.type = 'button';
    b.title = `Your day in ${label}, ${hint}`;
    b.setAttribute('aria-label', `Make your day in ${label}, ${hint}`);
    b.disabled = !canRenderDay();
    b.addEventListener('click', () => void make(aspect));
    return b;
  });
  row.append(...buttons);
  section.append(row, status, result);
  if (!canRenderDay()) status.textContent = 'The clip needs the desktop app.';

  const make = async (aspect: ClipAspect): Promise<void> => {
    for (const b of buttons) b.disabled = true;
    result.hidden = true;
    status.className = 'msg-line m';
    status.textContent = 'Making your day… it renders in the background, so carry on.';
    try {
      const clip = await renderDay(store, aspect, (news) => {
        status.textContent = progressText(news);
      });
      status.textContent = clip.fresh ? 'Your day is ready.' : 'Your day is ready (saved earlier).';
      if (clip.fresh) announce();
      showResult(result, clip);
    } catch (err) {
      status.className = 'msg-line why';
      status.textContent = `Could not make your day: ${(err as Error).message}`;
    } finally {
      for (const b of buttons) b.disabled = false;
    }
  };
  return section;
}

/** Save the MP4, and the post with Copy and Post on X. The video is attached to the post by hand. */
function showResult(box: HTMLElement, clip: Clip): void {
  box.replaceChildren();
  box.hidden = false;
  const save = el('button', 'btn small primary', 'Save video…');
  save.type = 'button';
  const saved = el('span', 'msg-line m');
  saved.setAttribute('role', 'status');
  save.addEventListener('click', async () => {
    const where = await desktop?.saveDay?.(clip.account, clip.name);
    saved.textContent = where ? `Saved to ${where}` : '';
  });

  const text = postText(clip.totals, clip.link);
  const post = el('textarea', 'standup-day-post');
  post.readOnly = true;
  post.rows = 3;
  post.value = text;
  post.setAttribute('aria-label', 'Your post');
  const copy = el('button', 'btn small', 'Copy');
  copy.type = 'button';
  copy.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(text);
      saved.textContent = 'Post copied.';
      shared(clip.date, saved, 'Post copied.');
    } catch {
      saved.textContent = 'Could not copy. Select the post and copy it.';
    }
  });
  const x = el('button', 'btn small share-btn', 'Post on X');
  x.type = 'button';
  x.addEventListener('click', () => {
    const url = xPostUrl(text);
    if (desktop?.openExternal) void desktop.openExternal(url);
    else window.open(url, '_blank', 'noopener,noreferrer');
    shared(clip.date, saved, '');
  });
  const actions = el('div', 'standup-day-actions');
  actions.append(save, copy, x);
  box.append(actions, post, el('span', 'm', 'Attach the saved video to your post.'), saved);
}

/** After the standup, with Pre-render on: yesterday's clip in both frames, so it is ready when asked for. */
export async function prerenderDay(store: Store): Promise<void> {
  if (!isDayPrerender() || !canRenderDay()) return;
  let fresh = false;
  for (const { aspect } of ASPECTS) {
    try {
      fresh = (await renderDay(store, aspect, () => undefined, true)).fresh || fresh;
    } catch (err) {
      console.warn('Could not pre-render your day:', (err as Error).message);
      return;
    }
  }
  if (fresh) announce();
}

/** Copying the post or opening it on X counts as sharing: XP, which the server pays once per day. */
function shared(date: string, line: HTMLElement, said: string): void {
  void api
    .dayShared(date)
    .then((r) => {
      if (r.awarded) line.textContent = `${said ? `${said} ` : ''}+${r.xp} XP for sharing your day!`;
    })
    .catch(() => undefined);
}

/** Pam says "Your day is ready", in her chat and as a toast. */
function announce(): void {
  void api.dayReady().catch(() => undefined);
}
