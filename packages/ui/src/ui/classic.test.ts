import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { afterHire, heldChatWidth } from './classic.js';
import { CLASSIC_CHAT_SIZE, CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE, CLASSIC_SPLIT_SIZE } from './panel-resize.js';

describe('the Classic view page', () => {
  const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
  const PANELS = ':is(#ticketPanel, #workersPanel, #goalsPanel, #messagesPanel, #ideasPanel)';

  it('shows no room, no room controls and no speech bubbles', () => {
    assert.match(css, /^#app:is\(\[data-view='cards'\], \[data-view='classic'\]\) :is\(#stage, #bubbles, \.zoom, \.turn\) \{ display: none; \}/m);
  });

  it('docks the chat on the right, as wide as its grip is dragged or else filling its room, with its close', () => {
    assert.match(css, /^#app\[data-view='classic'\] :is\(#agentPanel, #classicEmpty\) \{[^}]*width: var\(--classic-width, 100%\);[^}]*max-width: var\(--chat-room\);/m);
    assert.equal(CLASSIC_CHAT_SIZE.prop, '--classic-width', 'the property its grip sets');
    assert.doesNotMatch(css, /#app\[data-view='classic'\][^{]*#closeAgent/, 'its close shows');
    assert.doesNotMatch(css, /#app\[data-view='classic'\][^{]*#agentResize[^{]*\{[^}]*display: none/, 'its grip shows');
  });

  it('has no list of workers of its own: Workers is where a chat is opened, and the chat can fill the width', () => {
    assert.doesNotMatch(css, /\.(sidebar|side-row|side-card)\b/);
    assert.match(css, /^#app\[data-view='classic'\] \{[^}]*--chat-room: calc\(100% - 24px\);/m);
    assert.match(css, /^\.classic-empty \{[^}]*right: 12px;/m);
    assert.ok(css.includes("#app[data-view='classic'] :is(#agentPanel, #classicEmpty) { left: auto; width: var(--classic-width, 100%); max-width: var(--chat-room); }"), 'sized as the chat is');
  });

  it('keeps Filter and Sort two equal halves that shrink with the pane, whatever sort is picked', () => {
    assert.match(css, /^\.filter-line \{[^}]*grid-template-columns: repeat\(2, minmax\(0, 1fr\)\);/m);
    assert.match(css, /^\.filter-line \.filter-menu \{ position: static; min-width: 0; \}/m);
    assert.match(css, /^\.filter-line \.filter-btn \{[^}]*min-width: 0; overflow: hidden;/m);
    assert.match(css, /^\.filter-line \.sort-name \{[^}]*text-overflow: ellipsis;/m);
  });

  it('centres Home in the chat\'s place, up to 880px wide', () => {
    assert.match(css, /^\.classic-empty \.home \{ max-width: 880px; margin: 0 auto; \}/m);
  });

  it('takes the panels that open on the left up to the chat, so its grip moves the line between them', () => {
    assert.match(css, /#app\[data-view='classic'\]:has\(:is\(#agentPanel, #classicEmpty\):not\(\[hidden\]\)\) :is\(#ticketPanel, #workersPanel, #goalsPanel, #messagesPanel, #ideasPanel\) \{\s*right: calc\(var\(--chat-space, 0px\) \+ 12px\); width: auto;/);
  });

  it('gives the panels on the left, with no chat, the width their grip shares, and that grip on this view alone', () => {
    assert.match(css, /^#app\[data-view='classic'\] :is\(#ticketPanel, #workersPanel, #goalsPanel, #messagesPanel, #ideasPanel\) \{[^}]*width: var\(--classic-side, var\(--panel-width, 400px\)\);/m);
    assert.equal(CLASSIC_SIDE_SIZE.prop, '--classic-side', 'the property their grip sets');
    assert.match(css, /^#app:not\(\[data-view='classic'\]\) \.side-resize,$/m);
    assert.ok(css.includes("#app[data-view='classic']:has(:is(#agentPanel, #classicEmpty):not([hidden])) :is(.side-resize, #ideasResize) { display: none; }"), 'beside the chat, its grip moves the line instead');
  });

  it('makes room beside the chat for any panel that opens on the left, rather than covering it', () => {
    const room = `#app[data-view='classic']:has(${PANELS}:not([hidden])) { --chat-room: calc(100% - 236px); }`;
    assert.ok(css.includes(room), 'the chat leaves a panel 200px at least');
  });

  it('opens a diff or a preview right of the chat, with half the room beside the left panels, or what the grip leaves it', () => {
    const open = "#app[data-view='classic']:has(:is(#diffPanel, #previewPanel, #terminalPanel, #toolsPanel):not([hidden]))";
    assert.ok(css.includes(`${open} #agentPanel {\n    left: var(--side-left); right: auto;`), 'the chat beside the left panels');
    assert.match(css, /--split-chat: clamp\(400px, var\(--classic-split, var\(--split-room\) \* 0\.5\), var\(--split-room\) - 400px\);/, 'half for the chat, each 400px at least');
    assert.match(css, /^ {2}#app\[data-view='classic'\] :is\(#diffPanel, #previewPanel, #terminalPanel, #toolsPanel\) \{\s*left: calc\(var\(--side-left\) \+ var\(--split-chat\) \+ 12px - var\(--split-cover\)\); right: 12px !important;/m, 'the diff on the right');
    assert.ok(css.includes(`${open} #agentResize { left: auto; right: 0; }`), 'the grip between the chat and the diff');
    assert.equal(CLASSIC_SPLIT_SIZE.prop, '--classic-split', 'the property the grip sets beside them');
    assert.equal(CLASSIC_SPLIT_SIZE.edge, 'right');
    assert.notEqual(CLASSIC_SPLIT_SIZE.key, CLASSIC_CHAT_SIZE.key);
  });

  it('holds the panels on the left to the width they had while a diff or a preview is open, or what their grip sets there', () => {
    const open = "#app[data-view='classic']:has(:is(#diffPanel, #previewPanel, #terminalPanel, #toolsPanel):not([hidden]))";
    assert.ok(css.includes(`${open} ${PANELS} {\n    right: auto; width: var(--classic-side-split, var(--side-width, var(--classic-side, var(--panel-width, 400px))));`));
    assert.equal(CLASSIC_SIDE_SPLIT_SIZE.prop, '--classic-side-split', 'the property their grip sets');
  });

  it('shows the grip of the panel on the left beside a diff or a preview, though the chat is open', () => {
    const open = "#app[data-view='classic']:has(:is(#diffPanel, #previewPanel, #terminalPanel, #toolsPanel):not([hidden]))";
    const hidden = css.indexOf("#app[data-view='classic']:has(:is(#agentPanel, #classicEmpty):not([hidden])) :is(.side-resize, #ideasResize) { display: none; }");
    const shown = css.indexOf(`${open} :is(.side-resize, #ideasResize) { display: block; }`);
    assert.ok(hidden >= 0 && shown > hidden, 'after the rule that hides it beside the chat, which it outweighs no more');
  });

  it('places the chat and the diff right of the width the grip sets, in both styles', () => {
    assert.ok(css.includes('--side-left: calc(var(--classic-side-split, var(--side-width, var(--classic-side, 400px))) + 24px);'));
    assert.ok(css.includes('--side-left: var(--classic-side-split, var(--side-width, var(--classic-side, 400px)));'), 'the IDE style, with no gaps');
  });
});

describe('the chat holding the panel beside it to a width', () => {
  it('gives up what the panel is short of, and takes back what it is over', () => {
    assert.equal(heldChatWidth(1364, 400, 541), 1223);
    assert.equal(heldChatWidth(1073, 691, 650), 1114);
    assert.equal(heldChatWidth(900, 500, 500), 900);
  });
});

describe('what a hire leaves open', () => {
  it('opens Workers in Classic when the chat can sit beside it', () => {
    assert.deepEqual(afterHire('classic', 1200), { workersOpen: true });
    assert.deepEqual(afterHire('classic', 761), { workersOpen: true });
  });

  it('leaves the room view and narrow windows as they were', () => {
    assert.deepEqual(afterHire('room', 1200), {});
    assert.deepEqual(afterHire('classic', 760), {});
  });
});
