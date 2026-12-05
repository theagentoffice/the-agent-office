import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// Approving a phone saves it to config.json, so these tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-mobile-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { DEFAULT_CONFIG, loadConfig } = await import('../../config.js');
const { FRESH_MS, ReplayGuard, deviceCode, macProof, open, seal, sessionKeys } = await import('./crypto.js');
const { FakePhone, USER, approvedPhone, fakeToken, macKeys, settle, startAdapter } = await import('./test-phone.js');
const { PENDING_TTL_MS, PhoneError, tokenExpiry } = await import('./mobile-adapter.js');

after(() => rmSync(home, { recursive: true, force: true }));

describe('encryption', () => {
  it('gives the Mac and the phone matching keys, and nobody else', async () => {
    const mac = await macKeys();
    const phone = await macKeys();
    const stranger = await macKeys();
    const macSide = await sessionKeys(mac.privateKey, phone.publicKey, 'mac');
    const phoneSide = await sessionKeys(phone.privateKey, mac.publicKey, 'phone');
    const sealed = await seal(macSide.send, { method: 'ping' });
    assert.deepEqual((await open(phoneSide.receive, sealed)).message, { method: 'ping' });
    await assert.rejects(open((await sessionKeys(stranger.privateKey, mac.publicKey, 'phone')).receive, sealed));
    assert.doesNotMatch(Buffer.from(sealed.ct, 'base64url').toString('latin1'), /ping/);
  });

  it('uses one key each way, so a frame cannot be bounced back to its sender', async () => {
    const mac = await macKeys();
    const phone = await macKeys();
    const macSide = await sessionKeys(mac.privateKey, phone.publicKey, 'mac');
    const fromPhone = await seal((await sessionKeys(phone.privateKey, mac.publicKey, 'phone')).send, { method: 'worker.hire' });
    // The phone's own frame, delivered back to the phone, does not open there.
    await assert.rejects(open((await sessionKeys(phone.privateKey, mac.publicKey, 'phone')).receive, fromPhone));
    assert.equal((await open(macSide.receive, fromPhone)).message !== undefined, true);
  });

  it('turns away a message seen before, or too old or too new to tell', () => {
    const guard = new ReplayGuard();
    const now = Date.now();
    assert.equal(guard.accept({ mid: 'a', ts: now }, now), true);
    assert.equal(guard.accept({ mid: 'a', ts: now }, now + 1000), false);
    assert.equal(guard.accept({ mid: 'b', ts: now - FRESH_MS - 1 }, now), false);
    assert.equal(guard.accept({ mid: 'c', ts: now + FRESH_MS + 1 }, now), false);
  });

  it('signs the relay proof over the method, path, time and body', async () => {
    const keys = await macKeys();
    const header = await macProof(keys, 'POST', '/send?role=mac', '{"t":"push"}', 1_800_000_000_000);
    const [key, ts, sig] = header.split('.');
    assert.equal(key, keys.signingPublic);
    assert.equal(ts, '1800000000000');
    const { webcrypto } = await import('node:crypto');
    const publicKey = await webcrypto.subtle.importKey('raw', Buffer.from(key!, 'base64url'), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
    const bodyHash = Buffer.from(await webcrypto.subtle.digest('SHA-256', new TextEncoder().encode('{"t":"push"}'))).toString('hex');
    const message = new TextEncoder().encode(`agent-office relay v1\nPOST\n/send?role=mac\n1800000000000\n${bodyHash}`);
    assert.equal(await webcrypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, publicKey, Buffer.from(sig!, 'base64url'), message), true);
  });

  it('shows a short code for a key', async () => {
    assert.match(await deviceCode((await macKeys()).publicKey), /^[0-9A-F]{3} [0-9A-F]{3}$/);
  });
});

