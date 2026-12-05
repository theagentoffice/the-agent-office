/**
 * The extension end to end in a real Chrome (issues #607 and #699), against
 * the seeded shop in e2e/shop, a stand-in office that lends its sign-in, and
 * an upload service: the bug-report Edge Function when BUG_REPORT_API is set
 * (a local Supabase), or else an in-memory stand-in with the same contract. With SITE_URL set, the link is also opened in the web
 * viewer. SHOTS=<folder> saves screenshots along the way.
 *
 *   node --import tsx --test e2e/extension.e2e.ts
 */

import assert from 'node:assert/strict';
import { spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium, type BrowserContext, type Page, type Worker } from 'playwright';
import { fetchReport, findReportLinks } from '../../server/src/bug-report.js';
import type { Report, Step } from '../../server/src/bug-report-format.js';
import { REPORTER_EXTENSION_ID, REPORTER_ORIGIN } from '../../server/src/reporter.js';
import { SIGN_IN_FIRST } from '../src/lib/messages.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const SHOP_PORT = 4391;
const SHOP = `http://localhost:${SHOP_PORT}`;
const SECRETS = [
  'COOKIE_SECRET_123', 'HEADER_SECRET_456', 'SETCOOKIE_SECRET_789', 'LOGIN_TOKEN_SECRET', 'hunter2pass', 'TEXTAREA_SECRET_000',
  // The shop's signed S3 link, its session JWT (and the JWT's parts), and an "eyJ" query value.
  'AKIAS3CREDSECRET99', 'S3SIGNATURESECRET', 'eyJhbGciOiJIUzI1NiJ9', 'eyJzdWIiOiJKV1RfQk9EWV9TRUNSRVQifQ', 'SldUX1NJR05BVFVSRV9TRUNSRVQ', 'eyJ1c2VyIjoiRVlKX1FVRVJZX1NFQ1JFVCJ9',
];
const PASSWORD = /^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){3}$/;
const shots = process.env.SHOTS;

let api = process.env.BUG_REPORT_API ?? '';
let standIn: Server | null = null;
/** The Authorization header of each upload the stand-in took. */
const uploadedWith: string[] = [];
/** The sign-in the stand-in office lends: the test's own token, or a real one for a local Supabase. */
const TOKEN = process.env.BUG_REPORT_TOKEN ?? 'test-access-token';
const EMAIL = 'qa@example.com';
let office: Server;
let officePort = 0;
let officeState: 'signed-in' | 'signed-out' = 'signed-in';
/** What the stand-in office was handed after each upload, and the origin each request came from. */
const handed: Array<{ link: string; password: string }> = [];
const officeOrigins: string[] = [];
let shop: ChildProcess;
let context: BrowserContext;
let worker: Worker;
let control: Page;
let profile: string;

