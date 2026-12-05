import { listedModel, REVIEWER_RUNNERS, reviewerPreset, runnerLabel, type Health, type ModelMenu, type ReviewerRunner, type RunnerChoice, type Settings } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { el } from './dom.js';
import { runnerMenu } from './runners.js';
import { subSetting } from './setting-card.js';

export interface ReviewerAgentOption {
  value: ReviewerRunner;
  label: string;
  /** Off or not ready in Coding agents, so it is greyed out. */
  disabled: boolean;
}

/** The six places a reviewer can run. An agent is offered only when it is on and ready, as in Coding agents. */
export function reviewerAgentOptions(enabled: readonly RunnerChoice[], runners: Health['runners']): ReviewerAgentOption[] {
  return REVIEWER_RUNNERS.map((value) => {
    if (value === 'different') return { value, label: 'Different from the worker', disabled: false };
    if (value === 'same') return { value, label: 'Same as the worker', disabled: false };
    const on = enabled.includes(value);
    const ready = runners[value]?.status === 'ok';
    const label = runnerLabel(value) + (!on ? ' (off)' : !ready ? ' (not ready)' : '');
    return { value, label, disabled: !on || !ready };
  });
}

/**
 * The reviewer model picker for an agent picked as the reviewer's: that agent's
 * models, on the saved one while it is still listed, else on the preset. Null
 * for Different and Same, which pick per worker; `menu` is null while the agent
 * has not said its models.
 */
export function reviewerModelPicker(runner: ReviewerRunner, saved: string, runners: Health['runners']): { menu: ModelMenu | null; value: string | null } | null {
  if (runner === 'different' || runner === 'same') return null;
  const menu = runnerMenu(runner, runners[runner]);
  if (!menu) return { menu, value: null };
  const model = listedModel(saved || null, menu);
  const listed = model && menu.models.some((m) => m.value === model) ? model : null;
  return { menu, value: listed ?? reviewerPreset(runner, menu) ?? menu.models.find((m) => m.value)?.value ?? null };
}

/**
 * The model saved on switching the reviewer to `runner`: the one its picker
 * starts on, so a hire matches the screen. Empty for Different and Same, and
 * for an agent that has not said its models, which lets the office pick.
 */
export function switchedReviewerModel(runner: ReviewerRunner, runners: Health['runners']): string {
  return reviewerModelPicker(runner, '', runners)?.value ?? '';
}

/**
 * Automatic review's Reviewer agent and Reviewer model lines, saved the moment
 * one is picked. They redraw as agents' checks come back; call `redraw` on
 * every store change.
 */
export function reviewerLines(store: Store, settings: Settings): { nodes: HTMLElement[]; redraw: () => void } {
  let runner = settings.reviewerRunner;
  let saved = settings.reviewerModel;
  let drawn = '';
  const status = el('span', 'msg-line m');
  const save = (model: string): void => {
    saved = model;
    api.saveReviewer(runner, model).then(() => {
      status.className = 'msg-line m';
      status.textContent = 'Saved.';
    }, (err: Error) => {
      status.className = 'msg-line why';
      status.textContent = err.message;
    });
  };

  const agent = el('select', 'dropdown');
  agent.setAttribute('aria-label', 'Reviewer agent');
  const drawAgents = (): void => {
    agent.replaceChildren();
    for (const o of reviewerAgentOptions(store.state.enabledRunners, store.state.health.runners)) {
      const opt = el('option', null, o.label);
      opt.value = o.value;
      opt.disabled = o.disabled;
      agent.appendChild(opt);
    }
    agent.value = runner;
  };

  const model = el('select', 'dropdown');
  model.setAttribute('aria-label', 'Reviewer model');
  const waiting = el('span', 'm', 'Asking for its models…');
  const modelLine = subSetting('Reviewer model', 'The model a reviewer on this agent starts on.', [model, waiting]);
  modelLine.id = 'reviewerModelLine';
  model.addEventListener('change', () => save(model.value));

  const drawModels = (): void => {
    const picker = reviewerModelPicker(runner, saved, store.state.health.runners);
    modelLine.hidden = !picker;
    model.replaceChildren();
    model.hidden = !picker?.menu;
    waiting.hidden = !picker || !!picker.menu;
    for (const m of picker?.menu?.models ?? []) {
      if (!m.value) continue;
      const opt = el('option', null, m.label);
      opt.value = m.value;
      model.appendChild(opt);
    }
    if (picker?.value) model.value = picker.value;
  };

  agent.addEventListener('change', () => {
    runner = agent.value as ReviewerRunner;
    // Another agent's models start on its preset. The model shown is the one saved,
    // so a hire matches the screen; none yet lets the office pick.
    saved = '';
    drawModels();
    save(switchedReviewerModel(runner, store.state.health.runners));
  });

  const redraw = (): void => {
    const { enabledRunners, health } = store.state;
    const key = JSON.stringify([enabledRunners, health.runners]);
    if (key === drawn) return;
    drawn = key;
    drawAgents();
    drawModels();
  };
  redraw();

  return {
    nodes: [
      subSetting('Reviewer agent', 'Where a reviewer runs. Agents that are off or not ready in Coding agents are greyed out.', [agent, status]),
      modelLine,
    ],
    redraw,
  };
}
