import type { Agent } from '@shared';
import { el } from './dom.js';
import { STOP_AND_RETRY_WARNING } from './live.js';

export interface RecoveryDeps {
  stopAndRetry: (id: string, runId: string) => Promise<{ retried: boolean }>;
  /** Asks before Stop and retry does anything; false when the user cancels or closes it. */
  confirm: (warning: string) => Promise<boolean>;
  onError: (message: string) => void;
}

/**
 * Stop and retry, for a worker that looks stuck. It acts only once the user has
 * confirmed it, and is locked while its request is out, so a double click
 * does not send two.
 */
export function recoveryControls(agent: Agent, deps: RecoveryDeps): { node: HTMLElement; retry: HTMLButtonElement } {
  const node = el('span', 'recovery');

  const retry = el('button', 'btn small', 'Stop and retry');
  retry.type = 'button';
  retry.setAttribute('aria-label', `Stop and retry ${agent.name}'s current run`);
  retry.setAttribute('aria-haspopup', 'dialog');
  retry.title = STOP_AND_RETRY_WARNING;
  const runId = agent.run?.id ?? null;
  retry.disabled = !runId;
  retry.addEventListener('click', async () => {
    if (retry.disabled || !runId) return;
    // Locked from the first click, the confirmation included.
    retry.disabled = true;
    if (!(await deps.confirm(STOP_AND_RETRY_WARNING))) {
      retry.disabled = false;
      retry.focus();
      return;
    }
    retry.textContent = 'Retrying…';
    try {
      // Stays locked once sent: the panel is drawn again for the new run.
      await deps.stopAndRetry(agent.id, runId);
    } catch (err) {
      retry.disabled = false;
      retry.textContent = 'Stop and retry';
      deps.onError((err as Error).message);
    }
  });

  node.append(retry);
  return { node, retry };
}
