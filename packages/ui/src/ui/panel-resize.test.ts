import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  CHAT_SIZE, CLASSIC_CHAT_SIZE, CLASSIC_SIDE_SIZE, CLASSIC_SIDE_SPLIT_SIZE, CLASSIC_SPLIT_SIZE, DIFF_SIDE_SIZE, IDEAS_SIZE, MAX_WIDTH, MIN_WIDTH, WIDTH_KEY,
  clampWidth, forgetWidth, resetSplitWidth, keptWidth, loadWidth, saveWidth, widthBeside, widthToKeep,
} from './panel-resize.js';

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('clampWidth', () => {
  it('keeps today’s width as the floor and double it as the ceiling', () => {
    assert.equal(MAX_WIDTH, MIN_WIDTH * 2);
    assert.equal(clampWidth(100), MIN_WIDTH);
    assert.equal(clampWidth(5000), MAX_WIDTH);
    assert.equal(clampWidth(700.4), 700);
  });

  it('falls back to the floor for nonsense', () => {
    assert.equal(clampWidth(Number.NaN), MIN_WIDTH);
    assert.equal(clampWidth(Number.POSITIVE_INFINITY), MIN_WIDTH);
  });
});

describe('loadWidth / saveWidth', () => {
  it('round-trips a saved width', () => {
    const store = memoryStore();
    saveWidth(800, store);
    assert.equal(store.data.get(WIDTH_KEY), '800');
    assert.equal(loadWidth(store), 800);
  });

  it('clamps what it saves and what it reads', () => {
    const store = memoryStore({ [WIDTH_KEY]: '9999' });
    assert.equal(loadWidth(store), MAX_WIDTH);
    saveWidth(1, store);
    assert.equal(store.data.get(WIDTH_KEY), String(MIN_WIDTH));
  });

  it('uses the floor when nothing or junk is saved', () => {
    assert.equal(loadWidth(memoryStore()), MIN_WIDTH);
    assert.equal(loadWidth(memoryStore({ [WIDTH_KEY]: 'wide' })), MIN_WIDTH);
    assert.equal(loadWidth(undefined), MIN_WIDTH);
  });

  it('survives storage that throws', () => {
    const broken = {
      getItem: () => { throw new Error('denied'); },
      setItem: () => { throw new Error('denied'); },
    };
    assert.equal(loadWidth(broken), MIN_WIDTH);
    assert.doesNotThrow(() => saveWidth(700, broken));
  });
});

describe('the Ideas panel width', () => {
  it('is remembered under its own name, apart from the chat panel', () => {
    const store = memoryStore({ [WIDTH_KEY]: '900' });
    saveWidth(640, store, IDEAS_SIZE);
    assert.equal(store.data.get('ideasPanelWidth'), '640');
    assert.equal(loadWidth(store, IDEAS_SIZE), 640);
    assert.equal(loadWidth(store), 900, 'the chat panel keeps its own');
  });

  it("starts at today's 400px and goes to twice that, on its right edge", () => {
    assert.equal(IDEAS_SIZE.edge, 'right');
    assert.equal(loadWidth(memoryStore(), IDEAS_SIZE), 400);
    assert.equal(loadWidth(memoryStore({ ideasPanelWidth: '5000' }), IDEAS_SIZE), 800);
    const store = memoryStore();
    saveWidth(100, store, IDEAS_SIZE);
    assert.equal(store.data.get('ideasPanelWidth'), '400');
  });
});

