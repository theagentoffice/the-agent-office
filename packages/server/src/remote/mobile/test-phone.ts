/**
 * A pretend relay and phone for the mobile tests: the relay records what the
 * Mac sends, and the phone seals and opens frames the way the real one does.
 */

import { webcrypto } from 'node:crypto';
import { EventBus } from '../../bus.js';
import { DEFAULT_CONFIG, type Config } from '../../config.js';
import type { ServerEvent } from '../../protocol.js';
import { open, seal, sessionKeys, type MacKeys, type SessionKeys } from './crypto.js';
import { MobileAdapter, type MobileAdapterOptions } from './mobile-adapter.js';
import type { RelayClientOptions, RelayTransport } from './relay-client.js';

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;

/** A session token for this user; the adapter only reads its claims. */
export function fakeToken(userId: string, expiresInSeconds = 3600): string {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${part({ alg: 'ES256' })}.${part({ sub: userId, exp: Math.floor(Date.now() / 1000) + expiresInSeconds })}.sig`;
}

export const USER = '11111111-1111-4111-8111-111111111111';

export class FakeRelay implements RelayTransport {
  readonly sent: Array<Record<string, any>> = [];
  started = false;
  opts!: RelayClientOptions;
  start(): void {
    this.started = true;
    this.opts.onLink('online');
    this.opts.onOpen();
  }
  stop(): void {
    this.started = false;
  }
  send(frame: object): void {
    this.sent.push(frame as Record<string, any>);
  }
  claimed = 0;
  claim(): void {
    this.claimed++;
  }
  /** Frames of one kind the Mac sent, taking them out of the record. */
  take(t: string): Array<Record<string, any>> {
    const found = this.sent.filter((f) => f.t === t);
    for (const f of found) this.sent.splice(this.sent.indexOf(f), 1);
    return found;
  }
  deliver(frame: Record<string, unknown>): void {
    this.opts.onFrame(frame);
  }
}

export class FakePhone {
  private constructor(
    readonly id: string,
    readonly publicKey: string,
    private readonly privateKey: webcrypto.CryptoKey,
    private readonly relay: FakeRelay,
  ) {}
  private keys: SessionKeys | null = null;
  private nextId = 1;
  /** The last frame this phone sent, so a test can deliver it again. */
  last: Record<string, unknown> | null = null;

  static async make(relay: FakeRelay, id = 'phone-aaaaaaaa'): Promise<FakePhone> {
    const pair = (await webcrypto.subtle.generateKey(CURVE, true, ['deriveBits'])) as webcrypto.CryptoKeyPair;
    const publicKey = Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url');
    return new FakePhone(id, publicKey, pair.privateKey, relay);
  }

  hello(name = 'iPhone'): void {
    this.relay.deliver({ t: 'hello', from: this.id, name, key: this.publicKey });
  }

  async welcome(macKey: string): Promise<void> {
    this.keys = await sessionKeys(this.privateKey, macKey, 'phone');
  }

  /** Sends a request and returns its id. */
  async request(method: string, params?: Record<string, unknown>): Promise<number> {
    const id = this.nextId++;
    this.last = { t: 'data', from: this.id, ...(await seal(this.keys!.send, { id, method, params })) };
    this.relay.deliver(this.last);
    return id;
  }

  /** Everything the Mac sent this phone, opened. */
  async inbox(): Promise<Array<Record<string, any>>> {
    const frames = this.relay.sent.filter((f) => f.t === 'data' && f.to === this.id);
    for (const f of frames) this.relay.sent.splice(this.relay.sent.indexOf(f), 1);
    return Promise.all(frames.map(async (f) => (await open(this.keys!.receive, { iv: f.iv, ct: f.ct })).message as Record<string, any>));
  }

  /** The answer to one request, waiting for it if need be. */
  async answer(id: number): Promise<Record<string, any>> {
    for (let i = 0; i < 100; i++) {
      const found = (await this.inbox()).find((m) => m.id === id);
      if (found) return found;
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    throw new Error(`no answer to request ${id}`);
  }
}

export async function macKeys(): Promise<MacKeys> {
  const pair = (await webcrypto.subtle.generateKey(CURVE, true, ['deriveBits'])) as webcrypto.CryptoKeyPair;
  const signing = (await webcrypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])) as webcrypto.CryptoKeyPair;
  return {
    privateKey: pair.privateKey,
    publicKey: Buffer.from(await webcrypto.subtle.exportKey('raw', pair.publicKey)).toString('base64url'),
    signingKey: signing.privateKey,
    signingPublic: Buffer.from(await webcrypto.subtle.exportKey('raw', signing.publicKey)).toString('base64url'),
  };
}

/** A started adapter with its relay, signed in as USER. */
export async function startAdapter(cfg: Config = structuredClone(DEFAULT_CONFIG), extra: Pick<MobileAdapterOptions, 'keepOpen' | 'onFrame'> = {}) {
  const bus = new EventBus();
  const events: ServerEvent[] = [];
  bus.subscribe((e) => events.push(e));
  const relay = new FakeRelay();
  const keys = await macKeys();
  const tracked: string[] = [];
  const adapter = new MobileAdapter(cfg, bus, {
    track: (name, result) => void tracked.push(result ? `${name}:${result}` : name),
    transport: (opts) => {
      relay.opts = opts;
      return relay;
    },
    keys: async () => keys,
    ...extra,
  });
  adapter.setSession(USER, fakeToken(USER));
  await adapter.start();
  return { adapter, relay, bus, events, cfg, keys, tracked };
}

/** A phone approved on the Mac, with its channel open. */
export async function approvedPhone(setup: Awaited<ReturnType<typeof startAdapter>>, id?: string): Promise<FakePhone> {
  const phone = await FakePhone.make(setup.relay, id);
  phone.hello();
  await settle();
  await setup.adapter.allow(phone.id);
  const [welcome] = setup.relay.take('welcome').filter((f) => f.to === phone.id);
  await phone.welcome(welcome!.key);
  return phone;
}

export const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
