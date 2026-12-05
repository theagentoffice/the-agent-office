/**
 * A ticket made from an issue report (issue #687), for QA, who works in the
 * tracker and doesn't know repos: a model's draft from the report, editable
 * here (title, description, and type and priority where the tracker has
 * them), filed to a connected tracker: Jira or Linear in the project or team
 * picked, which the office remembers; GitHub Issues and 8090 where the office
 * is set up to take tickets from, so QA never picks a repo. The same form
 * opens from a report's card, as a dialog, and sits on Pam's draft cards in
 * her chat. A failed filing keeps
 * every edit.
 */

import type { FiledReportTicket, Message, ReportTicketTarget, TicketDraft } from '@shared';
import { api } from '../net/client.js';
import { clear, el } from './dom.js';
import { openShell } from './offices.js';

interface FormOptions {
  link: string;
  /** The draft, or the model writing it. */
  draft: TicketDraft | Promise<TicketDraft>;
  /** On Pam's card, so the card is marked filed. */
  messageId?: number;
  onFiled?: (filed: FiledReportTicket) => void;
}

const capital = (word: string): string => word.charAt(0).toUpperCase() + word.slice(1);

function labelled(text: string, field: HTMLElement): HTMLLabelElement {
  const label = el('label', 'report-ticket-field');
  label.append(el('span', null, text), field);
  return label;
}

function option(select: HTMLSelectElement, value: string, text = value): void {
  const o = el('option', null, text);
  o.value = value;
  select.appendChild(o);
}

/** What a filed ticket shows: its key, as a link to it when the tracker said where. */
function filedLine(filed: FiledReportTicket): HTMLElement {
  const line = el('p', 'report-ticket-filed', 'Filed as ');
  if (!filed.url) {
    line.append(filed.key);
    return line;
  }
  const a = line.appendChild(el('a', null, filed.key));
  a.href = filed.url;
  a.target = '_blank';
  a.rel = 'noopener';
  return line;
}

/** With no tracker connected: where to connect one. */
function noTracker(): HTMLElement {
  const box = el('div', 'report-ticket');
  box.appendChild(el('p', 'm', 'No tracker can take tickets yet. Connect Jira, Linear, GitHub Issues (with a repo to take tickets from) or 8090 to file tickets from reports.'));
  const open = box.appendChild(el('button', 'btn small primary', 'Open Settings → Tickets from'));
  open.type = 'button';
  open.addEventListener('click', () => window.dispatchEvent(new CustomEvent('open-workspace-tickets')));
  return box;
}