/** The bug-report function's contract, in memory: POST the ciphertext, GET it back by id. */
function startStandIn(): Promise<string> {
  const stored = new Map<string, Buffer>();
  standIn = createServer(async (req, res) => {
    const cors = { 'access-control-allow-origin': '*', 'access-control-allow-headers': '*' };
    if (req.method === 'OPTIONS') return res.writeHead(200, cors).end();
    const url = new URL(req.url ?? '/', 'http://x');
    if (req.method === 'GET') {
      const bytes = stored.get(url.searchParams.get('id') ?? '');
      return bytes ? res.writeHead(200, cors).end(bytes) : res.writeHead(404, cors).end('{"error":"No report with that link."}');
    }
    uploadedWith.push(req.headers.authorization ?? '');
    if (req.headers.authorization !== `Bearer ${TOKEN}`) return res.writeHead(401, cors).end('{"error":"Open The Agent Office and sign in to create reports."}');
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const id = Math.random().toString(36).slice(2, 10).padEnd(16, '0').slice(0, 16);
    stored.set(id, Buffer.concat(chunks));
    res.writeHead(200, { ...cors, 'content-type': 'application/json' }).end(JSON.stringify({ id, expiresAt: new Date(Date.now() + 30 * 86_400_000).toISOString() }));
  });
  return new Promise((resolve) => standIn!.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${(standIn!.address() as { port: number }).port}/`)));
}

/** The office's two reporter endpoints, as packages/server/src/http/server.ts answers them. */
function startOffice(port = 0): Promise<number> {
  office = createServer(async (req, res) => {
    officeOrigins.push(req.headers.origin ?? '');
    if (req.headers.origin !== REPORTER_ORIGIN) return res.writeHead(403).end('{"error":"Only The Agent Office reporter may ask."}');
    const json = { 'content-type': 'application/json' };
    if (req.method === 'POST' && req.url === '/reporter/session') {
      return officeState === 'signed-in'
        ? res.writeHead(200, json).end(JSON.stringify({ accessToken: TOKEN, email: EMAIL }))
        : res.writeHead(401, json).end(JSON.stringify({ error: SIGN_IN_FIRST }));
    }
    if (req.method === 'POST' && req.url === '/reporter/reports') {
      const chunks: Buffer[] = [];
      for await (const c of req) chunks.push(c as Buffer);
      handed.push(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      return res.writeHead(200, json).end('{"ok":true}');
    }
    res.writeHead(404).end();
  });
  return new Promise((resolve) => office.listen(port, '127.0.0.1', () => resolve((office.address() as { port: number }).port)));
}

const stopOffice = () => new Promise<void>((done) => office.close(() => done()));

async function shot(page: Page, name: string, fullPage = false): Promise<void> {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage });
}

const ask = (message: unknown) => control.evaluate((m) => chrome.runtime.sendMessage(m), message);
const tabIdOf = (url: string) => worker.evaluate(async (u) => (await chrome.tabs.query({})).find((t) => t.url?.startsWith(u))?.id ?? null, url);
const panel = (page: Page) => page.locator('agent-office-bug-report');

async function openPanel(page: Page): Promise<void> {
  await page.bringToFront();
  const tabId = await tabIdOf(page.url());
  await ask({ type: 'open-panel', tabId });
  await panel(page).locator('.panel').waitFor();
}

async function leave(page: Page, kind: 'pin' | 'box' | 'note', note: string, at?: () => Promise<void>): Promise<void> {
  const count = await panel(page).locator('.items li').count();
  await panel(page).locator(`button[data-act=${kind}]`).click();
  if (at) await at();
  await panel(page).locator('#ao-note').fill(note);
  await panel(page).locator('button[data-act=save]').click();
  await panel(page).locator('.items li').nth(count).waitFor();
}

async function create(page: Page, name: string): Promise<{ link: string; password: string; report: Report }> {
  await panel(page).locator('button[data-act=create]').click();
  const linkField = panel(page).locator('#ao-link');
  const error = panel(page).locator('.error:not([hidden])');
  await linkField.or(error).waitFor({ timeout: 30_000 });
  if (await error.isVisible()) assert.fail(`The panel says: ${await error.textContent()}`);
  await shot(page, name);
  const link = await linkField.inputValue();
  const password = await panel(page).locator('#ao-password').inputValue();
  assert.match(password, PASSWORD);
  assert.equal(await panel(page).locator('.sent').textContent(), 'Report sent to Pam.');
  assert.match((await panel(page).locator('.meta').textContent()) ?? '', /^Ask her in The Agent Office to open an issue from it\./);
  assert.equal(await panel(page).locator('#ao-ticket, [data-act=copy-ticket]').count(), 0, 'no ticket text');
  const [parsed] = findReportLinks(link);
  assert.ok(parsed, `${link} is a report link`);
  const base = api.replace(/\/$/, '');
  await assert.rejects(fetchReport(parsed, base), /needs its password/, 'the link alone does not open it');
  return { link, password, report: await fetchReport(parsed, base, fetch, password) };
}

const label = (s: Step): string => {
  switch (s.kind) {
    case 'open':
      return `${s.how} ${new URL(s.url).pathname}${new URL(s.url).search}`;
    case 'click':
      return `click ${s.label}`;
    case 'type':
      return `type ${s.label}${s.masked ? ' (masked)' : ''}`;
    case 'call':
      return `${s.call.method} ${new URL(s.call.url).pathname} ${s.call.status}`;
    case 'console':
      return `console ${s.text}`;
    case 'key':
      return `key ${s.key}`;
    default:
      return s.kind;
  }
};

before(async () => {
  if (!api) api = await startStandIn();
  // Chrome captures a tab only with access to every site, or after a click on the
  // toolbar button (activeTab), which a test can't make; the test build stands in for it.
  officePort = await startOffice();
  const built = spawnSync(process.execPath, [join(root, 'scripts/build.mjs')], { env: { ...process.env, BUG_REPORT_API: api, BUG_REPORT_TEST_HOSTS: '<all_urls>', BUG_REPORT_OFFICE: `http://127.0.0.1:${officePort}` }, encoding: 'utf8' });
  assert.equal(built.status, 0, built.stderr);
  shop = spawn(process.execPath, [join(root, 'e2e/shop/server.mjs')], { env: { ...process.env, PORT: String(SHOP_PORT) }, stdio: 'ignore' });
  await new Promise((r) => setTimeout(r, 400));
  profile = mkdtempSync(join(tmpdir(), 'bug-reporter-e2e-'));
  const dist = join(root, 'dist');
  context = await chromium.launchPersistentContext(profile, {
    channel: 'chromium',
    headless: true,
    viewport: { width: 1280, height: 800 },
    args: [`--disable-extensions-except=${dist}`, `--load-extension=${dist}`],
  });
  worker = context.serviceWorkers()[0] ?? (await context.waitForEvent('serviceworker'));
  const id = new URL(worker.url()).host;
  assert.equal(id, REPORTER_EXTENSION_ID, 'the manifest key pins the id the office answers');
  control = await context.newPage();
  await control.goto(`chrome-extension://${id}/popup.html`);
  // What the popup's switch does once Chrome grants the site.
  await ask({ type: 'site', origin: 'http://localhost', on: true });
});

