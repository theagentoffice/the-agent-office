/**
 * The phone remote control's end on the Mac: keeps the line to the relay,
 * asks the owner about phones that want in, and answers approved phones'
 * requests over a channel only the two ends can read.
 *
 * Inside the encryption, a phone sends `{ id, method, params }` and hears
 * back `{ id, result }` or `{ id, error }`; the Mac also sends `{ event }`
 * frames on its own, such as a worker having changed.
 */

import { saveConfigFields, type Config, type RemoteDevice } from '../../config.js';
import type { EventBus } from '../../bus.js';
import type { AttachmentUpload, ClassicStyle, RemoteLink, RemotePendingDevice, RemoteSettings, TrackingName, TrackingResult } from '../../protocol.js';
import type { RemoteButton, RemoteChannel, RemoteChannelEvents, RemoteMessage } from '../channel.js';
import { ReplayGuard, deviceCode, loadOrCreateKeys, macProof, open, seal, sessionKeys, type MacKeys, type Sealed, type SessionKeys } from './crypto.js';
import { DEFAULT_RELAY_URL, RelayClient, type RelayClientOptions, type RelayTransport } from './relay-client.js';

/** A request from a phone, after decryption. */
export interface PhoneRequest {
  id: number;
  method: string;
  params?: Record<string, unknown>;
}

export type RequestHandler = (params: Record<string, unknown>, deviceId: string) => Promise<unknown> | unknown;

/** Thrown by a handler to send the phone a message it can show as is. */
export class PhoneError extends Error {}

/** A device's last seen time is written to config.json at most this often. */
const SEEN_WRITE_MS = 5 * 60_000;
/** A waiting phone says hello every minute; one silent this long has gone away. */
export const PENDING_TTL_MS = 3 * 60_000;
/** A token this close to expiring is not handed to the relay; the window is asked for a fresh one. */
const TOKEN_MARGIN_MS = 60_000;
/** An APNs device token: hex, 32 bytes today, with room for Apple to grow it. */
const APNS_TOKEN = /^[0-9a-f]{64,200}$/i;

export interface MobileAdapterOptions {
  relayUrl?: string;
  /** Stands in for the relay in tests. */
  transport?: (opts: RelayClientOptions) => RelayTransport;
  /** Stands in for the key file in tests. */
  keys?: () => Promise<MacKeys>;
  /** Records a content-free usage event: pairing, unpairing, push sign-up. */
  track?: (name: TrackingName, result?: TrackingResult) => void;
  /** Keeps the relay link open with the remote control off, for Slack (issue #546). */
  keepOpen?: () => boolean;
  /** A relay frame that is not from a phone, such as Slack's. */
  onFrame?: (frame: Record<string, unknown>) => void;
  /** Connected to the relay, by either transport. */
  onOpen?: () => void;
}

export type PushKind = NonNullable<RemoteMessage['kind']>;

export class MobileAdapter implements RemoteChannel {
  readonly name = 'Phone';
  private readonly events: Partial<RemoteChannelEvents> = {};
  /** What the bridge said about each button press, for the phone that pressed it. */
  private readonly acks = new Map<string, string>();
  private nextPress = 1;
  private client: RelayTransport | null = null;
  private keys: MacKeys | null = null;
  private link: RemoteLink = 'off';
  private session: { userId: string; token: string; expiresAt: number } | null = null;
  private lastTokenAsk = 0;
  /** Phones asking to be approved, with when each last said so. */
  private readonly pending = new Map<string, RemotePendingDevice & { publicKey: string; at: number }>();
  private pruneTimer: NodeJS.Timeout | null = null;
  private readonly sessions = new Map<string, SessionKeys>();
  /** Per phone, so a ciphertext the relay delivers twice runs once. */
  private readonly replays = new Map<string, ReplayGuard>();
  private readonly seen = new Map<string, { at: number; written: number }>();
  private readonly codes = new Map<string, string>();
  private readonly handlers = new Map<string, RequestHandler>();
  private starting: Promise<void> | null = null;
  private style: { style: ClassicStyle; at: number } = { style: 'standard', at: 0 };

