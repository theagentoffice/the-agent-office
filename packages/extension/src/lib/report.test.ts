import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isLocked, newPassword, openReport, PasswordError, timelineText, type Item, type Step } from '../../../server/src/bug-report-format.js';
import { boxItem, cropArea, needsNudge, noteItem, pinItem, rectBetween, type Where } from './items.js';
import { buildReport, sealToFit } from './report.js';

const page = { shot: 'data:image/jpeg;base64,AAAA', viewport: { width: 1000, height: 800 }, scroll: { x: 0, y: 40 } };
const where = (number: number, url: string, at: number): Where => ({ number, at, url, title: 'Shop', page });
const T = new Date(2026, 10, 20, 10, 42, 0).getTime();

describe('pins, boxes and page notes', () => {
  it('serializes each with its note, and what was captured', () => {
    const pin = pinItem(where(1, 'https://shop.test/cart', T), { note: ' Total says $0, should be $10 ', figma: 'https://www.figma.com/design/abc' }, {
      selector: '#total', tag: 'span', text: `  ${'x'.repeat(300)} `, html: `<span>${'y'.repeat(2000)}</span>`, styles: { color: 'red' },
    }, { x: 10, y: 20, width: 100, height: 30 }, 'data:crop');
    assert.equal(pin.kind, 'pin');
    assert.equal(pin.note, 'Total says $0, should be $10');
    assert.equal('expected' in pin || 'actual' in pin, false, 'no Expected or Actual any more');
    assert.equal(pin.figma, 'https://www.figma.com/design/abc');
    assert.ok(pin.kind === 'pin' && pin.element.text.length === 201 && pin.element.html.length === 1501, 'text and HTML are cut');
    assert.deepEqual(pin.page, page);

    const box = boxItem(where(2, 'https://shop.test/cart', T + 1), { note: 'Add a coupon field here' }, { x: 0, y: 0, width: 50, height: 50 }, null);
    assert.equal(box.kind, 'box');
    const note = noteItem(where(3, 'https://shop.test/done', T + 2), { note: 'Empty cart', figma: 'not a link' });
    assert.equal(note.kind, 'note');
    assert.equal('figma' in note, false, 'only Figma links are kept');
  });

  it('nudges once for an empty note, then lets it through', () => {
    assert.equal(needsNudge({ note: ' ' }, false), true);
    assert.equal(needsNudge({ note: ' ' }, true), false);
    assert.equal(needsNudge({ note: 'Remove this' }, false), false);
  });

  it('draws a box whichever way it is dragged, and crops it at the screenshot\'s scale', () => {
    assert.deepEqual(rectBetween({ x: 50, y: 60 }, { x: 10, y: 20 }), { x: 10, y: 20, width: 40, height: 40 });
    // A 2x screen: 1000 CSS pixels wide, 2000 image pixels.
    assert.deepEqual(cropArea({ x: 100, y: 100, width: 50, height: 20 }, page.viewport, 2000), { x: 184, y: 184, width: 132, height: 72 });
    assert.equal(cropArea({ x: 2000, y: 0, width: 10, height: 10 }, page.viewport, 1000), null);
  });
});