describe('the chat beside the Classic view’s list', () => {
  it('is kept under its own name and set in its own property, apart from the Office view’s', () => {
    const store = memoryStore({ [WIDTH_KEY]: '900' });
    saveWidth(700, store, CLASSIC_CHAT_SIZE);
    assert.equal(store.data.get('classicChatWidth'), '700');
    assert.equal(keptWidth(store, CLASSIC_CHAT_SIZE), 700);
    assert.equal(loadWidth(store), 900, 'the Office view keeps its own');
    assert.equal(CLASSIC_CHAT_SIZE.prop, '--classic-width');
    assert.equal(CHAT_SIZE.prop, undefined, 'which sets --panel-width');
  });

  it('fills its room until it is dragged, as narrow as the chat goes elsewhere and with no ceiling but that room', () => {
    assert.equal(CLASSIC_CHAT_SIZE.fills, true);
    assert.equal(keptWidth(memoryStore(), CLASSIC_CHAT_SIZE), null);
    assert.equal(keptWidth(memoryStore({ classicChatWidth: '3000' }), CLASSIC_CHAT_SIZE), 3000);
    assert.equal(keptWidth(memoryStore({ classicChatWidth: '100' }), CLASSIC_CHAT_SIZE), MIN_WIDTH);
  });

  it('keeps what it is dragged to within its room', () => {
    assert.equal(widthToKeep(CLASSIC_CHAT_SIZE, 700, 700), 700);
  });

  it('fills again when asked for more than its room, or double-clicked, and forgets the width', () => {
    assert.equal(widthToKeep(CLASSIC_CHAT_SIZE, 1300, 1116), null, 'held back at 1116 by its room');
    assert.equal(widthToKeep(CLASSIC_CHAT_SIZE, null, 1116), null, 'double-clicked');
    const store = memoryStore({ classicChatWidth: '700', [WIDTH_KEY]: '900' });
    forgetWidth(store, CLASSIC_CHAT_SIZE);
    assert.equal(keptWidth(store, CLASSIC_CHAT_SIZE), null);
    assert.equal(loadWidth(store), 900, 'the Office view’s is left alone');
  });

  it('leaves a panel that does not fill at the width it was asked for, held back or not', () => {
    assert.equal(widthToKeep(CHAT_SIZE, MAX_WIDTH, 876), MAX_WIDTH);
    assert.equal(widthToKeep(IDEAS_SIZE, 640, 640), 640);
  });
});

describe('the chat beside a diff or a preview in the Classic view', () => {
  it('is kept under its own name and property, leaving the chat’s own width for when they close', () => {
    const store = memoryStore({ classicChatWidth: '716' });
    saveWidth(724, store, CLASSIC_SPLIT_SIZE);
    assert.equal(store.data.get('classicSplitWidth'), '724');
    assert.equal(keptWidth(store, CLASSIC_CHAT_SIZE), 716);
    assert.equal(CLASSIC_SPLIT_SIZE.prop, '--classic-split');
  });

  it('is pinned beside the left panels, with its grip on its right edge, set on #app for the panel on its right to read, and 400px at least', () => {
    assert.equal(CLASSIC_SPLIT_SIZE.edge, 'right');
    assert.equal(CLASSIC_SPLIT_SIZE.shared, true);
    assert.equal(CLASSIC_SPLIT_SIZE.min, 400);
    assert.equal(loadWidth(memoryStore({ classicSplitWidth: '100' }), CLASSIC_SPLIT_SIZE), 400);
  });

  it('leaves its CSS the even split until it is dragged, and goes back to it on a double-click', () => {
    assert.equal(CLASSIC_SPLIT_SIZE.cssSized, true);
    assert.equal(keptWidth(memoryStore(), CLASSIC_SPLIT_SIZE), null);
    assert.equal(widthToKeep(CLASSIC_SPLIT_SIZE, null, 724), null);
  });

  it('keeps what it was dragged to even when its room holds it back, as its CSS does not fill that room', () => {
    assert.equal(CLASSIC_SPLIT_SIZE.fills, undefined);
    assert.equal(widthToKeep(CLASSIC_SPLIT_SIZE, 1300, 964), 1300);
  });
});

describe('resetting the chat’s width beside a diff, the files or a preview', () => {
  it('drops the dragged width from #app and the store, leaving the chat’s own', () => {
    const store = memoryStore({ classicSplitWidth: '900', classicChatWidth: '700' });
    const style = new Map([['--classic-split', '900px'], ['--classic-width', '700px']]);
    const app = { style: { removeProperty: (k: string) => void style.delete(k) } } as unknown as HTMLElement;
    resetSplitWidth(app, store);
    assert.equal(keptWidth(store, CLASSIC_SPLIT_SIZE), null);
    assert.equal(style.has('--classic-split'), false);
    assert.equal(keptWidth(store, CLASSIC_CHAT_SIZE), 700);
    assert.equal(style.get('--classic-width'), '700px');
  });
});

describe('the panels on the Classic view’s left', () => {
  it('share one width, kept under its own name, apart from the Ideas panel’s over the room', () => {
    const store = memoryStore({ ideasPanelWidth: '640' });
    saveWidth(360, store, CLASSIC_SIDE_SIZE);
    assert.equal(store.data.get('classicSideWidth'), '360');
    assert.equal(keptWidth(store, CLASSIC_SIDE_SIZE), 360);
    assert.equal(loadWidth(store, IDEAS_SIZE), 640, 'the Ideas panel keeps its own');
    assert.equal(CLASSIC_SIDE_SIZE.prop, '--classic-side');
    assert.equal(CLASSIC_SIDE_SIZE.shared, true, 'set on #app, for all four to read');
  });

  it('go from 200px to 400px, from a grip on their right edge', () => {
    assert.equal(CLASSIC_SIDE_SIZE.edge, 'right');
    assert.equal(keptWidth(memoryStore({ classicSideWidth: '100' }), CLASSIC_SIDE_SIZE), 200);
    const store = memoryStore();
    saveWidth(900, store, CLASSIC_SIDE_SIZE);
    assert.equal(keptWidth(store, CLASSIC_SIDE_SIZE), 400, 'no wider than 400px, whatever an earlier version kept');
  });

  it('keep their own widths until dragged, and go back to them on a double-click', () => {
    assert.equal(CLASSIC_SIDE_SIZE.cssSized, true);
    assert.equal(keptWidth(memoryStore(), CLASSIC_SIDE_SIZE), null);
    assert.equal(widthToKeep(CLASSIC_SIDE_SIZE, null, 400), null);
    assert.equal(widthToKeep(CLASSIC_SIDE_SIZE, 600, 600), 600);
  });
});