after(async () => {
  await context?.close();
  shop?.kill();
  standIn?.close();
  office?.close();
  if (profile) rmSync(profile, { recursive: true, force: true });
});

describe('the bug reporter in Chrome', () => {
  it('reports a bug after several steps and two reloads without Record, with pins, a box and a page note across two pages', async () => {
    const page = await context.newPage();
    await page.goto(`${SHOP}/login`);
    await page.fill('[name=email]', 'qa@example.com');
    await page.fill('[name=password]', 'hunter2pass');
    await page.click('button[type=submit]');
    await page.waitForURL(`${SHOP}/cart`);
    await page.fill('[name=email]', 'qa@example.com');
    await page.locator('[name=email]').blur();
    await page.click('#checkout-btn');
    await page.waitForURL(`${SHOP}/cart?error=1`);
    await page.reload();
    await page.reload();

    await openPanel(page);
    assert.equal(await panel(page).locator('.panel h2').textContent(), 'Report an issue');
    await panel(page).locator('.who:not([hidden])').filter({ hasText: `Reporting as ${EMAIL}` }).waitFor();
    await leave(page, 'pin', 'The total says $0.00, it should be $42.00', () => page.click('#total'));
    // An empty note is asked about once; saving again leaves it out.
    await panel(page).locator('button[data-act=box]').click();
    await page.mouse.move(600, 420);
    await page.mouse.down();
    await page.mouse.move(900, 500, { steps: 5 });
    await page.mouse.up();
    assert.equal(await panel(page).locator('label[for=ao-note]').textContent(), 'Note');
    assert.equal(await panel(page).locator('#ao-note').getAttribute('placeholder'), 'What\'s wrong, or what should change?');
    assert.equal(await panel(page).locator('#ao-expected, #ao-actual').count(), 0, 'no Expected or Actual');
    await panel(page).locator('button[data-act=save]').click();
    await panel(page).locator('.nudge:not([hidden])').filter({ hasText: 'Add a note: it\'s what the worker works from.' }).waitFor();
    await shot(page, 'note-nudge');
    await panel(page).locator('button[data-act=save]').click();
    await panel(page).locator('.items li').nth(1).waitFor();
    await shot(page, 'pins-on-the-cart');

    // The second page: the panel comes back with the report so far.
    await page.goto(`${SHOP}/help`);
    await panel(page).locator('.panel').waitFor();
    await leave(page, 'note', 'Show "Order confirmed", not an empty cart, and a way to get help with it');
    const before = handed.length;
    const { report, link, password } = await create(page, 'report-ready');

    // The upload carried the office's sign-in, and the office got the link and password after it.
    if (standIn) assert.equal(uploadedWith.at(-1), `Bearer ${TOKEN}`);
    for (let i = 0; i < 50 && handed.length === before; i++) await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(handed.slice(before), [{ link, password }]);
    assert.ok(officeOrigins.every((o) => o === REPORTER_ORIGIN), `only the extension asked: ${officeOrigins.join(', ')}`);

    assert.equal(report.mode, 'buffer');
    assert.equal(report.version, 2);
    const steps = report.steps.map(label);
    for (const want of ['type Email', 'type Password (masked)', 'POST /api/login 200', 'click Checkout', 'POST /api/orders 500', 'console Checkout failed: 500', 'reload /cart?error=1']) {
      assert.ok(steps.includes(want), `${want} in ${steps.join(', ')}`);
    }
    assert.equal(steps.filter((s) => s === 'reload /cart?error=1').length, 2, 'both reloads');
    assert.ok(steps.indexOf('click Checkout') < steps.indexOf('POST /api/orders 500'));
    assert.deepEqual(report.items.map((i) => [i.number, i.kind, new URL(i.url).pathname]), [[1, 'pin', '/cart'], [2, 'box', '/cart'], [3, 'note', '/help']]);
    assert.ok(report.items.every((i, n) => n === 0 || i.at > report.items[n - 1]!.at), 'in order on the timeline');
    const pin = report.items[0]!;
    assert.ok(pin.kind === 'pin' && pin.element.selector === '#total' && pin.element.text === '$0.00' && pin.crop?.startsWith('data:image/jpeg'));
    assert.ok(pin.page.shot?.startsWith('data:image/jpeg'), 'a full screenshot with the markers');
    const failed = report.steps.find((s) => s.kind === 'call' && s.call.status === 500);
    assert.ok(failed?.kind === 'call' && failed.call.responseBody === '{"error":"Order total is null"}', 'the body is attached');
    assert.deepEqual(report.items.map((i) => i.note), ['The total says $0.00, it should be $42.00', '', 'Show "Order confirmed", not an empty cart, and a way to get help with it']);

    const all = JSON.stringify(report);
    for (const secret of SECRETS) assert.ok(!all.includes(secret), `${secret} is not in the report`);
    assert.doesNotMatch(all, /authorization|set-cookie|"cookie"/i);
    // A cookie set to true no longer blanks every true.
    const session = report.steps.find((s) => s.kind === 'call' && s.call.url.endsWith('/api/session'));
    assert.ok(session?.kind === 'call' && session.call.responseBody === '{"jwt":"•••","isMultiStep":true}', `the session call kept its flag: ${session?.kind === 'call' ? session.call.responseBody : 'none'}`);
    const s3 = report.steps.find((s) => s.kind === 'call' && s.call.url.includes('/files/receipt.png'));
    assert.ok(s3?.kind === 'call' && /X-Amz-Date=20261120T000000Z/.test(s3.call.url), 'the signed link keeps its shape');

    if (process.env.SITE_URL) {
      const viewer = await context.newPage();
      const [parsed] = findReportLinks(link);
      await viewer.goto(`${process.env.SITE_URL}/r/${parsed!.id}#${parsed!.key}`);
      await viewer.getByLabel('Password').fill(password);
      await viewer.getByRole('button', { name: 'Open' }).click();
      await viewer.getByRole('heading', { level: 1, name: 'The total says $0.00, it should be $42.00' }).waitFor();
      await viewer.getByRole('button', { name: 'Open in The Agent Office' }).waitFor();
      assert.equal(await viewer.locator('.report-item').count(), 3);
      await shot(viewer, 'viewer', true);
      await viewer.close();
    }

    // Closed, the link and password are still in the toolbar menu's Recent reports.
    await panel(page).locator('button[data-act=done]').click();
    await panel(page).locator('.panel').waitFor({ state: 'detached' });
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${new URL(worker.url()).host}/popup.html`);
    const recent = popup.locator('#recent-list li');
    await recent.first().waitFor();
    assert.equal(await popup.locator('#recent-title').textContent(), 'Recent reports');
    assert.match((await recent.first().textContent()) ?? '', /^localhost.*The total says \$0\.00, it should be \$42\.00/);
    assert.deepEqual(await recent.first().locator('button').allTextContents(), ['Copy link', 'Copy password', 'Open']);
    const saved = (await worker.evaluate(() => chrome.storage.local.get('recent'))).recent as Array<{ link: string; password: string }>;
    assert.deepEqual([saved[0]!.link, saved[0]!.password], [link, password]);
    await shot(popup, 'recent-reports');
    await popup.close();
    await page.close();
  });

  it('pins a sign-in form without the password typed into it or the one in its textarea', async () => {
    const page = await context.newPage();
    await page.goto(`${SHOP}/login`);
    await page.fill('[name=email]', 'qa@example.com');
    await page.fill('[name=password]', 'hunter2pass');
    await openPanel(page);
    await leave(page, 'pin', 'Nothing happens when I sign in', () => page.click('#login', { position: { x: 2, y: 2 } }));
    const { report } = await create(page, 'pinned-form');
    const pin = report.items[0]!;
    assert.ok(pin.kind === 'pin' && pin.element.tag === 'form' && pin.element.html.includes('name="recovery_password"'), `the form itself was pinned, not ${pin.kind === 'pin' ? pin.element.html.slice(0, 80) : pin.kind}`);
    const all = JSON.stringify(report);
    for (const secret of SECRETS) assert.ok(!all.includes(secret), `${secret} is not in the report`);
    await page.close();
  });

  it('records across a redirect and a new tab opened from the page, with the debugger', async () => {
    const page = await context.newPage();
    await page.goto(`${SHOP}/cart`);
    await openPanel(page);
    await panel(page).locator('button[data-act=record]').click();
    await panel(page).locator('.badge').waitFor();
    await page.goto(`${SHOP}/old-cart`);
    await page.waitForURL(`${SHOP}/cart`);
    await page.click('#checkout-btn');
    await page.waitForURL(`${SHOP}/cart?error=1`);
    const [help] = await Promise.all([context.waitForEvent('page'), page.click('#help')]);
    await help.waitForLoadState();
    await help.click('#contact');
    await page.bringToFront();
    await panel(page).locator('.badge').filter({ hasText: /Recording · \d+ steps/ }).waitFor();
    await shot(page, 'recording');
    await openPanel(page);
    const { report } = await create(page, 'recorded-report');

    assert.equal(report.mode, 'record');
    const steps = report.steps.map(label);
    for (const want of ['redirect /cart', 'click Checkout', 'POST /api/orders 500', 'new_tab /help', 'click Contact us']) {
      assert.ok(steps.includes(want), `${want} in ${steps.join(', ')}`);
    }
    // The debugger's copy of the call, with its body; the page hooks' copy is dropped.
    assert.equal(steps.filter((s) => s === 'POST /api/orders 500').length, 1);
    const all = JSON.stringify(report);
    for (const secret of SECRETS) assert.ok(!all.includes(secret), `${secret} is not in the report`);
    await help.close();
    await page.close();
  });

  it('says to open the office and sign in, instead of Create, when the office isn\'t running', async () => {
    await stopOffice();
    try {
      const page = await context.newPage();
      await page.goto(`${SHOP}/cart`);
      const uploads = uploadedWith.length;
      await openPanel(page);
      await panel(page).locator('.signed-out:not([hidden])').filter({ hasText: SIGN_IN_FIRST }).waitFor();
      assert.equal(await panel(page).locator('button[data-act=create]').count(), 0, 'no Create button');
      assert.equal(await panel(page).locator('.who:not([hidden])').count(), 0);
      await shot(page, 'panel-office-closed');
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${REPORTER_EXTENSION_ID}/popup.html`);
      await popup.locator('#who.signed-out').filter({ hasText: SIGN_IN_FIRST }).waitFor();
      await shot(popup, 'popup-office-closed');
      await popup.close();
      assert.equal(uploadedWith.length, uploads, 'nothing uploaded');
      await page.close();
    } finally {
      await startOffice(officePort);
    }
  });

  it('says to sign in when nobody is, and offers Create once someone is', async () => {
    officeState = 'signed-out';
    try {
      const page = await context.newPage();
      await page.goto(`${SHOP}/cart`);
      await openPanel(page);
      await panel(page).locator('.signed-out:not([hidden])').filter({ hasText: SIGN_IN_FIRST }).waitFor();
      assert.equal(await panel(page).locator('button[data-act=create]').count(), 0, 'no Create button');
      const popup = await context.newPage();
      await popup.goto(`chrome-extension://${REPORTER_EXTENSION_ID}/popup.html`);
      await popup.locator('#who.signed-out').filter({ hasText: SIGN_IN_FIRST }).waitFor();
      await popup.close();

      officeState = 'signed-in';
      await page.bringToFront();
      await panel(page).locator('button[data-act=check]').click();
      await panel(page).locator('.who:not([hidden])').filter({ hasText: `Reporting as ${EMAIL}` }).waitFor();
      await panel(page).locator('button[data-act=create]').waitFor();
      const signedIn = await context.newPage();
      await signedIn.goto(`chrome-extension://${REPORTER_EXTENSION_ID}/popup.html`);
      await signedIn.locator('#who:not(.signed-out)').filter({ hasText: `Reporting as ${EMAIL}` }).waitFor();
      await shot(signedIn, 'popup-signed-in');
      await signedIn.close();
      await page.close();
    } finally {
      officeState = 'signed-in';
    }
  });
});

// 2f899c1b (#738): "Reporter 0.1.3"; its name and popup read "The Agent Office Reporter".
describe('the Chrome Reporter listing', () => {
  const read = (file: string) => readFileSync(join(root, file), 'utf8');

  it('is named "The Agent Office Reporter", at version 0.1.3, in the manifest and the package alike', () => {
    const manifest = JSON.parse(read('static/manifest.json')) as { name: string; version: string };
    const pack = JSON.parse(read('package.json')) as { version: string };
    assert.equal(manifest.name, 'The Agent Office Reporter');
    assert.equal(manifest.version, '0.1.3');
    assert.equal(pack.version, manifest.version);
  });

  it('is headed "The Agent Office Reporter" in its popup, as the loaded extension shows it', async () => {
    const popup = await context.newPage();
    await popup.goto(`chrome-extension://${REPORTER_EXTENSION_ID}/popup.html`);
    assert.equal(await popup.locator('h1').first().innerText(), 'The Agent Office Reporter');
    await popup.close();
  });
});
