import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Message } from '../protocol.js';
import { findHandoff, handoffNote, recapNote } from './handoff.js';

const message = (role: Message['role'], text: string): Message => ({ id: 0, agentId: 'a-ada', conversationId: 1, role, text, createdAt: '' });

describe('a recap of the old chat', () => {
  it('keeps what the user and the worker said, in order, and leaves out tools and briefs', () => {
    const recap = recapNote([message('brief', 'the ticket'), message('you', 'Go'), message('tool', 'ls'), message('agent', 'Went')], 'codex', 'Ada', 'Out of credits.');
    assert.equal(recap, 'Recap of the last chat with Codex. It could not write a handoff: Out of credits.\n\nUser: Go\n\nAda: Went');
  });

  it('keeps the newest messages when there is too much, and says so', () => {
    const long = Array.from({ length: 10 }, (_, i) => message('you', `${i} ${'x'.repeat(1400)}`));
    const recap = recapNote(long, 'claude', 'Ada', 'it crashed')!;
    assert.match(recap, /Earlier messages are left out\./);
    assert.match(recap, /User: 9 x+$/);
    assert.doesNotMatch(recap, /User: 0 /);
  });

  it('is nothing when nothing was said', () => {
    assert.equal(recapNote([message('tool', 'ls')], 'claude', 'Ada', 'x'), null);
  });
});

describe('finding the handoff in a new chat', () => {
  it('finds the handoff or the recap, and nothing else', () => {
    assert.equal(findHandoff([message('brief', handoffNote('acp', 'Done.')), message('brief', 'Carry on')]), 'Handoff from Cursor:\n\nDone.');
    assert.equal(findHandoff([message('brief', 'Carry on')]), null);
    // The user typing the same words is not a handoff.
    assert.equal(findHandoff([message('you', 'Handoff from Cursor: hi')]), null);
  });
});