describe('device approval', () => {
  it('asks about a new phone, and tells it nothing until allowed', async () => {
    const setup = await startAdapter();
    assert.deepEqual(setup.relay.take('devices'), [{ t: 'devices', approved: [] }]);
    const phone = await FakePhone.make(setup.relay);
    phone.hello('Pixel 9');
    await settle();
    const { pending } = setup.adapter.view();
    assert.deepEqual(pending, [{ id: phone.id, name: 'Pixel 9', code: await deviceCode(phone.publicKey) }]);
    assert.ok(setup.events.some((e) => e.type === 'remote' && e.remote.pending.length === 1));
    assert.deepEqual(setup.relay.take('welcome'), []);

    await setup.adapter.allow(phone.id);
    assert.deepEqual(setup.relay.take('devices'), [{ t: 'devices', approved: [phone.id] }]);
    const [welcome] = setup.relay.take('welcome');
    assert.equal(welcome!.to, phone.id);
    assert.equal(loadConfig().remote.devices[0]?.publicKey, phone.publicKey);
    assert.deepEqual(setup.adapter.view().pending, []);
  });

  it('answers an approved phone over the encrypted channel', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    const id = await phone.request('ping');
    assert.deepEqual(await phone.answer(id), { id, result: 'pong' });
    // What went over the relay was ciphertext.
    setup.adapter.handle('echo', (params) => params);
    await phone.request('echo', { secret: 'the launch codes' });
    await settle();
    assert.ok(setup.relay.sent.every((f) => !JSON.stringify(f).includes('launch codes')));
  });

  it('lets the relay drop a worker-changed notice for a phone that is away, but never an answer', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    await setup.adapter.workerChanged('a-12345678');
    const [notice] = setup.relay.take('data');
    assert.equal(notice!.droppable, true);
    await phone.request('ping');
    await settle();
    const answers = setup.relay.take('data');
    assert.equal(answers.length, 1);
    assert.equal(answers[0]!.droppable, undefined);
  });

  it('forgets a phone that asked and went away, but not one still asking', async () => {
    const setup = await startAdapter();
    const gone = await FakePhone.make(setup.relay, 'phone-gone0000');
    const here = await FakePhone.make(setup.relay, 'phone-here0000');
    gone.hello();
    here.hello();
    await settle();
    const later = Date.now() + PENDING_TTL_MS - 1000;
    // The waiting phone's minute hello keeps it asking.
    setup.adapter.prunePending(later);
    assert.equal(setup.adapter.view().pending.length, 2);
    const realNow = Date.now;
    Date.now = () => later;
    here.hello();
    await settle();
    Date.now = realNow;
    setup.adapter.prunePending(later + 2000);
    assert.deepEqual(setup.adapter.view().pending.map((p) => p.id), ['phone-here0000']);
  });

  it('runs a request once, however many times the relay delivers it', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    let runs = 0;
    setup.adapter.handle('count', () => ++runs);
    const id = await phone.request('count');
    await phone.answer(id);
    setup.relay.deliver(phone.last!);
    setup.relay.deliver(phone.last!);
    await settle();
    assert.equal(runs, 1);
    assert.deepEqual(await phone.inbox(), []);
  });

  it('tells every phone when the Classic style changes on the Mac, and only when it changes', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    assert.deepEqual(setup.adapter.classicStyle, { style: 'standard', at: 0 });
    setup.adapter.setClassicStyle('ide');
    setup.adapter.setClassicStyle('ide');
    await settle();
    const ide = setup.adapter.classicStyle;
    assert.equal(ide.style, 'ide');
    assert.deepEqual(await phone.inbox(), [{ event: 'style.changed', ...ide }]);
    setup.adapter.setClassicStyle('standard');
    await settle();
    assert.deepEqual(await phone.inbox(), [{ event: 'style.changed', ...setup.adapter.classicStyle }]);
  });

  it("stamps the window's first word after a restart, even when it is the Standard it starts on", async () => {
    // A phone still holds IDE, stamped before the office restarted.
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    setup.adapter.setClassicStyle('standard');
    await settle();
    const told = setup.adapter.classicStyle;
    assert.equal(told.style, 'standard');
    assert.ok(told.at > 0);
    assert.deepEqual(await phone.inbox(), [{ event: 'style.changed', ...told }]);
    // Said again, nothing new.
    setup.adapter.setClassicStyle('standard');
    await settle();
    assert.deepEqual(await phone.inbox(), []);
    assert.deepEqual(setup.adapter.classicStyle, told);
  });

  it('stamps each change later than the last, even within a millisecond, so a phone can tell which is newest', async () => {
    const setup = await startAdapter();
    const realNow = Date.now;
    Date.now = () => 1_000;
    try {
      setup.adapter.setClassicStyle('ide');
      setup.adapter.setClassicStyle('standard');
      setup.adapter.setClassicStyle('ide');
    } finally {
      Date.now = realNow;
    }
    assert.deepEqual(setup.adapter.classicStyle, { style: 'ide', at: 1_002 });
  });

  it("hands the relay a phone's push subscription only when the phone sent it sealed", async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    const sub = { endpoint: 'https://fcm.googleapis.com/fcm/send/x', keys: { p256dh: 'BKey', auth: 'secret' } };
    const id = await phone.request('push.subscribe', { sub });
    assert.deepEqual((await phone.answer(id)).result, { ok: true });
    assert.deepEqual(setup.relay.take('subscribe'), [{ t: 'subscribe', to: phone.id, sub }]);
  });

  it("hands the relay the iOS app's APNs token, and turns away one that is not hex or names no APNs", async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    const token = 'AB'.repeat(32);
    assert.deepEqual((await phone.answer(await phone.request('push.subscribe', { sub: { apns: token, env: 'sandbox' } }))).result, { ok: true });
    assert.deepEqual(setup.relay.take('subscribe'), [{ t: 'subscribe', to: phone.id, sub: { apns: token.toLowerCase(), env: 'sandbox' } }]);
    for (const sub of [{ apns: 'zz'.repeat(32), env: 'production' }, { apns: 'ab', env: 'production' }, { apns: token, env: 'staging' }, { apns: 42, env: 'sandbox' }]) {
      assert.match((await phone.answer(await phone.request('push.subscribe', { sub }))).error, /not complete/);
    }
    assert.deepEqual(setup.relay.take('subscribe'), []);
  });

  it('records pairing, a refused phone, push sign-up and unpairing, with nothing about the phone', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    await phone.answer(await phone.request('push.subscribe', { sub: { endpoint: 'https://push.example/x', keys: { p256dh: 'k', auth: 'a' } } }));
    const stranger = await FakePhone.make(setup.relay, 'phone-bbbbbbbb');
    stranger.hello('Pixel 9');
    await settle();
    setup.adapter.deny(stranger.id);
    await assert.rejects(setup.adapter.allow('gone'));
    setup.adapter.revoke(phone.id);
    setup.adapter.revoke(phone.id);
    assert.deepEqual(setup.tracked, [
      'remote_paired:success', 'remote_push_subscribed', 'remote_paired:denied', 'remote_paired:failure', 'remote_unpaired',
    ]);
  });

  it('records a phone that asked and went away as a pairing that failed, once', async () => {
    const setup = await startAdapter();
    const phone = await FakePhone.make(setup.relay);
    phone.hello();
    await settle();
    setup.adapter.prunePending(Date.now() + PENDING_TTL_MS + 1);
    setup.adapter.prunePending(Date.now() + PENDING_TTL_MS * 2);
    assert.deepEqual(setup.tracked, ['remote_paired:failure']);
  });

  it("tells the relay to drop the office's push subscriptions when another account signs in", async () => {
    const setup = await startAdapter();
    await setup.adapter.switchAccount();
    assert.deepEqual(setup.relay.take('forget'), [{ t: 'forget' }]);
  });

  it('takes the office over from another Mac only when asked', async () => {
    const setup = await startAdapter();
    assert.equal(setup.relay.claimed, 0);
    setup.relay.opts.onLink('conflict');
    assert.equal(setup.adapter.view().link, 'conflict');
    setup.adapter.claim();
    assert.equal(setup.relay.claimed, 1);
  });

  it('turns a denied phone away', async () => {
    const setup = await startAdapter();
    const phone = await FakePhone.make(setup.relay);
    phone.hello();
    await settle();
    setup.adapter.deny(phone.id);
    assert.deepEqual(setup.relay.take('deny'), [{ t: 'deny', to: phone.id }]);
    assert.deepEqual(setup.adapter.view().pending, []);
  });

  it('ignores requests from a phone that is not approved, or claims an approved id with another key', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    const impostor = await FakePhone.make(setup.relay, phone.id);
    impostor.hello();
    await settle();
    assert.deepEqual(setup.relay.take('welcome'), []);
    assert.deepEqual(setup.adapter.view().pending, []);
    await impostor.welcome((await macKeys()).publicKey);
    await impostor.request('ping');
    await settle();
    assert.deepEqual(setup.relay.take('data'), []);
  });

  it('stops answering a revoked phone at once', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    setup.adapter.revoke(phone.id);
    assert.deepEqual(setup.relay.take('devices').at(-1), { t: 'devices', approved: [] });
    await phone.request('ping');
    await settle();
    assert.deepEqual(setup.relay.take('data'), []);
    assert.deepEqual(loadConfig().remote.devices, []);
  });

  it('welcomes an approved phone back with the same key', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    phone.hello();
    await settle();
    assert.equal(setup.relay.take('welcome')[0]?.key, setup.keys.publicKey);
  });

  it('shows a handler error to the phone as it was written', async () => {
    const setup = await startAdapter();
    const phone = await approvedPhone(setup);
    setup.adapter.handle('fail', () => {
      throw new PhoneError('Pick a repo first.');
    });
    const id = await phone.request('fail');
    assert.deepEqual(await phone.answer(id), { id, error: 'Pick a repo first.' });
    const unknown = await phone.request('nope');
    assert.match((await phone.answer(unknown)).error, /Unknown request/);
  });
});

