import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

/** Just enough of an element for Show more: its classes, attributes, a click and its size. */
class FakeNode {
  className = '';
  type = '';
  hidden = false;
  textContent = '';
  scrollHeight = 0;
  clientHeight = 0;
  private readonly classes = new Set<string>();
  private readonly attributes = new Map<string, string>();
  private readonly listeners = new Map<string, () => void>();
  readonly classList = {
    toggle: (name: string, on?: boolean): boolean => {
      const want = on ?? !this.classes.has(name);
      if (want) this.classes.add(name);
      else this.classes.delete(name);
      return want;
    },
    contains: (name: string): boolean => this.classes.has(name),
  };
  setAttribute(name: string, value: string): void {
    this.attributes.set(name, value);
  }
  addEventListener(type: string, fn: () => void): void {
    this.listeners.set(type, fn);
  }
  click(): void {
    this.listeners.get('click')?.();
  }
}
(globalThis as { document?: unknown }).document = { createElement: () => new FakeNode() };

const { ClampWatch, showMore } = await import('./dom.js');

/** Stands in for ResizeObserver: counts what is watched, and can say every watched text changed size. */
function observers() {
  const watched = new Set<unknown>();
  let made = 0;
  let callback: ResizeObserverCallback = () => undefined;
  const make = (cb: ResizeObserverCallback): ResizeObserver => {
    made++;
    callback = cb;
    return {
      observe: (target: Element) => void watched.add(target),
      unobserve: (target: Element) => void watched.delete(target),
      disconnect: () => watched.clear(),
    } as ResizeObserver;
  };
  const resize = (): void => callback([...watched].map((target) => ({ target }) as ResizeObserverEntry), {} as ResizeObserver);
  return { make, watched, made: () => made, resize };
}

const text = (scrollHeight = 0, clientHeight = 0) => Object.assign(new FakeNode(), { scrollHeight, clientHeight });

describe('Show more', () => {
  it('is there only while the text is cut short, and opens and closes it', () => {
    const o = observers();
    const notes = text(120, 60);
    const toggled: boolean[] = [];
    const link = showMore(notes as unknown as HTMLElement, false, (on) => toggled.push(on), new ClampWatch(o.make)) as unknown as FakeNode;
    assert.equal(link.hidden, true, 'hidden until the text is laid out');
    o.resize();
    assert.equal(link.hidden, false);
    assert.equal(link.textContent, 'Show more');
    link.click();
    assert.equal(notes.classList.contains('expanded'), true);
    assert.equal(link.textContent, 'Show less');
    link.click();
    assert.equal(notes.classList.contains('expanded'), false);
    assert.deepEqual(toggled, [true, false]);
    // A wider panel fits it all, so there is nothing more to show.
    notes.scrollHeight = 60;
    o.resize();
    assert.equal(link.hidden, true);
  });

  it('lets go of the texts of earlier redraws, watching only the cards on screen', () => {
    const o = observers();
    const clamps = new ClampWatch(o.make);
    // A board redrawn twenty times with three cards, as each Planner update redraws it.
    for (let redraw = 0; redraw < 20; redraw++) {
      clamps.reset();
      for (let card = 0; card < 3; card++) showMore(text() as unknown as HTMLElement, false, () => undefined, clamps);
    }
    assert.equal(o.made(), 1, 'one observer for the whole board');
    assert.equal(o.watched.size, 3);
    assert.equal(clamps.size, 3);
  });
});
