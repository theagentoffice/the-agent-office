import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { ReportLink, Report } from '../bug-report-format.js';

// The config is in the state folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-reporter-route-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { BugReports } = await import('../bug-report.js');
const { sealedFixture } = await import('../bug-report-fixture.js');
const { REPORTER_ORIGIN, ReporterSession } = await import('../reporter.js');

after(() => rmSync(home, { recursive: true, force: true }));

const USER = '6f1c2a7e-3b1d-4c9a-8e2f-1a2b3c4d5e6f';
const KEY = 'K'.repeat(43);
const LINK = `https://theagentoffice.app/r/lockedlockedlock#${KEY}`;
const PASSWORD = 'abcd-efgh-jkmn-pqrs';

/** A Supabase-shaped access token: only its claims are read here; Supabase checks the signature. */
const jwt = (claims: Record<string, unknown>) => `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: USER, ...claims })).toString('base64url')}.sig`;
const inAnHour = () => Math.floor(Date.now() / 1000) + 3600;

async function office(opts: { onTokenAsk?: () => void } = {}) {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  const bus = new EventBus();
  let asks = 0;
  bus.subscribe((e) => {
    if (e.type === 'remote.token') {
      asks++;
      opts.onTokenAsk?.();
    }
  });
  const offered: Array<{ link: ReportLink; report: Report }> = [];
  const bugReports = new BugReports(async () => sealedFixture(KEY, PASSWORD));
  const token = 'test-token';
  const app = await buildServer({
    cfg,
    repos: new Repositories(openDb(':memory:')),
    bus,
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] }, bugReports, offerReportTicket: (link: ReportLink, report: Report) => offered.push({ link, report }) } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
    reporter: new ReporterSession(bus, Date.now, 50),
  });
  const reporter = (method: 'GET' | 'POST', url: string, origin: string | null = REPORTER_ORIGIN, payload?: unknown) =>
    app.inject({ method, url, headers: origin === null ? {} : { origin }, ...(payload === undefined ? {} : { payload: payload as object }) });
  const signIn = (accessToken: string) => app.inject({ method: 'POST', url: '/api/remote/session', headers: { [SESSION_HEADER]: token }, payload: { userId: USER, accessToken } });
  const signOut = () => app.inject({ method: 'DELETE', url: '/api/account/session', headers: { [SESSION_HEADER]: token } });
  return { app, reporter, signIn, signOut, offered, bugReports, asks: () => asks };
}

