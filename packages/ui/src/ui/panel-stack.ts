import type { UiState } from '../state/store.js';
import { $ } from './dom.js';

export const CLOSES: Record<string, Partial<UiState>> = {
  ticketPanel: { ticketPanelOpen: false },
  workersPanel: { workersOpen: false },
  goalsPanel: { goalsOpen: false },
  messagesPanel: { messagesOpen: false },
  ideasPanel: { ideasOpen: false },
  diffPanel: { diffOpen: false },
  previewPanel: { previewOpen: false },
  terminalPanel: { terminalOpen: false },
};

let top: string | null = null;

export function stackOrder(order: readonly string[], open: readonly string[]): string[] {
  return [...order.filter((id) => open.includes(id)), ...open.filter((id) => !order.includes(id))];
}

export function onTop(order: readonly string[]): string | null {
  return order.length > 1 ? order[order.length - 1]! : null;
}

export function topPanel(): string | null {
  return top;
}

export function mountPanelStack(): void {
  const panels = Object.keys(CLOSES).map((id) => $<HTMLElement>(id));
  let order: string[] = [];
  const watch = new MutationObserver(() => {
    order = stackOrder(order, panels.filter((p) => !p.hidden).map((p) => p.id));
    top = onTop(order);
    for (const p of panels) p.classList.toggle('on-top', p.id === top);
  });
  for (const p of panels) watch.observe(p, { attributes: true, attributeFilter: ['hidden'] });
}
