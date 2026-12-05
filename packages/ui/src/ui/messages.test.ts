import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { downloadedNote, messageSnippet } from './messages.js';

describe('message snippet', () => {
  it('keeps a short body as it is', () => {
    assert.equal(messageSnippet('Your skill was shared.'), 'Your skill was shared.');
  });

  it('cuts a long body at 100 characters', () => {
    const snippet = messageSnippet('a'.repeat(150));
    assert.equal(snippet, 'a'.repeat(100) + '…');
  });

  it('folds line breaks onto one line', () => {
    assert.equal(messageSnippet('Hello\n\nthere  friend '), 'Hello there friend');
  });

  it('shows the text of an HTML body, not its tags', () => {
    assert.equal(
      messageSnippet('<h1>News</h1><p>Hello &amp; <strong>welcome</strong>!</p><script>alert(1)</script><style>p{color:red}</style>', 'html'),
      'News Hello & welcome!',
    );
    assert.equal(messageSnippet('<img src=x onerror="alert(1)"><!-- note -->Hi', 'html'), 'Hi');
  });

  it('leaves tags in a plain-text body as written', () => {
    assert.equal(messageSnippet('Use <b> for bold'), 'Use <b> for bold');
  });
});

describe('downloaded note', () => {
  it('tells where a downloaded agent shows up', () => {
    const note = downloadedNote('agent');
    assert.match(note, /Settings → Toolkit → Agents/);
    assert.match(note, /agent when you hire a worker/);
  });

  it('tells where a downloaded skill shows up', () => {
    const note = downloadedNote('skill');
    assert.match(note, /Settings → Toolkit → Skills/);
    assert.match(note, /every worker can use it/);
  });
});
