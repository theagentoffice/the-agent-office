import assert from 'node:assert/strict';
import { afterEach, beforeEach, describe, it, mock } from 'node:test';
import { CLAUDE_MODEL_MENU, hireableRunners, type Agent, type Health, type RunnerChoice, type RunnerHealth, type RunnerMode, type SpaceHire } from '@shared';
import type { Store } from '../state/store.js';

/** Just enough of a DOM for the hire panel's agent row. */
class FakeNode {
  className = '';
  type = '';
  value = '';
  disabled = false;
  blurred = false;
  focused = false;
  parent: FakeNode | null = null;
  children: FakeNode[] = [];
  attrs: Record<string, string> = {};
  listeners: Record<string, Array<(e?: unknown) => void>> = {};
  private text = '';
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this.text = value;
    this.children = [];
  }
  appendChild(child: FakeNode): FakeNode {
    child.parent = this;
    this.children.push(child);
    return child;
  }
  get childElementCount(): number {
    return this.children.length;
  }
  get firstElementChild(): FakeNode | undefined {
    return this.children[0];
  }
  remove(): void {
    if (this.parent) this.parent.children = this.parent.children.filter((c) => c !== this);
    this.parent = null;
  }
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  setAttribute(name: string, value: string): void {
    this.attrs[name] = value;
  }
  addEventListener(type: string, fn: (e?: unknown) => void): void {
    (this.listeners[type] ??= []).push(fn);
  }
  blur(): void {
    this.blurred = true;
  }
  focus(): void {
    this.focused = true;
  }
}

const row = new FakeNode('DIV');
const toasts = new FakeNode('DIV');
(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => new FakeNode(tag.toUpperCase()),
  getElementById: (id: string) => (id === 'hireRunner' ? row : id === 'toasts' ? toasts : null),
};
const opened: string[] = [];
(globalThis as { window?: unknown }).window = { dispatchEvent: (e: Event) => opened.push(e.type) };

const { renderRunner } = await import('./tickets.js');
const { api } = await import('../net/client.js');
const { canSwitchRunner, hireRunnerChoice, hireRunnerView, runnerControl, runnerMenu, runnerStatus, switchableRunners, switchRunnerWarning } = await import('./runners.js');

const runners = (ok: RunnerChoice[], checking: RunnerChoice[] = []): Health['runners'] => {
  const one = (id: RunnerChoice): RunnerHealth =>
    checking.includes(id) ? { status: 'checking', error: null, version: null }
      : ok.includes(id) ? { status: 'ok', error: null, version: '2.1.0' }
        : { status: 'error', error: 'not signed in', version: null };
  return { claude: one('claude'), acp: one('acp'), copilot: one('copilot'), codex: one('codex') };
};

const ALL: RunnerChoice[] = ['claude', 'acp', 'copilot', 'codex'];

describe('the agents a new hire can go to', () => {
  it('are the ones turned on and ready, in the usual order', () => {
    assert.deepEqual(hireableRunners(['codex', 'claude', 'acp'], runners(['claude', 'copilot', 'codex'])), ['claude', 'codex']);
  });

  it('pick the default when it is ready', () => {
    assert.deepEqual(hireRunnerView(ALL, runners(['claude', 'codex']), 'codex'), { kind: 'pick', runners: ['claude', 'codex'], value: 'codex' });
    assert.deepEqual(hireRunnerView(['codex'], runners(ALL), 'codex'), { kind: 'pick', runners: ['codex'], value: 'codex' });
  });

  it('say the default is not ready, and why, rather than fall back to another agent', () => {
    assert.deepEqual(hireRunnerView(ALL, runners(['copilot', 'codex']), 'claude'), { kind: 'unavailable', runner: 'claude', error: 'not signed in' });
    assert.deepEqual(hireRunnerView(ALL, runners(['copilot', 'codex']), 'claude', 'acp'), { kind: 'unavailable', runner: 'claude', error: 'not signed in' });
  });

  it('pick the one saved in the space while it is ready, else the default, not just the first ready', () => {
    assert.deepEqual(hireRunnerView(ALL, runners(['claude', 'codex']), 'codex', 'claude'), { kind: 'pick', runners: ['claude', 'codex'], value: 'claude' });
    assert.deepEqual(hireRunnerView(ALL, runners(['claude', 'codex']), 'codex', 'copilot'), { kind: 'pick', runners: ['claude', 'codex'], value: 'codex' });
    assert.deepEqual(hireRunnerView(ALL, runners(['claude', 'codex']), 'codex', 'gone'), { kind: 'pick', runners: ['claude', 'codex'], value: 'codex' });
    assert.deepEqual(hireRunnerView(ALL, runners(['codex']), 'claude', 'codex'), { kind: 'pick', runners: ['codex'], value: 'codex' });
  });

  it('wait while the default is being checked, or say none is set up when it is off', () => {
    assert.deepEqual(hireRunnerView(ALL, runners(['copilot'], ['claude']), 'claude'), { kind: 'checking' });
    assert.deepEqual(hireRunnerView(['codex'], runners(ALL), 'claude'), { kind: 'none' });
  });

  it('go with the hire, so it lands on the agent the panel shows, or on the default for the server to refuse', () => {
    assert.deepEqual(hireRunnerChoice({ kind: 'pick', runners: ['claude', 'codex'], value: 'codex' }), { runner: 'codex' });
    assert.deepEqual(hireRunnerChoice({ kind: 'none' }), {});
    assert.deepEqual(hireRunnerChoice({ kind: 'unavailable', runner: 'claude', error: 'not signed in' }), {});
  });
});

