import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { NO_FIGMA } from '../protocol.js';
import { FigmaAccounts } from './accounts.js';

/** Figma's /v1/me for each token: a user, or the status it is turned down with. */
const USERS: Record<string, { id: string; email: string; handle: string } | number> = {
  'figd_me': { id: '1', email: 'me@home.dev', handle: 'Me' },
  'figd_me_new': { id: '1', email: 'me@home.dev', handle: 'Me' },
  'figd_client': { id: '2', email: 'me@client.com', handle: 'Me at Client' },
  'figd_bad': 401,
  'figd_noscope': 403,
};

const fakeFetch = (async (_url: string, init?: RequestInit) => {
  const user = USERS[new Headers(init?.headers).get('x-figma-token') ?? ''];
  if (typeof user === 'number') {
    return new Response(JSON.stringify({ status: user, err: user === 401 ? 'Invalid token' : 'Invalid scope(s): current_user:read' }), { status: user });
  }
  return new Response(JSON.stringify(user));
}) as unknown as typeof fetch;

describe('FigmaAccounts', () => {
  let dir: string;
  let accounts: FigmaAccounts;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'figma-accounts-'));
    accounts = new FigmaAccounts({ fetch: fakeFetch, dir });
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('keeps a token Figma accepts, makes the first account the default, and never shows tokens', async () => {
    await accounts.add('  figd_me \n');
    await accounts.add('figd_client');
    const view = accounts.view();
    assert.deepEqual(view.accounts.map((a) => a.email), ['me@home.dev', 'me@client.com']);
    assert.equal(view.defaultId, '1');
    assert.ok(!JSON.stringify(view).includes('figd_'));
    assert.equal(statSync(join(dir, 'accounts.json')).mode & 0o777, 0o600);
    assert.equal(accounts.accountFor(null)?.token, 'figd_me');
  });

  it('replaces the token of an account added again, which renews an expired one', async () => {
    await accounts.add('figd_me');
    accounts.markExpired('1');
    assert.equal(accounts.view().accounts[0]!.expired, true);
    await accounts.add('figd_me_new');
    assert.equal(accounts.view().accounts.length, 1);
    assert.equal(accounts.view().accounts[0]!.expired, false);
    assert.equal(accounts.accountFor(null)?.token, 'figd_me_new');
  });

  it('says why a token is turned down, and keeps nothing', async () => {
    await assert.rejects(accounts.add('   '), /Paste the token/);
    await assert.rejects(accounts.add('figd_bad'), /turned that token down/);
    await assert.rejects(accounts.add('figd_noscope'), /Current user set to Read-only/);
    assert.deepEqual(accounts.view().accounts, []);
  });

  it("gives a repo its own account, none, or the default", async () => {
    await accounts.add('figd_me');
    await accounts.add('figd_client');
    accounts.setRepo('/code/client-app', '2');
    accounts.setRepo('/code/secret', NO_FIGMA);
    assert.equal(accounts.accountFor('/code/client-app')?.email, 'me@client.com');
    assert.equal(accounts.hasOwn('/code/client-app'), true);
    assert.equal(accounts.accountFor('/code/secret'), null);
    assert.equal(accounts.accountFor('/code/other')?.email, 'me@home.dev');
    assert.equal(accounts.hasOwn('/code/other'), false);

    accounts.setRepo('/code/client-app', null);
    assert.equal(accounts.accountFor('/code/client-app')?.email, 'me@home.dev');
    assert.throws(() => accounts.setRepo('/code/x', '99'), /Add that Figma account first/);
    assert.throws(() => accounts.setDefault('99'), /Add that Figma account first/);
  });

  it('sends repos back to the default when their account is removed, and moves the default on', async () => {
    await accounts.add('figd_me');
    await accounts.add('figd_client');
    accounts.setRepo('/code/client-app', '2');
    accounts.remove('2');
    assert.deepEqual(accounts.view().repos, []);
    assert.equal(accounts.accountFor('/code/client-app')?.email, 'me@home.dev');

    accounts.remove('1');
    assert.equal(accounts.view().defaultId, null);
    assert.equal(accounts.accountFor(null), null);
    assert.throws(() => accounts.remove('1'), /not here any more/);
    assert.ok(!readFileSync(join(dir, 'accounts.json'), 'utf8').includes('figd_'));
  });
});
