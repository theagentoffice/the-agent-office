import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus } from './bus.js';
import { openDb, Repositories } from './db/index.js';
import { Game } from './game/index.js';
import { OnboardingService, type QuestChecks } from './onboarding.js';
import type { Onboarding, QuestId, TrackingFact } from './protocol.js';

function office(ready: Partial<Record<QuestId, boolean>> = {}) {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const game = new Game(repos, bus);
  const state: Record<QuestId, boolean> = { power: false, code: false, hire: false, ...ready };
  const checks = Object.fromEntries(
    (Object.keys(state) as QuestId[]).map((id) => [id, () => state[id]]),
  ) as QuestChecks;
  const published: Onboarding[] = [];
  const tracked: TrackingFact[] = [];
  bus.subscribe((e) => {
    if (e.type === 'onboarding') published.push(e.onboarding);
    if (e.type === 'tracking') tracked.push(e.fact);
  });
  const quests = new OnboardingService(repos, bus, game, checks);
  return { quests, repos, state, published, tracked, xp: () => repos.getGame().xp };
}

const none: QuestChecks = { power: () => false, code: () => false, hire: () => false };

describe('first-day quests', () => {
  it('pays a quest once, the first time its step is seen done', async () => {
    const { quests, state, published, xp } = office();
    await quests.check();
    assert.equal(xp(), 0);
    assert.equal(published.length, 0, 'nothing done, nothing to tell');

    state.power = true;
    await quests.check();
    await quests.check();
    assert.equal(xp(), 100);
    assert.deepEqual(quests.state().done, ['power']);
    assert.equal(published.length, 1);
  });

  it('pays someone who did the steps before quests existed, in one go', async () => {
    const { quests, xp } = office({ power: true, code: true, hire: true });
    await quests.check();
    assert.equal(xp(), 350);
    assert.deepEqual([...quests.state().done].sort(), ['code', 'hire', 'power']);
  });

  it('tells of a finished step at once, without waiting for slower checks behind it', async () => {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    let release!: () => void;
    const slowCode = new Promise<boolean>((resolve) => (release = () => resolve(false)));
    const quests = new OnboardingService(repos, bus, new Game(repos, bus), { power: () => true, code: () => slowCode, hire: () => false });
    const published: Onboarding[] = [];
    bus.subscribe((e) => {
      if (e.type === 'onboarding') published.push(e.onboarding);
    });
    const checking = quests.check();
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual(published.map((o) => o.done), [['power']], 'the sign-in step is told while the repo check still runs');
    release();
    await checking;
  });

  it('never pays twice when checks overlap', async () => {
    const { quests, xp } = office({ code: true });
    await Promise.all([quests.check(), quests.check(), quests.check()]);
    assert.equal(xp(), 100);
  });

  it('persists the referral completion and never pays its 50 XP twice', () => {
    const { quests, repos, xp } = office();
    assert.deepEqual(quests.completeReferral(), { awarded: true });
    assert.equal(xp(), 50);
    assert.deepEqual(quests.completeReferral(), { awarded: false });
    assert.equal(xp(), 50);

    const restarted = new OnboardingService(repos, new EventBus(), new Game(repos, new EventBus()), none);
    assert.deepEqual(restarted.completeReferral(), { awarded: false });
    assert.equal(xp(), 50);
    assert.deepEqual(restarted.state().done, [], 'the referral reward is not a first-day quest');
  });

  it('remembers the guide being sent away, and brought back', () => {
    const { quests } = office();
    assert.equal(quests.setTourDismissed(true).tourDismissed, true);
    assert.equal(quests.state().tourDismissed, true);
    assert.equal(quests.setTourDismissed(false).tourDismissed, false);
  });

  it('restarts the first day from its first step, and sending it away ends the replay', () => {
    const { quests } = office();
    assert.equal(quests.restartTour().tourReplay, 'power');
    const closed = quests.setTourDismissed(true);
    assert.equal(closed.tourReplay, null);
    assert.equal(closed.tourDismissed, true);
  });

  it('reads steps from an older first day as nothing, and an old replay as a fresh start', () => {
    const { quests, repos } = office();
    for (const old of ['board', 'mail', 'toolkit', 'shelves', 'team']) repos.markQuest(old as QuestId, 'done');
    repos.markQuest('power', 'done');
    assert.deepEqual(quests.state().done, ['power']);
    repos.restartTour('board' as QuestId);
    assert.equal(quests.state().tourReplay, 'power');
  });

  it('treats a check that throws as not done yet', async () => {
    const { repos, xp } = office();
    const bus = new EventBus();
    const throwing = new OnboardingService(repos, bus, new Game(repos, bus), {
      ...none,
      power: () => { throw new Error('no CLI'); },
      code: () => true,
    });
    await throwing.check();
    assert.equal(xp(), 100);
    assert.deepEqual(throwing.state().done, ['code']);
  });

  it('marks hints as seen and never shows them again', () => {
    const { quests } = office();
    assert.deepEqual(quests.state().seenHints, []);
    quests.markHintSeen('at_mention');
    assert.deepEqual(quests.state().seenHints, ['at_mention']);
    quests.markHintSeen('at_mention');
    assert.deepEqual(quests.state().seenHints, ['at_mention']);
    quests.markHintSeen('repo_agents');
    assert.deepEqual([...quests.state().seenHints].sort(), ['at_mention', 'repo_agents']);
  });
});

