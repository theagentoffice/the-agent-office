import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Message, MessageRole } from '@shared';
import {
  advance,
  CODE_SKIPPED,
  followsScroll,
  latestReply,
  loadRate,
  nextRate,
  nextReply,
  pieceSpan,
  RATE_KEY,
  readsAloud,
  saveRate,
  sentencesOf,
  speakable,
  speechOutcome,
  spaceReads,
  stillReplying,
  wordAt,
  type Piece,
} from './readout-logic.js';

const msg = (id: number, role: MessageRole, text = `message ${id}`): Message =>
  ({ id, agentId: 'a-ada', conversationId: 1, role, text, createdAt: '2026-11-03T10:00:00Z' }) as Message;

/** The text a span of the spoken text came from, read back out of the pieces. */
function source(pieces: Piece[], start: number, end: number): string {
  const s = speakable(pieces);
  const span = pieceSpan(s, start, end);
  if (!span) return '';
  if (span.from.piece !== span.to.piece) return `${pieces[span.from.piece]}…${pieces[span.to.piece]}`;
  const text = pieces[span.from.piece];
  return text === null || text === undefined ? '[code]' : text.slice(span.from.offset, span.to.offset + 1);
}

describe('what is said', () => {
  it('reads the text as shown, the renderer having dropped code ticks, bold and link addresses', () => {
    // As setRichText leaves "Run `npm test` and see **the PR**." in text nodes.
    assert.equal(speakable(['Run ', 'npm test', ' and see ', 'the PR', '.']).text, 'Run npm test and see the PR.');
  });

  it('says a code block is skipped rather than reading it out', () => {
    const s = speakable(['Here is the fix:\n', null, 'That should do it.']);
    assert.equal(s.text, `Here is the fix:. ${CODE_SKIPPED} That should do it.`);
    assert.equal(s.sentences.length, 3);
  });

  it('drops list markers, quotes, headings and rules, and ends each line with a pause', () => {
    const s = speakable(['Changes\n- one thing\n* another\n1. a third\n> quoted\n---\n## Next\nDone']);
    assert.equal(s.text, 'Changes. one thing. another. a third. quoted. Next. Done');
  });

  it('keeps a line that already ends a sentence as it is, and collapses blank lines and spaces', () => {
    assert.equal(speakable(['First.\n\n\nSecond   one!']).text, 'First. Second one!');
  });

  it('reads a table row as words, not its walls', () => {
    assert.equal(speakable(['| File | Change |']).text, 'File Change');
  });

  it('keeps an ordinary dash, star or number in a sentence', () => {
    assert.equal(speakable(['Use 2 * 3 - 1 for v1.2']).text, 'Use 2 * 3 - 1 for v1.2');
  });
});

describe('where the highlight goes', () => {
  it('maps a sentence back to the text node it came from', () => {
    const pieces: Piece[] = ['Hello there. ', 'npm test', ' passes.'];
    const s = speakable(pieces);
    const [first, second] = s.sentences;
    assert.equal(source(pieces, first!.start, first!.end), 'Hello there.');
    assert.equal(s.text.slice(second!.start, second!.end), 'npm test passes.');
    assert.equal(source(pieces, second!.start, second!.end), 'npm test… passes.');
  });

  it('maps a word inside a node to its exact characters, past dropped list markers', () => {
    const pieces: Piece[] = ['- first item\n- second item'];
    const s = speakable(pieces);
    const at = s.text.indexOf('second');
    assert.equal(source(pieces, at, wordAt(s.text, at).end), 'second');
  });

  it('maps "Code block skipped" to the whole code block', () => {
    const pieces: Piece[] = ['Look:\n', null];
    const s = speakable(pieces);
    const sentence = s.sentences.at(-1)!;
    assert.equal(s.text.slice(sentence.start, sentence.end), CODE_SKIPPED);
    const span = pieceSpan(s, sentence.start, sentence.end);
    assert.deepEqual(span, { from: { piece: 1, offset: -1 }, to: { piece: 1, offset: -1 } });
  });

  it('leaves out the full stops it put in', () => {
    const pieces: Piece[] = ['one\ntwo'];
    const s = speakable(pieces);
    assert.equal(s.text, 'one. two');
    assert.equal(source(pieces, 0, 4), 'one');
  });
});

describe('sentences and words', () => {
  it('splits at full stops, questions and exclamations followed by a space', () => {
    const text = 'Done. Want more? Yes! Version 0.6.43 is out';
    assert.deepEqual(
      sentencesOf(text).map((s) => text.slice(s.start, s.end)),
      ['Done.', 'Want more?', 'Yes!', 'Version 0.6.43 is out'],
    );
  });

  it('takes a word length from the engine when it gives one, or runs to the next space', () => {
    assert.deepEqual(wordAt('read this aloud', 5, 4), { start: 5, end: 9 });
    assert.deepEqual(wordAt('read this aloud', 5), { start: 5, end: 9 });
    assert.deepEqual(wordAt('read this aloud', 10), { start: 10, end: 15 });
  });
});

