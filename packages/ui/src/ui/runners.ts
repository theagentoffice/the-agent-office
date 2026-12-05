import { CLAUDE_MODEL_MENU, RUNNER_CHOICES, concreteSetup, SIGN_IN, hireableRunners, runnerLabel, type Agent, type Health, type ModelMenu, type RunnerChoice, type RunnerHealth, type RunnerMode } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { clear, el } from './dom.js';
import { settingCard, subSetting } from './setting-card.js';
import { setupControls, workerMenu } from './setup.js';
import { showToast } from './toasts.js';

/** What the hire panel shows for the agent a new hire goes to. */
export type HireRunnerView =
  | { kind: 'pick'; runners: RunnerChoice[]; value: RunnerChoice }
  /** The agent in Settings has not answered yet: wait before saying it is not ready. */
  | { kind: 'checking' }
  | { kind: 'unavailable'; runner: RunnerChoice; error: string | null }
  | { kind: 'none' };

/** `saved` is the agent last picked in the space on screen; one no longer ready gives way to the default from Settings. */
export function hireRunnerView(enabled: readonly RunnerChoice[], runners: Health['runners'], current: RunnerChoice, saved?: string): HireRunnerView {
  const ready = hireableRunners(enabled, runners);
  const picked = ready.find((id) => id === saved) ?? (ready.includes(current) ? current : undefined);
  if (picked) return { kind: 'pick', runners: ready, value: picked };
  if (!enabled.includes(current)) return { kind: 'none' };
  if (runners[current]?.status === 'checking') return { kind: 'checking' };
  return { kind: 'unavailable', runner: current, error: runners[current]?.error ?? null };
}

/** The agent the hire panel shows, for the hire request; none when it shows none. */
export function hireRunnerChoice(view: HireRunnerView): { runner?: RunnerChoice } {
  return view.kind === 'pick' ? { runner: view.value } : {};
}

/**
 * The agents a worker can be switched to: the ones a new hire could go to,
 * and always the one it is on, so the dropdown can show it.
 */
export function switchableRunners(enabled: readonly RunnerChoice[], runners: Health['runners'], current: string): string[] {
  const ready: string[] = hireableRunners(enabled, runners);
  return RUNNER_CHOICES.filter((id) => id === current || ready.includes(id));
}

/**
 * What to ask before switching a worker's agent, since the new agent starts a
 * fresh chat that sees only the work order, the worktree and a handoff from
 * the old agent; none when the worker has no chat yet, so there is nothing to lose.
 */
export function switchRunnerWarning(agent: Pick<Agent, 'name' | 'chatId' | 'runnerMode'>, to: RunnerMode): string | null {
  if (!agent.chatId) return null;
  const engine = runnerLabel(to);
  const old = runnerLabel(agent.runnerMode);
  return `Switch ${agent.name} to ${engine}? ${old} writes ${engine} a handoff first, or the office sends a recap of this chat if ${old} cannot answer. ${engine} then starts a new chat with the work order, the current worktree and that handoff. The old chat stays in the history to read.`;
}

/**
 * Whether a worker's agent can be switched now: not mid-turn, since the
 * switch starts a new chat. Pam's too.
 */
export function canSwitchRunner(agent: Pick<Agent, 'status' | 'closing'>): boolean {
  return !agent.closing && (agent.status === 'idle' || agent.status === 'error' || agent.status === 'review');
}

const RUNNER_OPTIONS: Array<{ value: RunnerMode; label: string; hint: string }> = [
  { value: 'claude', label: 'Claude Code', hint: "Anthropic's Claude Code CLI" },
  { value: 'acp', label: 'Cursor', hint: "Cursor's built-in agent" },
  { value: 'copilot', label: 'Copilot', hint: 'GitHub Copilot CLI' },
  { value: 'codex', label: 'Codex', hint: 'OpenAI Codex CLI' },
];

/**
 * A dropdown to switch a worker's agent, to the agents that are on and ready,
 * and the one it is on. Shown in the Workers list and the chat's setup
 * controls, only when `canSwitchRunner`. With `pick`, it shows `pick.value`
 * and only reports a change, for a panel that switches on Save.
 */