/** The form: where it goes, what it says, and File ticket. */
async function ticketForm(opts: FormOptions): Promise<HTMLElement> {
  const { targets, last } = await api.reportTicketTargets();
  if (!targets.length) return noTracker();

  const form = el('form', 'report-ticket');
  const where = form.appendChild(el('div', 'report-ticket-where'));
  const tracker = el('select', 'dropdown');
  for (const t of targets) option(tracker, t.id, t.name);
  tracker.value = last ?? targets[0]!.id;
  // Picked only when there is a choice.
  if (targets.length > 1) where.appendChild(labelled('Tracker', tracker));
  const project = el('select', 'dropdown');
  const projectLabel = where.appendChild(labelled('Project', project));
  // GitHub Issues and 8090: where it goes is the office's, so QA never picks a repo.
  const fixed = where.appendChild(el('p', 'report-ticket-fixed'));
  const type = el('select', 'dropdown');
  const typeLabel = where.appendChild(labelled('Type', type));
  const priority = el('select', 'dropdown');
  const priorityLabel = where.appendChild(labelled('Priority', priority));

  const title = el('input', 'setup-name');
  title.required = true;
  form.appendChild(labelled('Title', title));
  const description = el('textarea', 'setup-name report-ticket-description');
  description.rows = 12;
  form.appendChild(labelled('Description', description));
  const status = form.appendChild(el('p', 'report-ticket-status'));
  status.setAttribute('role', 'status');
  const error = form.appendChild(el('p', 'report-ticket-error'));
  error.setAttribute('role', 'alert');
  error.hidden = true;
  const actions = form.appendChild(el('div', 'report-ticket-actions'));
  const file = actions.appendChild(el('button', 'btn small primary', 'File ticket'));
  file.type = 'submit';

  const target = (): ReportTicketTarget => targets.find((t) => t.id === tracker.value) ?? targets[0]!;
  let draft: TicketDraft | null = null;
  let loading = false;
  const picked = (): boolean => target().fixed !== null || !!project.value;
  const ready = (): void => {
    file.disabled = loading || !draft || !picked() || (target().issueTypes && !type.value) || !title.value.trim();
  };

  const loadTypes = async (): Promise<void> => {
    clear(type);
    if (!target().issueTypes || !picked()) return ready();
    try {
      const { issueTypes } = await api.reportTicketIssueTypes(target().id, project.value);
      clear(type);
      for (const t of issueTypes) option(type, t.name);
      const names = issueTypes.map((t) => t.name);
      // The draft's type first, then the last one used here, then a bug or fix.
      type.value = [draft?.type, target().last?.issueType, 'Bug', 'Fix', 'Task'].find((n) => n && names.includes(n)) ?? names[0] ?? '';
    } catch (err) {
      status.textContent = `Could not load the types: ${(err as Error).message}`;
    }
    ready();
  };

  const loadTarget = async (): Promise<void> => {
    const t = target();
    projectLabel.querySelector('span')!.textContent = capital(t.projectNoun);
    typeLabel.hidden = !t.issueTypes;
    priorityLabel.hidden = !t.priorities.length;
    clear(priority);
    option(priority, '', 'None');
    for (const p of t.priorities) option(priority, p);
    priority.value = draft?.priority && t.priorities.includes(draft.priority) ? draft.priority : '';
    clear(project);
    projectLabel.hidden = t.fixed !== null;
    fixed.hidden = t.fixed === null;
    fixed.textContent = t.fixed === null ? '' : `Goes to ${t.fixed}.`;
    // 8090 is always fixed: its project is the one the office is connected to.
    if (t.fixed !== null || t.id === '8090') {
      status.textContent = '';
      return loadTypes();
    }
    loading = true;
    ready();
    status.textContent = `Loading your ${t.name} ${t.projectNoun}s…`;
    try {
      const { projects } = await api.trackerProjects(t.id, '');
      const lastKey = t.last?.project;
      const ordered = [...projects].sort((a, b) => Number(b.key === lastKey) - Number(a.key === lastKey));
      if (lastKey && !ordered.some((p) => p.key === lastKey)) ordered.unshift({ key: lastKey, name: lastKey });
      for (const p of ordered) option(project, p.key, p.name === p.key ? p.key : `${p.name} (${p.key})`);
      status.textContent = ordered.length ? '' : `No ${t.projectNoun}s in ${t.name}.`;
    } catch (err) {
      status.textContent = `Could not load your ${t.name} ${t.projectNoun}s: ${(err as Error).message}`;
    }
    loading = false;
    await loadTypes();
  };

  tracker.addEventListener('change', () => void loadTarget());
  project.addEventListener('change', () => void loadTypes());
  title.addEventListener('input', ready);
  type.addEventListener('change', ready);

  title.disabled = description.disabled = true;
  title.placeholder = 'Drafting from the report…';
  void Promise.resolve(opts.draft).then(
    (d) => {
      draft = d;
      title.value = d.title;
      description.value = d.description;
      title.disabled = description.disabled = false;
      title.placeholder = '';
      if (target().issueTypes && [...type.options].some((o) => o.value === d.type)) type.value = d.type;
      if (d.priority && target().priorities.includes(d.priority)) priority.value = d.priority;
      ready();
    },
    (err: Error) => {
      title.placeholder = '';
      error.textContent = `The draft could not be made: ${err.message} Write the ticket yourself.`;
      error.hidden = false;
      draft = { title: '', type: 'Task', labels: [], priority: null, description: '' };
      title.disabled = description.disabled = false;
      ready();
    },
  );

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (file.disabled) return;
    const t = target();
    file.disabled = true;
    file.textContent = 'Filing…';
    error.hidden = true;
    status.textContent = `Filing it in ${t.name}…`;
    api
      .fileReportTicket({
        link: opts.link,
        tracker: t.id,
        project: t.fixed === null ? project.value : '',
        issueType: t.issueTypes ? type.value : null,
        title: title.value,
        description: description.value,
        priority: priority.value || null,
        ...(opts.messageId !== undefined ? { messageId: opts.messageId } : {}),
      })
      .then(
        (filed) => {
          clear(form);
          form.appendChild(filedLine(filed));
          opts.onFiled?.(filed);
        },
        (err: Error) => {
          // Every edit stays for another try.
          status.textContent = '';
          error.textContent = `${t.name} did not file it: ${err.message}`;
          error.hidden = false;
          file.textContent = 'File ticket';
          ready();
        },
      );
  });

  await loadTarget();
  return form;
}

/** The report card's Create ticket: a model's draft to edit and file. */
export function openTicketDialog(link: string): void {
  const shell = openShell('Create ticket', { wide: true });
  const hint = shell.body.appendChild(el('p', 'm', 'Drafted from the report. Check it, change anything, and file it. The filed ticket ends with the report\'s link and its password.'));
  const holder = shell.body.appendChild(el('div', null, 'Loading your trackers…'));
  void ticketForm({ link, draft: api.draftReportTicket(link).then((r) => r.draft), onFiled: () => (hint.hidden = true) }).then(
    (form) => holder.replaceChildren(form),
    (err: Error) => holder.replaceChildren(el('p', 'report-ticket-error', `Could not start the ticket: ${err.message}`)),
  );
}

/**
 * Pam's draft cards, by message, each made once and put back on every redraw
 * of the chat, which rebuilds everything else, so QA's edits stay. Made again
 * once the ticket is filed elsewhere.
 */
const ticketCards = new Map<number, { filed: boolean; node: HTMLElement }>();

/** Pam's draft card in her chat: the same form on her draft, or the ticket once filed. */
export function ticketCard(m: Message & { ticket: NonNullable<Message['ticket']> }): HTMLElement {
  const kept = ticketCards.get(m.id);
  if (kept && (kept.filed || !m.ticket.filed)) return kept.node;
  const node = makeTicketCard(m);
  ticketCards.set(m.id, { filed: !!m.ticket.filed, node });
  return node;
}

function makeTicketCard(m: Message & { ticket: NonNullable<Message['ticket']> }): HTMLElement {
  const card = el('div', 'report-card report-ticket-card');
  card.appendChild(el('div', 'report-card-title', 'Ticket draft from an issue report'));
  if (m.ticket.filed) {
    card.appendChild(filedLine(m.ticket.filed));
    return card;
  }
  const holder = card.appendChild(el('div', null, 'Loading your trackers…'));
  const onFiled = () => ticketCards.set(m.id, { filed: true, node: card });
  void ticketForm({ link: m.ticket.link, draft: m.ticket.draft, messageId: m.id, onFiled }).then(
    (form) => holder.replaceChildren(form),
    (err: Error) => holder.replaceChildren(el('p', 'report-ticket-error', `Could not load the draft: ${err.message}`)),
  );
  return card;
}