describe('which messages are read', () => {
  const chat = [
    msg(1, 'you'),
    msg(2, 'agent'),
    msg(3, 'tool'),
    msg(4, 'output'),
    msg(5, 'brief', 'Handoff from Claude Code:\nnotes'),
    msg(6, 'agent', '   '),
    msg(7, 'you'),
    msg(8, 'agent'),
  ];

  it('gets a play button on the worker’s replies only', () => {
    assert.deepEqual(chat.filter(readsAloud).map((m) => m.id), [2, 8]);
  });

  it('goes down the chat from a reply to the next one, past tool steps, output, handoffs and your messages', () => {
    assert.equal(nextReply(chat, 2)?.id, 8);
    assert.equal(nextReply(chat, 8), null);
  });

  it('starts Space from the latest reply', () => {
    assert.equal(latestReply(chat)?.id, 8);
    assert.equal(latestReply([msg(1, 'you')]), null);
  });

  it('moves on to the next reply, waits while the worker is still answering, and stops otherwise', () => {
    assert.deepEqual(advance('a-ada', 2, chat, false), { kind: 'speaking', agentId: 'a-ada', messageId: 8, sentence: 0 });
    assert.deepEqual(advance('a-ada', 8, chat, true), { kind: 'waiting', agentId: 'a-ada', afterId: 8 });
    assert.deepEqual(advance('a-ada', 8, chat, false), { kind: 'idle' });
  });

  it('reads a live reply once it lands', () => {
    const waiting = advance('a-ada', 8, chat, true);
    assert.equal(waiting.kind, 'waiting');
    const landed = [...chat, msg(9, 'tool'), msg(10, 'agent')];
    assert.deepEqual(advance('a-ada', 8, landed, false), { kind: 'speaking', agentId: 'a-ada', messageId: 10, sentence: 0 });
  });

  it('stops when the reply it was on has gone, as with a new chat', () => {
    assert.deepEqual(advance('a-ada', 8, [msg(20, 'agent')], true), { kind: 'idle' });
  });

  it('counts a worker as still answering while it works or streams', () => {
    assert.equal(stillReplying({ status: 'working' }, undefined), true);
    assert.equal(stillReplying({ status: 'starting' }, undefined), true);
    assert.equal(stillReplying({ status: 'idle' }, 'partial'), true);
    assert.equal(stillReplying({ status: 'idle' }, undefined), false);
    assert.equal(stillReplying({ status: 'needs_you' }, ''), false);
  });
});

describe('following the highlight', () => {
  it('stops when you scroll up, even with the highlight still in sight', () => {
    assert.equal(followsScroll(true, true), false);
    assert.equal(followsScroll(true, false), false);
  });

  it('starts again when you scroll back down to it, and not past it', () => {
    assert.equal(followsScroll(false, true), true);
    assert.equal(followsScroll(false, false), false);
  });
});

describe('a speech error', () => {
  it('ends a sentence that was interrupted after it started', () => {
    assert.equal(speechOutcome('interrupted', true, false), 'done');
    assert.equal(speechOutcome('canceled', true, true), 'done');
  });

  it('says a sentence dropped before it started once more, then gives up', () => {
    assert.equal(speechOutcome('interrupted', false, false), 'retry');
    assert.equal(speechOutcome('canceled', false, true), 'failed');
  });

  it('fails on anything else', () => {
    assert.equal(speechOutcome('synthesis-failed', true, false), 'failed');
    assert.equal(speechOutcome('not-allowed', false, false), 'failed');
  });
});

describe('reading speed', () => {
  const memory = (): Pick<Storage, 'getItem' | 'setItem'> & { data: Map<string, string> } => {
    const data = new Map<string, string>();
    return { data, getItem: (k) => data.get(k) ?? null, setItem: (k, v) => void data.set(k, v) };
  };

  it('steps 1×, 1.25×, 1.5×, 2× and back round', () => {
    assert.deepEqual([nextRate(1), nextRate(1.25), nextRate(1.5), nextRate(2)], [1.25, 1.5, 2, 1]);
  });

  it('is saved and read back, and anything else saved reads as 1×', () => {
    const store = memory();
    assert.equal(loadRate(store), 1);
    saveRate(1.5, store);
    assert.equal(store.data.get(RATE_KEY), '1.5');
    assert.equal(loadRate(store), 1.5);
    store.data.set(RATE_KEY, '7');
    assert.equal(loadRate(store), 1);
    assert.equal(loadRate(undefined), 1);
  });
});

describe('Space', () => {
  const space = { key: ' ', shiftKey: false, metaKey: false, ctrlKey: false, altKey: false, repeat: false, isComposing: false, defaultPrevented: false };
  const open = { chatOpen: true, dialogOpen: false };
  const target = (tagName: string, role: string | null = null) => ({ tagName, getAttribute: () => role });

  it('reads or stops in the chat window with nothing focused, or the transcript', () => {
    assert.equal(spaceReads(space, null, open), true);
    assert.equal(spaceReads(space, target('DIV'), open), true);
  });

  it('types a space in the composer and any other text box', () => {
    assert.equal(spaceReads(space, target('TEXTAREA'), open), false);
    assert.equal(spaceReads(space, target('INPUT'), open), false);
    assert.equal(spaceReads(space, { tagName: 'DIV', isContentEditable: true, getAttribute: () => null }, open), false);
    assert.equal(spaceReads(space, target('DIV', 'textbox'), open), false);
  });

  it('presses a focused button or link as usual', () => {
    assert.equal(spaceReads(space, target('BUTTON'), open), false);
    assert.equal(spaceReads(space, target('A'), open), false);
    assert.equal(spaceReads(space, target('SUMMARY'), open), false);
  });

  it('does nothing outside the chat window, under a dialog, held down, or with a modifier', () => {
    assert.equal(spaceReads(space, null, { chatOpen: false, dialogOpen: false }), false);
    assert.equal(spaceReads(space, null, { chatOpen: true, dialogOpen: true }), false);
    assert.equal(spaceReads({ ...space, repeat: true }, null, open), false);
    assert.equal(spaceReads({ ...space, shiftKey: true }, null, open), false);
    assert.equal(spaceReads({ ...space, metaKey: true }, null, open), false);
    assert.equal(spaceReads({ ...space, key: 'Enter' }, null, open), false);
  });
});