export function runnerControl(agent: Agent, store: Store, pick?: { value: RunnerMode; onPick: (runner: RunnerMode) => void }): HTMLElement {
  const wrap = el('div', 'setup');
  const field = el('label', 'setup-field');
  field.appendChild(el('span', 'setup-label', 'Coding agent'));

  const select = el('select', 'dropdown');
  const offered = switchableRunners(store.state.enabledRunners, store.state.health.runners, agent.runnerMode);
  for (const o of RUNNER_OPTIONS.filter((r) => offered.includes(r.value))) {
    const opt = el('option', null, o.label);
    opt.value = o.value;
    opt.title = o.hint;
    select.appendChild(opt);
  }
  select.value = pick?.value ?? agent.runnerMode;
  select.disabled = !canSwitchRunner(agent);
  field.appendChild(select);
  wrap.appendChild(field);
  // Stop click from selecting the agent
  field.addEventListener('click', (e) => e.stopPropagation());
  if (pick) {
    select.addEventListener('change', () => {
      // Let go of it, so the panel can redraw with the new agent's models.
      select.blur();
      pick.onPick(select.value as RunnerMode);
    });
    return wrap;
  }

  const doSwitch = async (newRunner: RunnerMode): Promise<void> => {
    select.value = newRunner;
    select.disabled = true;
    select.blur();
    try {
      await api.switchRunner(agent.id, newRunner);
    } catch (err) {
      select.value = agent.runnerMode;
      store.fail('runners', err);
    } finally {
      select.disabled = false;
    }
  };

  select.addEventListener('change', () => {
    const newRunner = select.value as RunnerMode;
    if (newRunner === agent.runnerMode) return;
    const warning = switchRunnerWarning(agent, newRunner);
    if (!warning) {
      void doSwitch(newRunner);
      return;
    }
    // Ask in a banner: the dropdown stays on the current agent until its button is clicked.
    select.value = agent.runnerMode;
    showToast(warning, 'info', { label: `Switch to ${runnerLabel(newRunner)}`, run: () => void doSwitch(newRunner), cancel: () => select.focus() });
  });
  return wrap;
}

/** One agent's status in a few words. */
export function runnerStatus(health: RunnerHealth | undefined): { text: string; ok: boolean } {
  if (!health || health.status === 'checking') return { text: 'Checking…', ok: false };
  if (health.status === 'ok') return { text: health.version ? `Ready · ${health.version}` : 'Ready', ok: true };
  // It answered --version, so it is there but signed out.
  return { text: health.version ? 'Not signed in' : 'Not installed', ok: false };
}

/** Opens Settings on the Coding agents card. */
export function openRunnerSettings(): void {
  window.dispatchEvent(new CustomEvent('open-runner-settings'));
}

/** A command to copy into a terminal, with a Copy button. */
export function commandLine(text: string): HTMLElement {
  const code = el('div', 'guide-command');
  code.appendChild(el('code', null, text));
  const copy = el('button', 'btn small', 'Copy');
  copy.type = 'button';
  copy.addEventListener('click', () => {
    const shown = (label: string): void => {
      copy.textContent = label;
      window.setTimeout(() => (copy.textContent = 'Copy'), 2500);
    };
    Promise.resolve(navigator.clipboard?.writeText(text) ?? Promise.reject(new Error('No clipboard')))
      .then(() => shown('Copied'))
      .catch(() => {
        // The clipboard refused: select the command so ⌘C copies it.
        const range = document.createRange();
        range.selectNodeContents(code.firstChild!);
        window.getSelection()?.removeAllRanges();
        window.getSelection()?.addRange(range);
        shown('Press ⌘C');
      });
  });
  code.appendChild(copy);
  return code;
}

/**
 * The models an agent's dropdowns offer: its own once a check has asked it,
 * else Claude Code's for Claude Code and Cursor; null for Copilot and Codex
 * until they have said.
 */
export function runnerMenu(id: RunnerChoice, health: RunnerHealth | undefined): ModelMenu | null {
  return health?.modelMenu ?? (id === 'claude' || id === 'acp' ? CLAUDE_MODEL_MENU : null);
}

export function agentMenu(agent: Pick<Agent, 'runnerMode' | 'modelMenu'>, health: Health): ModelMenu {
  const id: RunnerChoice = agent.runnerMode === 'print' ? 'acp' : agent.runnerMode;
  return workerMenu(runnerMenu(id, health.runners[id]) ?? agent.modelMenu ?? { models: [], efforts: [] }, agent.modelMenu);
}

/**
 * Settings → Coding agents: each agent's status, whether it is on, which one
 * new hires go to, the model and effort its new hires start on, and how to
 * sign it in. It redraws itself as checks come back; call `redraw` on every
 * store change.
 */
