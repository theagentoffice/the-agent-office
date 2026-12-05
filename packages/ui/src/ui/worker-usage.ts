/**
 * The toolbox beside a worker's name in the chat panel: what that worker drew
 * on. Its badge counts the Toolkit items it used and the lessons it read and
 * saved; clicking it lists them, each opening where it lives. It reads the
 * same for a worker who is done or fired. The lists stay on this Mac.
 */

import type { ToolkitKind, WorkerUsage } from '@shared';
import type { Store } from '../state/store.js';
import { api } from '../net/client.js';
import { $, clear, el, iconSvg, TEXT_ICONS } from './dom.js';

export const EMPTY_USAGE: WorkerUsage = { toolkit: [], memoriesUsed: [], memoriesAdded: [] };

/** How a lesson came to the worker, as its row's tag says. */
export const MEMORY_TAGS = { brief: 'From briefing', recall: 'Recalled', added: 'Saved' } as const;

/** What an empty section says. */
export const NONE_YET = 'None yet';

export const KIND_LABELS: Record<ToolkitKind, string> = { skill: 'Skill', agent: 'Agent', mcp: 'MCP server' };

const KIND_ICONS: Record<ToolkitKind, string> = {
  skill: '<polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"/>',
  agent: TEXT_ICONS.user,
  mcp: '<path d="M12 22v-5"/><path d="M9 8V2"/><path d="M15 8V2"/><path d="M18 8v5a4 4 0 0 1-4 4h-4a4 4 0 0 1-4-4V8z"/>',
};

/** A row in the popover: a Toolkit item, or a lesson. */
export type UsageRow =
  | { type: 'toolkit'; kind: ToolkitKind; itemKey: string; name: string; count: number }
  | { type: 'memory'; id: number; repo: string; lesson: string; how: keyof typeof MEMORY_TAGS };

export interface UsageSection {
  title: string;
  rows: UsageRow[];
}

/** The badge's number: every row the popover lists. */
export function usageCount(usage: WorkerUsage): number {
  return usage.toolkit.length + usage.memoriesUsed.length + usage.memoriesAdded.length;
}

/** The popover's three sections, in order, each with its rows; an empty one says NONE_YET. */
export function usageSections(usage: WorkerUsage): UsageSection[] {
  return [
    {
      title: 'Toolkit used',
      rows: usage.toolkit.map((t) => ({ type: 'toolkit', kind: t.kind, itemKey: t.itemKey, name: t.name, count: t.count })),
    },
    {
      title: 'Memories used',
      rows: usage.memoriesUsed.map((m) => ({ type: 'memory', id: m.id, repo: m.repo, lesson: m.lesson, how: m.how })),
    },
    {
      title: 'Memories added',
      rows: usage.memoriesAdded.map((m) => ({ type: 'memory', id: m.id, repo: m.repo, lesson: m.lesson, how: 'added' })),
    },
  ];
}

/** "3 uses", on a Toolkit row. Not "×3": the × is kept for nothing but close, and drawn as an icon there. */
export function usesText(count: number): string {
  return count === 1 ? '1 use' : `${count} uses`;
}

/** The button's label, for a screen reader and the tooltip. */
export function usageLabel(name: string, count: number): string {
  if (!count) return `What ${name} used: nothing yet`;
  return `What ${name} used: ${count} ${count === 1 ? 'item' : 'items'}`;
}

/** How long changes are gathered before the open worker's lists are read again. */
const REFRESH_MS = 300;

/** Mounts the toolbox beside the open worker's name. Hidden with no worker open. */
export function mountWorkerUsage(store: Store, load: (id: string) => Promise<WorkerUsage> = api.workerUsage): void {
  const button = $<HTMLButtonElement>('aUsage');
  const badge = $<HTMLElement>('aUsageCount');
  const pop = $<HTMLElement>('aUsagePop');
  let workerId: string | null = null;
  let usage: WorkerUsage = EMPTY_USAGE;
  /** Bumped on each read, so a late answer for a worker since closed is dropped. */
  let asked = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const setOpen = (open: boolean): void => {
    pop.hidden = !open;
    button.setAttribute('aria-expanded', String(open));
    if (open) draw();
  };

  const fetchUsage = async (): Promise<void> => {
    const id = workerId;
    if (!id) return;
    const ticket = ++asked;
    try {
      const next = await load(id);
      if (ticket !== asked || id !== workerId) return;
      usage = next;
    } catch {
      // The button is a convenience: on a failed read it keeps what it had.
      return;
    }
    draw();
  };

  /** The badge and label only: cheap, and safe to run on every store change. */
  const drawButton = (): void => {
    const agent = store.selectedAgent();
    const count = usageCount(usage);
    badge.textContent = count ? String(count) : '';
    badge.hidden = !count;
    const label = usageLabel(agent?.name ?? 'this worker', count);
    button.setAttribute('aria-label', label);
    button.title = label;
  };

  /** The badge, and the list when it is open. Only for new usage, since it rebuilds the rows under the pointer. */
  const draw = (): void => {
    drawButton();
    if (pop.hidden) return;
    clear(pop);
    for (const section of usageSections(usage)) pop.appendChild(sectionNode(section));
  };

  const sectionNode = (section: UsageSection): HTMLElement => {
    const node = el('section', 'usage-section');
    const heading = el('h3', 'usage-heading', section.title);
    node.appendChild(heading);
    if (!section.rows.length) {
      node.appendChild(el('p', 'usage-empty', NONE_YET));
      return node;
    }
    const list = el('ul', 'usage-list');
    for (const row of section.rows) {
      const item = el('li');
      const open = el('button', `usage-row usage-${row.type}`);
      open.type = 'button';
      if (row.type === 'toolkit') {
        open.innerHTML = iconSvg(KIND_ICONS[row.kind], 'usage-kind');
        open.append(el('span', 'usage-name', row.name), el('span', 'usage-times', usesText(row.count)));
        open.title = `${KIND_LABELS[row.kind]} · open in the Toolkit`;
        open.setAttribute('aria-label', `${KIND_LABELS[row.kind]} ${row.name}, ${usesText(row.count)}. Open in the Toolkit`);
        open.addEventListener('click', () => {
          setOpen(false);
          window.dispatchEvent(new CustomEvent('open-library-item', { detail: { kind: row.kind, itemKey: row.itemKey } }));
        });
      } else {
        open.append(el('span', 'usage-lesson', row.lesson), el('span', `usage-tag usage-tag-${row.how}`, MEMORY_TAGS[row.how]));
        open.title = 'Open in Office Memory';
        open.addEventListener('click', () => {
          setOpen(false);
          store.openMemory(row.repo, row.id);
        });
      }
      item.appendChild(open);
      list.appendChild(item);
    }
    node.appendChild(list);
    return node;
  };

  store.subscribe(() => {
    const agent = store.selectedAgent();
    button.hidden = !agent;
    const next = agent ? agent.id : null;
    if (next === workerId) {
      // A rename changes the label; the list waits for new usage.
      if (next) drawButton();
      return;
    }
    workerId = next;
    usage = EMPTY_USAGE;
    asked++;
    setOpen(false);
    draw();
    void fetchUsage();
  });

  store.onWorkerUsage((id) => {
    if (id !== workerId) return;
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      void fetchUsage();
    }, REFRESH_MS);
  });

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    setOpen(pop.hidden);
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
  document.addEventListener('click', () => {
    if (!pop.hidden) setOpen(false);
  });
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || pop.hidden) return;
    // Esc closes the popover only, not the worker's panel behind it.
    e.stopPropagation();
    setOpen(false);
    button.focus();
  });
}
