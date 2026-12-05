import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DOCK_MIN, dockHeight, popOutPage } from './preview-popout.js';
import { MAX_TABS } from './preview-tabs.js';

describe('popOutPage (issue #697)', () => {
  it('is null for the office itself, or a worker id that isn’t one', () => {
    assert.equal(popOutPage(''), null);
    assert.equal(popOutPage('?view=cards'), null);
    assert.equal(popOutPage('?popout=../x'), null);
  });

  it('reads whose Preview it is, its tabs in order, the one in front and the app’s address, as the desktop writes them', () => {
    // packages/desktop/src/popout.ts popOutAddress
    const search = '?popout=a-1&tab=http%3A%2F%2Flocalhost%3A5173%2F&tab=https%3A%2F%2Fexample.com%2Fsign-in%3Fx%3D1&current=1&app=http%3A%2F%2Flocalhost%3A5173%2F';
    assert.deepEqual(popOutPage(search), {
      agentId: 'a-1',
      urls: ['http://localhost:5173/', 'https://example.com/sign-in?x=1'],
      current: 1,
      app: 'http://localhost:5173/',
    });
  });

  it('starts on the first tab when the one in front isn’t among them, and opens no more than the tab strip does', () => {
    assert.equal(popOutPage('?popout=a&tab=http%3A%2F%2Flocalhost%2F&current=4')?.current, 0);
    assert.equal(popOutPage('?popout=a&tab=http%3A%2F%2Flocalhost%2F&current=x')?.current, 0);
    const many = Array.from({ length: MAX_TABS + 2 }, (_, i) => `tab=http%3A%2F%2Flocalhost%2F${i}`).join('&');
    assert.equal(popOutPage(`?popout=a&${many}`)?.urls.length, MAX_TABS);
    assert.equal(popOutPage('?popout=a')?.app, null);
  });
});

describe('dockHeight', () => {
  it('keeps the Network and Console panel tall enough to read, and leaves the page room above it', () => {
    assert.equal(dockHeight(10, 800), DOCK_MIN);
    assert.equal(dockHeight(300.4, 800), 300);
    assert.equal(dockHeight(790, 800), 640);
    assert.equal(dockHeight(Number.NaN, 800), DOCK_MIN);
    assert.equal(dockHeight(500, 100), DOCK_MIN, 'a window too short for both still shows the panel');
  });
});
