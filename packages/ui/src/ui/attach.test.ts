import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Just enough of a DOM for the chips: el(), clear() and a click. */
class FakeNode {
  className = '';
  type = '';
  hidden = false;
  children: FakeNode[] = [];
  private text = '';
  private readonly listeners = new Map<string, () => void>();
  constructor(readonly tagName: string) {}
  get textContent(): string {
    return this.text + this.children.map((c) => c.textContent).join('');
  }
  set textContent(value: string) {
    this.text = value;
    this.children = [];
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  setAttribute(): void {}
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, fn);
  }
  click(): void {
    this.listeners.get('click')?.();
  }
}
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };

const { attachTray } = await import('./attach.js');
const { MAX_UPLOAD_BYTES } = await import('../net/client.js');

const file = (name: string, size = 10) => ({ name, size, type: 'text/plain' }) as File;

function tray(used?: () => number) {
  const list = new FakeNode('DIV');
  const errors: string[] = [];
  let changes = 0;
  const t = attachTray(list as unknown as HTMLElement, { onChange: () => changes++, onError: (m) => errors.push(m), ...(used ? { used } : {}) });
  const chips = () => list.children.map((c) => c.children[0]!.textContent);
  const removeChip = (i: number) => list.children[i]!.children.at(-1)!.click();
  return { t, list, errors, chips, removeChip, changes: () => changes };
}

describe('the attachment tray', () => {
  it('starts empty and hidden', () => {
    const { t, list, chips } = tray();
    assert.deepEqual(t.files, []);
    assert.equal(list.hidden, true);
    assert.deepEqual(chips(), []);
  });

  it('shows a chip for each file added', () => {
    const { t, list, chips, changes } = tray();
    t.add([file('a.csv'), file('b.log')]);
    t.add([file('c.png')]);
    assert.deepEqual(t.files.map((f) => f.name), ['a.csv', 'b.log', 'c.png']);
    assert.deepEqual(chips(), ['a.csv', 'b.log', 'c.png']);
    assert.equal(list.hidden, false);
    assert.equal(changes(), 2);
  });

  it('removes the file whose × is pressed', () => {
    const { t, chips, removeChip } = tray();
    t.add([file('a.csv'), file('b.log'), file('c.png')]);
    removeChip(1);
    assert.deepEqual(t.files.map((f) => f.name), ['a.csv', 'c.png']);
    assert.deepEqual(chips(), ['a.csv', 'c.png']);
  });

  it('turns away files that would go over the upload limit, and keeps the rest', () => {
    const { t, errors, chips } = tray();
    t.add([file('a.csv', MAX_UPLOAD_BYTES - 5)]);
    t.add([file('b.log', 10)]);
    assert.deepEqual(chips(), ['a.csv']);
    assert.equal(errors.length, 1);
    assert.match(errors[0]!, /25 MB at most/);
  });

  it("counts the files already kept, such as an idea's, toward the limit", () => {
    let kept = MAX_UPLOAD_BYTES - 15;
    const { t, errors, chips } = tray(() => kept);
    t.add([file('a.md', 10)]);
    t.add([file('b.png', 10)]);
    assert.deepEqual(chips(), ['a.md']);
    assert.match(errors[0]!, /25 MB at most/);
    // Taking a kept file off makes room again.
    kept = 0;
    t.add([file('b.png', 10)]);
    assert.deepEqual(chips(), ['a.md', 'b.png']);
  });

  it('clears every chip', () => {
    const { t, list, chips } = tray();
    t.add([file('a.csv')]);
    t.clear();
    assert.deepEqual(t.files, []);
    assert.deepEqual(chips(), []);
    assert.equal(list.hidden, true);
  });
});
