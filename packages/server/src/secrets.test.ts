import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { NO_SECRETS, officeSecrets, SecretError, SecretStore, type SecretCipher } from './secrets.js';

const home = mkdtempSync(join(tmpdir(), 'agent-office-secrets-'));
after(() => rmSync(home, { recursive: true, force: true }));

/** Stands in for safeStorage: reversible, and plainly not the value. */
const cipher: SecretCipher = {
  encrypt: async (v) => `sealed:${Buffer.from(v).reverse().toString('hex')}`,
  decrypt: async (v) => Buffer.from(v.slice('sealed:'.length), 'hex').reverse().toString(),
};

describe('saved secrets', () => {
  it('keeps only sealed values in its file, and gives back names, never values', async () => {
    const file = join(home, 'one', 'secrets.json');
    const store = new SecretStore(cipher, file);
    await store.save('/repos/api', 'API_TOKEN', 'tok-123456\n');
    await store.save('/repos/api', 'DB_PASS', 'hunter2-long');
    const onDisk = readFileSync(file, 'utf8');
    assert.doesNotMatch(onDisk, /tok-123456|hunter2-long/);
    assert.deepEqual(store.names('/repos/api'), ['API_TOKEN', 'DB_PASS']);
    // A fresh store reads the same file; pasted whitespace was trimmed.
    const again = new SecretStore(cipher, file);
    assert.deepEqual(Object.fromEntries(await again.values('/repos/api', ['API_TOKEN', 'NOPE'])), { API_TOKEN: 'tok-123456' });
  });

  it("keeps each repo's apart", async () => {
    const store = new SecretStore(cipher, join(home, 'two.json'));
    await store.save('/repos/api', 'API_TOKEN', 'api-value');
    await store.save('/repos/web', 'API_TOKEN', 'web-value');
    assert.equal((await store.values('/repos/web', ['API_TOKEN'])).get('API_TOKEN'), 'web-value');
    assert.deepEqual(store.names('/repos/other'), []);
    assert.equal(store.remove('/repos/api', 'API_TOKEN'), true);
    assert.equal(store.remove('/repos/api', 'API_TOKEN'), false);
    assert.deepEqual(store.names('/repos/api'), []);
    assert.deepEqual(store.names('/repos/web'), ['API_TOKEN']);
  });

  it('logs nothing, so no value reaches a log', async () => {
    const said: unknown[] = [];
    const saved = { log: console.log, warn: console.warn, error: console.error, info: console.info };
    console.log = console.warn = console.error = console.info = (...args: unknown[]) => void said.push(args);
    try {
      const store = new SecretStore(cipher, join(home, 'three.json'));
      await store.save('/r', 'KEY', 'never-logged-value');
      await store.values('/r', ['KEY']);
      await assert.rejects(store.save('/r', 'bad name', 'never-logged-value'), SecretError);
    } finally {
      Object.assign(console, saved);
    }
    assert.deepEqual(said, []);
  });

  it('turns away a bad name or an empty value', async () => {
    const store = new SecretStore(cipher, null);
    await assert.rejects(store.save('/r', '1ABC', 'x'), /starts with a letter/);
    await assert.rejects(store.save('/r', 'ABC', '   '), /Type the value/);
    assert.deepEqual(store.names('/r'), []);
  });

  it('saves nothing without the desktop app', async () => {
    const store = officeSecrets({});
    assert.equal(store.available, false);
    await assert.rejects(store.save('/r', 'API_TOKEN', 'v'), new SecretError(NO_SECRETS));
  });

  it("uses the sandbox's stand-in when asked, in memory only", async () => {
    const store = officeSecrets({ AGENT_OFFICE_SANDBOX_SECRETS: '1' });
    await store.save('/r', 'API_TOKEN', 'sandbox-value');
    assert.equal((await store.values('/r', ['API_TOKEN'])).get('API_TOKEN'), 'sandbox-value');
  });
});

