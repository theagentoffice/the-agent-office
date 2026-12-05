/**
 * Where the worker chat goes after it is drawn again: stuck to the bottom, or
 * left where you scrolled it, and whether the new-messages pill shows; and
 * whether you are following the bottom, from how you scroll. Pure, so it is
 * tested without the page; worker.ts feeds it the chat's scroll positions.
 */

/** A bottom drawn this recently still counts as the bottom for a fling. */
export const RECENT_END_MS = 300;
/** How far one run of scrolling down has to go to count as a fling. */
export const FLING_PX = 100;

/** Whether the chat keeps to the bottom, and what that is worked out from. */
export interface Follow {
  following: boolean;
  /** Where the chat was last scrolled to, by you or by render. */
  lastTop: number;
  /** Where the current run of scrolling down started. */
  downFrom: number;
  /** Where the bottom was in the last few renders. */
  recentEnds: { end: number; at: number }[];
}

/** Where the chat is scrolled to: `end` is the furthest it can go, scrollHeight less clientHeight. */
export interface ScrollAt {
  top: number;
  end: number;
  at: number;
}

export const startFollowing = (): Follow => ({ following: true, lastTop: 0, downFrom: 0, recentEnds: [] });

/**
 * A scroll you made. Any scroll up, however small, stops following, so a slow
 * trackpad scroll isn't pulled back down. Only reaching the end starts it again;
 * a step back down inside the old 40px band does not.
 *
 * Render's own scrolls land where it left them and are skipped, and so is the
 * chat clamping to the end when the panel grows.
 *
 * Chromium scrolls against the last frame it painted, so a fling to the bottom
 * while text streams in can land short of what has been added since. A long
 * enough run down that lands on a bottom drawn moments ago counts as reaching it.
 */
export function scrolled(f: Follow, { top, end, at }: ScrollAt): Follow {
  if (top === f.lastTop) return f;
  const atEnd = end - top <= 1;
  if (top < f.lastTop) return { ...f, following: f.following && atEnd, lastTop: top, downFrom: top };
  const fling = top - f.downFrom >= FLING_PX && f.recentEnds.some((e) => at - e.at < RECENT_END_MS && top >= e.end - 1);
  return { ...f, following: f.following || atEnd || fling, lastTop: top };
}

/** Where render left the chat, and whether it pinned it to the bottom. */
export function drawn(f: Follow, { top, end, at }: ScrollAt, stuck: boolean): Follow {
  return {
    following: f.following || stuck,
    lastTop: top,
    downFrom: stuck ? top : f.downFrom,
    recentEnds: [...f.recentEnds.filter((e) => at - e.at < RECENT_END_MS), { end, at }],
  };
}

/**
 * Whether two lists hold the same things, each compared as it is, so whatever
 * the store has not replaced counts as the same.
 *
 * The chat is drawn again only when what it is drawn from changed. Every change
 * in the office reaches the panel, another worker's reply many times a second,
 * and each redraw wrote back where the chat was scrolled a moment before, which
 * a trackpad scrolling up has already left: the chat pulled back down (ASK-258).
 */
export function unchanged(before: readonly unknown[] | null, after: readonly unknown[]): boolean {
  return !!before && before.length === after.length && before.every((v, i) => Object.is(v, after[i]));
}

/** What the chat held when it was drawn. */
export interface ChatView {
  agentId: string;
  messages: number;
  /** How much of the reply has streamed in so far. */
  streamed: number;
}

/**
 * Another worker's chat starts at the bottom. Otherwise it only follows new
 * text while you are following it.
 *
 * Sending from the chat box follows on its own, so a new message saved as
 * yours does not take you down. The office saves its own notes to a worker as
 * yours (take screenshots, a Watch PR fix, Pam passing a message on), and
 * those pulled you to the bottom while you read further up (ASK-258).
 */
export function chatScroll(shown: ChatView | null, next: ChatView, following: boolean): { stick: boolean; pill: boolean } {
  if (shown?.agentId !== next.agentId) return { stick: true, pill: false };
  if (following) return { stick: true, pill: false };
  const grew = next.messages !== shown.messages || next.streamed !== shown.streamed;
  return { stick: false, pill: grew };
}
