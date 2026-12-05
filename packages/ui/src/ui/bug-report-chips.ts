/**
 * An issue report from the Chrome extension, as the chat shows it under the
 * message (or ticket brief) that linked it (issues #607 and #687): numbered
 * pins, boxes and notes with their notes, the calls that failed, and the
 * timeline folded away. A locked report asks for its password here, in the
 * app, never in a ticket or Slack. The screenshots stay in the web viewer the
 * card links to.
 */

import { findReportLinks, type BugReportView, type LockedBugReport } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { failingLabel, itemLabel, KIND, summary } from './bug-report-labels.js';
import { el, iconText, TEXT_ICONS } from './dom.js';
import { confirmDialog } from './offices.js';
import { openTicketDialog } from './report-ticket.js';
import { showError, showToast } from './toasts.js';

type Shown = BugReportView | LockedBugReport;

/** Each link fetched once, for every redraw of the chat; unlocking one replaces it. Keyed by the whole link: an id with another key is another link. */
const views = new Map<string, Promise<Shown>>();

function view(url: string): Promise<Shown> {
  const kept = views.get(url);
  if (kept) return kept;
  const asked = api.bugReport(url);
  views.set(url, asked);
  asked.catch(() => {
    if (views.get(url) === asked) views.delete(url);
  });
  return asked;
}

/** A locked report's card: a password box, and the report in its place once it opens. */
function fillLocked(card: HTMLElement, v: LockedBugReport): void {
  card.textContent = '';
  card.classList.add('locked');
  const head = el('div', 'report-card-head');
  iconText(head.appendChild(el('span', 'report-card-title')), TEXT_ICONS.lock, 'Issue report, locked');
  card.appendChild(head);
  card.appendChild(el('p', 'report-card-hint', 'Enter the password that came with the link. Workers wait for it, and it stays on this computer until the report expires.'));
  const form = card.appendChild(el('form', 'report-card-unlock'));
  const input = form.appendChild(el('input', 'report-card-password'));
  input.type = 'password';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = 'Password';
  input.setAttribute('aria-label', 'The report\'s password');
  const button = form.appendChild(el('button', 'btn small', 'Unlock'));
  button.type = 'submit';
  const error = card.appendChild(el('p', 'report-card-error'));
  error.setAttribute('role', 'alert');
  error.hidden = true;
  form.addEventListener('submit', (event) => {
    event.preventDefault();
    const password = input.value.trim();
    if (!password) return input.focus();
    button.disabled = true;
    button.textContent = 'Unlocking…';
    error.hidden = true;
    api.unlockBugReport(v.url, password).then(
      (opened) => {
        views.set(v.url, Promise.resolve(opened));
        card.classList.remove('locked');
        fill(card, opened);
      },
      (err: Error) => {
        button.disabled = false;
        button.textContent = 'Unlock';
        error.textContent = err.message;
        error.hidden = false;
        input.select();
      },
    );
  });
}

function fill(card: HTMLElement, v: Shown): void {
  if (v.locked) return fillLocked(card, v);
  card.textContent = '';
  const head = el('div', 'report-card-head');
  iconText(head.appendChild(el('span', 'report-card-title')), TEXT_ICONS.warning, 'Issue report');
  head.appendChild(el('span', 'report-card-meta', summary(v)));
  const open = el('a', 'report-card-open', 'Open report');
  open.href = v.url;
  open.target = '_blank';
  open.rel = 'noopener';
  head.appendChild(open);
  const ticket = head.appendChild(el('button', 'btn small ghost', 'Create ticket'));
  ticket.type = 'button';
  ticket.addEventListener('click', () => openTicketDialog(v.url));
  card.appendChild(head);

  const chips = el('div', 'report-card-chips');
  for (const item of v.items) {
    const chip = el('span', 'attach-chip report-chip');
    chip.title = `${KIND[item.kind]} ${item.number} on ${item.path}`;
    chip.appendChild(el('span', 'attach-name', itemLabel(item)));
    chips.appendChild(chip);
  }
  for (const call of v.failing) {
    const chip = el('span', 'attach-chip report-chip failing');
    chip.appendChild(el('span', 'attach-name', failingLabel(call)));
    chips.appendChild(chip);
  }
  if (chips.childElementCount) card.appendChild(chips);

  const fold = el('details', 'report-card-timeline');
  fold.appendChild(el('summary', null, `Timeline (${v.timeline.length})`));
  fold.appendChild(el('pre', null, v.timeline.join('\n')));
  card.appendChild(fold);
}

