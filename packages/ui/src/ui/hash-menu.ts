import type { SlackChannel, SlackSettings } from '@shared';
import { api } from '../net/client.js';
import { TEXT_ICONS, clear, el, iconText } from './dom.js';

/** The owner's channels are asked for again after this; the office keeps them a few minutes too. */
const CHANNELS_TTL_MS = 60_000;
/** One the office couldn't read is asked for again sooner. */
const FAILED_TTL_MS = 10_000;
const UNLINKED_TEXT = 'Link Slack in Settings to post in channels.';
const RELINK_TEXT = 'Add to Slack again in Settings to post in channels.';

/**
 * Detects a Slack channel being typed: a # at the start of a word, and the
 * name so far. Not one inside a word or a link, such as C# or page/#top.
 */
export function hashQuery(text: string, cursorPos: number): { query: string; start: number } | null {
  const match = /(?:^|[^\w#&/])#([\w-]*)$/.exec(text.slice(0, cursorPos));
  if (!match) return null;
  return { query: match[1]!.toLowerCase(), start: cursorPos - match[1]!.length - 1 };
}

/** Channels whose name starts with the query first, then those containing it, each by name. */
export function matchChannels(channels: SlackChannel[], query: string): SlackChannel[] {
  const q = query.toLowerCase();
  const byName = (a: SlackChannel, b: SlackChannel) => a.name.localeCompare(b.name);
  const starts = channels.filter((c) => c.name.toLowerCase().startsWith(q)).sort(byName);
  const contains = channels.filter((c) => !c.name.toLowerCase().startsWith(q) && c.name.toLowerCase().includes(q)).sort(byName);
  return [...starts, ...contains];
}

/** The picked channels still named as #name in the text: a chip that was deleted doesn't count. */
export function pickedIn(picked: SlackChannel[], text: string): SlackChannel[] {
  const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return picked.filter((c, i) => picked.findIndex((o) => o.id === c.id) === i && new RegExp(`(?<![\\w#-])#${escape(c.name)}(?![\\w-])`, 'i').test(text));
}

/** What the office last said about the owner's channels, for the Slack settings it was asked under. */
export interface ChannelAnswer {
  at: number;
  settings: SlackSettings;
  linked: boolean;
  needsRelink: boolean;
  channels: SlackChannel[];
  /** Why the office could not read them, such as Slack asking to Add to Slack again. */
  error?: string;
}

/** Whether to ask the office again: nothing asked yet, Slack linked or unlinked since, or the answer is old. */
export function staleAnswer(known: ChannelAnswer | null, settings: SlackSettings, now: number): boolean {
  return !known || known.settings !== settings || now - known.at >= (known.error ? FAILED_TTL_MS : CHANNELS_TTL_MS);
}

/** The one line the menu shows in place of channels, or null when it lists them. */
export function answerNote(known: ChannelAnswer): string | null {
  if (!known.linked) return UNLINKED_TEXT;
  if (known.needsRelink) return RELINK_TEXT;
  return known.error ?? null;
}

export interface HashMenu {
  /** Redraws from what is typed. */
  refresh(): void;
  /** Handles a key in the chat box; true when the menu used it. */
  onKey(e: KeyboardEvent): boolean;
  /** The ids of the channels picked and still in `text`, to send with it. */
  channels(text: string): string[];
  /** Forgets what was picked, once it was sent. */
  clear(): void;
}

/**
 * The # menu over the chat box (issue #564): the owner's Slack channels as
 * they type. Picking one inserts #name and remembers the channel's id, which
 * goes with the message so a worker may post there once the owner approves.
 */
export function mountHashMenu(menu: HTMLElement, input: HTMLTextAreaElement, slack: () => SlackSettings, picked: () => void): HashMenu {
  let shown: SlackChannel[] = [];
  let active = 0;
  let currentQuery: { query: string; start: number } | null = null;
  let dismissedAt: string | null = null;
  let chosen: SlackChannel[] = [];
  /** The last answer about the owner's channels, and when it came. */
  let known: ChannelAnswer | null = null;
  let loading: Promise<void> | null = null;

  const close = () => {
    shown = [];
    currentQuery = null;
    menu.hidden = true;
    input.removeAttribute('aria-activedescendant');
  };

  const load = () => {
    const settings = slack();
    if (loading || !staleAnswer(known, settings, Date.now())) return;
    loading = api
      .slackChannels()
      .then((res) => {
        known = { at: Date.now(), settings, ...res };
      })
      .catch((err: Error) => {
        // Slack turned the office down, such as a token that needs Add to Slack again: the menu says why.
        known = { at: Date.now(), settings, linked: true, needsRelink: false, channels: [], error: err.message };
      })
      .finally(() => {
        loading = null;
        refresh();
      });
  };

  const pick = (channel: SlackChannel) => {
    if (!currentQuery) return;
    const before = input.value.slice(0, currentQuery.start);
    const after = input.value.slice(input.selectionStart ?? currentQuery.start + currentQuery.query.length + 1);
    const chip = `#${channel.name} `;
    input.value = before + chip + after;
    chosen.push(channel);
    const at = currentQuery.start + chip.length;
    close();
    input.focus();
    input.setSelectionRange(at, at);
    picked();
  };

  /** One line in place of the list, such as how to link Slack. */
  const note = (text: string) => {
    clear(menu);
    menu.appendChild(el('div', 'at-item at-note', text));
    menu.hidden = false;
  };

  const draw = () => {
    clear(menu);
    shown.forEach((channel, i) => {
      const item = el('div', 'at-item');
      item.id = `hash-${i}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(i === active));
      const head = el('div', 'at-head');
      head.appendChild(iconText(el('span', 'at-name'), channel.private ? TEXT_ICONS.lock : TEXT_ICONS.slack, channel.name));
      item.appendChild(head);
      // Mousedown, not click, so the chat box keeps focus.
      item.addEventListener('mousedown', (e) => {
        e.preventDefault();
        pick(channel);
      });
      item.addEventListener('mousemove', () => {
        if (active === i) return;
        active = i;
        draw();
      });
      menu.appendChild(item);
    });
    menu.hidden = false;
    input.setAttribute('aria-activedescendant', `hash-${active}`);
    menu.querySelector<HTMLElement>(`#hash-${active}`)?.scrollIntoView({ block: 'nearest' });
  };

  function refresh(): void {
    currentQuery = hashQuery(input.value, input.selectionStart ?? input.value.length);
    if (dismissedAt !== null && input.value !== dismissedAt) dismissedAt = null;
    if (currentQuery === null || dismissedAt !== null) {
      close();
      return;
    }
    load();
    // An answer from before Slack was linked or unlinked is not shown while the new one comes.
    if (!known || known.settings !== slack()) {
      close();
      return;
    }
    const why = answerNote(known);
    if (why) {
      shown = [];
      note(why);
      return;
    }
    const next = matchChannels(known.channels, currentQuery.query);
    if (!next.length) {
      close();
      return;
    }
    const current = shown[active]?.id;
    shown = next;
    active = Math.max(0, shown.findIndex((c) => c.id === current));
    draw();
  }

  input.addEventListener('blur', close);
  input.addEventListener('focus', refresh);

  return {
    refresh,
    onKey(e) {
      if (menu.hidden || e.isComposing) return false;
      if (e.key === 'Escape') {
        e.stopPropagation();
        e.preventDefault();
        dismissedAt = input.value;
        close();
        return true;
      }
      if (!shown.length) return false;
      switch (e.key) {
        case 'ArrowDown':
        case 'ArrowUp':
          active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
          draw();
          break;
        case 'Enter':
        case 'Tab':
          if (e.shiftKey) return false;
          pick(shown[active]!);
          break;
        default:
          return false;
      }
      e.preventDefault();
      return true;
    },
    channels(text) {
      return pickedIn(chosen, text).map((c) => c.id);
    },
    clear() {
      chosen = [];
    },
  };
}