  constructor(
    private readonly cfg: Config,
    private readonly bus: EventBus,
    private readonly opts: MobileAdapterOptions = {},
  ) {
    this.handle('ping', () => 'pong');
    this.handle('worker.message', async (params, deviceId) => {
      const id = typeof params.id === 'string' ? params.id : '';
      const text = typeof params.text === 'string' ? params.text.trim() : '';
      const attachments = Array.isArray(params.attachments) && params.attachments.length ? (params.attachments as AttachmentUpload[]) : undefined;
      if (!id) throw new PhoneError('Say which worker to message.');
      if (!text && !attachments) throw new PhoneError('Type a message first.');
      await this.events.onMessage?.({ threadId: id, text, ...(attachments ? { attachments } : {}), messageId: `${deviceId}:${Date.now()}`, timestamp: new Date() });
      return { ok: true };
    });
    // Through the sealed channel, so only the phone holding its key can set where its pushes go.
    this.handle('push.subscribe', (params, deviceId) => {
      const sub = params.sub as { endpoint?: unknown; keys?: { p256dh?: unknown; auth?: unknown }; apns?: unknown; env?: unknown } | undefined;
      // The iOS app's APNs device token, and which APNs it belongs to (a development build's is the sandbox's).
      if (sub?.apns !== undefined) {
        if (typeof sub.apns !== 'string' || !APNS_TOKEN.test(sub.apns) || (sub.env !== 'sandbox' && sub.env !== 'production')) {
          throw new PhoneError('That push subscription is not complete.');
        }
        this.client?.send({ t: 'subscribe', to: deviceId, sub: { apns: sub.apns.toLowerCase(), env: sub.env } });
        this.opts.track?.('remote_push_subscribed');
        return { ok: true };
      }
      if (typeof sub?.endpoint !== 'string' || typeof sub.keys?.p256dh !== 'string' || typeof sub.keys.auth !== 'string') {
        throw new PhoneError('That push subscription is not complete.');
      }
      this.client?.send({ t: 'subscribe', to: deviceId, sub: { endpoint: sub.endpoint, keys: { p256dh: sub.keys.p256dh, auth: sub.keys.auth } } });
      this.opts.track?.('remote_push_subscribed');
      return { ok: true };
    });
    this.handle('decision.answer', async (params, deviceId) => {
      const { workerId, requestId, allow, scope } = params;
      if (typeof workerId !== 'string' || typeof requestId !== 'string' || typeof allow !== 'boolean') {
        throw new PhoneError('Say which request, and whether to allow it.');
      }
      const callbackId = `${deviceId}:${this.nextPress++}`;
      try {
        await this.events.onButtonPress?.({ buttonId: `${allow ? 'approve' : 'deny'}_${requestId}`, threadId: workerId, meta: { requestId, workerId, ...(scope === 'session' ? { scope } : {}) }, callbackId });
        return { text: this.acks.get(callbackId) ?? '' };
      } finally {
        this.acks.delete(callbackId);
      }
    });
  }

  on<K extends keyof RemoteChannelEvents>(event: K, handler: RemoteChannelEvents[K]): void {
    this.events[event] = handler;
  }

  /** The phone shows the office as it is, not the text: this tells it a worker changed, and pushes when there is a kind. */
  async send(message: RemoteMessage): Promise<void> {
    if (message.kind) this.push(message.kind, message.threadId);
    await this.workerChanged(message.threadId);
  }

  async createThread(workerId: string): Promise<string> {
    await this.workerChanged(workerId);
    return workerId;
  }

  async closeThread(threadId: string): Promise<void> {
    await this.workerChanged(threadId);
  }

  async updateButtons(threadId: string, _messageId: string, _buttons: RemoteButton[] | null): Promise<void> {
    await this.workerChanged(threadId);
  }

