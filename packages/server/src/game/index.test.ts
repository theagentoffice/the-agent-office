import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus } from '../bus.js';
import { openDb, Repositories } from '../db/index.js';
import {
  RANKS,
  COMPETITIVE_RANKS,
  COMPETITIVE_MIN_PLAYERS,
  competitiveRankForPosition,
  levelForXp,
  rankName,
  ticketId,
  xpForLevel,
  xpToNext,
  type ServerEvent,
  type Ticket,
} from '../protocol.js';
import { Game } from './index.js';

function setup() {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  return { repos, game: new Game(repos, bus), events };
}

function ticket(key: string, points: number | null): Ticket {
  return {
    key, source: 'jira', summary: key, description: null, type: null, status: null, phase: null,
    points, url: null, assignees: [], assignedToMe: null, repo: null, fetchedAt: new Date().toISOString(),
  };
}

function done(key: string) {
  return { ticketKey: key, title: key, points: 0, prUrl: null, doneAt: new Date().toISOString() };
}

describe('xp curve', () => {
  it('needs more xp for each level than the last', () => {
    for (let level = 1; level < 30; level++) assert.ok(xpToNext(level + 1) > xpToNext(level));
  });

  it('places levels at the cumulative thresholds', () => {
    assert.equal(xpForLevel(1), 0);
    assert.equal(xpForLevel(2), 500);
    assert.equal(xpForLevel(3), 1250);
    assert.equal(levelForXp(0), 1);
    assert.equal(levelForXp(499), 1);
    assert.equal(levelForXp(500), 2);
    assert.equal(levelForXp(1249), 2);
    assert.equal(levelForXp(1250), 3);
    for (let level = 1; level < 30; level++) {
      assert.equal(xpForLevel(level + 1) - xpForLevel(level), xpToNext(level));
    }
  });

  it('names a rank for every level and keeps the top rank past the end', () => {
    assert.equal(rankName(1), 'Unpaid Intern');
    assert.equal(rankName(RANKS.length), 'Eng Manager');
    assert.equal(rankName(RANKS.length + 5), 'Eng Manager');
  });

  it('reserves the top three and applies exact percentage boundaries', () => {
    assert.deepEqual(COMPETITIVE_RANKS.map((rank) => rank.id), ['top_25', 'top_10', 'top_5', 'top_1', 'third', 'second', 'first']);
    assert.equal(competitiveRankForPosition(1, COMPETITIVE_MIN_PLAYERS), 'first');
    assert.equal(competitiveRankForPosition(2, COMPETITIVE_MIN_PLAYERS), 'second');
    assert.equal(competitiveRankForPosition(3, COMPETITIVE_MIN_PLAYERS), 'third');
    assert.equal(competitiveRankForPosition(4, 400), 'top_1');
    assert.equal(competitiveRankForPosition(5, 400), 'top_5');
    assert.equal(competitiveRankForPosition(20, 400), 'top_5');
    assert.equal(competitiveRankForPosition(21, 400), 'top_10');
    assert.equal(competitiveRankForPosition(100, 400), 'top_25');
    assert.equal(competitiveRankForPosition(101, 400), null);
    assert.equal(competitiveRankForPosition(1, COMPETITIVE_MIN_PLAYERS - 1), null);
  });
});

describe('Game', () => {
  it('adds story points to the done award and records them', () => {
    const { repos, game } = setup();
    const key = ticketId('jira', 'ABC-1');
    repos.replaceTickets('jira', [ticket(key, 5)]);

    game.onDone(done(key));

    assert.equal(repos.getGame().xp, 100 + 5 * 20 + 50);
    assert.equal(repos.listDone()[0]?.points, 5);
  });

  it('gives the flat award when the ticket has no points', () => {
    const { repos, game } = setup();
    game.onDone(done('ASK-1'));
    assert.equal(repos.getGame().xp, 150);
  });

  it('reports progress within the current level', () => {
    const { repos, game } = setup();
    for (let i = 0; i < 30; i++) game.onHire();
    const state = game.state();
    assert.equal(state.xp, 600);
    assert.equal(state.level, 2);
    assert.equal(state.xpIntoLevel, 100);
    assert.equal(state.xpPerLevel, 750);
    assert.equal(repos.getGame().level, 2);
  });

  it('publishes the new level before announcing the promotion', () => {
    const { game, events } = setup();
    for (let i = 0; i < 25; i++) game.onHire();
    const toastAt = events.findIndex((e) => e.type === 'toast' && e.toast.kind === 'levelup');
    assert.ok(toastAt > 0);
    const before = events[toastAt - 1];
    assert.equal(before?.type, 'game.update');
    assert.equal(before?.type === 'game.update' && before.game.level, 2);
    const toast = events[toastAt];
    assert.equal(toast?.type === 'toast' && toast.toast.text, 'Level 2: promoted to Coffee Runner.');
  });

  it('records an xp award as a count and the lifetime totals beside it', () => {
    const { repos, game, events } = setup();
    repos.addDone({ ticketKey: 'ASK-1', title: 'A', points: 0, prUrl: 'https://example.com/pr/1', doneAt: new Date().toISOString() });
    game.onHire();
    const tracked = events.find((event) => event.type === 'tracking');
    assert.equal(tracked?.type, 'tracking');
    if (tracked?.type !== 'tracking') return;
    assert.equal(tracked.fact.name, 'xp_awarded');
    assert.equal(tracked.fact.count, 20);
    assert.equal(tracked.progress.xp, 20);
    assert.equal(tracked.progress.completedWork, 1);
    assert.equal(tracked.progress.completedPrs, 1);
    assert.equal('text' in tracked.fact, false);
  });
});

describe('sharing your day', () => {
  const now = new Date(2026, 9, 15, 9, 0);

  it('pays 100 XP for sharing a day’s clip, once per day', () => {
    const { repos, game } = setup();
    assert.equal(game.onDayShared('2026-10-14', now), true);
    assert.equal(repos.getGame().xp, 100);
    assert.equal(game.onDayShared('2026-10-14', now), false);
    assert.equal(repos.getGame().xp, 100);
  });

  it('pays only for yesterday or today, so old days can’t be farmed', () => {
    const { repos, game } = setup();
    for (const date of ['2026-10-13', '2026-10-16', '2025-10-14', 'yesterday', '']) assert.equal(game.onDayShared(date, now), false, date);
    assert.equal(repos.getGame().xp, 0);
    assert.equal(game.onDayShared('2026-10-15', now), true);
  });
});