describe('the panels on the Classic view’s left beside a diff, the files or a preview', () => {
  it('share a width of their own there, kept under its own name and set on #app, apart from theirs with none open', () => {
    const store = memoryStore({ classicSideWidth: '260' });
    saveWidth(340, store, CLASSIC_SIDE_SPLIT_SIZE);
    assert.equal(store.data.get('classicSideSplitWidth'), '340');
    assert.equal(keptWidth(store, CLASSIC_SIDE_SIZE), 260, 'theirs with none open is left alone');
    assert.equal(CLASSIC_SIDE_SPLIT_SIZE.prop, '--classic-side-split');
    assert.equal(CLASSIC_SIDE_SPLIT_SIZE.shared, true);
    assert.equal(CLASSIC_SIDE_SPLIT_SIZE.edge, 'right');
  });

  it('keep the width they had beside the chat until dragged, and go back to it on a double-click', () => {
    assert.equal(CLASSIC_SIDE_SPLIT_SIZE.cssSized, true);
    assert.equal(keptWidth(memoryStore(), CLASSIC_SIDE_SPLIT_SIZE), null);
    assert.equal(widthToKeep(CLASSIC_SIDE_SPLIT_SIZE, null, 520), null);
    assert.equal(keptWidth(memoryStore({ classicSideSplitWidth: '100' }), CLASSIC_SIDE_SPLIT_SIZE), 200);
  });

  it('take their room from the chat’s width beside the diff, so the diff stays put', () => {
    assert.deepEqual(CLASSIC_SIDE_SPLIT_SIZE.takesFrom, { id: 'agentPanel', size: CLASSIC_SPLIT_SIZE });
  });
});

describe('widthBeside', () => {
  it('gives a panel what it asks for while the one it takes from keeps its floor', () => {
    assert.equal(widthBeside(600, 500, 700, 400), 600);
    assert.equal(widthBeside(300, 500, 700, 400), 300, 'narrower is always fine');
  });

  it('stops where the other is at its floor', () => {
    assert.equal(widthBeside(1200, 500, 700, 400), 800);
    assert.equal(widthBeside(801, 500, 700, 400), 800);
  });
});

describe('keptWidth', () => {
  it('is null with nothing kept, or storage that throws, where loadWidth falls back to the floor', () => {
    assert.equal(keptWidth(memoryStore()), null);
    assert.equal(keptWidth(undefined), null);
    assert.equal(keptWidth({ getItem: () => { throw new Error('denied'); }, setItem: () => {} }), null);
    assert.equal(keptWidth(memoryStore({ [WIDTH_KEY]: '800' })), 800);
  });

  it('survives storage that throws when forgetting', () => {
    assert.doesNotThrow(() => forgetWidth({ removeItem: () => { throw new Error('denied'); } }, CLASSIC_CHAT_SIZE));
  });
});

describe('the file list and tree beside a diff', () => {
  it('is kept under its own name and property, from 200px, on its right edge', () => {
    const store = memoryStore();
    saveWidth(320, store, DIFF_SIDE_SIZE);
    assert.equal(keptWidth(store, DIFF_SIDE_SIZE), 320);
    assert.equal(store.getItem(WIDTH_KEY), null);
    assert.equal(DIFF_SIDE_SIZE.key, 'diffSideWidth');
    assert.equal(DIFF_SIDE_SIZE.prop, '--diff-side');
    assert.equal(DIFF_SIDE_SIZE.edge, 'right');
  });
  it('holds a saved width to its 200px floor and leaves its CSS the 260px until dragged', () => {
    const store = memoryStore();
    assert.equal(keptWidth(store, DIFF_SIDE_SIZE), null);
    saveWidth(50, store, DIFF_SIDE_SIZE);
    assert.equal(keptWidth(store, DIFF_SIDE_SIZE), 200);
  });
});
