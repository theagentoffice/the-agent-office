import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { $, iconSvg } from './dom.js';
import { showToast } from './toasts.js';

/** A coffee cup: away for a while, the Mac kept awake. */
const CUP = '<path d="M10 2v2"/><path d="M14 2v2"/><path d="M6 2v2"/><path d="M16 8a1 1 0 0 1 1 1v8a4 4 0 0 1-4 4H7a4 4 0 0 1-4-4V9a1 1 0 0 1 1-1h14a4 4 0 1 1 0 8h-1"/>';
const LID = "Closing a MacBook's lid can still put it to sleep.";

/** How long Stepping away has been on, as its button shows it: "12m", "1h", "1h 12m". */
export function awayFor(since: string, now: number): string {
  const minutes = Math.max(0, Math.floor((now - Date.parse(since)) / 60_000));
  if (minutes < 60) return `${minutes}m`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)}h${rest ? ` ${rest}m` : ''}`;
}

/** The button's hover text, off or on. */
export function awayTip(since: string | null, now: number): string {
  if (!since) return `Stepping away: keep this Mac awake so workers keep going while you're gone. The screen can still turn off. ${LID}`;
  return `Stepping away for ${awayFor(since, now)}: this Mac stays awake until you turn this off. The screen can still turn off. ${LID}`;
}

/**
 * Stepping away, beside the phone button (ASK-330): only in the desktop app,
 * which is what keeps the Mac awake. Lit while on, with how long it has been.
 */
export function mountSteppingAway(store: Store): void {
  if (!(window as unknown as { desktop?: unknown }).desktop) return;
  const button = $<HTMLButtonElement>('steppingBtn');
  button.innerHTML = iconSvg(CUP);
  const time = document.createElement('span');
  time.className = 'stepping-time';
  button.appendChild(time);
  button.setAttribute('aria-label', 'Stepping away');
  button.hidden = false;

  let since: string | null = null;
  const draw = () => {
    const now = Date.now();
    button.classList.toggle('primary', !!since);
    button.setAttribute('aria-pressed', String(!!since));
    time.textContent = since ? awayFor(since, now) : '';
    button.title = awayTip(since, now);
  };
  store.subscribe((state) => {
    if (state.steppingAway === since) return;
    since = state.steppingAway;
    draw();
  });
  // The minutes tick on while it is on.
  setInterval(() => since && draw(), 15_000);
  draw();

  button.addEventListener('click', () => {
    button.disabled = true;
    void api
      .saveSteppingAway(!since)
      .catch((err: Error) => showToast(`Could not change Stepping away: ${err.message}`))
      .finally(() => (button.disabled = false));
  });
}
