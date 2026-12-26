import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLAUDE_MODEL_MENU, PERMISSION_HELP, PERMISSION_LEVELS, planPick, type Agent, type ModelMenu } from '@shared';
import { contextLine, draftOnRunner, filledSetup, formatTokens, placeLines, planPickState, savedDraft, saveSteps, shownChoices, reposChange, setupLine, setupLines, setupSummary, workerMenu } from './setup.js';

const claudeSession: ModelMenu = {
  models: [
    { value: 'opus', label: 'Opus 5.6' },
    { value: 'sonnet', label: 'Sonnet 5.5' },
    { value: 'haiku', label: 'Haiku 4.5' },
  ],
  efforts: [{ value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
  startedOn: { effort: 'medium' },
};

const codexMenu: ModelMenu = {
  models: [{ value: 'gpt-6-sol', label: 'GPT-6 Sol' }, { value: 'gpt-6-luna', label: 'GPT-6 Luna' }],
  efforts: [{ value: 'low', label: 'Low' }, { value: 'medium', label: 'Medium' }, { value: 'high', label: 'High' }],
  startedOn: { model: 'gpt-6-luna', effort: 'high' },
};

const labels = (menu: ModelMenu, part: 'models' | 'efforts'): string[] => menu[part].map((c) => c.label);

describe('a worker’s model menu', () => {
  it('names the office’s models the way the session does, with no Default entry', () => {
    const menu = workerMenu(CLAUDE_MODEL_MENU, claudeSession);
    assert.deepEqual(labels(menu, 'models'), ['Fable', 'Opus 5.5', 'Opus 5.6', 'Sonnet 5.5', 'Haiku 4.5']);
    assert.deepEqual(labels(menu, 'efforts'), labels(CLAUDE_MODEL_MENU, 'efforts'));
    assert.ok(!menu.models.some((m) => m.value === null) && !menu.efforts.some((e) => e.value === null));
    assert.deepEqual(menu.startedOn, { effort: 'medium' });
  });

  it('is the office’s own list before the session has started', () => {
    assert.equal(workerMenu(CLAUDE_MODEL_MENU, null), CLAUDE_MODEL_MENU);
    assert.equal(workerMenu(codexMenu, undefined), codexMenu);
  });
});

describe('a hire card’s setup lines', () => {
  const versions: Record<string, string> = { opus: 'Opus 5.5', sonnet: 'Sonnet 5.5', haiku: 'Haiku 4.5' };
  const named: ModelMenu = {
    models: CLAUDE_MODEL_MENU.models.map((m) => ({ ...m, label: versions[m.value!] ?? m.label })),
    efforts: CLAUDE_MODEL_MENU.efforts,
    startedOn: { effort: 'medium' },
  };
  const model = (setup: Parameters<typeof setupLines>[0], menu = named) => setupLines(setup, menu).find((l) => l.label === 'Model')!.text;

  it('names a real model and effort', () => {
    assert.deepEqual(setupLines({ permission: 'standard', model: 'opus', effort: 'medium' }, named), [
      { label: 'Permission', text: 'Standard' },
      { label: 'Model', text: 'Opus 5.5 Medium' },
    ]);
    assert.equal(model({ permission: 'standard', model: 'sonnet', effort: null }), 'Sonnet 5.5 Medium');
    assert.equal(model({ permission: 'ask', model: 'haiku', effort: 'high' }), 'Haiku 4.5');
  });

  it('fills a blank model from what the agent starts on, then its first model', () => {
    assert.equal(model({ permission: 'standard', model: null, effort: null }, codexMenu), 'GPT-6 Luna High');
    assert.equal(model({ permission: 'standard', model: null, effort: null }, { ...codexMenu, startedOn: undefined }), 'GPT-6 Sol Medium');
  });

  it('never says Default', () => {
    for (const menu of [CLAUDE_MODEL_MENU, codexMenu, { models: [], efforts: [] }]) {
      const text = setupLines({ permission: 'standard', model: null, effort: null }, menu).map((l) => l.text).join(' ');
      assert.doesNotMatch(text, /default/i);
    }
  });

  it('takes the Settings default before the agent’s own', () => {
    const defaults = { permission: 'standard' as const, model: 'gpt-6-sol', effort: 'low' };
    assert.deepEqual(filledSetup({ permission: 'auto', model: null, effort: null }, defaults, codexMenu), { permission: 'auto', model: 'gpt-6-sol', effort: 'low' });
    assert.deepEqual(filledSetup({ permission: 'auto', model: 'gpt-6-luna', effort: null }, { ...defaults, effort: null }, codexMenu), { permission: 'auto', model: 'gpt-6-luna', effort: 'high' });
  });
});

describe('a worker’s Model and Effort dropdowns', () => {
  it('select what a worker left on Default runs on, never a Default entry', () => {
    assert.deepEqual(shownChoices({ model: null, effort: null }, codexMenu), { model: 'gpt-6-luna', effort: 'high' });
    assert.deepEqual(shownChoices({ model: null, effort: null }, CLAUDE_MODEL_MENU), { model: 'fable', effort: 'medium' });
    assert.deepEqual(shownChoices({ model: null, effort: null }, { ...claudeSession, startedOn: { model: 'opus', effort: 'medium' } }), { model: 'opus', effort: 'medium' });
    assert.deepEqual(shownChoices({ model: 'sonnet', effort: 'high' }, claudeSession), { model: 'sonnet', effort: 'high' });
  });

  it('keep a real effort behind Haiku, so switching to a model with effort lands on one', () => {
    assert.deepEqual(shownChoices({ model: 'haiku', effort: null }, claudeSession), { model: 'haiku', effort: 'medium' });
    assert.deepEqual(shownChoices({ model: 'haiku', effort: null }, CLAUDE_MODEL_MENU), { model: 'haiku', effort: 'medium' });
  });

  it('leaves the model blank when the previous agent’s model is absent from the new list', () => {
    assert.equal(shownChoices({ model: 'opus', effort: 'high' }, codexMenu).model, null);
  });

  it('shows a family name on Cursor when its menu lists that family under a different id', () => {
    const cursor: ModelMenu = { models: [{ value: 'claude-4.5-opus-high', label: 'Opus 4.5' }], efforts: [] };
    assert.equal(shownChoices({ model: 'opus', effort: null }, cursor).model, 'claude-4.5-opus-high');
  });
});

describe('the Workers list', () => {
  it('names what a worker on Default runs on', () => {
    assert.equal(setupSummary({ permission: 'standard', model: null, effort: null }, codexMenu), 'Standard · GPT-6 Luna · High effort');
    assert.equal(setupSummary({ permission: 'standard', model: 'gpt-6-sol', effort: 'low' }, codexMenu), 'Standard · GPT-6 Sol · Low effort');
  });
});

describe('the chat header', () => {
  const setup = (over: Partial<Pick<Agent, 'chosenModel' | 'effort' | 'modelMenu' | 'model'>>) => ({ chosenModel: null, effort: null, modelMenu: claudeSession, model: null, ...over });

  it('shows the exact model and effort, with no “(default)”', () => {
    assert.equal(setupLine(setup({ chosenModel: 'sonnet', effort: 'high' }), CLAUDE_MODEL_MENU), 'Model: Sonnet 5.5 · Effort: High');
    assert.equal(setupLine(setup({ model: 'Opus 5.5' }), CLAUDE_MODEL_MENU), 'Model: Opus 5.5 · Effort: Medium');
  });

  it('names what a Codex worker on Default runs on, from its session or the office’s last check', () => {
    const mo = setup({ modelMenu: null });
    assert.equal(setupLine(mo, codexMenu), 'Model: GPT-6 Luna · Effort: High');
    assert.equal(setupLine({ ...mo, modelMenu: { ...codexMenu, startedOn: { model: 'gpt-6-sol', effort: 'medium' } } }, codexMenu), 'Model: GPT-6 Sol · Effort: Medium');
    assert.equal(setupLine({ ...mo, model: 'GPT-6 Sol' }, { ...codexMenu, startedOn: undefined }), 'Model: GPT-6 Sol · Effort: Default');
  });

  it('says Default only when nothing has said what it comes to, and leaves effort off a model without one', () => {
    assert.equal(setupLine(setup({ modelMenu: null }), CLAUDE_MODEL_MENU), 'Model: Default · Effort: Default');
    assert.equal(setupLine(setup({ chosenModel: 'haiku', effort: 'high' }), CLAUDE_MODEL_MENU), 'Model: Haiku 4.5');
  });

  const where = (over: Partial<Agent>) => ({ builtInPam: false, branch: null, repoPath: null, worktreePath: '/wt/ASK-1', kind: 'ticket' as const, ...over });

  it('puts a worktree on a line of its own', () => {
    assert.deepEqual(placeLines(where({ branch: 'feat/ASK-1', repoPath: '/repo' })), [{ label: 'Worktree', text: 'feat/ASK-1 · /wt/ASK-1' }]);
  });

  it('splits the repo it reads from the notes folder it writes in', () => {
    assert.deepEqual(placeLines(where({ repoPath: '/repo' })), [
      { label: 'Repo', text: '/repo (read only, no worktree yet)' },
      { label: 'Notes', text: '/wt/ASK-1' },
    ]);
    assert.deepEqual(placeLines(where({ repoPath: '/repo', kind: 'research' }))[0], { label: 'Repo', text: '/repo (read only)' });
    assert.deepEqual(placeLines(where({})), [{ label: 'Notes', text: '/wt/ASK-1' }]);
  });

  it('keeps Pam at reception', () => {
    assert.deepEqual(placeLines(where({ builtInPam: true })), [{ label: 'Reception', text: 'never creates a worktree' }]);
  });

  it('lists the repos read beside its own, until it has a worktree', () => {
    assert.deepEqual(placeLines(where({ repoPath: '/repo', extraRepos: ['/api', '/jobs'] })), [
      { label: 'Repo', text: '/repo (read only, no worktree yet)' },
      { label: 'Also', text: '/api (read only)' },
      { label: 'Also', text: '/jobs (read only)' },
      { label: 'Notes', text: '/wt/ASK-1' },
    ]);
    assert.deepEqual(placeLines(where({ branch: 'feat/ASK-1', repoPath: '/repo', extraRepos: ['/api'] })), [{ label: 'Worktree', text: 'feat/ASK-1 · /wt/ASK-1' }]);
  });
});

describe('reposChange', () => {
  const agent = (over: Partial<Agent>) => ({ builtInPam: false, branch: null, reviewingId: null, status: 'idle' as const, workPlan: null, ...over });

  it('offers the change until there is a branch, and never to Pam or a reviewer', () => {
    assert.deepEqual(reposChange(agent({})), { show: true, blocked: null });
    assert.equal(reposChange(agent({ branch: 'feat/ASK-1' })).show, false);
    assert.equal(reposChange(agent({ builtInPam: true })).show, false);
    assert.equal(reposChange(agent({ reviewingId: 'a-1' })).show, false);
  });

  it('says why it cannot change mid-turn or with a plan waiting', () => {
    assert.match(reposChange(agent({ status: 'working' })).blocked ?? '', /Stop the turn/);
    assert.match(reposChange(agent({ status: 'starting' })).blocked ?? '', /Stop the turn/);
    assert.match(reposChange(agent({ workPlan: 'Change it' })).blocked ?? '', /plan/);
  });
});

describe('the setup panel before Save', () => {
  const cursorMenu: ModelMenu = {
    models: [{ value: 'gpt-5.6-sol[context=272k,reasoning=medium,fast=false]', label: 'GPT-5.6 Sol' }, { value: 'claude-opus-5-5[context=300k]', label: 'Opus 5.5' }],
    efforts: [],
    startedOn: { model: 'claude-opus-5-5[context=300k]' },
  };
  const worker = savedDraft({ runnerMode: 'claude', permission: 'standard', chosenModel: 'opus', effort: 'high', repoPath: '/repo', extraRepos: [] });

  it('has nothing to save until something changes', () => {
    assert.deepEqual(saveSteps(worker, worker, 'idle'), []);
    assert.deepEqual(saveSteps(worker, worker, 'error'), []);
    assert.deepEqual(saveSteps(worker, { ...worker, setup: { ...worker.setup, effort: 'medium' } }, 'idle'), ['setup']);
  });

  it('offers the new agent’s models on picking it, the nearest to the one picked, else its default', () => {
    assert.deepEqual(draftOnRunner(worker, worker, 'acp', cursorMenu).setup, { permission: 'standard', model: 'claude-opus-5-5[context=300k]', effort: null });
    const onSonnet = { ...worker, setup: { ...worker.setup, model: 'sonnet' } };
    assert.deepEqual(draftOnRunner(worker, onSonnet, 'codex', codexMenu).setup, { permission: 'standard', model: 'gpt-6-luna', effort: 'high' });
  });

  it('puts the saved model back on going back to the saved agent, keeping the permission picked', () => {
    const away = draftOnRunner(worker, { ...worker, setup: { ...worker.setup, permission: 'ask' } }, 'acp', cursorMenu);
    const back = draftOnRunner(worker, away, 'claude', CLAUDE_MODEL_MENU);
    assert.deepEqual(back, { ...worker, setup: { ...worker.setup, permission: 'ask' } });
    assert.deepEqual(saveSteps(worker, draftOnRunner(worker, away, 'claude', CLAUDE_MODEL_MENU), 'idle'), ['setup']);
  });

  it('saves the agent, then its setup, then the repos, then picks the work back up for a worker in error', () => {
    const picked = { ...draftOnRunner(worker, worker, 'acp', cursorMenu), repos: { primary: '/repo', extra: ['/api'] } };
    assert.deepEqual(saveSteps(worker, picked, 'error'), ['runner', 'setup', 'repos', 'resume']);
    assert.deepEqual(saveSteps(worker, picked, 'idle'), ['runner', 'setup', 'repos']);
    assert.deepEqual(saveSteps(worker, { ...worker, repos: { primary: null, extra: [] } }, 'idle'), ['repos']);
  });

  it('leaves the Retry to the user for a worker in error given only a new permission or repo', () => {
    assert.deepEqual(saveSteps(worker, { ...worker, repos: { primary: '/repo', extra: ['/api'] } }, 'error'), ['repos']);
    assert.deepEqual(saveSteps(worker, { ...worker, setup: { ...worker.setup, permission: 'auto' } }, 'error'), ['setup']);
    assert.deepEqual(saveSteps(worker, { ...worker, setup: { ...worker.setup, model: 'sonnet' } }, 'error'), ['setup', 'resume']);
  });
});

describe('formatTokens', () => {
  it('keeps a count short: as is under a thousand, then k and m to one place', () => {
    const cases: Array<[number, string]> = [
      [0, '0'],
      [999, '999'],
      [1000, '1k'],
      [1100, '1.1k'],
      [45213, '45.2k'],
      [100000, '100k'],
      [999950, '1m'],
      [1000000, '1m'],
      [1500000, '1.5m'],
    ];
    for (const [n, text] of cases) assert.equal(formatTokens(n), text, String(n));
  });
});

describe('contextLine', () => {
  it('is nothing until a CLI reports its context', () => {
    assert.equal(contextLine(null), null);
    assert.equal(contextLine(undefined), null);
  });

  it('puts used over size, kept short, and the percent in the tooltip', () => {
    assert.deepEqual(contextLine({ used: 45213, size: 200000 }), {
      title: '45.2k / 200k (22%) tokens in context',
      fraction: 0.226065,
      full: false,
    });
  });

  it('rounds the percent down so it never reads 80% before turning full, and stops at a full ring', () => {
    assert.match(contextLine({ used: 159999, size: 200000 })!.title, /\(79%\) tokens in context$/);
    const over = contextLine({ used: 250000, size: 200000 })!;
    assert.equal(over.fraction, 1);
    assert.match(over.title, /^250k \/ 200k \(100%\)/);
    assert.equal(contextLine({ used: 1500, size: 1000000 })!.title, '1.5k / 1m (0%) tokens in context');
  });

  it('turns full at 80%, and says a New chat is due', () => {
    assert.equal(contextLine({ used: 159999, size: 200000 })!.full, false);
    const full = contextLine({ used: 160000, size: 200000 })!;
    assert.equal(full.full, true);
    assert.equal(full.title, '160k / 200k (80%) tokens in context — consider a New chat');
  });
});

describe('the start-work pills', () => {
  it("open on the plan's recommendation", () => {
    const agent = { permission: 'standard' as const, chosenModel: 'opus', effort: 'medium', workSetup: { model: 'sonnet', effort: 'high' } };
    assert.deepEqual(planPick(agent, CLAUDE_MODEL_MENU), { permission: 'standard', model: 'sonnet', effort: 'high' });
  });

  it("open on the plan's permission, else the worker's own", () => {
    assert.equal(planPick({ permission: 'standard', chosenModel: 'opus', effort: 'high', workSetup: { model: null, effort: null, permission: 'auto' } }, CLAUDE_MODEL_MENU).permission, 'auto');
    assert.equal(planPick({ permission: 'ask', chosenModel: 'opus', effort: 'high', workSetup: { model: 'sonnet', effort: 'low' } }, CLAUDE_MODEL_MENU).permission, 'ask');
  });

  it("open on the worker's own settings when the plan recommends nothing", () => {
    assert.deepEqual(planPick({ permission: 'standard', chosenModel: 'opus', effort: 'high', workSetup: null }, CLAUDE_MODEL_MENU), { permission: 'standard', model: 'opus', effort: 'high' });
    assert.deepEqual(planPick({ permission: 'standard', chosenModel: null, effort: null }, codexMenu), { permission: 'standard', model: 'gpt-6-luna', effort: 'high' });
  });

  it('open on what the hire card picked when the plan recommends nothing (ASK-252)', () => {
    const hired = { permission: 'ask' as const, chosenModel: 'haiku', effort: null, workSetup: null };
    assert.deepEqual(planPick(hired, CLAUDE_MODEL_MENU), { permission: 'ask', model: 'haiku', effort: 'medium' });
    // A plan's recommendation still comes first.
    assert.deepEqual(planPick({ ...hired, workSetup: { model: 'sonnet', effort: 'high', permission: 'standard' } }, CLAUDE_MODEL_MENU), { permission: 'standard', model: 'sonnet', effort: 'high' });
  });

  it('keep an effort under Haiku, for when another model is picked', () => {
    assert.deepEqual(planPick({ permission: 'standard', chosenModel: 'opus', effort: 'high', workSetup: { model: 'haiku', effort: null } }, CLAUDE_MODEL_MENU), { permission: 'standard', model: 'haiku', effort: 'high' });
    assert.deepEqual(planPick({ permission: 'standard', chosenModel: 'haiku', effort: null, workSetup: null }, CLAUDE_MODEL_MENU), { permission: 'standard', model: 'haiku', effort: 'medium' });
  });
});

describe('the start-work pick, from one redraw to the next', () => {
  const rita = { id: 'a-rita', permission: 'standard' as const, chosenModel: 'opus', effort: 'medium' };

  it('keeps what the user picked while the same plan is waiting', () => {
    const first = planPickState(null, { ...rita, workPlan: 'Fix login', workSetup: { model: 'opus', effort: 'high' } }, CLAUDE_MODEL_MENU)!;
    first.setup.model = 'haiku';
    const redrawn = planPickState(first, { ...rita, workPlan: 'Fix login', workSetup: { model: 'opus', effort: 'high' } }, CLAUDE_MODEL_MENU);
    assert.equal(redrawn, first);
    assert.equal(redrawn?.setup.model, 'haiku');
  });

  it('starts again on the new recommendation when the user sends the plan back and the same plan returns', () => {
    let state = planPickState(null, { ...rita, workPlan: 'Fix login', workSetup: { model: 'opus', effort: 'high' } }, CLAUDE_MODEL_MENU);
    assert.deepEqual(state?.setup, { permission: 'standard', model: 'opus', effort: 'high' });
    state = planPickState(state, { ...rita, workPlan: null, workSetup: null }, CLAUDE_MODEL_MENU);
    assert.equal(state, null);
    state = planPickState(state, { ...rita, workPlan: 'Fix login', workSetup: { model: 'sonnet', effort: 'medium' } }, CLAUDE_MODEL_MENU);
    assert.deepEqual(state?.setup, { permission: 'standard', model: 'sonnet', effort: 'medium' });
  });

  it('starts again when the recommendation changes, even if the plan was never seen without one', () => {
    const first = planPickState(null, { ...rita, workPlan: 'Fix login', workSetup: { model: 'opus', effort: 'high' } }, CLAUDE_MODEL_MENU);
    const next = planPickState(first, { ...rita, workPlan: 'Fix login', workSetup: { model: 'sonnet', effort: 'medium' } }, CLAUDE_MODEL_MENU);
    assert.deepEqual(next?.setup, { permission: 'standard', model: 'sonnet', effort: 'medium' });
  });

  it('starts on the permission the plan recommends, else the worker’s own', () => {
    const recommended = planPickState(null, { ...rita, workPlan: 'Fix login', workSetup: { model: null, effort: null, permission: 'auto' } }, CLAUDE_MODEL_MENU);
    assert.deepEqual(recommended?.setup, { permission: 'auto', model: 'opus', effort: 'medium' });
    const own = planPickState(null, { ...rita, permission: 'ask', workPlan: 'Fix login', workSetup: { model: 'sonnet', effort: 'high' } }, CLAUDE_MODEL_MENU);
    assert.equal(own?.setup.permission, 'ask');
  });

  it("leaves another worker's pick alone", () => {
    const first = planPickState(null, { ...rita, workPlan: 'Fix login', workSetup: null }, CLAUDE_MODEL_MENU);
    assert.equal(planPickState(first, { id: 'a-kai', permission: 'standard', chosenModel: null, effort: null, workPlan: null }, CLAUDE_MODEL_MENU), first);
  });
});

describe('the Permission tooltip', () => {
  it('explains every level, in the dropdown’s order, one paragraph each', () => {
    const paragraphs = PERMISSION_HELP.split('\n\n');
    assert.deepEqual(paragraphs.map((p) => p.split(':')[0]), ['Ask first', 'Standard', 'Full auto']);
    PERMISSION_LEVELS.forEach((level, i) => assert.equal(paragraphs[i], `${level.label}: ${level.hint}`));
  });

  it('says what Full auto still asks about, so it is not read as no questions at all', () => {
    assert.match(PERMISSION_LEVELS.find((p) => p.value === 'auto')!.hint, /Still asks/);
  });
});