describe('a report', () => {
  const steps: Step[] = [
    { kind: 'open', at: T, url: 'https://shop.test/cart', title: 'Cart', how: 'typed' },
    { kind: 'click', at: T + 6_000, url: 'https://shop.test/cart', selector: '#checkout-btn', label: 'Checkout' },
    { kind: 'call', at: T + 6_500, url: 'https://shop.test/cart', call: { method: 'POST', url: 'https://shop.test/api/orders?token=abc', status: 500, error: null, mime: 'application/json', ms: 40, requestBody: '{"card":"x","password":"p"}', responseBody: '{"error":"boom"}', responseSize: 16, binary: false } },
    { kind: 'open', at: T + 7_000, url: 'https://shop.test/cart?error=1', title: 'Cart', how: 'redirect' },
  ];
  const items: Item[] = [noteItem(where(1, 'https://shop.test/cart?error=1', T + 14_000), { note: 'Show a confirmation, not an empty cart' })];
  const PASSWORD = newPassword();

  it('round-trips through encryption with the link and the password, and opens with neither alone', async () => {
    const report = buildReport({ steps, items, mode: 'buffer', signedIn: false, userAgent: 'Chrome', now: T + 15_000 });
    assert.equal(report.version, 2);
    const sealed = await sealToFit(report, PASSWORD);
    assert.equal(isLocked(sealed.bytes), true);
    assert.deepEqual(await openReport(sealed.bytes, sealed.key, PASSWORD), report);
    await assert.rejects(openReport(sealed.bytes, sealed.key), PasswordError);
    await assert.rejects(openReport(sealed.bytes, sealed.key, newPassword()), /That password doesn't open this report/);
    const other = await sealToFit(report, PASSWORD);
    await assert.rejects(openReport(sealed.bytes, other.key, PASSWORD), PasswordError);
    assert.ok(!new TextDecoder().decode(sealed.bytes).includes('Checkout'), 'ciphertext only');
  });

  it('hides secret query values and body fields', () => {
    const report = buildReport({ steps, items, mode: 'buffer', signedIn: false, userAgent: 'Chrome', now: T });
    const text = JSON.stringify(report);
    assert.doesNotMatch(text, /token=abc|"password":"p"/);
    assert.match(text, /error.*boom/);
  });

  it('hides a password in a pinned form\'s HTML and in console messages', () => {
    const pin = pinItem(where(2, 'https://shop.test/login', T), { note: 'x' }, {
      selector: '#login', tag: 'form', text: 'Sign in', html: '<form id="login"><input type="password" value="hunter2"></form>', styles: {},
    }, { x: 0, y: 0, width: 10, height: 10 }, null);
    const logged: Step = { kind: 'console', at: T, url: 'https://shop.test/login', level: 'error', text: 'Login failed {"password":"hunter2"}' };
    const text = JSON.stringify(buildReport({ steps: [logged], items: [pin], mode: 'buffer', signedIn: true, userAgent: 'Chrome', now: T }));
    assert.doesNotMatch(text, /hunter2/);
  });

  it('reads as a timeline: the action, what it caused, then the note', () => {
    const report = buildReport({ steps, items, mode: 'buffer', signedIn: false, userAgent: 'Chrome', now: T });
    assert.equal(timelineText(report), [
      '10:42:00  Went to /cart',
      '10:42:06  Clicked "Checkout"   ← #checkout-btn',
      '10:42:06    → POST /api/orders?token=••• → 500   ← body attached',
      '10:42:07    → Redirected to /cart?error=1',
      '10:42:14  Page note 1 · Note: "Show a confirmation, not an empty cart"',
    ].join('\n'));
  });

  it('gives up step screenshots, never the tester\'s items, to fit under the cap', async () => {
    const noise = () => crypto.getRandomValues(new Uint8Array(30_000)).reduce((s, b) => s + String.fromCharCode(65 + (b % 26)), '');
    const shots: Step[] = Array.from({ length: 8 }, (_, i) => ({ kind: 'open', at: T + i, url: 'https://shop.test/', title: '', how: 'link', shot: `data:image/jpeg;base64,${noise()}` }));
    const report = buildReport({ steps: shots, items, mode: 'record', signedIn: false, userAgent: 'Chrome', now: T });
    // Each screenshot gzips to about 18 KB, so all eight don't fit.
    const sealed = await sealToFit(report, PASSWORD, 100_000);
    assert.ok(sealed.bytes.length <= 100_000);
    const kept = sealed.report.steps.filter((s) => 'shot' in s && s.shot).length;
    assert.ok(kept > 0 && kept < 8, `${kept} screenshots kept`);
    assert.deepEqual(sealed.report.items, report.items);
  });
});
