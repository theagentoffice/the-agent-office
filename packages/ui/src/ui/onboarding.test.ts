import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { QUESTS, type Onboarding, type Ticket } from '@shared';
import { firstDayShown, questXpLabel, stepStates, ticketMatches, ticketsToShow } from '../scene/quests.js';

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
