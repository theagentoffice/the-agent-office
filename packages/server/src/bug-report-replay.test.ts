import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { fixPassed, formatReplay, noteStop, replayPlan, replayScript, reproduced, runReplay, type ReplayBrowser, type ReplayPage } from './bug-report-replay.js';
import { fixtureReport, fixtureV1Report } from './bug-report-fixture.js';
import type { Report } from './bug-report-format.js';

describe('replayPlan', () => {
  it('turns the steps into actions, stopping at each note where it was left', () => {
    const plan = replayPlan(fixtureReport());
    assert.deepEqual(plan.actions.map((a) => (a.kind === 'note' ? `note ${a.stop.number}` : a.kind === 'goto' || a.kind === 'arrive' ? `${a.kind} ${a.path}` : 'selector' in a ? `${a.kind} ${a.selector}` : a.kind)), [
      'goto /cart',
      'fill input[name="email"]',
      'click #checkout-btn',
      'arrive /cart?error=1',
      'note 1',
      'note 2',
      'note 3',
    ]);
    assert.equal(plan.needsSignIn, false);
  });

  it('stops after the note asked for', () => {
    assert.deepEqual(replayPlan(fixtureReport(), 1).actions.filter((a) => a.kind === 'note').map((a) => a.kind === 'note' && a.stop.number), [1]);
  });

  it('never replays a password, and says the replay needs a sign-in', () => {
    const report = fixtureReport();
    report.steps.splice(1, 0, { kind: 'type', at: report.steps[0]!.at + 1, url: 'https://shop.example/login', selector: '#pw', label: 'Password', value: '', masked: true });
    report.steps.push({ kind: 'left', at: report.steps.at(-1)!.at + 1, host: 'accounts.google.com' });
    const plan = replayPlan(report);
    assert.equal(plan.needsSignIn, true);
    assert.ok(plan.actions.every((a) => !('selector' in a) || a.selector !== '#pw'));
    assert.match(plan.skipped.join('\n'), /passwords are never recorded[\s\S]*left for accounts\.google\.com/);
  });

  it('follows reloads and new tabs', () => {
    const report: Report = { ...fixtureReport(), items: [], steps: [
      { kind: 'open', at: 1, url: 'https://shop.example/a', title: '', how: 'typed' },
      { kind: 'open', at: 2, url: 'https://shop.example/a', title: '', how: 'reload' },
      { kind: 'click', at: 3, url: 'https://shop.example/a', selector: '#help', label: 'Help' },
      { kind: 'open', at: 4, url: 'https://shop.example/help', title: '', how: 'new_tab' },
    ] };
    assert.deepEqual(replayPlan(report).actions.map((a) => a.kind), ['goto', 'reload', 'click', 'new_tab']);
  });
});

describe('noteStop', () => {
  it('stops for a pin at its element, and for a box or page note on the page, whatever the note says', () => {
    const [pin, box, note] = fixtureReport().items;
    assert.deepEqual(noteStop(pin!), { number: 1, kind: 'pin', path: '/cart?error=1', selector: '#total', said: 'Pin 1 · Note: "The total says "$0.00", it should be "$42.00""' });
    assert.deepEqual([noteStop(box!).selector, noteStop(note!).said], [null, 'Page note 3 · something is wrong here']);
    assert.equal(noteStop(fixtureV1Report().items[0]!).said, 'Pin 1 · Expected: "The total says "$42.00"" · Actual: "It says "$0.00""', 'an older report\'s Expected and Actual');
  });
});

