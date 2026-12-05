import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { popOutAddress, PopOuts } from './popout.js';

describe('popOutAddress (issue #697)', () => {
  it('loads the office’s own page, saying whose Preview it is and the tabs it opens on', () => {
    const url = new URL(popOutAddress('http://127.0.0.1:4317/?old=1#x', { agentId: 'a-1', urls: ['http://localhost:5173/', 'https://example.com/?a=b&c'], current: 1, app: 'http://localhost:5173/' }));
    assert.equal(url.origin + url.pathname, 'http://127.0.0.1:4317/');
    assert.equal(url.hash, '');
    assert.equal(url.searchParams.get('popout'), 'a-1');
    assert.deepEqual(url.searchParams.getAll('tab'), ['http://localhost:5173/', 'https://example.com/?a=b&c']);
    assert.equal(url.searchParams.get('current'), '1');
    assert.equal(url.searchParams.get('app'), 'http://localhost:5173/');
    assert.equal(url.searchParams.get('old'), null);
  });

  it('leaves out the app’s address when the tabs weren’t opened on a running app', () => {
    const url = new URL(popOutAddress('http://127.0.0.1:4317/', { agentId: 'a', urls: ['https://example.com/'], current: 0, app: null }));
    assert.equal(url.searchParams.has('app'), false);
  });
});

class FakeWindow {
  destroyed = false;
  constructor(readonly webContents: { id: number }) {}
  isDestroyed(): boolean {
    return this.destroyed;
  }
}

describe('PopOuts', () => {
  const setup = () => {
    const office = new FakeWindow({ id: 1 });
    const out = new FakeWindow({ id: 2 });
    const popOuts = new PopOuts<FakeWindow>(() => office);
    popOuts.set('a', out);
    return { office, out, popOuts };
  };

  it('puts a worker’s Preview, its steps, shots and strip, in its pop-out while it is open, else in the office', () => {
    const { office, out, popOuts } = setup();
    assert.equal(popOuts.host('a'), out);
    assert.equal(popOuts.host('b'), office);
    assert.deepEqual(popOuts.agents(), ['a']);
    out.destroyed = true;
    assert.deepEqual(popOuts.agents(), [], 'an office window opened now finds none');
    assert.equal(popOuts.host('a'), office);
    assert.equal(popOuts.get('a'), null);
    assert.deepEqual(popOuts.all(), []);
  });

  it('hands waiting pins and calls from the office to the pop-out and back, and from nowhere else', () => {
    const { office, out, popOuts } = setup();
    assert.equal(popOuts.mirror('a', 1), out);
    assert.equal(popOuts.mirror('a', 2), office);
    assert.equal(popOuts.mirror('a', 3), null, 'another worker’s pop-out');
    assert.equal(popOuts.mirror('b', 1), null, 'a worker with no pop-out');
  });

  it('forgets a closed pop-out only when it is still the worker’s', () => {
    const { out, popOuts } = setup();
    const next = new FakeWindow({ id: 3 });
    popOuts.set('a', next);
    popOuts.delete('a', out);
    assert.equal(popOuts.get('a'), next);
    popOuts.delete('a', next);
    assert.equal(popOuts.get('a'), null);
  });
});
