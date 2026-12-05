/**
 * Post to Slack from Pam's morning standup: a second popup with a message per
 * linked workspace, of the work in the repos that workspace covers and no
 * others. Each has a tick, a channel and words the owner may edit, and one
 * Post sends the ticked ones, as Pam, named for the office. Nothing is
 * remembered as a standing permission.
 */

import type { SlackChannel, SlackSettings, SlackStandupDraft, SlackStandupPost, SlackStandupResult, StandupSummary } from '@shared';
import { api } from '../net/client.js';
import { clear, closeButton, el } from './dom.js';

/** The button shows when a workspace is linked and there is finished or in-progress work to tell it about. */
export function offersStandupSlack(summary: Pick<StandupSummary, 'done' | 'inProgress'>, slack: SlackSettings): boolean {
  return slack.workspaces.length > 0 && (summary.done.length > 0 || summary.inProgress.length > 0);
}

/** One workspace's message in the box, with what the owner did to it. */
export interface StandupRow {
  draft: SlackStandupDraft;
  checked: boolean;
  /** The channel picked; empty for none. */
  channel: string;
  text: string;
  /** Where it went, or why it did not; kept so the owner can fix the message and post again. */
  result: SlackStandupResult | null;
}

/** Why a workspace cannot be posted to, or null when it can. Such a workspace is greyed out. */
export function standupRowNote(draft: SlackStandupDraft): string | null {
  if (!draft.text) return 'Nothing to share: no finished or in-progress work in the repos this workspace covers.';
  return draft.problem;
}

/** The box as first drawn: every workspace with something to share is ticked, on the channel used last. */
export function standupRows(drafts: SlackStandupDraft[]): StandupRow[] {
  return drafts.map((draft) => ({ draft, checked: standupRowNote(draft) === null, channel: draft.channel ?? '', text: draft.text, result: null }));
}

/** The rows Post would send: ticked, with a channel and words, not greyed out, and not posted already. */
function sendable(rows: StandupRow[]): StandupRow[] {
  return rows.filter((r) => standupRowNote(r.draft) === null && r.checked && r.channel !== '' && r.text.trim() !== '' && !r.result?.ok);
}

/** Post stays off until at least one ticked workspace has a channel picked, and while a post is on its way. */
export function canPost(rows: StandupRow[], sending: boolean): boolean {
  return !sending && sendable(rows).length > 0;
}

/** What goes to the server: the ticked messages as they stand, edits and all. */
export function standupPosts(rows: StandupRow[]): SlackStandupPost[] {
  return sendable(rows).map((r) => ({ team: r.draft.team, channel: r.channel, text: r.text, repos: r.draft.repos }));
}

/** Each workspace's answer goes on its own row. A row that failed keeps its text and channel as the owner left them. */
export function applyStandupResults(rows: StandupRow[], results: SlackStandupResult[]): void {
  for (const result of results) {
    const row = rows.find((r) => r.draft.team === result.team);
    if (row) row.result = result;
  }
}

/** The second popup's container, made on first use beside the standup's own. */
function panelOf(): HTMLElement {
  let panel = document.getElementById('standupSlackPanel');
  if (!panel) {
    panel = el('div', 'standup-panel standup-slack-panel');
    panel.id = 'standupSlackPanel';
    document.getElementById('app')?.appendChild(panel);
  }
  return panel;
}

export function hideStandupSlack(): void {
  const panel = document.getElementById('standupSlackPanel');
  if (panel) panel.hidden = true;
}

