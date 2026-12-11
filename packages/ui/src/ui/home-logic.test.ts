import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_SPACES, type Agent } from '@shared';
import {
  HOME_GROUPS, HOME_ITEMS, checklistMode, isPrinciplesSkill, loadHome, pickUpTickets, progressLabel, saveHome, seenInOffice, showMeBlocked, showMeWorker, spaceBlocked, welcomeLine, withDone, withToggled, type HomeSaved,
} from './home-logic.js';

const agent = (id: string, extra: Partial<Agent> = {}) =>
  ({ id, name: id, status: 'working', builtInPam: false, reviewingId: null, helpingId: null, helperMode: null, ...extra }) as Agent;
const pam = agent('pam', { builtInPam: true, status: 'idle' });
const fresh: HomeSaved = { done: [], unticked: [], hidden: false, startup: true, autoModeSeen: false };

/** A storage holding `value` under every key, that records what is set. */
const storage = (value: string | null) => {
  const set: string[] = [];
  return { set, getItem: () => value, setItem: (_k: string, v: string) => void set.push(v) };
};
const broken = { getItem: () => { throw new Error('denied'); }, setItem: () => { throw new Error('full'); } };

describe("Home's checklist", () => {
  it('has the eleven items in three groups', () => {
    assert.deepEqual(HOME_GROUPS.map((g) => g.title), ['Getting around', 'Working with workers', 'Memory & tools']);
    assert.equal(HOME_ITEMS.length, 11);
    assert.equal(new Set(HOME_ITEMS).size, 11);
    assert.equal(progressLabel({ done: ['views', 'ideas'], unticked: [], hidden: false, startup: true, autoModeSeen: false }), '2 of 11');
  });

  it('reads what this browser saved, keeping only the items it knows, in checklist order', () => {
    assert.deepEqual(loadHome(storage(JSON.stringify({ done: ['ideas', 'gone', 'views'], unticked: [], hidden: true, startup: true, autoModeSeen: false }))), { done: ['views', 'ideas'], unticked: [], hidden: true, startup: true, autoModeSeen: false });
  });

  it('opens at startup unless that was unticked, as it was before the box was there', () => {
    assert.equal(loadHome(storage(JSON.stringify({ done: ['views'], unticked: [], hidden: false }))).startup, true);
    assert.equal(loadHome(storage(JSON.stringify({ done: [], unticked: [], hidden: false, startup: false }))).startup, false);
    assert.equal(loadHome(storage(JSON.stringify({ startup: 'no' }))).startup, true);
    const s = storage(null);
    saveHome({ ...fresh, startup: false }, s);
    assert.equal(JSON.parse(s.set[0]!).startup, false);
  });

  it('remembers the Auto mode card was put away, and shows it to anyone who has not', () => {
    assert.equal(loadHome(storage(JSON.stringify({ done: [], unticked: [], hidden: false, startup: true }))).autoModeSeen, false);
    assert.equal(loadHome(storage(JSON.stringify({ autoModeSeen: 'yes' }))).autoModeSeen, false);
    assert.equal(loadHome(storage(JSON.stringify({ autoModeSeen: true }))).autoModeSeen, true);
    const s = storage(null);
    saveHome({ ...fresh, autoModeSeen: true }, s);
    assert.equal(JSON.parse(s.set[0]!).autoModeSeen, true);
  });

  it('starts fresh from nothing saved, from what is not JSON, and from a storage that refuses', () => {
    for (const s of [storage(null), storage('{not json'), storage('null'), storage('[1,2]'), storage(JSON.stringify({ done: 'views' })), broken]) {
      assert.deepEqual(loadHome(s), fresh);
    }
  });

  it('saves what it is given, and shrugs off a storage that refuses', () => {
    const s = storage(null);
    saveHome({ done: ['diff'], unticked: [], hidden: false, startup: true, autoModeSeen: false }, s);
    assert.deepEqual(s.set.map((v) => JSON.parse(v)), [{ done: ['diff'], unticked: [], hidden: false, startup: true, autoModeSeen: false }]);
    assert.doesNotThrow(() => saveHome(fresh, broken));
  });

  it('ticks items from events, and says when nothing changed', () => {
    const ticked = withDone(fresh, ['ideas', 'views']);
    assert.deepEqual(ticked, { done: ['views', 'ideas'], unticked: [], hidden: false, startup: true, autoModeSeen: false });
    assert.equal(withDone(ticked!, ['views']), null);
    assert.equal(withDone(ticked!, []), null);
  });

  it('ticks and unticks by hand, and the office leaves an unticked item alone until it is ticked again', () => {
    const off = withToggled({ ...fresh, done: ['views', 'ideas'] }, 'ideas');
    assert.deepEqual(off, { ...fresh, done: ['views'], unticked: ['ideas'] });
    assert.equal(withDone(off, ['ideas']), null);
    assert.deepEqual(withDone(off, ['ideas', 'diff']), { ...off, done: ['views', 'diff'] });
    assert.deepEqual(withToggled(off, 'ideas'), { ...fresh, done: ['views', 'ideas'] });
  });

  it('reads what was unticked, dropping the unknown, and a checklist saved before it as nothing unticked', () => {
    assert.deepEqual(loadHome(storage(JSON.stringify({ unticked: ['ideas', 'gone', 'views'] }))).unticked, ['views', 'ideas']);
    assert.deepEqual(loadHome(storage(JSON.stringify({ done: ['views'] }))).unticked, []);
  });

  it('goes away once everything is ticked, by hand or not, and comes back when one is unticked', () => {
    const all = { ...fresh, done: [...HOME_ITEMS] };
    const started = { done: ['power' as const], skipped: [] };
    assert.equal(checklistMode(started, all), 'done');
    assert.equal(checklistMode(started, withToggled(all, 'views')), 'open');
  });

  it('starts ticked what the office can see: helpers, a past-PR study, a second worker of your own, a second space and a skill', () => {
    assert.deepEqual(seenInOffice([pam, agent('ada')], [], false, 1), []);
    const agents = [pam, agent('ada'), agent('cy', { helpingId: 'ada', helperMode: 'consult' })];
    const previous = [agent('bob'), agent('dee', { helpingId: 'bob', helperMode: 'verify' }), agent('eve', { prStudy: 30 })];
    assert.deepEqual(seenInOffice(agents, previous, true, 2), ['consult', 'verify', 'second', 'study', 'space', 'skill']);
  });

  it("doesn't count Pam, a reviewer, a helper or a past-PR reader as a second worker, nor the same worker twice", () => {
    const others = [pam, agent('rex', { reviewingId: 'ada' }), agent('cy', { helpingId: 'ada', helperMode: 'split' }), agent('eve', { prStudy: 30 })];
    assert.ok(!seenInOffice([agent('ada'), ...others], [agent('ada')], false, 1).includes('second'));
    assert.ok(seenInOffice([agent('ada')], [agent('bob')], false, 1).includes('second'));
  });

  it('counts only a coding-principles skill for its item, by id or name', () => {
    assert.ok(isPrinciplesSkill({ id: 'coding-principles', name: 'coding-principles' }));
    assert.ok(isPrinciplesSkill({ id: 'team-rules', name: 'Coding principles' }));
    assert.ok(isPrinciplesSkill({ id: 'our_coding_principles', name: 'x' }));
    assert.ok(!isPrinciplesSkill({ id: 'accessibility', name: 'Accessibility checks' }));
    assert.ok(!isPrinciplesSkill({ id: 'principles', name: 'Design principles' }));
  });

  it('stays hidden while the first day is underway, as one-time hints do', () => {
    assert.equal(checklistMode({ done: [], skipped: [] }, fresh), 'setup');
    assert.equal(checklistMode({ done: [], skipped: [] }, fresh, true), 'open', 'Show checklist was clicked');
    assert.equal(checklistMode({ done: [], skipped: [] }, { done: [...HOME_ITEMS], unticked: [], hidden: false, startup: true, autoModeSeen: false }), 'setup');
    assert.equal(checklistMode({ done: ['power'], skipped: [] }, fresh), 'open');
    assert.equal(checklistMode({ done: [], skipped: ['code'] }, fresh), 'open');
  });

  it('is hidden by its link, and says it has all been seen once everything is done', () => {
    const started = { done: ['power' as const], skipped: [] };
    assert.equal(checklistMode(started, { done: ['views'], unticked: [], hidden: true, startup: true, autoModeSeen: false }), 'hidden');
    assert.equal(checklistMode(started, { done: [...HOME_ITEMS], unticked: [], hidden: false, startup: true, autoModeSeen: false }), 'done');
    assert.equal(checklistMode(started, { done: [...HOME_ITEMS], unticked: [], hidden: true, startup: true, autoModeSeen: false }), 'done');
  });
});

