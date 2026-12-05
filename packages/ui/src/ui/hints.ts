/**
 * One-time hints shown where a feature is first relevant.
 *
 * Each hint is shown at most once, tracked in the onboarding state.
 * Hints are never shown during onboarding (the guide covers new users).
 */

import type { HintId, Onboarding } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { closeButton, el } from './dom.js';

/** The hint messages and their placement hints. */
const HINT_MESSAGES: Record<HintId, string> = {
  at_mention: 'Type @ to mention another worker or Pam',
  repo_agents: 'These agents come from the repo. Manage them in Settings → Toolkit.',
  first_reviewer: 'A reviewer is checking this worker\'s code. Turn this off in Settings → General.',
  recovery_action: 'Try the suggested action to recover from this error.',
  empty_toolkit: 'Agents, skills and MCP servers you add here reach every worker on every runner. Run Sync to find what\'s in your repos.',
};

/**
 * Check whether a hint should be shown.
 * Never show hints during onboarding (first quests not done).
 */
function shouldShowHint(onboarding: Onboarding, hintId: HintId): boolean {
  // Don't show hints if still in onboarding (no quests completed)
  if (onboarding.done.length === 0 && onboarding.skipped.length === 0) {
    return false;
  }
  // Don't show if already seen
  return !onboarding.seenHints.includes(hintId);
}

/** Mark a hint as seen and update the store. */
async function markHintSeen(store: Store, hintId: HintId): Promise<void> {
  try {
    const onboarding = await api.markHintSeen(hintId);
    store.patch({ onboarding });
  } catch {
    // Silently ignore errors - hint will show again next time
  }
}

/**
 * Creates a dismissible hint element.
 * Call `remove()` on the returned element to dismiss it.
 */
export function createHint(store: Store, hintId: HintId, className?: string): HTMLElement | null {
  const { onboarding } = store.state;
  if (!shouldShowHint(onboarding, hintId)) {
    return null;
  }

  const hint = el('div', `hint-tip${className ? ` ${className}` : ''}`);
  const text = el('span', null, HINT_MESSAGES[hintId]);
  const dismiss = closeButton('hint-dismiss', 'Dismiss');
  dismiss.title = 'Dismiss';
  dismiss.addEventListener('click', (e) => {
    e.stopPropagation();
    hint.remove();
    void markHintSeen(store, hintId);
  });
  hint.append(text, dismiss);

  return hint;
}

/**
 * Shows a hint inline in a container if the user hasn't seen it.
 * Returns the hint element if shown, null otherwise.
 */
export function showHintIn(store: Store, hintId: HintId, container: HTMLElement, className?: string): HTMLElement | null {
  const hint = createHint(store, hintId, className);
  if (hint) {
    container.appendChild(hint);
  }
  return hint;
}

/**
 * Shows a hint as a tooltip near an element.
 * Auto-dismisses after the user interacts with the element.
 */
export function showHintTooltip(store: Store, hintId: HintId, anchor: HTMLElement): void {
  const { onboarding } = store.state;
  if (!shouldShowHint(onboarding, hintId)) {
    return;
  }

  const hint = el('div', 'hint-tooltip');
  hint.textContent = HINT_MESSAGES[hintId];

  // Position near the anchor
  const rect = anchor.getBoundingClientRect();
  hint.style.position = 'fixed';
  hint.style.left = `${rect.left}px`;
  hint.style.top = `${rect.bottom + 8}px`;

  document.body.appendChild(hint);

  // Dismiss on any interaction with the anchor or after a delay
  const dismiss = (): void => {
    hint.remove();
    void markHintSeen(store, hintId);
    anchor.removeEventListener('click', dismiss);
    anchor.removeEventListener('focus', dismiss);
  };

  anchor.addEventListener('click', dismiss, { once: true });
  anchor.addEventListener('focus', dismiss, { once: true });

  // Auto-dismiss after 10 seconds
  setTimeout(dismiss, 10000);
}

/**
 * Checks if the at-mention hint should be shown and shows it in the chat input area.
 * Call this when rendering the chat input.
 */
export function maybeShowAtMentionHint(store: Store, chatInput: HTMLElement): void {
  showHintTooltip(store, 'at_mention', chatInput);
}

/**
 * Checks if the repo agents hint should be shown and shows it in the hire panel.
 * Call this when rendering repo agents in the persona picker.
 */
export function maybeShowRepoAgentsHint(store: Store, container: HTMLElement): HTMLElement | null {
  return showHintIn(store, 'repo_agents', container, 'hint-inline');
}

/**
 * Checks if the first reviewer hint should be shown.
 * Call this when a reviewer first walks over to a worker.
 */
export function maybeShowReviewerHint(store: Store, container: HTMLElement): HTMLElement | null {
  return showHintIn(store, 'first_reviewer', container, 'hint-inline');
}

/**
 * Checks if the recovery action hint should be shown.
 * Call this when an error with a recovery action is first shown.
 */
export function maybeShowRecoveryActionHint(store: Store, container: HTMLElement): HTMLElement | null {
  return showHintIn(store, 'recovery_action', container, 'hint-inline');
}

/**
 * Checks if the empty toolkit hint should be shown.
 * Call this when rendering an empty toolkit tab.
 */
export function maybeShowEmptyToolkitHint(store: Store, container: HTMLElement): HTMLElement | null {
  return showHintIn(store, 'empty_toolkit', container, 'hint-inline');
}