/** Opens the box on the drafts for what happened since `since`. */
export function showStandupSlack(since: string): void {
  const panel = panelOf();
  clear(panel);
  panel.hidden = false;

  const card = el('div', 'standup-card');
  const header = el('div', 'standup-header');
  const title = el('div', 'standup-title');
  title.appendChild(el('b', null, 'Post to Slack'));
  title.appendChild(el('span', 'm', 'Posted as Pam, named for your office. Each workspace only gets its own repos. Edit anything first.'));
  const close = closeButton('standup-close', 'Close Post to Slack');
  close.addEventListener('click', () => hideStandupSlack());
  header.append(title, close);

  const content = el('div', 'standup-content');
  content.appendChild(el('span', 'sub', 'Drafting the posts…'));
  // Post and Cancel stay in view under the messages, however long they are.
  const footer = el('div', 'actions standup-slack-footer');
  footer.hidden = true;
  card.append(header, content, footer);
  panel.appendChild(card);

  api
    .standupSlack(since)
    .then(({ drafts }) => drawRows(content, footer, standupRows(drafts)))
    .catch((err: Error) => {
      clear(content);
      content.appendChild(el('div', 'error-box', err.message));
    });
}

function channelLabel(c: SlackChannel): string {
  return `#${c.name}${c.private ? ' (private)' : ''}`;
}

function drawRows(content: HTMLElement, footer: HTMLElement, rows: StandupRow[]): void {
  clear(content);
  let sending = false;
  let problem: HTMLElement | null = null;
  const refreshers: Array<() => void> = [];

  for (const row of rows) {
    const name = row.draft.teamName || 'Slack workspace';
    const note = standupRowNote(row.draft);
    const box = el('div', `standup-slack-ws${note ? ' off' : ''}`);

    const head = el('label', 'standup-slack-head');
    const tick = el('input');
    tick.type = 'checkbox';
    tick.checked = row.checked;
    tick.setAttribute('aria-label', `Post to ${name}`);
    head.append(tick, el('b', null, name));
    box.appendChild(head);

    if (note) {
      tick.disabled = true;
      box.appendChild(el('span', 'sub', note));
      content.appendChild(box);
      continue;
    }

    const select = el('select', 'ask-repo');
    select.setAttribute('aria-label', `Slack channel for ${name}`);
    const none = el('option', null, row.draft.channels.length ? 'Pick a channel' : 'No channels to post in');
    none.value = '';
    select.appendChild(none);
    for (const c of row.draft.channels) {
      const option = el('option', null, channelLabel(c));
      option.value = c.id;
      if (c.id === row.channel) option.selected = true;
      select.appendChild(option);
    }
    const text = el('textarea', 'standup-slack-text');
    text.rows = 6;
    text.value = row.text;
    text.setAttribute('aria-label', `Message for ${name}`);
    const status = el('div', 'standup-slack-status');
    status.setAttribute('role', 'status');
    box.append(select, text, status);
    content.appendChild(box);

    tick.addEventListener('change', () => {
      row.checked = tick.checked;
      refresh();
    });
    select.addEventListener('change', () => {
      row.channel = select.value;
      refresh();
    });
    text.addEventListener('input', () => {
      row.text = text.value;
      refresh();
    });
    refreshers.push(() => {
      const posted = row.result?.ok === true;
      for (const field of [tick, select, text]) field.disabled = posted || sending;
      status.className = `standup-slack-status${row.result && !posted ? ' error-box' : ' sub'}`;
      status.textContent = row.result?.message ?? '';
    });
  }

  const post = el('button', 'btn small primary', 'Post');
  post.type = 'button';
  const cancel = el('button', 'btn small', 'Cancel');
  cancel.type = 'button';
  cancel.addEventListener('click', () => hideStandupSlack());
  footer.replaceChildren(post, cancel);
  footer.hidden = false;

  function refresh(): void {
    for (const r of refreshers) r();
    post.disabled = !canPost(rows, sending);
    post.textContent = sending ? 'Posting…' : 'Post';
    cancel.textContent = rows.some((r) => r.result?.ok) ? 'Close' : 'Cancel';
  }

  post.addEventListener('click', async () => {
    sending = true;
    problem?.remove();
    problem = null;
    refresh();
    // The whole try failing leaves every message as it was, for another go.
    try {
      applyStandupResults(rows, (await api.standupSlackPost(standupPosts(rows))).results);
    } catch (err) {
      problem = el('div', 'error-box', (err as Error).message);
      content.appendChild(problem);
    } finally {
      sending = false;
      refresh();
    }
  });
  refresh();
}