describe("Home's Show me", () => {
  const ada = agent('ada');
  const bob = agent('bob', { status: 'needs_you' });
  const rex = agent('rex', { reviewingId: 'ada', status: 'needs_you' });

  it('answers the first worker waiting on you, Pam aside', () => {
    assert.equal(showMeWorker('answer', [agent('pam2', { builtInPam: true, status: 'needs_you' }), ada, bob], null), bob);
    assert.equal(showMeWorker('answer', [rex], null), rex);
    assert.equal(showMeWorker('answer', [pam, ada], null), null);
  });

  it('opens the worker on screen to ask for a helper, or else the first of your own', () => {
    for (const id of ['consult', 'verify'] as const) {
      assert.equal(showMeWorker(id, [pam, rex, ada, bob], 'bob'), bob);
      assert.equal(showMeWorker(id, [pam, rex, ada, bob], 'rex'), ada);
      assert.equal(showMeWorker(id, [pam, rex], null), null);
    }
  });

  it('opens changes only from a worker with a branch to show them from', () => {
    const cy = agent('cy', { branch: 'feat/cy' });
    const dee = agent('dee', { branch: 'feat/dee' });
    assert.equal(showMeWorker('diff', [pam, ada, cy, dee], 'dee'), dee);
    assert.equal(showMeWorker('diff', [pam, ada, cy, dee], 'ada'), cy);
    assert.equal(showMeWorker('diff', [pam, ada], 'ada'), null);
  });

  it('needs no worker for the other items', () => {
    for (const id of ['views', 'mention', 'second', 'study', 'skill', 'ideas'] as const) {
      assert.equal(showMeWorker(id, [], null), undefined);
      assert.equal(showMeBlocked(id, [], null), null);
    }
  });

  it('says why it is greyed out when there is nobody to open', () => {
    assert.equal(showMeBlocked('answer', [pam, ada], null), 'Nobody is waiting on you right now');
    for (const id of ['consult', 'verify'] as const) assert.equal(showMeBlocked(id, [pam], null), 'Hire a worker first');
    assert.equal(showMeBlocked('diff', [pam, ada], null), 'No worker has changes to show yet');
    assert.equal(showMeBlocked('answer', [bob], null), null);
    assert.equal(showMeBlocked('diff', [agent('cy', { branch: 'feat/cy' })], null), null);
  });
});

