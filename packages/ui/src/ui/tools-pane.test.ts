import assert from 'node:assert/strict';
import test from 'node:test';
import { paneShown, tileBlocked, tilesShown } from './tools-pane.js';

const chat = { beside: true, chat: true, tool: false, hidden: false };

test('the tiles show beside a chat while no tool is open', () => {
  assert.equal(tilesShown(chat), true);
  assert.equal(tilesShown({ ...chat, tool: true }), false, 'the tool takes their place');
  assert.equal(tilesShown({ ...chat, hidden: true }), false, 'hidden by the person');
});

test('there is no right pane on Home, on another view or in a narrow window', () => {
  for (const place of [{ ...chat, chat: false }, { ...chat, beside: false }, { ...chat, chat: false, tool: true }]) {
    assert.equal(tilesShown(place), false);
    assert.equal(paneShown(place), false);
  }
});

test('the pane shows as its tiles, or as the tool open in their place even when it was hidden', () => {
  assert.equal(paneShown(chat), true);
  assert.equal(paneShown({ ...chat, tool: true }), true);
  assert.equal(paneShown({ ...chat, tool: true, hidden: true }), true);
  assert.equal(paneShown({ ...chat, hidden: true }), false);
});

test('a tile says why its tool cannot open', () => {
  assert.equal(tileBlocked({ hidden: false, disabled: false, title: 'Preview' }, 'No preview'), null);
  assert.equal(tileBlocked({ hidden: true, disabled: false, title: 'Preview' }, 'No preview'), 'No preview');
  assert.equal(tileBlocked({ hidden: false, disabled: true, title: 'No worktree yet' }, 'This worker has left'), 'No worktree yet');
});
