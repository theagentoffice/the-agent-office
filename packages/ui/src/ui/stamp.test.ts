import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { chatStamp, needsStamp, stamped } from './stamp.js';

// Local times, so the tests read the same in any timezone.
const at = (y: number, mo: number, d: number, h: number, mi: number): string => new Date(y, mo - 1, d, h, mi).toISOString();
const now = new Date(2026, 9, 28, 16, 0);

describe('chatStamp', () => {
  it('says today', () => {
    assert.equal(chatStamp(at(2026, 10, 28, 15, 30), now), 'Today 3:30 PM');
  });

  it('says yesterday', () => {
    assert.equal(chatStamp(at(2026, 10, 27, 15, 45), now), 'Yesterday 3:45 PM');
  });

  it('gives the date further back', () => {
    assert.equal(chatStamp(at(2026, 10, 26, 14, 45), now), '10/26 2:45 PM');
  });

  it('adds the year once it is not this one', () => {
    assert.equal(chatStamp(at(2025, 12, 31, 9, 5), now), '12/31/2025 9:05 AM');
  });

  it('turns over at midnight, not 24 hours back', () => {
    const justAfter = new Date(2026, 9, 28, 0, 5);
    assert.equal(chatStamp(at(2026, 10, 27, 23, 55), justAfter), 'Yesterday 11:55 PM');
    assert.equal(chatStamp(at(2026, 10, 28, 0, 1), justAfter), 'Today 12:01 AM');
  });
});

describe('needsStamp', () => {
  it('stamps the first message', () => {
    assert.equal(needsStamp(null, at(2026, 10, 28, 9, 0)), true);
  });

  it('leaves a 29-minute pause alone', () => {
    assert.equal(needsStamp(at(2026, 10, 28, 9, 0), at(2026, 10, 28, 9, 29)), false);
  });

  it('stamps after 30 minutes', () => {
    assert.equal(needsStamp(at(2026, 10, 28, 9, 0), at(2026, 10, 28, 9, 30)), true);
  });
});

describe('stamped', () => {
  type M = { role: string; createdAt: string; label: string };
  const m = (label: string, role: string, h: number, mi: number): M => ({ label, role, createdAt: at(2026, 10, 28, h, mi) });
  const shown = (x: M): boolean => x.role !== 'brief';
  const over = (chat: M[]): string[] => [...stamped(chat, shown)].map((x) => x.label);

  it('keeps the agent reply with your message, however long the turn took', () => {
    const chat = [m('ask', 'you', 9, 0), m('step', 'tool', 9, 40), m('out', 'output', 9, 41), m('reply', 'agent', 10, 30)];
    assert.deepEqual(over(chat), ['ask']);
  });

  it('stamps your message after a pause', () => {
    const chat = [m('ask', 'you', 9, 0), m('reply', 'agent', 9, 5), m('again', 'you', 9, 40)];
    assert.deepEqual(over(chat), ['ask', 'again']);
  });

  it('stamps a message the agent sends outside a turn after a pause', () => {
    const chat = [m('ask', 'you', 9, 0), m('reply', 'agent', 9, 5), m('note', 'agent', 9, 50)];
    assert.deepEqual(over(chat), ['ask', 'note']);
  });

  it('stamps your messages sent close together but not the replies between them', () => {
    const chat = [m('a', 'you', 9, 0), m('b', 'agent', 9, 20), m('c', 'you', 9, 45), m('d', 'agent', 10, 10)];
    assert.deepEqual(over(chat), ['a', 'c']);
  });

  it('stamps each of two messages you send a minute apart', () => {
    const chat = [m('first', 'you', 9, 0), m('second', 'you', 9, 1)];
    assert.deepEqual(over(chat), ['first', 'second']);
  });

  it('stamps each of two messages you send a minute apart with a reply between', () => {
    const chat = [m('first', 'you', 9, 0), m('reply', 'agent', 9, 0), m('second', 'you', 9, 1)];
    assert.deepEqual(over(chat), ['first', 'second']);
  });

  it('leaves the reply, tool steps and their output alone when your messages are close together', () => {
    const chat = [
      m('first', 'you', 9, 0),
      m('step', 'tool', 9, 0),
      m('out', 'output', 9, 0),
      m('reply', 'agent', 9, 1),
      m('second', 'you', 9, 2),
      m('step2', 'tool', 9, 2),
      m('out2', 'output', 9, 3),
      m('reply2', 'agent', 9, 3),
    ];
    assert.deepEqual(over(chat), ['first', 'second']);
  });

  it('leaves a message the agent sends outside a turn alone within 30 minutes', () => {
    const chat = [m('ask', 'you', 9, 0), m('reply', 'agent', 9, 5), m('note', 'agent', 9, 34)];
    assert.deepEqual(over(chat), ['ask']);
  });

  it('stamps the first shown message of a turn a hidden brief opened, and nothing else in it', () => {
    const chat = [m('brief', 'brief', 9, 0), m('step', 'tool', 9, 1), m('later', 'tool', 9, 45), m('reply', 'agent', 10, 30)];
    assert.deepEqual(over(chat), ['step']);
  });
});