describe("Home's new space item", () => {
  it('needs more than the one space, and greys out Show me at the most an office can have', () => {
    assert.ok(!seenInOffice([pam], [], false, 1).includes('space'));
    assert.ok(seenInOffice([pam], [], false, 2).includes('space'));
    assert.equal(spaceBlocked(MAX_SPACES - 1), null);
    assert.equal(spaceBlocked(MAX_SPACES), `An office has at most ${MAX_SPACES} spaces`);
  });
});

describe("Home's welcome line", () => {
  it('invites a first hire, then counts the workers at their desks', () => {
    assert.equal(welcomeLine(0), 'Hire your first worker to get started');
    assert.equal(welcomeLine(1), '1 worker at their desk');
    assert.equal(welcomeLine(3), '3 workers at their desks');
  });
});

describe("Home's tickets to pick up", () => {
  const tickets = ['QA-9', 'QA-8', 'QA-7', 'QA-6', 'QA-5', 'QA-4', 'QA-3'].map((key) => ({ key }));
  const keys = (queue: string[]) => {
    const { shown, more } = pickUpTickets(tickets, queue.map((ticketKey) => ({ ticketKey })));
    return { shown: shown.map((t) => t.key), more };
  };

  it('lists the newest five, and says Hire has more', () => {
    assert.deepEqual(keys([]), { shown: ['QA-9', 'QA-8', 'QA-7', 'QA-6', 'QA-5'], more: true });
  });

  it('leaves out tickets queued at the door, so they do not push one that can be picked up off the list', () => {
    assert.deepEqual(keys(['QA-9', 'QA-8', 'QA-7', 'QA-6', 'QA-5']), { shown: ['QA-4', 'QA-3'], more: false });
    assert.deepEqual(keys(tickets.map((t) => t.key)), { shown: [], more: false });
  });
});