  async acknowledgeButton(callbackId: string, text?: string): Promise<void> {
    this.acks.set(callbackId, text ?? '');
  }

  /**
   * The Classic style picked on the Mac, as its window last said, and when it
   * said so; Standard at 0 until it says. A phone keeps the style with the
   * latest `at` it has heard, however the list and the events reach it.
   */
  get classicStyle(): { style: ClassicStyle; at: number } {
    return this.style;
  }

  /** The window picked a Classic style: phones set to match the Mac redraw in it without reconnecting. */
  setClassicStyle(style: ClassicStyle): void {
    // The window's first word after a restart is stamped even when it is the Standard this starts on,
    // or a phone still holding a later stamp from before the restart would keep the old style.
    if (style === this.style.style && this.style.at) return;
    // Later than the last, even within the same millisecond.
    this.style = { style, at: Math.max(Date.now(), this.style.at + 1) };
    // A phone that isn't there needs no notice: workers.list says the style on opening.
    void this.notify({ event: 'style.changed', ...this.style }, undefined, true).catch((err) => console.error('[remote] could not tell phones the style:', (err as Error).message));
  }

  /**
   * Tells every phone that a worker changed, so an open list or thread fetches
   * it again. A phone that isn't there needs no notice: it fetches on opening.
   */
  async workerChanged(workerId: string): Promise<void> {
    await this.notify({ event: 'worker.changed', id: workerId }, undefined, true);
  }

  /** Answers one kind of phone request. */
  handle(method: string, handler: RequestHandler): void {
    this.handlers.set(method, handler);
  }

  get connected(): boolean {
    return this.link === 'online' || this.link === 'polling';
  }

  /**
   * The signed-in user's session token, from the window. The relay checks it
   * belongs to the office's owner; the office never refreshes it itself, as
   * that would sign the window out (Supabase rotates refresh tokens).
   */
  setSession(userId: string, token: string): void {
    const expiresAt = tokenExpiry(token, userId);
    if (expiresAt === null) return;
    const wasWaiting = !this.session || this.session.expiresAt - TOKEN_MARGIN_MS < Date.now();
    this.session = { userId, token, expiresAt };
    if (!this.wanted()) return;
    if (!this.client) void this.start();
    else if (wasWaiting) {
      // A link that stopped for want of a token picks up with this one.
      this.client.stop();
      this.client.start();
    }
  }

  /** Another user signed in: their office, their phones, their key. */
  async switchAccount(): Promise<void> {
    // The last account's office must not keep pushing to phones after we leave it.
    this.client?.send({ t: 'forget' });
    await this.stop();
    this.session = null;
    this.keys = null;
    this.pending.clear();
    this.sessions.clear();
    this.replays.clear();
    this.seen.clear();
    this.codes.clear();
    this.emit();
  }

  async start(): Promise<void> {
    if (this.starting) return this.starting;
    this.starting = this.open().finally(() => {
      this.starting = null;
    });
    return this.starting;
  }

  /** The link is wanted for phones, or for Slack with the remote control off. */
  private wanted(): boolean {
    return this.cfg.remote.enabled || (this.opts.keepOpen?.() ?? false);
  }

  private relayUrl(): string {
    return this.opts.relayUrl ?? process.env.AGENT_OFFICE_RELAY_URL ?? DEFAULT_RELAY_URL;
  }