describe("Pam's introduction after the first day", () => {
  function withPam(ready: Partial<Record<QuestId, boolean>> = {}, messaged = false) {
    const o = office(ready);
    let intros = 0;
    const pam = { canIntroducePam: () => !messaged, introducePam: async () => void intros++ };
    const quests = new OnboardingService(o.repos, new EventBus(), new Game(o.repos, new EventBus()), Object.fromEntries(
      (Object.keys(o.state) as QuestId[]).map((id) => [id, () => o.state[id]]),
    ) as QuestChecks, pam);
    return { ...o, quests, intros: () => intros };
  }

  it('introduces Pam once every step is done and the guide is sent away, whichever comes last', async () => {
    const steps = withPam({ power: true, code: true, hire: true });
    steps.quests.setTourDismissed(true);
    assert.equal(steps.intros(), 0);
    await steps.quests.check();
    assert.equal(steps.intros(), 1);

    const dismissal = withPam({ power: true, code: true, hire: true });
    await dismissal.quests.check();
    assert.equal(dismissal.intros(), 0);
    dismissal.quests.setTourDismissed(true);
    assert.equal(dismissal.intros(), 1);
  });

  it('counts skipped steps as finished', async () => {
    const { quests, intros } = withPam({ power: true });
    await quests.check();
    quests.skipQuest('code');
    quests.skipQuest('hire');
    assert.equal(intros(), 0);
    quests.setTourDismissed(true);
    assert.equal(intros(), 1);
  });

  it('never introduces her twice: not again on a restart, a second dismissal or a replay', async () => {
    const { quests, repos, intros, state } = withPam({ power: true, code: true, hire: true });
    await quests.check();
    quests.setTourDismissed(true);
    quests.setTourDismissed(true);
    quests.restartTour();
    quests.setTourDismissed(true);
    const restarted = new OnboardingService(repos, new EventBus(), new Game(repos, new EventBus()), Object.fromEntries(
      (Object.keys(state) as QuestId[]).map((id) => [id, () => state[id]]),
    ) as QuestChecks, { canIntroducePam: () => true, introducePam: async () => assert.fail('introduced twice') });
    await restarted.check();
    restarted.introducePam();
    assert.equal(intros(), 1);
  });

  it('says nothing while the first day is being replayed, nor when the replay is sent away', async () => {
    const { quests, intros } = withPam();
    quests.restartTour();
    for (const id of ['power', 'code', 'hire'] as const) quests.skipQuest(id);
    await quests.check();
    quests.setTourDismissed(true);
    assert.equal(intros(), 0);
  });

  it('leaves out someone who has already written to Pam, and keeps the intro for later while she is away', async () => {
    const { quests, repos, intros } = withPam({ power: true, code: true, hire: true }, true);
    await quests.check();
    quests.setTourDismissed(true);
    assert.equal(intros(), 0);
    assert.equal(repos.onboardingDone('pam_intro'), false);
  });
});

describe('where a new user stops on the first day', () => {
  const steps = (tracked: TrackingFact[]) => tracked
    .filter((f) => f.name === 'onboarding_step' || f.name === 'onboarding_dismissed')
    .map((f) => [f.name, f.choice, f.result]);

  it('tracks each step once, the first time it is done or skipped', async () => {
    const { quests, state, tracked } = office({ power: true });
    await quests.check();
    await quests.check();
    quests.skipQuest('code');
    quests.skipQuest('code');
    state.hire = true;
    await quests.check();
    assert.deepEqual(steps(tracked), [
      ['onboarding_step', 'power', 'done'],
      ['onboarding_step', 'code', 'skipped'],
      ['onboarding_step', 'hire', 'done'],
    ]);
  });

  it('tracks the guide sent away with the step it was on, once', async () => {
    const { quests, tracked } = office({ power: true });
    await quests.check();
    quests.setTourDismissed(true);
    quests.setTourDismissed(true);
    assert.deepEqual(steps(tracked).at(-1), ['onboarding_dismissed', 'code', 'in_progress']);
    assert.equal(steps(tracked).filter(([name]) => name === 'onboarding_dismissed').length, 1);
  });

  it('tracks the guide sent away after every step as done', async () => {
    const { quests, tracked } = office({ power: true, code: true, hire: true });
    await quests.check();
    quests.setTourDismissed(true);
    assert.deepEqual(steps(tracked).at(-1), ['onboarding_dismissed', null, 'done']);
  });

  it('tracks nothing in a replay, nor when the replay is sent away', async () => {
    const { quests, state, tracked } = office();
    quests.restartTour();
    quests.skipQuest('code');
    state.power = true;
    await quests.check();
    quests.setTourDismissed(true);
    assert.deepEqual(steps(tracked), []);
  });

  it('tracks nothing for steps finished before this office tracked them', async () => {
    const { quests, repos, state, tracked } = office({ power: true, code: true });
    repos.markQuest('power', 'done');
    repos.markQuest('code', 'done');
    await quests.check();
    quests.skipQuest('code');
    assert.deepEqual(steps(tracked), []);
    state.hire = true;
    await quests.check();
    assert.deepEqual(steps(tracked), [['onboarding_step', 'hire', 'done']]);
  });

  it('sends only the vocabulary columns, nothing about the step itself', async () => {
    const { quests, tracked } = office({ power: true });
    await quests.check();
    const fact = tracked.find((f) => f.name === 'onboarding_step')!;
    assert.equal(fact.workerId, null);
    assert.equal(fact.signature, null);
    assert.ok(!JSON.stringify(fact).includes('Sign in'), 'no quest title');
  });
});
