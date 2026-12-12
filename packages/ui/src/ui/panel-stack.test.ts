import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CLOSES, onTop, stackOrder } from './panel-stack.js';

describe('stackOrder (ASK-121)', () => {
  it('puts a panel that opens last, over the ones already open', () => {
    assert.deepEqual(stackOrder(['workersPanel'], ['workersPanel', 'previewPanel']), ['workersPanel', 'previewPanel']);
    assert.deepEqual(stackOrder(['previewPanel'], ['workersPanel', 'previewPanel']), ['previewPanel', 'workersPanel']);
  });

  it('drops a panel that closes, leaving the one under it', () => {
    assert.deepEqual(stackOrder(['workersPanel', 'previewPanel'], ['workersPanel']), ['workersPanel']);
    assert.deepEqual(stackOrder(['previewPanel', 'workersPanel'], ['previewPanel']), ['previewPanel']);
  });

  it('puts Files over Hire when Hire takes the place of Workers under it', () => {
    assert.deepEqual(stackOrder(['workersPanel', 'diffPanel'], ['ticketPanel', 'diffPanel']), ['diffPanel', 'ticketPanel']);
  });
});

describe('onTop (ASK-121)', () => {
  it('raises the last opened only while another is open under it', () => {
    assert.equal(onTop(['workersPanel', 'previewPanel']), 'previewPanel');
    assert.equal(onTop(['diffPanel', 'messagesPanel']), 'messagesPanel');
    assert.equal(onTop(['workersPanel']), null);
    assert.equal(onTop([]), null);
  });

  it('draws the raised panel over the others, which stay over the chat in the chat layout', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    assert.match(css, /^\.panel\.on-top \{ z-index: 2; \}/m);
    assert.match(css, /^#app:not\(\[data-view='classic'\]\) #messagesPanel\.on-top \{ z-index: auto; \}/m, 'Messages stays under the chat beside it in the room');
    assert.match(css, /^#app\[data-view='classic'\] :is\(#ticketPanel, #workersPanel, #goalsPanel, #messagesPanel, #ideasPanel\) \{[^}]*z-index: 1;/m);
  });
});

describe('CLOSES (ASK-121)', () => {
  it('closes each stacked panel, so Esc can take the one on top', () => {
    assert.deepEqual(Object.keys(CLOSES), ['ticketPanel', 'workersPanel', 'goalsPanel', 'messagesPanel', 'ideasPanel', 'diffPanel', 'previewPanel', 'terminalPanel']);
    assert.deepEqual(CLOSES.workersPanel, { workersOpen: false });
    assert.deepEqual(CLOSES.diffPanel, { diffOpen: false });
    assert.deepEqual(CLOSES.previewPanel, { previewOpen: false });
    assert.deepEqual(CLOSES.terminalPanel, { terminalOpen: false });
  });
});