/**
 * A report the web viewer's "Open in The Agent Office" sent here: what it is,
 * and which worker to give it to. The link goes in that worker's chat, the same
 * as pasting it; with no worker yet, it is copied for a ticket.
 */
async function offerReport(store: Store, url: string): Promise<void> {
  let v: Shown;
  try {
    v = await api.bugReport(url, true);
  } catch (err) {
    showError(`The issue report could not be opened: ${(err as Error).message}`, 'message');
    return;
  }
  const workers = store.state.agents.filter((a) => !a.builtInPam && !a.reviewingId);
  const card = el('div', 'report-card');
  fill(card, v);
  if (!workers.length) {
    const copy = await confirmDialog({ title: 'An issue report', lines: [card, 'No worker is hired yet. Copy the link and paste it into a ticket, or into a worker\'s chat once you hire one.'], confirm: 'Copy link' });
    if (copy) void navigator.clipboard.writeText(url).then(() => showToast('Copied the issue report link.'));
    return;
  }
  const pick = el('select', 'dropdown');
  pick.setAttribute('aria-label', 'Worker');
  for (const w of workers) {
    const option = el('option', null, w.ticketSummary ? `${w.name}: ${w.ticketSummary}` : w.name);
    option.value = w.id;
    pick.appendChild(option);
  }
  const label = el('label', 'm', 'Give it to ');
  label.appendChild(pick);
  if (!(await confirmDialog({ title: 'An issue report', lines: [card, label, 'The worker replays the steps against its app, works through each note, and replays again to show the change.'], confirm: 'Send to worker' }))) return;
  const id = pick.value;
  try {
    await api.send(id, url);
    store.selectAgent(id);
  } catch (err) {
    showError(`The report could not be sent: ${(err as Error).message}`, 'message');
  }
}

/** Listens for issue report links from the desktop app. Call once at startup. */
export function mountReportLinks(store: Store): void {
  store.onReportUnlocked(openLocked);
  const desktop = (window as unknown as { desktop?: { onReportLink?: (listener: (url: string) => void) => void } }).desktop;
  try {
    desktop?.onReportLink?.((url) => void offerReport(store, url));
  } catch {
    // An older desktop shell without the bridge: links just do not open here.
  }
}

/**
 * Cards for the reports linked in `text`, filled in as the office opens them;
 * null when there are none. `shown` holds the ids already drawn in this chat,
 * since a request and its brief carry the same link.
 */
export function reportCards(text: string, shown: Set<string>): HTMLElement | null {
  const links = findReportLinks(text).filter((l) => !shown.has(l.id));
  for (const l of links) shown.add(l.id);
  if (!links.length) return null;
  const list = el('div', 'report-cards');
  for (const link of links) list.appendChild(card(link.url));
  return list;
}

/**
 * A report's card, made once and put back on each redraw of the chat, which
 * rebuilds everything else: a password half typed, or the answer to a wrong
 * one, stays. An opened report comes back whole, never a line high that then
 * grows and moves the chat under someone reading further up (ASK-258). One
 * that failed to open is made again, to try again.
 */
const cards = new Map<string, HTMLElement>();

function card(url: string): HTMLElement {
  const kept = cards.get(url);
  if (kept && !kept.classList.contains('failed')) return kept;
  const made = el('div', 'report-card', 'Opening the issue report…');
  cards.set(url, made);
  load(url, made);
  return made;
}

function load(url: string, made: HTMLElement): void {
  const pending = view(url);
  pending.then(
    (v) => {
      if (views.get(url) !== pending) return load(url, made);
      made.classList.remove('locked');
      fill(made, v);
    },
    (err: Error) => {
      if (views.has(url)) return load(url, made);
      made.classList.add('failed');
      made.textContent = `The issue report could not be opened: ${err.message}`;
    },
  );
}

function openLocked(url: string): void {
  views.delete(url);
  const kept = cards.get(url);
  if (kept?.classList.contains('locked')) load(url, kept);
}