  private async open(): Promise<void> {
    if (!this.wanted()) return this.setLink('off');
    if (this.client) return;
    if (!this.liveToken()) {
      this.askForToken();
      return this.setLink('signed_out');
    }
    this.keys ??= await (this.opts.keys ?? loadOrCreateKeys)();
    const options: RelayClientOptions = {
      url: this.relayUrl(),
      token: () => this.liveToken(),
      onFrame: (frame) => void this.receive(frame).catch((err) => console.error('[remote] could not handle a frame:', (err as Error).message)),
      onLink: (link) => this.setLink(link === 'offline' ? (this.liveToken() ? 'connecting' : 'signed_out') : link),
      onOpen: () => {
        this.sendDevices();
        this.opts.onOpen?.();
      },
      onUnauthorized: () => this.askForToken(true),
      proof: (method, pathAndQuery, body) => macProof(this.keys!, method, pathAndQuery, body),
    };
    this.client = this.opts.transport ? this.opts.transport(options) : new RelayClient(options);
    this.client.start();
    this.pruneTimer ??= setInterval(() => this.prunePending(), 60_000);
    this.pruneTimer.unref();
  }

  async stop(): Promise<void> {
    await this.starting;
    this.client?.stop();
    this.client = null;
    if (this.pruneTimer) clearInterval(this.pruneTimer);
    this.pruneTimer = null;
    this.setLink('off');
  }

  /**
   * Makes this the account's Mac at the relay, after another Mac was set up
   * there: the relay forgets that Mac's phones, and they pair again.
   */
  claim(): void {
    this.client?.claim();
  }

  /** Turns the remote control on or off, and saves it. */
  async setEnabled(enabled: boolean): Promise<void> {
    this.cfg.remote = { ...this.cfg.remote, enabled };
    saveConfigFields('remote', { enabled });
    await this.refresh();
    this.emit();
  }

  /** Opens or closes the relay link for what wants it now. */
  async refresh(): Promise<void> {
    if (this.wanted()) await this.start();
    else await this.stop();
  }

  /** A frame for the relay itself, not a phone. */
  sendRelay(frame: object): void {
    this.client?.send(frame);
  }

