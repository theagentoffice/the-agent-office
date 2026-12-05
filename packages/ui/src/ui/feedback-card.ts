/**
 * Pam's feedback card (issue #822): what she drafted when the app couldn't
 * help, editable here and opened on GitHub, where the user posts it from
 * their own account. The version, agent and macOS lines the office adds are
 * shown, since they go public with it.
 */

import type { FeedbackDraft, Message } from '@shared';
import { el } from './dom.js';
import { FEEDBACK_FORMS, feedbackDetails, feedbackDraftDetails, feedbackDraftTooLong, feedbackDraftUrl } from './feedback.js';

/** Made once per message and put back on every redraw of the chat, which rebuilds everything else, so edits stay. */
const feedbackCards = new Map<number, HTMLElement>();

/** Pam's feedback draft in her chat, with Open on GitHub. */
export function feedbackCard(m: Message & { feedback: NonNullable<Message['feedback']> }): HTMLElement {
  let card = feedbackCards.get(m.id);
  if (!card) feedbackCards.set(m.id, (card = makeFeedbackCard(m.feedback)));
  return card;
}

function labelled(text: string, field: HTMLElement): HTMLLabelElement {
  const label = el('label', 'report-ticket-field');
  label.append(el('span', null, text), field);
  return label;
}

function makeFeedbackCard(draft: FeedbackDraft): HTMLElement {
  const card = el('div', 'report-card report-ticket-card');
  card.appendChild(el('div', 'report-card-title', draft.kind === 'bug' ? 'Bug report draft' : 'Feature request draft'));
  const form = card.appendChild(el('form', 'report-ticket'));
  const title = el('input', 'setup-name');
  title.required = true;
  title.maxLength = 120;
  title.value = draft.title;
  form.appendChild(labelled('Title', title));
  const boxes = FEEDBACK_FORMS[draft.kind].boxes.map((box, i) => {
    const text = el('textarea', 'setup-name report-ticket-description');
    text.rows = 4;
    text.value = i === 0 ? draft.problem : draft.wanted;
    form.appendChild(labelled(box.label, text));
    return text;
  });
  form.appendChild(el('p', 'report-ticket-status', `Also filled in: ${feedbackDetails(feedbackDraftDetails(draft)).replace(/\n/g, ' · ')}. It goes to a public page, so leave out anything private.`));
  const status = form.appendChild(el('p', 'report-ticket-status'));
  status.setAttribute('role', 'status');
  const long = form.appendChild(el('p', 'report-ticket-error', 'Too long to open on GitHub. Shorten it a little.'));
  long.setAttribute('role', 'alert');
  const actions = form.appendChild(el('div', 'report-ticket-actions'));
  const open = actions.appendChild(el('button', 'btn small primary', 'Open on GitHub'));
  open.type = 'submit';
  const texts = (): [string, string] => [boxes[0]!.value, boxes[1]!.value];
  // GitHub opens it as edited here, never cut, so a draft too long for the link waits for a shorter one.
  const ready = (): void => {
    long.hidden = !feedbackDraftTooLong(draft, title.value, texts());
    open.disabled = !title.value.trim() || !long.hidden;
  };
  for (const field of [title, ...boxes]) field.addEventListener('input', ready);
  ready();

  form.addEventListener('submit', (event) => {
    event.preventDefault();
    if (open.disabled) return;
    // The desktop app opens a new window's link in the browser.
    window.open(feedbackDraftUrl(draft, title.value, texts()), '_blank', 'noopener,noreferrer');
    status.textContent = 'Opened on GitHub. Post it from there.';
  });
  return card;
}
