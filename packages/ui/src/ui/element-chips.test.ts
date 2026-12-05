import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { ElementPins, pinLabel, pinUploads, serializePins, withPins, type ElementPin, type PickedElement } from './element-chips.js';

const picked = (over: Partial<PickedElement> = {}): PickedElement => ({
  number: 1,
  url: 'http://localhost:5173/',
  tag: 'button',
  selector: 'main > div.card > button.primary',
  text: 'Save',
  html: '<button class="primary">Save</button>',
  styles: { color: 'rgb(0, 0, 0)', 'font-size': '14px', margin: '' },
  note: 'Make this blue',
  shot: 'AAAA',
  ...over,
});
const pin = (over: Partial<ElementPin> = {}): ElementPin => ({ id: 1, ...picked(over), ...over });

describe('pinLabel', () => {
  it('is the number and the last step of the selector', () => {
    assert.equal(pinLabel(pin()), '1 · button.primary');
    assert.equal(pinLabel(pin({ selector: 'main > my-cart >>> button.buy' })), '1 · button.buy');
  });
});

describe('serializePins', () => {
  it('says what each pin is, its note, text, styles and HTML', () => {
    const text = serializePins([pin()], true);
    assert.equal(
      text,
      [
        'I pinned these elements in the preview of your app. Each one’s screenshot is attached as element-<number>.png. page.png is the whole page with the pins numbered.',
        '',
        'Pin 1: `main > div.card > button.primary` on http://localhost:5173/ (element-1.png)',
        'Note: Make this blue',
        'Text: "Save"',
        'Styles: color: rgb(0, 0, 0); font-size: 14px',
        '```html',
        '<button class="primary">Save</button>',
        '```',
      ].join('\n'),
    );
  });

  it('leaves out what a pin does not have, and the page when there is no shot of it', () => {
    const text = serializePins([pin({ note: '', text: '', shot: null })], false);
    assert.ok(text.startsWith('I pinned these elements in the preview of your app.\n\n'));
    assert.ok(!text.includes('Note:'));
    assert.ok(!text.includes('Text:'));
    assert.ok(!text.includes('.png'));
  });

  it('fences HTML with backticks in it so the block cannot end early', () => {
    const text = serializePins([pin({ html: '<code>```js</code>' })], false);
    assert.ok(text.includes('````html\n<code>```js</code>\n````'));
  });
});

describe('withPins', () => {
  it('puts the pins before what was typed', () => {
    assert.ok(withPins([pin()], 'Why is it grey?', false).endsWith('```\n\nWhy is it grey?'));
  });
  it('is just the text with no pins', () => {
    assert.equal(withPins([], 'Hello', true), 'Hello');
  });
});

describe('pinUploads', () => {
  it('attaches each element’s shot, then the page', () => {
    const uploads = pinUploads([pin(), pin({ id: 2, number: 2, shot: null }), pin({ id: 3, number: 3, shot: 'BBBB' })], 'PAGE');
    assert.deepEqual(
      uploads.map((u) => [u.name, u.data]),
      [['element-1.png', 'AAAA'], ['element-3.png', 'BBBB'], ['page.png', 'PAGE']],
    );
    assert.ok(uploads.every((u) => u.mimeType === 'image/png'));
  });
});

describe('ElementPins', () => {
  it('keeps each worker’s pins and numbers the next one after the highest', () => {
    const pins = new ElementPins();
    let changes = 0;
    pins.onChange(() => changes++);
    assert.equal(pins.nextNumber('a'), 1);
    pins.add('a', picked({ number: 1 }));
    pins.add('a', picked({ number: 3 }));
    assert.equal(pins.nextNumber('a'), 4);
    assert.equal(pins.get('b').length, 0);
    const [first] = pins.get('a');
    pins.remove('a', first!.id);
    assert.deepEqual(pins.get('a').map((p) => p.number), [3]);
    assert.equal(changes, 3);
  });

  it('drops only the pins that were sent', () => {
    const pins = new ElementPins();
    pins.add('a', picked({ number: 1 }));
    const sent = pins.get('a').map((p) => p.id);
    pins.add('a', picked({ number: 2 }));
    pins.drop('a', sent);
    assert.deepEqual(pins.get('a').map((p) => p.number), [2]);
  });

  it('takes another window’s pins as they are, so removing one by its id removes it in both (issue #697)', () => {
    const office = new ElementPins();
    const popOut = new ElementPins();
    popOut.add('a', picked({ number: 1 }));
    popOut.add('a', picked({ number: 2 }));
    office.set('a', popOut.get('a'));
    assert.deepEqual(office.get('a'), popOut.get('a'));
    office.remove('a', office.get('a')[0]!.id);
    popOut.set('a', office.get('a'));
    assert.deepEqual(popOut.get('a').map((p) => p.number), [2]);
    // The office's next pin doesn't take an id the pop-out's already have.
    office.add('a', picked({ number: 3 }));
    assert.equal(new Set(office.get('a').map((p) => p.id)).size, 2);
  });
});