describe('the per-worker runner switch', () => {
  it('lists the agents on and ready, and always the one the worker is on', () => {
    assert.deepEqual(switchableRunners(['claude', 'codex'], runners(['claude', 'acp', 'codex']), 'copilot'), ['claude', 'copilot', 'codex']);
  });

  it('asks first only when the worker has a chat the new agent will not see', () => {
    assert.equal(switchRunnerWarning({ name: 'Ada', chatId: null, runnerMode: 'claude' }, 'codex'), null);
    const warning = switchRunnerWarning({ name: 'Ada', chatId: 'chat-1', runnerMode: 'claude' }, 'codex');
    assert.match(warning ?? '', /^Switch Ada to Codex\? Claude Code writes Codex a handoff first, or the office sends a recap .* Codex then starts a new chat with the work order, the current worktree and that handoff/);
  });

  it('is offered between turns only, and not while it is being marked done', () => {
    for (const status of ['idle', 'error', 'review'] as const) assert.equal(canSwitchRunner({ status }), true, status);
    for (const status of ['working', 'starting', 'needs_you', 'done'] as const) assert.equal(canSwitchRunner({ status }), false, status);
    assert.equal(canSwitchRunner({ status: 'review', closing: true }), false);
  });

  it('is offered for Pam the same way as for a worker', () => {
    const pam = { builtInPam: true, status: 'idle' as const };
    assert.equal(canSwitchRunner(pam), true);
    assert.equal(canSwitchRunner({ ...pam, status: 'working' as const }), false);
  });
});

describe('the worker engine dropdown', () => {
  const switched: Array<[string, RunnerMode]> = [];
  const draw = (chatId: string | null) => {
    const agent = { id: 'a1', name: 'Ada', chatId, runnerMode: 'claude', status: 'idle' } as Agent;
    const store = { state: { enabledRunners: ALL, health: { runners: runners(ALL) } }, patch: () => {} } as unknown as Store;
    const select = (runnerControl(agent, store) as unknown as FakeNode).children[0]!.children[1]!;
    select.value = 'codex';
    select.listeners.change![0]!();
    return select;
  };
  beforeEach(() => {
    switched.length = 0;
    toasts.children = [];
    api.switchRunner = async (id: string, mode: RunnerMode) => {
      switched.push([id, mode]);
      return {} as Awaited<ReturnType<typeof api.switchRunner>>;
    };
    mock.timers.enable({ apis: ['setTimeout'] });
  });
  afterEach(() => mock.timers.reset());

  it('asks in the office banner, not a system dialog, and switches only when its button is clicked', async () => {
    const select = draw('chat-1');
    assert.equal(select.value, 'claude');
    assert.deepEqual(switched, []);
    const [toast] = toasts.children;
    assert.equal(toast!.className, 'toast info');
    assert.match(toast!.textContent, /^Switch Ada to Codex\?/);
    const button = toast!.children[1]!;
    assert.equal(button.textContent, 'Switch to Codex');
    button.listeners.click![0]!({ stopPropagation: () => {} });
    await Promise.resolve();
    assert.deepEqual(switched, [['a1', 'codex']]);
    assert.equal(select.value, 'codex');
    assert.equal(toasts.children.length, 0);
  });

  it('leaves the engine alone when the banner is ignored', () => {
    const select = draw('chat-1');
    mock.timers.tick(10_000);
    assert.equal(toasts.children.length, 0);
    assert.deepEqual(switched, []);
    assert.equal(select.value, 'claude');
  });

  it('cancels the switch from the banner', () => {
    const select = draw('chat-1');
    const cancel = toasts.children[0]!.children[2]!;
    assert.equal(cancel.textContent, 'Cancel');
    cancel.listeners.click![0]!({ stopPropagation: () => {} });
    assert.equal(toasts.children.length, 0);
    assert.equal(select.value, 'claude');
    assert.equal(select.focused, true);
    assert.deepEqual(switched, []);
  });

  it('switches straight away when the worker has no chat yet', () => {
    const select = draw(null);
    assert.equal(select.blurred, true, 'release focus so the chat can redraw the destination model controls');
    assert.equal(toasts.children.length, 0);
    assert.deepEqual(switched, [['a1', 'codex']]);
  });

  it('keeps the current coding agent visible but disabled during a handoff or turn', () => {
    const store = { state: { enabledRunners: ALL, health: { runners: runners(ALL) } } } as unknown as Store;
    for (const status of ['starting', 'working', 'idle'] as const) {
      const agent = { id: 'a1', name: 'Ada', runnerMode: 'codex', status } as Agent;
      const control = runnerControl(agent, store) as unknown as FakeNode;
      const select = control.children[0]!.children[1]!;
      assert.match(control.textContent, /Coding agent/);
      assert.equal(select.value, 'codex');
      assert.equal(select.disabled, status !== 'idle', status);
    }
  });
});

