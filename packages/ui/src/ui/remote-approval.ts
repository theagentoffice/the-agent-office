/**
 * Asks about a phone that wants to use the remote control (issue #420): Allow
 * or Deny, with the code the phone shows, so the owner can see it is theirs.
 * One phone at a time, the newest first; any other comes up after.
 */
import type { RemotePendingDevice } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { el } from './dom.js';

export function mountRemoteApproval(store: Store): void {
  const modal = el('div', 'remote-approve');
  modal.setAttribute('role', 'dialog');
  modal.setAttribute('aria-modal', 'true');
  modal.setAttribute('aria-labelledby', 'remoteApproveTitle');
  modal.hidden = true;
  const card = el('div', 'remote-approve-card ticket');
  const kicker = el('span', 'remote-approve-kicker', 'Remote control');
  const title = el('h2', null);
  title.id = 'remoteApproveTitle';
  const detail = el('p', 't');
  const code = el('code', 'remote-approve-code');
  const status = el('span', 'msg-line why');
  status.setAttribute('role', 'status');
  const deny = el('button', 'btn ghost', 'Deny');
  deny.type = 'button';
  const allow = el('button', 'btn primary', 'Allow');
  allow.type = 'button';
  const actions = el('div', 'row remote-approve-actions');
  actions.append(deny, allow);
  card.append(kicker, title, detail, code, status, actions);
  modal.appendChild(card);
  document.body.appendChild(modal);

  let showing: RemotePendingDevice | null = null;

  const answer = async (yes: boolean): Promise<void> => {
    if (!showing) return;
    allow.disabled = deny.disabled = true;
    status.textContent = '';
    try {
      await (yes ? api.remoteAllow(showing.id) : api.remoteDeny(showing.id));
    } catch (err) {
      status.textContent = (err as Error).message;
    } finally {
      allow.disabled = deny.disabled = false;
    }
  };
  allow.addEventListener('click', () => void answer(true));
  deny.addEventListener('click', () => void answer(false));
  modal.addEventListener('keydown', (event) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      // Not the panel behind it too.
      event.stopPropagation();
      void answer(false);
    }
  });

  const show = (): void => {
    // The newest asking is most likely the phone in the owner's hand.
    const next = store.state.remote.pending.at(-1) ?? null;
    if (next?.id === showing?.id) return;
    showing = next;
    modal.hidden = !next;
    if (!next) return;
    title.textContent = `Allow ${next.name}?`;
    detail.textContent = 'It wants to use the remote control: see your workers, chat with them, approve requests and hire. Allow it only if your phone shows this code.';
    code.textContent = next.code;
    status.textContent = '';
    allow.focus();
  };
  store.subscribe(show);
  show();
}
