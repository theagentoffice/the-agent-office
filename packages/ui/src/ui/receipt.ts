/**
 * A check_api receipt as a card in the Mac's chat (issue #599). The server
 * sends it with bodies already masked and cut, and no header in it; the
 * message's text has the same receipt for the phone and the worker.
 */

import type { Agent, ApiReceipt, ApiReceiptCheck, Message } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { BUTTON_ICONS, el, iconSvg, TEXT_ICONS } from './dom.js';
import { networkChips } from './network-chips.js';
import { openSecrets } from './secrets.js';

/** Passing receipts opened with Show details. */
const opened = new Set<number>();
/** Receipts whose Run again is on its way. */
const running = new Set<number>();

const where = (baseUrl: string): string => {
  try {
    return new URL(baseUrl).host;
  } catch {
    return baseUrl;
  }
};

const time = (iso: string): string => new Date(iso).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

function button(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** What answered: the status, or why nothing did. */
const answered = (c: ApiReceiptCheck): string => (c.call ? (c.call.status === null ? (c.call.error ?? 'failed') : String(c.call.status)) : 'not sent');

function row(c: ApiReceiptCheck, withBody: boolean): HTMLElement {
  const item = el('div', `receipt-row${c.passed ? '' : ' fail'}`);
  const mark = el('span', 'receipt-mark');
  mark.innerHTML = iconSvg(c.passed ? TEXT_ICONS.check : BUTTON_ICONS.close, 'receipt-icon');
  item.appendChild(mark);

  const what = el('div', 'receipt-what');
  what.appendChild(el('div', 'receipt-name', c.name));
  what.appendChild(el('div', 'receipt-sub', [`${c.method} ${c.path}`, c.expectStatus !== null ? `expected ${c.expectStatus}` : null].filter(Boolean).join(' · ')));
  // What the sub-line and the pill already say needs no words; anything else that went wrong does.
  const reason = (c.reason ?? '')
    .replace(/^not sent: /, '')
    .split('; ')
    .filter((part) => part && part !== `expected ${c.expectStatus}` && part !== c.call?.error)
    .join('; ');
  if (!c.passed && reason) what.appendChild(el('div', 'receipt-reason', reason));
  const body = c.call?.responseBody;
  if (withBody && body) {
    const cut = (c.call?.responseSize ?? 0) > body.length;
    what.appendChild(el('div', 'receipt-label', cut ? 'Response body (cut short)' : 'Response body'));
    what.appendChild(el('pre', 'receipt-body', body));
  } else if (withBody && c.call?.binary) {
    what.appendChild(el('div', 'receipt-label', 'Response: binary, not included'));
  }
  item.appendChild(what);

  item.appendChild(el('span', `receipt-status${c.passed ? '' : ' fail'}`, answered(c)));
  item.appendChild(el('span', 'receipt-ms', c.call ? `${c.call.ms} ms` : ''));
  return item;
}

/** The receipt's card, with Add to chat and Run again while any check fails, or once its details are open. */
export function receiptCard(store: Store, agent: Agent, m: Message & { receipt: ApiReceipt }): HTMLElement {
  const r = m.receipt;
  const passed = r.checks.filter((c) => c.passed).length;
  const allPassed = passed === r.checks.length;
  const open = !allPassed || opened.has(m.id);
  const card = el('div', `receipt-card${allPassed ? ' pass' : ' fail'}`);

  const head = el('div', 'receipt-head');
  const title = el('div', 'receipt-title');
  title.innerHTML = iconSvg(TEXT_ICONS.receipt, 'receipt-head-icon');
  title.appendChild(document.createTextNode(`API receipt #${r.number} · ${passed} of ${r.checks.length} passed`));
  head.append(title, el('span', 'receipt-where', `${where(r.baseUrl)} · ${time(m.createdAt)}`));
  card.appendChild(head);
  if (r.note) card.appendChild(el('div', 'receipt-note', r.note));

  if (open) {
    const rows = el('div', 'receipt-rows');
    for (const c of r.checks) rows.appendChild(row(c, !c.passed || allPassed));
    card.appendChild(rows);
  } else {
    const chips = el('div', 'receipt-chips');
    for (const c of r.checks) chips.appendChild(el('span', 'receipt-chip', `${c.method} ${c.path} ${answered(c)}`));
    card.appendChild(chips);
  }
  if (allPassed) {
    card.appendChild(
      button(open ? 'Hide details' : 'Show details', 'receipt-toggle', () => {
        if (open) opened.delete(m.id);
        else opened.add(m.id);
        store.patch({});
      }),
    );
  }

  if (open) {
    const foot = el('div', 'receipt-foot');
    foot.appendChild(el('span', 'receipt-proof', `Sent by the office, not written by ${agent.name} · headers never stored`));
    const actions = el('div', 'receipt-actions');
    if (r.checks.some((c) => c.missing.length)) actions.appendChild(button('Manage secrets', 'btn small', () => openSecrets(store, agent.id)));
    const failed = r.checks.flatMap((c, i) => (!c.passed && c.call ? [{ ...c.call, id: `receipt-${m.id}-${i}` }] : []));
    if (failed.length) {
      actions.appendChild(
        button('Add to chat', 'btn small', () => {
          const picked = new Set(networkChips.get(agent.id).map((c) => c.call));
          for (const call of failed) if (!picked.has(call.id)) networkChips.toggle(agent.id, call);
          document.querySelector<HTMLTextAreaElement>('#chatInput')?.focus();
        }),
      );
    }
    const again = button(running.has(m.id) ? 'Running…' : 'Run again', 'btn small primary', () => {
      running.add(m.id);
      store.patch({});
      api.rerunReceipt(agent.id, m.id).catch((err: unknown) => store.fail('worker', err)).finally(() => {
        running.delete(m.id);
        store.patch({});
      });
    });
    again.disabled = running.has(m.id);
    actions.appendChild(again);
    foot.appendChild(actions);
    card.appendChild(foot);
  }
  return card;
}