export function runnersCard(store: Store): { node: HTMLElement; redraw: () => void } {
  const card = settingCard(
    'Coding agents',
    'The agents your workers can run on, and the model and effort each one\'s new hires start on. New hires only go to agents that are on and ready.',
  );
  card.id = 'runnersCard';
  const rows = el('div', 'runner-rows');
  card.appendChild(rows);
  const fail = (err: unknown): void => store.fail('runners', err);
  let drawn = '';

  const row = (id: RunnerChoice): HTMLElement => {
    const { runner, enabledRunners, health, runnerDefaults } = store.state;
    const h = health.runners[id];
    const status = runnerStatus(h);
    const on = enabledRunners.includes(id);
    const ready = h?.status === 'ok';
    const isDefault = runner === id;

    const statusLine = el('span', 'runner-status-line');
    statusLine.appendChild(el('span', `runner-status ${status.ok ? 'ok' : h?.status === 'checking' ? 'checking' : 'bad'}`, status.text));
    if (h?.status !== 'checking') {
      const again = el('button', 'link-button runner-check', 'Check again');
      again.type = 'button';
      again.addEventListener('click', () => {
        again.disabled = true;
        api.checkRunner(id).catch((err) => {
          again.disabled = false;
          fail(err);
        });
      });
      statusLine.appendChild(again);
    }
    const about: Node[] = [statusLine];
    if (h?.status === 'error') {
      if (h.error) about.push(el('span', 'guide-hint', h.error));
      about.push(commandLine(SIGN_IN[id]));
    }

    // Model and effort, and the default, only mean something for an agent that is on and ready.
    // Empty slots keep every row's controls in the same columns.
    const setupSlot = el('div', 'runner-setup');
    const defaultSlot = el('div', 'runner-default');
    if (on && ready) {
      const menu = runnerMenu(id, h);
      if (menu) {
        const own = concreteSetup(runnerDefaults[id] ?? { model: null, effort: null }, menu);
        setupSlot.appendChild(setupControls({ permission: 'standard', ...own }, menu, (setup) => {
          api.saveRunnerDefaults(id, { model: setup.model, effort: setup.effort }).then((saved) => store.patch(saved)).catch(fail);
        }, { permission: false }).node);
      } else {
        setupSlot.appendChild(el('span', 'm', 'Asking for its models…'));
      }
      if (isDefault) {
        const pill = el('span', 'pill pill-ok', 'Default');
        pill.title = 'New hires go to this agent.';
        defaultSlot.appendChild(pill);
      } else {
        const pick = el('button', 'btn small ghost', 'Make default');
        pick.type = 'button';
        pick.title = 'Send new hires to this agent.';
        pick.addEventListener('click', () => {
          pick.disabled = true;
          api.saveRunner(id)
            .then((saved) => store.patch({ runner: saved.mode, enabledRunners: saved.enabledRunners, runnerDefaults: saved.runnerDefaults, workerDefaults: saved.workerDefaults }))
            .catch((err) => {
              pick.disabled = false;
              fail(err);
            });
        });
        defaultSlot.appendChild(pick);
      }
    }
    const actions: Node[] = [setupSlot, defaultSlot, enableTabs(id, on, (next) =>
      api.setRunnerEnabled(id, next).then((saved) => store.patch(saved)).catch(fail),
    )];

    const line = subSetting(runnerLabel(id), about, actions);
    line.classList.add('runner-row');
    line.dataset.runner = id;
    return line;
  };

  const redraw = (): void => {
    const { runner, enabledRunners, health, runnerDefaults } = store.state;
    const key = JSON.stringify([runner, enabledRunners, health.runners, runnerDefaults]);
    if (key === drawn) return;
    drawn = key;
    clear(rows);
    for (const id of RUNNER_CHOICES) rows.appendChild(row(id));
  };
  redraw();
  return { node: card, redraw };
}

/** An On/Off pair for one agent. */
function enableTabs(id: RunnerChoice, current: boolean, save: (on: boolean) => Promise<void>): HTMLElement {
  const tabs = el('div', 'tabs source-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', `${runnerLabel(id)} on or off`);
  for (const on of [true, false]) {
    const btn = el('button', 'tab', on ? 'On' : 'Off');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(current === on));
    btn.addEventListener('click', () => {
      if (on === current) return;
      const buttons = [...tabs.querySelectorAll('button')];
      for (const tab of buttons) tab.disabled = true;
      // On success the card redraws; on failure it stays as it was, so it has to be usable again.
      void save(on).finally(() => {
        for (const tab of buttons) tab.disabled = false;
      });
    });
    tabs.appendChild(btn);
  }
  return tabs;
}