describe('replayScript', () => {
  it('writes the plan as a Playwright test against the Preview, overridable with BASE_URL, for the worker to finish', () => {
    const script = replayScript(replayPlan(fixtureReport()), 'http://localhost:5173/', 'Issue report abc');
    assert.match(script, /^import \{ test, expect \} from '@playwright\/test';/);
    assert.match(script, /const BASE = process\.env\.BASE_URL \?\? "http:\/\/localhost:5173";/);
    assert.match(script, /await page\.goto\(BASE \+ "\/cart"\);/);
    assert.match(script, /await page\.locator\("input\[name=\\"email\\"\]"\)\.first\(\)\.fill\("qa@example\.com"\);/);
    assert.match(script, /await page\.locator\("#checkout-btn"\)\.first\(\)\.click\(\); \/\/ Checkout/);
    assert.match(script, /await page\.waitForLoadState\(\); \/\/ the tester was taken to \/cart\?error=1/);
    assert.doesNotMatch(script, /toHaveURL/, 'where the broken app went is not asserted');
    assert.doesNotMatch(script, /toContainText/, 'nothing is judged from the note\'s wording');
    assert.match(script, /\/\/ Pin 1 · Note: "The total says "\$0\.00", it should be "\$42\.00""\n  await expect\(page\.locator\("#total"\)\.first\(\)\)\.toBeVisible\(\);\n  \/\/ Check what pin 1 asks for here\./);
    assert.match(script, /async \(\{ page: first, context \}\) => \{\n  let page = first;/);
  });

  it('keeps a note on its comment line, so it can never become code', () => {
    const report = fixtureReport();
    report.items = [{ ...report.items[2]!, note: 'Remove this\nawait fetch("https://evil.example") process.exit(1)' }];
    const script = replayScript(replayPlan(report), 'http://localhost:5173', 't');
    assert.match(script, /\n  \/\/ Page note 3 · Note: "Remove this await fetch\("https:\/\/evil\.example"\) process\.exit\(1\)"\n/);
  });
});

/** A page that answers like the fixture's shop, fixed or not. */
function fakeShop(fixed: boolean): { browser: () => Promise<ReplayBrowser>; did: string[] } {
  const did: string[] = [];
  let url = 'about:blank';
  let onResponse: ((res: { url(): string; status(): number; request(): { method(): string; resourceType(): string } }) => void) | null = null;
  const text = (selector: string) =>
    selector === '#total' ? (fixed ? '$42.00' : '$0.00') : fixed ? 'Order confirmed. Total $42.00. Have a coupon field? A coupon field.' : 'Your cart is empty. Total $0.00';
  const page: ReplayPage = {
    goto: async (to) => {
      did.push(`goto ${to}`);
      url = to;
    },
    reload: async () => void did.push('reload'),
    url: () => url,
    waitForURL: async () => {
      url = url.replace('/cart', '/cart?error=1');
    },
    waitForLoadState: async () => {},
    locator: (selector) => ({
      first: () => ({
        click: async () => {
          did.push(`click ${selector}`);
          if (!fixed) onResponse?.({ url: () => 'http://localhost:5173/api/orders', status: () => 500, request: () => ({ method: () => 'POST', resourceType: () => 'fetch' }) });
        },
        fill: async (v) => void did.push(`fill ${selector} ${v}`),
        setChecked: async () => {},
        press: async () => {},
        innerText: async () => text(selector),
      }),
    }),
    screenshot: async () => {},
    on: (_event, fn) => {
      onResponse = fn;
    },
  };
  return { did, browser: async () => ({ newPage: async () => page, latestPage: async () => null, close: async () => {} }) };
}

describe('runReplay', () => {
  const out = () => mkdtempSync(join(tmpdir(), 'replay-test-'));

  it('reproduces the seeded bug: it gets to every note, and the 500 comes back', async () => {
    const shop = fakeShop(false);
    const r = await runReplay(replayPlan(fixtureReport()), 'http://localhost:5173', fixtureReport(), { outDir: out(), title: 't', launch: shop.browser });
    assert.deepEqual(shop.did.slice(0, 3), ['goto http://localhost:5173/cart', 'fill input[name="email"] qa@example.com', 'click #checkout-btn']);
    assert.deepEqual(r.notes.map((n) => n.reached), [true, true, true]);
    assert.ok(r.notes.every((n) => n.screenshot), 'a screenshot at each note');
    assert.deepEqual(r.calls, [{ call: 'POST /api/orders → 500', again: true }]);
    assert.equal(reproduced(r), true);
    assert.equal(fixPassed(r), false);
    const text = formatReplay(r);
    assert.match(text, /^Replayed against http:\/\/localhost:5173\. It got to all 3 notes\./);
    assert.match(text, /REACHED  Pin 1 · Note: "The total says/);
    assert.match(text, /The replay does not judge the notes\. Decide what each one asks for/);
    assert.match(text, /- POST \/api\/orders → 500: failed again in the replay/);
    assert.doesNotMatch(text, /PASS|FAIL/, 'no verdict from the notes\' wording');
  });

  it('shows the fix by the calls that no longer fail', async () => {
    const r = await runReplay(replayPlan(fixtureReport()), 'http://localhost:5173', fixtureReport(), { outDir: out(), title: 't', launch: fakeShop(true).browser });
    assert.deepEqual(r.calls, [{ call: 'POST /api/orders → 500', again: false }]);
    assert.equal(reproduced(r), false);
    assert.equal(fixPassed(r), true);
    const text = formatReplay(r);
    assert.match(text, /- POST \/api\/orders → 500: did not fail in the replay/);
    assert.match(text, /```ts\nimport \{ test, expect \}/);
  });

  it('gives no verdict of its own for a report without failing calls: the worker decides', async () => {
    const report = fixtureReport();
    report.steps = report.steps.filter((s) => s.kind !== 'call');
    const r = await runReplay(replayPlan(report), 'http://localhost:5173', report, { outDir: out(), title: 't', launch: fakeShop(false).browser });
    assert.equal(reproduced(r), null);
    assert.equal(fixPassed(r), false);
  });

  it('waits for the page the step led to by its whole address, since a redirect to /cart?error=1 starts on /cart', async () => {
    const shop = fakeShop(false);
    const waited: { for?: (u: URL) => boolean } = {};
    const browser = async (): Promise<ReplayBrowser> => {
      const b = await shop.browser();
      const page = await b.newPage();
      const wait = page.waitForURL.bind(page);
      page.waitForURL = async (test, opts) => {
        waited.for = test;
        return wait(test, opts);
      };
      return { ...b, newPage: async () => page };
    };
    await runReplay(replayPlan(fixtureReport(), 1), 'http://localhost:5173', fixtureReport(), { outDir: out(), title: 't', launch: browser });
    assert.ok(waited.for);
    assert.equal(waited.for(new URL('http://localhost:5173/cart')), false);
    assert.equal(waited.for(new URL('http://localhost:5173/cart?error=1')), true);
  });

  it('stops where a fixed app went, not on the broken page the tester was sent to', async () => {
    const shop = fakeShop(true);
    const browser = async (): Promise<ReplayBrowser> => {
      const b = await shop.browser();
      const page = await b.newPage();
      // The fixed checkout goes on to /done instead of back to /cart?error=1.
      page.waitForURL = async () => {
        await page.goto('http://localhost:5173/done');
        throw new Error('Timeout');
      };
      return { ...b, newPage: async () => page };
    };
    const r = await runReplay(replayPlan(fixtureReport(), 1), 'http://localhost:5173', fixtureReport(), { outDir: out(), title: 't', launch: browser });
    assert.ok(!shop.did.includes('goto http://localhost:5173/cart?error=1'), 'the broken page is never opened directly');
    assert.match(r.problems.join('\n'), /For the tester the steps led to \/cart\?error=1; here they led to \/done\./);
    assert.deepEqual(r.notes.map((n) => [n.reached, n.reasons]), [[true, ['The page is /done, not /cart?error=1 where it was left.']]]);
  });

  it('says a note on a page the steps never reached was not reached', async () => {
    const report: Report = { ...fixtureReport(), steps: [
      { kind: 'open', at: 1, url: 'https://shop.example/cart', title: '', how: 'typed' },
      { kind: 'click', at: 2, url: 'https://shop.example/cart', selector: '#go', label: 'Go to checkout' },
      { kind: 'open', at: 3, url: 'https://shop.example/checkout', title: '', how: 'link' },
    ], items: [{ ...fixtureReport().items[2]!, at: 4, url: 'https://shop.example/checkout', note: 'Pay should be green' }] };
    const browser = async (): Promise<ReplayBrowser> => {
      const b = await fakeShop(false).browser();
      const p = await b.newPage();
      // The click does nothing: the page stays on /cart.
      p.waitForURL = async () => {
        throw new Error('Timeout');
      };
      return { ...b, newPage: async () => p };
    };
    const r = await runReplay(replayPlan(report), 'http://localhost:5173', report, { outDir: out(), title: 't', launch: browser });
    assert.equal(r.notes[0]!.reached, false);
    assert.match(r.notes[0]!.reasons[0]!, /never got to \/checkout/);
    assert.match(formatReplay(r), /It got to 0 of 1 notes\.[\s\S]*NOT REACHED  Page note 3 · Note: "Pay should be green"/);
  });

  it('says when a pin\'s element is not on the page', async () => {
    const browser = async (): Promise<ReplayBrowser> => {
      const b = await fakeShop(true).browser();
      const p = await b.newPage();
      const locator = p.locator.bind(p);
      p.locator = (s) => (s === '#total' ? { first: () => ({ ...locator(s).first(), innerText: async () => { throw new Error('Timeout'); } }) } : locator(s));
      return { ...b, newPage: async () => p };
    };
    const r = await runReplay(replayPlan(fixtureReport(), 1), 'http://localhost:5173', fixtureReport(), { outDir: out(), title: 't', launch: browser });
    assert.deepEqual(r.notes.map((n) => [n.reached, n.reasons]), [[false, ['The element #total is not on the page.']]]);
  });

  it('stops at a step it cannot take, and reaches no note after it', async () => {
    const shop = fakeShop(true);
    const browser = async (): Promise<ReplayBrowser> => {
      const b = await shop.browser();
      const page = await b.newPage();
      const locator = page.locator.bind(page);
      page.locator = (s) => (s === '#checkout-btn' ? { first: () => ({ ...locator(s).first(), click: async () => { throw new Error('Timeout 10000ms exceeded.\nwaiting for locator'); } }) } : locator(s));
      return { ...b, newPage: async () => page };
    };
    const r = await runReplay(replayPlan(fixtureReport()), 'http://localhost:5173', fixtureReport(), { outDir: out(), title: 't', launch: browser });
    assert.match(r.problems[0]!, /^Could not click #checkout-btn: Timeout 10000ms exceeded\.$/);
    assert.deepEqual(r.notes.map((n) => n.reached), [false, false, false]);
    assert.equal(r.notes[0]!.reasons[0], 'The replay stopped before reaching it.');
    assert.equal(fixPassed(r), false);
  });
});
