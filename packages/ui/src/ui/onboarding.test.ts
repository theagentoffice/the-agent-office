import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { QUESTS, type Onboarding, type Ticket } from '@shared';
import { firstDayShown, foundReposHint, pickedReposHint, questXpLabel, reposMatching, stepStates, ticketMatches, ticketsToShow } from '../scene/quests.js';

type Progress = Pick<Onboarding, 'done' | 'tourDismissed' | 'tourReplay'>;
const fresh: Progress = { done: [], tourDismissed: false, tourReplay: null };

function ticket(key: string, summary: string, assignedToMe: boolean | null = true, assignees: string[] = []): Ticket {
  return {
    key, source: 'jira', summary, description: null, type: null, status: 'To Do', phase: null, points: null,
    url: null, assignees, assignedToMe, repo: null, fetchedAt: '2026-10-15T00:00:00.000Z',
  };
}

describe('the first day', () => {
  it('is three steps: a coding agent, code, then a first worker', () => {
    assert.deepEqual(QUESTS.map((q) => q.id), ['power', 'code', 'hire']);
  });

  it('shows until a first worker is hired', () => {
    assert.equal(firstDayShown(fresh), true);
    assert.equal(firstDayShown({ ...fresh, done: ['power', 'code'] }), true);
    assert.equal(firstDayShown({ ...fresh, done: ['power', 'code', 'hire'] }), false);
  });

  it('stays closed once sent away, and opens again when Settings restarts it', () => {
    assert.equal(firstDayShown({ ...fresh, tourDismissed: true }), false);
    assert.equal(firstDayShown({ done: ['power', 'code', 'hire'], tourDismissed: false, tourReplay: 'power' }), true);
  });

  it('starts at the first step that is not done', () => {
    assert.deepEqual(stepStates({ agent: false, code: false, hired: false }), { power: 'now', code: 'later', hire: 'later' });
    assert.deepEqual(stepStates({ agent: true, code: false, hired: false }), { power: 'done', code: 'now', hire: 'later' });
  });

  it('lets someone already signed in, with code on disk, go straight to picking work', () => {
    assert.deepEqual(stepStates({ agent: true, code: true, hired: false }), { power: 'done', code: 'done', hire: 'now' });
  });

  it('asks for sign-in even when code is already there', () => {
    assert.deepEqual(stepStates({ agent: false, code: true, hired: false }), { power: 'now', code: 'done', hire: 'later' });
  });

  it('shows no XP badge on a replay, or on a step that pays nothing', () => {
    assert.equal(questXpLabel(100, true), null);
    assert.equal(questXpLabel(0, false), null);
    assert.equal(questXpLabel(150, false), '+150 XP');
  });
});

describe('picking a first ticket', () => {
  const board = [
    ticket('jira:AUTH-142', 'Token refresh fails after sleep'),
    ticket('jira:WEB-88', 'Add a dark mode toggle'),
    ticket('github:acme/web#7', 'Fix broken footer links', false, ['sam']),
  ];

  it('lists the tickets assigned to you when nothing is typed', () => {
    const shown = ticketsToShow(board, [], '');
    assert.equal(shown.heading, 'Assigned to you');
    assert.deepEqual(shown.tickets.map((t) => t.key), ['jira:AUTH-142', 'jira:WEB-88']);
  });

  it('searches every ticket, whoever has it, by key or title', () => {
    assert.deepEqual(ticketsToShow(board, [], 'footer').tickets.map((t) => t.key), ['github:acme/web#7']);
    assert.deepEqual(ticketsToShow(board, [], 'auth-14').tickets.map((t) => t.key), ['jira:AUTH-142']);
    assert.equal(ticketsToShow(board, [], 'footer').heading, 'Matching tickets');
  });

  it('adds what the trackers found to the board matches, each ticket once', () => {
    const found = [ticket('jira:AUTH-142', 'Token refresh fails after sleep'), ticket('jira:AUTH-200', 'Token rotation', false, ['priya'])];
    assert.deepEqual(ticketsToShow(board, found, 'token').tickets.map((t) => t.key), ['jira:AUTH-142', 'jira:AUTH-200']);
  });

  it('matches without caring about case or the tracker prefix', () => {
    const t = ticket('linear:ENG-12', 'Rate-limit login attempts');
    assert.ok(ticketMatches(t, 'eng-12'));
    assert.ok(ticketMatches(t, 'LOGIN'));
    assert.ok(!ticketMatches(t, 'linear'));
  });
});

// ASK-360: step 2 lists the repos found on the Mac to tick, with a filter and a folder picker for one not listed.
describe('the repos to tick', () => {
  const repos = [
    { name: 'api', path: '/Users/me/work/api', label: '~/work/api' },
    { name: 'blog', path: '/Users/me/side/blog', label: '~/side/blog' },
  ];

  it('asks for ticks when repos were found', () => {
    assert.deepEqual(foundReposHint(repos), { text: 'Found on your Mac. Tick the repos workers can work in:', bad: false });
  });

  it('says when none were found in the home folder', () => {
    assert.deepEqual(foundReposHint([]), { text: 'No repos found in your home folder yet.', bad: false });
  });

  it('says why when the home folder could not be looked through', () => {
    assert.deepEqual(foundReposHint(new Error('Bad or missing session token.')), {
      text: "Couldn't look for repos on your Mac: Bad or missing session token.",
      bad: true,
    });
  });

  it('filters by name or folder, whatever the case, and keeps every repo with nothing typed', () => {
    assert.deepEqual(reposMatching(repos, 'SIDE/').map((r) => r.name), ['blog']);
    assert.deepEqual(reposMatching(repos, ' api ').map((r) => r.name), ['api']);
    assert.equal(reposMatching(repos, '  '), repos);
  });

  it('lists nothing when the filter matches no repo', () => {
    assert.deepEqual(reposMatching(repos, 'nothing-like-this'), []);
  });

  it('says what the folder picker found: one repo, ticked, or several to tick', () => {
    assert.deepEqual(pickedReposHint('/Users/me/legacy', [{ name: 'legacy' }]), { text: 'Found legacy, ticked below.', bad: false });
    assert.deepEqual(pickedReposHint('/Users/me/old', [{ name: 'a' }, { name: 'b' }]), {
      text: 'Found 2 repos in /Users/me/old. Tick the ones to add.',
      bad: false,
    });
  });

  it('says so when the picker was closed with no folder', () => {
    assert.deepEqual(pickedReposHint(null), { text: 'No folder picked.', bad: false });
  });

  it('says so when the picked folder holds no repo the office does not have', () => {
    assert.deepEqual(pickedReposHint('/Users/me/photos', []), { text: "No repos in /Users/me/photos that the office doesn't have yet.", bad: true });
  });

  it('says why when the picker or the look inside the folder failed', () => {
    assert.deepEqual(pickedReposHint('/nope', new Error('/nope is not a folder on this Mac.')), { text: '/nope is not a folder on this Mac.', bad: true });
    assert.deepEqual(pickedReposHint(null, new Error('The folder picker could not open.')), { text: 'The folder picker could not open.', bad: true });
  });
});
