import { AUTO_COMPACT_DEFAULT, AUTO_COMPACT_MAX, AUTO_COMPACT_MIN, RUNNER_CHOICES, compactPercent, runnerLabel, type AutoCompact, type RunnerChoice } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { clear, el } from './dom.js';
import { settingCard, subSetting } from './setting-card.js';

const STEP = 5;

/** The settings with one agent's own percent set, or taken away with `undefined`. */
export function withOverride(settings: AutoCompact, id: RunnerChoice, value: number | null | undefined): AutoCompact {
  const perRunner = { ...settings.perRunner };
  if (value === undefined) delete perRunner[id];
  else perRunner[id] = value;
  return { percent: settings.percent, ...(Object.keys(perRunner).length ? { perRunner } : {}) };
}

/**
 * Settings → Auto-compact: how full a worker's context gets before it is
 * compacted, a slider for each agent that is on. Call `redraw` on every
 * store change.
 */
export function autoCompactCard(store: Store): { node: HTMLElement; redraw: () => void } {
  const card = settingCard(
    'Auto-compact',
    'Each agent\'s workers compact their context once it is this full, so old logs and dead ends do not crowd out the ticket. Claude Code and Codex do it by themselves; for the others the office does it at the end of a turn, keeping the ticket, the decisions so far and the work left.',
  );
  card.id = 'autoCompactCard';
  const rows = el('div', 'compact-rows');
  card.appendChild(rows);
  const save = (next: AutoCompact): void => {
    api.saveAutoCompact(next).then((saved) => store.patch(saved)).catch((err: Error) => store.fail('settings', err));
  };
  let drawn = '';

  /** A slider for one agent, and a box to leave it to the agent's own default. */
  const control = (id: RunnerChoice, settings: AutoCompact): HTMLElement => {
    const percent = compactPercent(settings, id);
    const wrap = el('div', 'compact-control');
    const slider = el('input', 'compact-slider');
    slider.type = 'range';
    slider.min = String(AUTO_COMPACT_MIN);
    slider.max = String(AUTO_COMPACT_MAX);
    slider.step = String(STEP);
    // Left to the agent, it still starts from the office's own percent when turned back on.
    slider.value = String(percent ?? settings.percent ?? AUTO_COMPACT_DEFAULT);
    slider.disabled = percent === null;
    slider.setAttribute('aria-label', `${runnerLabel(id)} auto-compact at`);
    const value = el('span', 'compact-value', percent === null ? '—' : `${percent}%`);
    slider.addEventListener('input', () => (value.textContent = `${slider.value}%`));
    slider.addEventListener('change', () => save(withOverride(settings, id, Number(slider.value))));

    const own = el('label', 'compact-own');
    const box = el('input');
    box.type = 'checkbox';
    box.checked = percent === null;
    box.addEventListener('change', () => save(withOverride(settings, id, box.checked ? null : Number(slider.value))));
    own.append(box, el('span', null, "Agent's default"));

    wrap.append(slider, value, own);
    return wrap;
  };

  const redraw = (): void => {
    const { autoCompact, enabledRunners } = store.state;
    const key = JSON.stringify([autoCompact, enabledRunners]);
    if (key === drawn) return;
    drawn = key;
    clear(rows);
    for (const id of RUNNER_CHOICES.filter((r) => enabledRunners.includes(r))) {
      rows.appendChild(subSetting(runnerLabel(id), [], [control(id, autoCompact)]));
    }
  };
  redraw();
  return { node: card, redraw };
}