describe('an agent status line', () => {
  it('says ready with the version, signed out, or not installed', () => {
    assert.deepEqual(runnerStatus({ status: 'ok', error: null, version: '2.1.0' }), { text: 'Ready · 2.1.0', ok: true });
    assert.equal(runnerStatus({ status: 'error', error: 'x', version: '2.1.0' }).text, 'Not signed in');
    assert.equal(runnerStatus({ status: 'error', error: 'x', version: null }).text, 'Not installed');
    assert.equal(runnerStatus({ status: 'checking', error: null, version: null }).text, 'Checking…');
  });
});

describe('the hire panel agent row', () => {
  const saved: unknown[] = [];
  const draw = (enabledRunners: RunnerChoice[], ok: RunnerChoice[], runner: RunnerChoice = 'claude', hire: SpaceHire = {}, claudeError?: string) => {
    const health = { runners: { ...runners(ok), ...(claudeError ? { claude: { status: 'error', error: claudeError, version: null } } : {}) } };
    const store = { state: { enabledRunners, runner, health }, patch: () => {}, spaceHire: () => hire, saveHire: (p: unknown) => saved.push(p) } as unknown as Store;
    renderRunner(store);
    return row.children.slice(1);
  };
  beforeEach(() => (opened.length = 0));

  it('is a dropdown of the agents on and ready', () => {
    const [select] = draw(['claude', 'acp', 'codex'], ['claude', 'codex']);
    assert.equal(select!.tagName, 'SELECT');
    assert.deepEqual(select!.children.map((o) => o.textContent), ['Claude Code', 'Codex']);
    assert.equal(select!.value, 'claude');
  });

  it('is still a dropdown when only one agent qualifies', () => {
    const [select] = draw(['claude', 'codex'], ['codex'], 'codex');
    assert.equal(select!.tagName, 'SELECT');
    assert.deepEqual(select!.children.map((o) => o.textContent), ['Codex']);
    assert.equal(select!.value, 'codex');
  });

  it('shows why the default is not ready, with a link to Settings, instead of another agent', () => {
    const [link, error] = draw(['claude', 'copilot'], ['copilot']);
    assert.equal(error!.textContent, 'not signed in');
    assert.equal(link!.textContent, 'Set up a coding agent');
    link!.listeners.click![0]!();
    assert.deepEqual(opened, ['open-runner-settings']);
  });

  it('shows the agent saved in the space, and saves a pick there rather than in Settings', () => {
    saved.length = 0;
    const [select] = draw(['claude', 'codex'], ['claude', 'codex'], 'claude', { runner: 'codex' });
    assert.equal(select!.value, 'codex');
    select!.value = 'claude';
    select!.listeners.change![0]!();
    assert.deepEqual(saved, [{ runner: 'claude' }]);
  });

  it('links to Settings when no agent qualifies', () => {
    const [link, why] = draw([], ALL);
    assert.equal(link!.textContent, 'Set up a coding agent');
    assert.equal(why!.textContent, 'No coding agent is ready yet.');
    link!.listeners.click![0]!();
    assert.deepEqual(opened, ['open-runner-settings']);
  });

  it('shows a command in the reason as code, on a line of its own', () => {
    const [, why] = draw(['claude'], [], 'claude', {}, 'Run `claude auth login` first.');
    assert.equal(row.className, 'hire-runner needs-setup');
    assert.deepEqual(why!.children.map((c) => [c.tagName, c.textContent]), [['SPAN', 'Run '], ['CODE', 'claude auth login'], ['SPAN', ' first.']]);
  });

  it('drops the setup layout once an agent is ready', () => {
    draw(['claude'], ['claude']);
    assert.equal(row.className, 'hire-runner');
  });
});

describe("an agent's model dropdowns in Settings", () => {
  const ready: RunnerHealth = { status: 'ok', error: null, version: '1.0.0' };
  it("offer Claude Code's models for Claude Code and Cursor until they say their own", () => {
    assert.equal(runnerMenu('claude', ready), CLAUDE_MODEL_MENU);
    assert.equal(runnerMenu('acp', undefined), CLAUDE_MODEL_MENU);
  });
  it('wait for Copilot and Codex to say theirs, rather than offer Claude models', () => {
    assert.equal(runnerMenu('copilot', ready), null);
    assert.equal(runnerMenu('codex', { ...ready, modelMenu: null }), null);
  });
  it("offer an agent's own models once it has said them", () => {
    const own = { models: [{ value: 'gpt-5.5', label: 'GPT-5.5' }], efforts: [] };
    assert.equal(runnerMenu('codex', { ...ready, modelMenu: own }), own);
  });
});