  /** A signed-in POST to the relay, such as the Add to Slack link. */
  async relayPost(path: string): Promise<Response> {
    const token = this.liveToken();
    if (!token) throw new Error('Sign in to the office first.');
    return fetch(`${this.relayUrl()}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
  }

  view(): RemoteSettings {
    return {
      enabled: this.cfg.remote.enabled,
      link: this.cfg.remote.enabled ? this.link : 'off',
      devices: this.cfg.remote.devices.map((d) => ({
        id: d.id,
        name: d.name,
        code: this.codes.get(d.id) ?? '',
        approvedAt: d.approvedAt,
        lastSeen: this.seenAt(d),
      })),
      pending: [...this.pending.values()].map(({ id, name, code }) => ({ id, name, code })),
    };
  }

  /* ---------- approval ---------- */

  async allow(deviceId: string): Promise<void> {
    const asking = this.pending.get(deviceId);
    if (!asking) {
      this.opts.track?.('remote_paired', 'failure');
      throw new Error('That phone is no longer asking.');
    }
    this.pending.delete(deviceId);
    const now = new Date().toISOString();
    const device: RemoteDevice = { id: asking.id, name: asking.name, publicKey: asking.publicKey, approvedAt: now, lastSeen: now };
    this.saveDevices([...this.cfg.remote.devices.filter((d) => d.id !== deviceId), device]);
    this.codes.set(deviceId, asking.code);
    this.sendDevices();
    this.welcome(device);
    this.opts.track?.('remote_paired', 'success');
    this.emit();
  }

  deny(deviceId: string): void {
    if (!this.pending.delete(deviceId)) return;
    this.client?.send({ t: 'deny', to: deviceId });
    // Refused by the owner: not a pairing that went wrong.
    this.opts.track?.('remote_paired', 'denied');
    this.emit();
  }

  /** Forgets a phone; the relay closes its connection at once. */
  revoke(deviceId: string): void {
    if (this.cfg.remote.devices.some((d) => d.id === deviceId)) this.opts.track?.('remote_unpaired');
    this.saveDevices(this.cfg.remote.devices.filter((d) => d.id !== deviceId));
    this.sessions.delete(deviceId);
    this.replays.delete(deviceId);
    this.seen.delete(deviceId);
    this.sendDevices();
    this.emit();
  }

  /* ---------- talking to phones ---------- */

  /** An event for one phone, or every approved phone; a `droppable` one is not kept for a phone that is away. */
  async notify(event: Record<string, unknown> & { event: string }, deviceId?: string, droppable = false): Promise<void> {
    const devices = this.cfg.remote.devices.filter((d) => !deviceId || d.id === deviceId);
    for (const device of devices) await this.sendTo(device, event, droppable);
  }

  /**
   * Asks the relay to push a contentless notification to every phone that allowed them.
   * `worker` is the worker's id, a random code, so a tap opens their chat.
   */
  push(kind: PushKind, worker?: string): void {
    if (this.cfg.remote.enabled && this.cfg.remote.devices.length) this.client?.send({ t: 'push', kind, ...(worker ? { worker } : {}) });
  }

  /** `droppable` asks the relay to drop it rather than keep it for a phone that is away. */
  private async sendTo(device: RemoteDevice, message: unknown, droppable = false): Promise<void> {
    // Open for Slack alone, the link carries nothing for phones.
    if (!this.client || !this.cfg.remote.enabled) return;
    const sealed = await seal((await this.keysFor(device)).send, message);
    this.client.send({ t: 'data', to: device.id, ...sealed, ...(droppable ? { droppable: true } : {}) });
  }

  private async receive(frame: Record<string, unknown>): Promise<void> {
    const from = typeof frame.from === 'string' ? frame.from : null;
    if (!from) return this.opts.onFrame?.(frame);
    if (!this.cfg.remote.enabled) return;
    if (frame.t === 'hello' && typeof frame.key === 'string') {
      await this.hello(from, typeof frame.name === 'string' && frame.name.trim() ? frame.name.trim() : 'Phone', frame.key);
    } else if (frame.t === 'data' && typeof frame.iv === 'string' && typeof frame.ct === 'string') {
      await this.data(from, { iv: frame.iv, ct: frame.ct });
    }
  }

  private async hello(from: string, name: string, publicKey: string): Promise<void> {
    const device = this.cfg.remote.devices.find((d) => d.id === from);
    if (device) {
      // The same id with another key is not the phone that was approved.
      if (device.publicKey !== publicKey) return;
      if (!this.codes.has(from)) this.codes.set(from, await deviceCode(publicKey));
      this.touch(device);
      this.welcome(device);
      return;
    }
    const asking = this.pending.get(from);
    if (asking?.publicKey === publicKey) {
      asking.at = Date.now();
      return;
    }
    let code: string;
    try {
      code = await deviceCode(publicKey);
    } catch {
      return;
    }
    this.pending.set(from, { id: from, name: name.slice(0, 60), code, publicKey, at: Date.now() });
    this.emit();
  }

  private async data(from: string, sealed: Sealed): Promise<void> {
    const device = this.cfg.remote.devices.find((d) => d.id === from);
    if (!device) return;
    let request: unknown;
    try {
      const opened = await open((await this.keysFor(device)).receive, sealed);
      let guard = this.replays.get(from);
      if (!guard) this.replays.set(from, (guard = new ReplayGuard()));
      // Seen before, or too old to tell: a replay, not the phone asking again.
      if (!guard.accept(opened)) return;
      request = opened.message;
    } catch {
      // Not sealed with this phone's key: not from this phone.
      return;
    }
    this.touch(device);
    if (!isRequest(request)) return;
    const handler = this.handlers.get(request.method);
    let reply: Record<string, unknown>;
    try {
      if (!handler) throw new PhoneError(`Unknown request: ${request.method}`);
      reply = { id: request.id, result: (await handler(request.params ?? {}, from)) ?? null };
    } catch (err) {
      const message = err instanceof PhoneError ? err.message : `Could not do that: ${(err as Error).message}`;
      reply = { id: request.id, error: message };
    }
    // Revoked while the request ran: it gets nothing.
    const still = this.cfg.remote.devices.find((d) => d.id === from);
    if (still) await this.sendTo(still, reply);
  }

  /* ---------- plumbing ---------- */

  /** Forgets phones that asked and went away, so the prompt only asks about one still there. */
  prunePending(now = Date.now()): void {
    let changed = false;
    for (const [id, asking] of this.pending) {
      if (now - asking.at <= PENDING_TTL_MS || !this.pending.delete(id)) continue;
      // Asked and went away before it was let in: a pairing that never finished.
      this.opts.track?.('remote_paired', 'failure');
      changed = true;
    }
    if (changed) this.emit();
  }

  private welcome(device: RemoteDevice): void {
    if (this.keys) this.client?.send({ t: 'welcome', to: device.id, key: this.keys.publicKey });
  }

  private sendDevices(): void {
    this.client?.send({ t: 'devices', approved: this.cfg.remote.devices.map((d) => d.id) });
  }

  private async keysFor(device: RemoteDevice): Promise<SessionKeys> {
    let keys = this.sessions.get(device.id);
    if (!keys) {
      if (!this.keys) throw new Error('The remote control has no key yet.');
      keys = await sessionKeys(this.keys.privateKey, device.publicKey);
      this.sessions.set(device.id, keys);
    }
    return keys;
  }

  private saveDevices(devices: RemoteDevice[]): void {
    this.cfg.remote = { ...this.cfg.remote, devices };
    saveConfigFields('remote', { devices });
  }

  private touch(device: RemoteDevice): void {
    const now = Date.now();
    const seen = this.seen.get(device.id) ?? { at: 0, written: 0 };
    seen.at = now;
    this.seen.set(device.id, seen);
    if (now - seen.written < SEEN_WRITE_MS) return;
    seen.written = now;
    this.saveDevices(this.cfg.remote.devices.map((d) => (d.id === device.id ? { ...d, lastSeen: new Date(now).toISOString() } : d)));
    this.emit();
  }

  private seenAt(device: RemoteDevice): string | null {
    const at = this.seen.get(device.id)?.at;
    return at ? new Date(at).toISOString() : device.lastSeen;
  }

  private liveToken(): string | null {
    if (!this.session || this.session.expiresAt - TOKEN_MARGIN_MS < Date.now()) {
      if (this.session) this.askForToken();
      return null;
    }
    return this.session.token;
  }

  /** Asks the signed-in window for a fresh token, at most once a minute unless the relay just refused one. */
  private askForToken(refused = false): void {
    if (refused && this.session) this.session = { ...this.session, expiresAt: 0 };
    if (!refused && Date.now() - this.lastTokenAsk < 60_000) return;
    this.lastTokenAsk = Date.now();
    this.bus.emit({ type: 'remote.token' });
  }

  private setLink(link: RemoteLink): void {
    if (link === this.link) return;
    const was = this.connected;
    this.link = link;
    if (this.connected && !was) this.events.onConnected?.();
    if (!this.connected && was) this.events.onDisconnected?.(link);
    this.emit();
  }

  private emit(): void {
    this.bus.emit({ type: 'remote', remote: this.view() });
  }
}

function isRequest(value: unknown): value is PhoneRequest {
  if (!value || typeof value !== 'object') return false;
  const r = value as Record<string, unknown>;
  return typeof r.id === 'number' && typeof r.method === 'string' && (r.params === undefined || (typeof r.params === 'object' && r.params !== null));
}

/** When a session token expires, or null when it is not one for this user. The relay checks the signature. */
export function tokenExpiry(token: string, userId: string): number | null {
  try {
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8')) as { sub?: unknown; exp?: unknown };
    if (typeof claims.sub !== 'string' || claims.sub.toLowerCase() !== userId.toLowerCase()) return null;
    return typeof claims.exp === 'number' ? claims.exp * 1000 : null;
  } catch {
    return null;
  }
}
