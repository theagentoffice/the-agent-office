import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { insertCommand, matchCommands, slashQuery } from './slash-menu.js';

const command = (name: string) => ({ name, description: '', hint: null });

describe('slashQuery', () => {
  const at = (text: string, cursor = text.length) => slashQuery(text, cursor);

  it('is the name typed after a leading slash', () => {
    assert.deepEqual(at('/'), { query: '', start: 0 });
    assert.deepEqual(at('/Rev'), { query: 'rev', start: 0 });
  });

  it('is the name typed after a slash mid-sentence', () => {
    assert.deepEqual(at('look at /rev'), { query: 'rev', start: 8 });
    assert.deepEqual(at('look at /rev and more', 12), { query: 'rev', start: 8 });
    assert.deepEqual(at('first line\n/rev'), { query: 'rev', start: 11 });
  });

  it('is null once the name is done, or the slash is part of a path or URL', () => {
    assert.equal(at('/review 12'), null);
    assert.equal(at('src/foo'), null);
    assert.equal(at('see http://example.com/a'), null);
    assert.equal(at(''), null);
  });

  it('is null when the cursor is before the slash or inside the name', () => {
    assert.equal(at('look at /rev', 5), null);
    assert.equal(at('look at /review', 11), null);
  });
});

describe('insertCommand', () => {
  it('fills in a leading command', () => {
    assert.deepEqual(insertCommand('/rev', 0, 4, 'review'), { text: '/review ', cursor: 8 });
  });

  it('keeps the text on both sides of a command picked mid-sentence', () => {
    assert.deepEqual(insertCommand('please run /rev on this', 11, 15, 'review'), {
      text: 'please run /review on this',
      cursor: 19,
    });
  });
});

describe('matchCommands', () => {
  const commands = ['compact', 'pr-review', 'review', 'release-notes'].map(command);

  it('lists everything for a bare slash, by name', () => {
    assert.deepEqual(matchCommands(commands, '').map((c) => c.name), ['compact', 'pr-review', 'release-notes', 'review']);
  });

  it('puts names starting with the query before names containing it', () => {
    assert.deepEqual(matchCommands(commands, 're').map((c) => c.name), ['release-notes', 'review', 'pr-review']);
  });

  it('is empty when nothing matches', () => {
    assert.deepEqual(matchCommands(commands, 'zzz'), []);
  });
});
