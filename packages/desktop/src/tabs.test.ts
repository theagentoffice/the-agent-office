import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { MAX_TABS, popupPage, startPages, TabList } from './tabs.js';

describe('TabList', () => {
  it('puts each new tab in front, up to the limit', () => {
    const list = new TabList();
    for (let id = 1; id <= MAX_TABS; id++) assert.equal(list.add(id), true);
    assert.equal(list.add(99), false);
    assert.deepEqual([list.ids.length, list.current], [MAX_TABS, MAX_TABS]);
  });

  it('goes back to the tab before one closed in front, or the one after when it was first', () => {
    const list = new TabList();
    [4, 5, 6].forEach((id) => list.add(id));
    list.select(5);
    list.remove(5);
    assert.equal(list.current, 4);
    list.remove(4);
    assert.equal(list.current, 6);
    list.remove(6);
    assert.equal(list.current, null);
  });

  it('numbers tabs from 1 in order, 0 for one not here', () => {
    const list = new TabList();
    [7, 3].forEach((id) => list.add(id));
    assert.deepEqual([list.number(7), list.number(3), list.number(1)], [1, 2, 0]);
  });

  it('takes the office’s list, keeping its front tab only when it is in it', () => {
    const list = new TabList();
    list.set([1, 2, 3], 2);
    assert.equal(list.current, 2);
    list.set([1, 3], 2);
    assert.equal(list.current, 3);
  });
});

describe('popupPage', () => {
  it('opens a web page, or a blank tab for window.open() and about:blank, and nothing else', () => {
    assert.equal(popupPage('https://accounts.example.com/oauth'), 'https://accounts.example.com/oauth');
    assert.equal(popupPage(''), 'about:blank');
    assert.equal(popupPage('about:blank'), 'about:blank');
    for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'about:srcdoc', 'data:text/html,hi']) assert.equal(popupPage(url), null, url);
  });
});

describe('startPages', () => {
  it('starts the page out of sight on the Preview tab’s pages, with the same one in front', () => {
    const pages = [{ id: 4, url: 'http://localhost:5173/' }, { id: 7, url: 'http://localhost:5173/orders' }, { id: 9, url: 'file:///x' }];
    assert.deepEqual(startPages(pages, 7, 'http://localhost:5173/'), { urls: ['http://localhost:5173/', 'http://localhost:5173/orders'], front: 1 });
  });

  it('starts on the app when the Preview tab has no pages', () => {
    assert.deepEqual(startPages([], null, 'http://localhost:5173/'), { urls: ['http://localhost:5173/'], front: 0 });
  });
});
