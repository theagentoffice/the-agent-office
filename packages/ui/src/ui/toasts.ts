import type { Space, TrackingErrorCode } from '@shared';
import { spaceOfAgent, type Store } from '../state/store.js';
import { $, el } from './dom.js';

const VISIBLE_MS = 5000;
const MAX_STACKED = 4;

/** A toast's words, naming the space its worker is in when that is not the one on screen. */
export function toastText(text: string, space: Pick<Space, 'name'> | null): string {
  return space ? `${text} (in ${space.name})` : text;
}

/** Short messages for joins, questions, errors, and level ups. */
export function mountToasts(store: Store): void {
  const host = $<HTMLElement>('toasts');

  store.onToast((toast) => {
    if (toast.kind === 'levelup') return;
    // A click opens the worker, in its own space; Pam is in every space.
    const agent = toast.agentId ? store.state.agents.find((a) => a.id === toast.agentId && !a.builtInPam) : undefined;
    const spaceId = agent ? spaceOfAgent(agent, store.state.agents) : store.state.currentSpaceId;
    const elsewhere = spaceId !== store.state.currentSpaceId ? store.state.spaces.find((s) => s.id === spaceId) ?? null : null;
    const node = el('div', `toast ${toast.kind}`, toastText(toast.text, elsewhere));
    node.setAttribute('role', 'status');

    if (toast.agentId) {
      node.title = 'Show this worker';
      node.addEventListener('click', () => {
        store.selectAgent(toast.agentId, 'toast');
        node.remove();
      });
    } else {
      node.addEventListener('click', () => node.remove());
    }

    host.appendChild(node);
    while (host.childElementCount > MAX_STACKED) host.firstElementChild?.remove();

    setTimeout(() => node.remove(), toast.kind === 'error' ? VISIBLE_MS * 2 : VISIBLE_MS);
  });
}

/** A toast raised by the app itself rather than the server, with an optional button. */
export function showToast(text: string, kind: 'info' | 'done' = 'info', action?: { label: string; run: () => void; cancel?: () => void }): void {
  addToast(text, kind, action);
}

let errorShown: (code: TrackingErrorCode, text: string) => void = () => {};

/** Hears the code and text of every error toast the app raises itself. */
export function onErrorToast(fn: (code: TrackingErrorCode, text: string) => void): void {
  errorShown = fn;
}

/** An error toast raised by the app itself. The code is counted, with the text's scrubbed signature; the text itself stays here. */
export function showError(text: string, code: TrackingErrorCode): void {
  errorShown(code, text);
  addToast(text, 'error');
}

function addToast(text: string, kind: 'info' | 'done' | 'error', action?: { label: string; run: () => void; cancel?: () => void }): void {
  const host = document.getElementById('toasts');
  if (!host) return;
  const node = el('div', `toast ${kind}`);
  node.setAttribute('role', 'status');
  node.appendChild(el('span', null, text));
  if (action) {
    const b = el('button', 'btn small toast-action', action.label);
    b.type = 'button';
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      node.remove();
      action.run();
    });
    node.appendChild(b);
    if (action.cancel) {
      const cancel = el('button', 'btn small ghost toast-action', 'Cancel');
      cancel.type = 'button';
      cancel.addEventListener('click', (e) => {
        e.stopPropagation();
        node.remove();
        action.cancel?.();
      });
      node.appendChild(cancel);
    }
  }
  node.addEventListener('click', () => node.remove());
  host.appendChild(node);
  while (host.childElementCount > MAX_STACKED) host.firstElementChild?.remove();
  setTimeout(() => node.remove(), kind === 'error' || action ? VISIBLE_MS * 2 : VISIBLE_MS);
}