describe('saved Preview logins', () => {
  it('keeps the password sealed in the same file as the secrets, and lists sites and usernames only', async () => {
    const file = join(home, 'logins', 'secrets.json');
    const store = new SecretStore(cipher, file);
    await store.save('/repos/web', 'API_TOKEN', 'tok-123456');
    assert.deepEqual(await store.saveLogin('/repos/web', 'http://localhost:5173/login?next=/', 'ada@example.com', 'hunter2-long'), { origin: 'http://localhost:5173', username: 'ada@example.com' });
    assert.doesNotMatch(readFileSync(file, 'utf8'), /hunter2-long|tok-123456/);
    const again = new SecretStore(cipher, file);
    assert.deepEqual(again.savedLogins('/repos/web'), [{ origin: 'http://localhost:5173', username: 'ada@example.com' }]);
    assert.deepEqual(again.names('/repos/web'), ['API_TOKEN']);
    assert.deepEqual(await again.login('/repos/web', 'http://localhost:5173/dashboard'), { username: 'ada@example.com', password: 'hunter2-long' });
  });

  it('looks one up by repo and site, replaces it on a second save, and removes it', async () => {
    const store = new SecretStore(cipher, null);
    await store.saveLogin('/repos/web', 'http://localhost:5173', 'ada', 'first-password');
    await store.saveLogin('/repos/web', 'http://localhost:5173/', 'bea', 'second-password');
    await store.saveLogin('/repos/api', 'http://localhost:5173', 'cy', 'api-password');
    assert.deepEqual(store.savedLogins('/repos/web'), [{ origin: 'http://localhost:5173', username: 'bea' }]);
    assert.deepEqual(await store.login('/repos/web', 'http://localhost:5173/x'), { username: 'bea', password: 'second-password' });
    assert.equal(await store.login('/repos/web', 'http://localhost:3000/'), null);
    assert.equal(await store.login('/repos/other', 'http://localhost:5173/'), null);
    assert.equal(store.removeLogin('/repos/web', 'http://localhost:5173'), true);
    assert.equal(store.removeLogin('/repos/web', 'http://localhost:5173'), false);
    assert.equal(await store.login('/repos/web', 'http://localhost:5173/'), null);
    assert.deepEqual(store.savedLogins('/repos/api'), [{ origin: 'http://localhost:5173', username: 'cy' }]);
  });

  it('changes a login\'s username and password, keeping the password when none is given', async () => {
    const store = new SecretStore(cipher, null);
    await store.saveLogin('/repos/web', 'https://auth.example.com', 'ada', 'hunter2-long');
    assert.deepEqual(await store.updateLogin('/repos/web', 'https://auth.example.com/', { username: 'ada@example.com', password: '' }), { origin: 'https://auth.example.com', username: 'ada@example.com' });
    assert.deepEqual(await store.login('/repos/web', 'https://auth.example.com'), { username: 'ada@example.com', password: 'hunter2-long' });
    await store.updateLogin('/repos/web', 'https://auth.example.com', { password: 'new-password' });
    assert.deepEqual(await store.login('/repos/web', 'https://auth.example.com'), { username: 'ada@example.com', password: 'new-password' });

    assert.equal(await store.updateLogin('/repos/web', 'https://nope.example.com', { username: 'x' }), null);
    assert.equal(await store.updateLogin('/repos/other', 'https://auth.example.com', { username: 'x' }), null);
    await assert.rejects(store.updateLogin('/repos/web', 'https://auth.example.com', { password: 'abc' }), /shorter than 4/);
    await assert.rejects(store.updateLogin('/repos/web', 'https://auth.example.com', { username: 'x'.repeat(501) }), /at most 500/);
    assert.deepEqual(await store.login('/repos/web', 'https://auth.example.com'), { username: 'ada@example.com', password: 'new-password' });
    await assert.rejects(new SecretStore(null, null).updateLogin('/repos/web', 'https://auth.example.com', {}), /desktop app/);
  });

  it('keeps the saved username when a login is saved again from a password-only page, as the second step of a two-step sign-in', async () => {
    const store = new SecretStore(cipher, null);
    assert.deepEqual(await store.saveLogin('/repos/web', 'https://auth.example.com', 'ada@example.com', 'first-pass-123'), { origin: 'https://auth.example.com', username: 'ada@example.com' });
    assert.deepEqual(await store.saveLogin('/repos/web', 'https://auth.example.com/u/login/password', '', 'second-pass-456'), { origin: 'https://auth.example.com', username: 'ada@example.com' });
    assert.deepEqual(await store.login('/repos/web', 'https://auth.example.com'), { username: 'ada@example.com', password: 'second-pass-456' });
    assert.deepEqual(await store.saveLogin('/repos/web', 'https://new.example.com', '', 'third-pass-789'), { origin: 'https://new.example.com', username: '' });
  });

  it('lets only one of two edits moving logins to the same site at once win, and the other keeps its login where it was', async () => {
    const slow = { encrypt: async (v: string) => (await new Promise((r) => setTimeout(r, 5)), cipher.encrypt(v)), decrypt: cipher.decrypt };
    const store = new SecretStore(slow, null);
    await store.saveLogin('/repos/web', 'https://a.example.com', 'ada', 'pass-a-123');
    await store.saveLogin('/repos/web', 'https://b.example.com', 'bea', 'pass-b-123');
    const [a, b] = await Promise.allSettled([
      store.updateLogin('/repos/web', 'https://a.example.com', { site: 'https://c.example.com', password: 'new-a-123' }),
      store.updateLogin('/repos/web', 'https://b.example.com', { site: 'https://c.example.com', password: 'new-b-123' }),
    ]);
    assert.deepEqual([a.status, b.status], ['fulfilled', 'rejected']);
    assert.match(String((b as PromiseRejectedResult).reason), /changed while this was saving/);
    assert.deepEqual(await store.login('/repos/web', 'https://c.example.com'), { username: 'ada', password: 'new-a-123' });
    assert.deepEqual(await store.login('/repos/web', 'https://b.example.com'), { username: 'bea', password: 'pass-b-123' });
    assert.equal(await store.login('/repos/web', 'https://a.example.com'), null);
  });

  it('moves a login to another site with its password, unless that site has a login of its own', async () => {
    const store = new SecretStore(cipher, null);
    await store.saveLogin('/repos/web', 'https://auth.example.com', 'ada', 'hunter2-long');
    await store.saveLogin('/repos/web', 'https://taken.example.com', 'bea', 'other-pass-123');
    assert.deepEqual(await store.updateLogin('/repos/web', 'https://auth.example.com', { site: 'https://login.example.com/u/login', password: '' }), { origin: 'https://login.example.com', username: 'ada' });
    assert.equal(await store.login('/repos/web', 'https://auth.example.com'), null);
    assert.deepEqual(await store.login('/repos/web', 'https://login.example.com'), { username: 'ada', password: 'hunter2-long' });
    await assert.rejects(store.updateLogin('/repos/web', 'https://login.example.com', { site: 'https://taken.example.com' }), /already saved for taken\.example\.com/);
    await assert.rejects(store.updateLogin('/repos/web', 'https://login.example.com', { site: 'javascript:alert(1)' }), /http or https/);
    assert.deepEqual(store.savedLogins('/repos/web'), [{ origin: 'https://login.example.com', username: 'ada' }, { origin: 'https://taken.example.com', username: 'bea' }]);
  });

  it('lists every repo\'s logins together, by repo then site, never a password', async () => {
    const store = new SecretStore(cipher, null);
    await store.saveLogin('/repos/web', 'http://localhost:5173', 'ada', 'web-password');
    await store.saveLogin('/repos/api', 'http://localhost:4000', 'cy', 'api-password');
    await store.saveLogin('/repos/api', 'http://localhost:3000', 'bea', 'api-password-2');
    assert.deepEqual(store.allLogins(), [
      { repo: '/repos/api', origin: 'http://localhost:3000', username: 'bea' },
      { repo: '/repos/api', origin: 'http://localhost:4000', username: 'cy' },
      { repo: '/repos/web', origin: 'http://localhost:5173', username: 'ada' },
    ]);
    assert.doesNotMatch(JSON.stringify(store.allLogins()), /password/);
  });

  it('turns away a site that is not http or https, a password too short to mask, or no desktop app', async () => {
    const store = new SecretStore(cipher, null);
    await assert.rejects(store.saveLogin('/r', 'file:///etc/passwd', 'ada', 'pw-123456'), /http or https/);
    await assert.rejects(store.saveLogin('/r', 'http://localhost:5173', 'ada', ''), /no password/);
    await assert.rejects(store.saveLogin('/r', 'http://localhost:5173', 'ada', 'abc'), /can't be hidden from workers/);
    await assert.rejects(new SecretStore(null, null).saveLogin('/r', 'http://localhost:5173', 'ada', 'pw-123456'), new SecretError(NO_SECRETS));
    assert.deepEqual(store.savedLogins('/r'), []);
  });
});
