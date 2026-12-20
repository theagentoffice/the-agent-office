/**
 * An issue report as the extension makes one, for tests here, in the site's
 * viewer and in the extension: a checkout that fails with a 500 and lands on
 * an empty cart, a pin on the total, a box where a coupon field should be, and
 * a page note. fixtureV1Report is the same from before the Note field, with
 * Expected and Actual.
 */

import { newLock, sealReport, type Report } from './bug-report-format.js';

// Keep the report inside the production 30-day retention window on every test run.
const fixtureDay = new Date();
fixtureDay.setHours(10, 42, 1, 0);
export const FIXTURE_AT = fixtureDay.getTime();
const at = (s: number) => FIXTURE_AT + s * 1000;
const SHOT = 'data:image/jpeg;base64,/9j/AAAA';
const page = { shot: SHOT, viewport: { width: 1280, height: 800 }, scroll: { x: 0, y: 0 } };

export const fixtureReport = (): Report => ({
  version: 2,
  createdAt: at(20),
  mode: 'buffer',
  signedIn: false,
  userAgent: 'Chrome/131',
  steps: [
    { kind: 'open', at: at(0), url: 'https://shop.example/cart', title: 'Cart', how: 'typed', shot: SHOT },
    { kind: 'type', at: at(3), url: 'https://shop.example/cart', selector: 'input[name="email"]', label: 'Email', value: 'qa@example.com', masked: false },
    { kind: 'click', at: at(6), url: 'https://shop.example/cart', selector: '#checkout-btn', label: 'Checkout' },
    {
      kind: 'call', at: at(6), url: 'https://shop.example/cart',
      call: { method: 'POST', url: 'https://shop.example/api/orders', status: 500, error: null, mime: 'application/json', ms: 84, requestBody: '{"items":[1]}', responseBody: '{"error":"Order total is null"}', responseSize: 31, binary: false },
    },
    { kind: 'console', at: at(6.5), url: 'https://shop.example/cart', level: 'error', text: 'TypeError: <script>alert(1)</script> cannot read total' },
    { kind: 'open', at: at(7), url: 'https://shop.example/cart?error=1', title: 'Cart', how: 'redirect' },
  ],
  items: [
    {
      kind: 'pin', number: 1, at: at(10), url: 'https://shop.example/cart?error=1', title: 'Cart',
      note: 'The total says "$0.00", it should be "$42.00"', page,
      element: { selector: '#total', tag: 'span', text: '$0.00', html: '<span id="total">$0.00</span>', styles: { color: 'rgb(0, 0, 0)' } },
      rect: { x: 900, y: 120, width: 80, height: 24 }, crop: SHOT,
    },
    { kind: 'box', number: 2, at: at(12), url: 'https://shop.example/cart?error=1', title: 'Cart', note: 'Add a coupon field here', page, rect: { x: 40, y: 400, width: 300, height: 60 }, crop: null, figma: 'https://www.figma.com/design/abc/Cart' },
    { kind: 'note', number: 3, at: at(14), url: 'https://shop.example/cart?error=1', title: 'Cart', note: '', page },
  ],
});

/** A report sealed as the server keeps it, for a link with this key: locked with the password, or a version 1 one without. */
export async function sealedFixture(key: string, password: string | null, report: Report = fixtureReport()): Promise<Uint8Array> {
  const raw = Uint8Array.from(atob(key.replace(/-/g, '+').replace(/_/g, '/')), (ch) => ch.charCodeAt(0));
  return (await sealReport(report, await newLock(password, raw))).bytes;
}

export const fixtureV1Report = (): Report => {
  const report = fixtureReport();
  const said = [
    { expected: 'The total says "$42.00"', actual: 'It says "$0.00"' },
    { expected: 'A coupon field', actual: '' },
    { expected: '"Order confirmed"', actual: 'An empty cart' },
  ];
  return { ...report, version: 1, items: report.items.map((item, n) => ({ ...item, note: '', ...said[n]! })) };
};