describe('the session token', () => {
  it('waits for a signed-in token before connecting, and asks for a fresh one', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const { MobileAdapter } = await import('./mobile-adapter.js');
    const { EventBus } = await import('../../bus.js');
    const bus = new EventBus();
    const events: string[] = [];
    bus.subscribe((e) => events.push(e.type));
    let started = 0;
    const adapter = new MobileAdapter(cfg, bus, {
      transport: (opts) => ({ start: () => void started++, stop: () => {}, send: () => {} }) as never,
      keys: macKeys,
    });
    await adapter.start();
    assert.equal(adapter.view().link, 'signed_out');
    assert.ok(events.includes('remote.token'));
    assert.equal(started, 0);
    adapter.setSession(USER, fakeToken(USER));
    await settle();
    assert.equal(started, 1);
  });

  it("refuses another user's token", () => {
    assert.equal(tokenExpiry(fakeToken(USER), '22222222-2222-4222-8222-222222222222'), null);
    assert.ok(tokenExpiry(fakeToken(USER), USER)! > Date.now());
  });

  it('stays connected for Slack with the remote control off, but answers no phone', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.remote.enabled = false;
    const relayFrames: Array<Record<string, unknown>> = [];
    const setup = await startAdapter(cfg, { keepOpen: () => true, onFrame: (f) => void relayFrames.push(f) });
    assert.equal(setup.relay.started, true);
    assert.equal(setup.adapter.view().link, 'off');
    setup.relay.deliver({ t: 'slack', team: 'T1' });
    assert.deepEqual(relayFrames, [{ t: 'slack', team: 'T1' }]);
    setup.relay.deliver({ t: 'hello', from: 'phone-aaaaaaaa', name: 'iPhone', key: 'BKey' });
    await settle();
    assert.deepEqual(setup.adapter.view().pending, []);
    setup.adapter.push('done');
    assert.deepEqual(setup.relay.take('push'), []);
  });

  it('stays off when turned off', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    cfg.remote.enabled = false;
    const setup = await startAdapter(cfg);
    assert.equal(setup.relay.started, false);
    assert.equal(setup.adapter.view().link, 'off');
  });
});