describe('the Chrome reporter\'s sign-in from the office', () => {
  it('answers only the reporter extension: never a web page, another extension or no origin', async () => {
    const { reporter, signIn } = await office();
    await signIn(jwt({ exp: inAnHour(), email: 'qa@example.com' }));
    for (const origin of [null, 'https://evil.example', 'http://127.0.0.1:4317', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', `${REPORTER_ORIGIN}.evil.example`, 'null']) {
      const res = await reporter('POST', '/reporter/session', origin);
      assert.equal(res.statusCode, 403, String(origin));
      assert.deepEqual(res.json(), { error: 'Only The Agent Office reporter may ask.' });
      assert.doesNotMatch(res.body, /eyJ/);
    }
  });

  it('lends the signed-in token and email to the extension, uncached', async () => {
    const { reporter, signIn } = await office();
    const accessToken = jwt({ exp: inAnHour(), email: 'qa@example.com' });
    await signIn(accessToken);
    const res = await reporter('POST', '/reporter/session');
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { accessToken, email: 'qa@example.com' });
    assert.equal(res.headers['access-control-allow-origin'], REPORTER_ORIGIN);
    assert.equal(res.headers['cache-control'], 'no-store');
  });

  it('says to open the office and sign in when nobody is, after asking the window', async () => {
    const { reporter, asks } = await office();
    const res = await reporter('POST', '/reporter/session');
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.json(), { error: 'Open The Agent Office and sign in to create reports.' });
    assert.equal(asks(), 1);
  });

  it('swaps a token about to expire for the window\'s fresh one', async () => {
    const fresh = jwt({ exp: inAnHour(), email: 'qa@example.com' });
    let signIn: (t: string) => unknown = () => {};
    const o = await office({ onTokenAsk: () => void signIn(fresh) });
    signIn = o.signIn;
    await o.signIn(jwt({ exp: Math.floor(Date.now() / 1000) + 30, email: 'qa@example.com' }));
    const res = await o.reporter('POST', '/reporter/session');
    assert.deepEqual(res.json(), { accessToken: fresh, email: 'qa@example.com' });
    assert.equal(o.asks(), 1);
  });

  it('with no window to refresh it, lends the last token while it is valid, and none once expired', async () => {
    const { reporter, signIn, asks } = await office();
    const soon = jwt({ exp: Math.floor(Date.now() / 1000) + 30 });
    await signIn(soon);
    assert.deepEqual((await reporter('POST', '/reporter/session')).json(), { accessToken: soon, email: null });
    await signIn(jwt({ exp: Math.floor(Date.now() / 1000) - 5 }));
    assert.equal((await reporter('POST', '/reporter/session')).statusCode, 401);
    assert.equal(asks(), 2);
  });

  it('lends nothing once the window signs out, though the last token is still valid', async () => {
    const { reporter, signIn, signOut } = await office();
    const accessToken = jwt({ exp: inAnHour(), email: 'qa@example.com' });
    await signIn(accessToken);
    assert.equal((await reporter('POST', '/reporter/session')).statusCode, 200);
    assert.deepEqual((await signOut()).json(), { ok: true });
    const res = await reporter('POST', '/reporter/session');
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.json(), { error: 'Open The Agent Office and sign in to create reports.' });
    assert.doesNotMatch(res.body, /eyJ/);
  });

  it('takes sign-out only with the office session token', async () => {
    const { app, reporter, signIn } = await office();
    await signIn(jwt({ exp: inAnHour() }));
    assert.equal((await app.inject({ method: 'DELETE', url: '/api/account/session', headers: { origin: REPORTER_ORIGIN } })).statusCode, 401);
    assert.equal((await reporter('POST', '/reporter/session')).statusCode, 200);
  });

  it('ignores a token that isn\'t the signed-in user\'s', async () => {
    const { reporter, signIn } = await office();
    await signIn(jwt({ sub: 'someone-else', exp: inAnHour() }));
    assert.equal((await reporter('POST', '/reporter/session')).statusCode, 401);
  });
});

describe('a report the Chrome reporter hands the office', () => {
  it('keeps the password in the locked store and has Pam ask about the whole link', async () => {
    const { reporter, offered, bugReports } = await office();
    const res = await reporter('POST', '/reporter/reports', REPORTER_ORIGIN, { link: LINK, password: PASSWORD });
    assert.equal(res.statusCode, 200, res.body);
    assert.deepEqual(res.json(), { ok: true });
    assert.equal(offered.length, 1);
    assert.equal(offered[0]!.link.url, LINK);
    assert.equal(offered[0]!.report.items[0]!.note, 'The total says "$0.00", it should be "$42.00"');
    assert.equal(await bugReports.passwords.get('lockedlockedlock'), PASSWORD);
    assert.doesNotMatch(res.body, new RegExp(PASSWORD));
  });

  it('refuses any origin but the reporter\'s, and keeps nothing', async () => {
    const { reporter, offered, bugReports } = await office();
    for (const origin of [null, 'https://evil.example', 'chrome-extension://aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa']) {
      assert.equal((await reporter('POST', '/reporter/reports', origin, { link: LINK, password: PASSWORD })).statusCode, 403, String(origin));
    }
    assert.equal(offered.length, 0);
    assert.equal(await bugReports.passwords.get('lockedlockedlock'), null);
  });

  it('refuses a missing or partial link, a missing password and a wrong one', async () => {
    const { reporter, offered } = await office();
    const send = (payload: unknown) => reporter('POST', '/reporter/reports', REPORTER_ORIGIN, payload);
    assert.deepEqual((await send({ password: PASSWORD })).json(), { error: 'Send the report\'s whole link.' });
    assert.equal((await send({ link: 'https://theagentoffice.app/r/lockedlockedlock', password: PASSWORD })).statusCode, 400);
    assert.equal((await send({ link: `see ${LINK}`, password: PASSWORD })).statusCode, 400);
    assert.deepEqual((await send({ link: LINK, password: ' ' })).json(), { error: 'Send the report\'s password.' });
    assert.equal((await send({ link: LINK, password: 'x'.repeat(201) })).statusCode, 400);
    const wrong = await send({ link: LINK, password: 'zzzz-zzzz-zzzz-zzzz' });
    assert.equal(wrong.statusCode, 403);
    assert.deepEqual(wrong.json(), { error: 'That password doesn\'t open this report.' });
    assert.equal(offered.length, 0);
  });
});
