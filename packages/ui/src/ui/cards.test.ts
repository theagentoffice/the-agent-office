import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import type { Agent } from '@shared';
import { cardGroups, cardLine, chatSpace, deskLabel, nextView } from './cards.js';
import { nestedOrder } from './workers.js';

describe('the desk on a worker card', () => {
  it('counts desks from one', () => {
    assert.equal(deskLabel({ builtInPam: false, deskIndex: 0 }), 'Desk 1');
  });

  it('is reception for Pam and none for a reviewer', () => {
    assert.equal(deskLabel({ builtInPam: true, deskIndex: -1 }), 'Reception');
    assert.equal(deskLabel({ builtInPam: false, deskIndex: -1 }), 'Reviewer');
  });

  it('says whom a reviewer reviews', () => {
    const agents = [{ id: 'a-ava', name: 'Ava' }];
    assert.equal(deskLabel({ builtInPam: false, deskIndex: -1, reviewingId: 'a-ava' }, agents), 'Reviewing Ava');
  });

  it('says who a helper helps, and how', () => {
    const agents = [{ id: 'a-ava', name: 'Ava' }];
    assert.equal(deskLabel({ builtInPam: false, deskIndex: -1, helpingId: 'a-ava', helperMode: 'split' }, agents), 'Helping Ava · Split');
    assert.equal(deskLabel({ builtInPam: false, deskIndex: -1, helpingId: 'a-ava', helperMode: 'verify' }, agents), 'Helping Ava · Verify');
  });
});

describe('the stacks that lay reviewers over their worker', () => {
  const agent = (id: string, deskIndex: number, reviewingId: string | null = null) => ({ id, deskIndex, reviewingId, builtInPam: false }) as Agent;
  const helper = (id: string, helpingId: string) => ({ id, deskIndex: -1, reviewingId: null, helpingId, builtInPam: false }) as Agent;
  const groups = (agents: Agent[]) => cardGroups(nestedOrder(agents)).map((g) => g.map((a) => a.id));

  it('puts a worker and its reviewer in one stack, the worker underneath', () => {
    assert.deepEqual(groups([agent('rex', -1, 'ada'), agent('ada', 0), agent('bob', 1)]), [['ada', 'rex'], ['bob']]);
  });

  it('stacks two reviewers over the same worker', () => {
    assert.deepEqual(groups([agent('rex', -1, 'ada'), agent('ada', 0), agent('rio', -1, 'ada')]), [['ada', 'rex', 'rio']]);
  });

  it('leaves a reviewer whose worker is not here on its own', () => {
    assert.deepEqual(groups([agent('rex', -1, 'ada'), agent('bob', 0)]), [['bob'], ['rex']]);
  });

  it('leaves workers with no reviewer, and helpers, unframed', () => {
    assert.deepEqual(groups([helper('hal', 'ada'), agent('ada', 0), agent('bob', 1)]), [['ada'], ['hal'], ['bob']]);
  });

  it('overlaps its cards in one slot, and brings the hovered or focused one to the front', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    assert.match(css, /^\.wstack > \.wcard \{[^}]*grid-area: 1 \/ 1;/m);
    assert.match(css, /^\.wstack > \.wcard:is\(:hover, :focus-visible\) \{ z-index: 1; \}/m);
  });
});

describe('the view shortcut', () => {
  it('steps from the office to the cards, to Classic, and round to the office', () => {
    assert.equal(nextView('office'), 'cards');
    assert.equal(nextView('cards'), 'classic');
    assert.equal(nextView('classic'), 'office');
  });
});

describe('the line on a worker card', () => {
  it('is what an idle worker last said, and the bubble of a busy one', () => {
    assert.equal(cardLine({ status: 'idle' }, 'Opened the PR', 'At my desk'), 'Opened the PR');
    assert.equal(cardLine({ status: 'working' }, 'Opened the PR', 'Running the tests'), 'Running the tests');
  });

  it('is the bubble of an idle worker who has said nothing', () => {
    assert.equal(cardLine({ status: 'idle' }, '', 'At my desk'), 'At my desk');
  });
});

describe('the room the cards leave for the chat', () => {
  it('is the panel width plus its inset while the chat is open', () => {
    assert.equal(chatSpace(520, false), '532px');
  });

  it('is nothing while the chat is closed', () => {
    assert.equal(chatSpace(0, true), '0px');
    assert.equal(chatSpace(520, true), '0px');
  });

  it('scrolls through full-size cards instead of shrinking them to fit', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    assert.match(css, /^\.cards \{[^}]*grid-auto-rows: max-content;/m);
  });
});
