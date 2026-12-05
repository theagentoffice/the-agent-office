/**
 * End-to-end encryption between the Mac and each phone. Both have a P-256
 * key pair; ECDH and HKDF give each pair of them two AES-GCM keys, one per
 * direction, so the relay in the middle only ever carries ciphertext. Every
 * message is stamped with a time and a random id, and the receiver turns
 * away replays (ReplayGuard).
 *
 * The phone app holds the other half (it isn't in this repo); a change to the
 * format here needs the same change there, or phones stop pairing.
 */

import { webcrypto, type webcrypto as WebCrypto } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { authDir } from '../../config.js';

type CryptoKey = WebCrypto.CryptoKey;
const { subtle } = webcrypto;

const CURVE = { name: 'ECDH', namedCurve: 'P-256' } as const;
const SIGNING = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const enc = new TextEncoder();

/** Each direction has its own key, so a frame can never be bounced back to the side that sealed it. */
const INFO = {
  'mac-to-phone': enc.encode('agent-office remote v1 mac-to-phone'),
  'phone-to-mac': enc.encode('agent-office remote v1 phone-to-mac'),
};

/**
 * How long a sealed message counts as fresh, either side of now: the relay
 * holds frames for an offline peer up to ten minutes, and clocks drift.
 */
export const FRESH_MS = 20 * 60_000;

export interface Sealed {
  iv: string;
  ct: string;
}

/** What was sealed, with when and a random id, which the receiver uses to turn away replays. */
export interface Opened {
  message: unknown;
  ts: number;
  mid: string;
}

export interface SessionKeys {
  send: CryptoKey;
  receive: CryptoKey;
}

export interface MacKeys {
  privateKey: CryptoKey;
  /** The uncompressed public key, base64url, as phones receive it. */
  publicKey: string;
  /** Proves to the relay that this is the office's Mac (see macProof). */
  signingKey: CryptoKey;
  signingPublic: string;
}

/** The Mac's key pairs, made on first use and kept in the signed-in user's auth/ folder. */
const keyFile = () => join(authDir(), 'remote', 'key.json');

interface SavedKeys {
  privateKey: WebCrypto.JsonWebKey;
  publicKey: string;
  signingPrivate?: WebCrypto.JsonWebKey;
  signingPublic?: string;
}

const b64 = (bytes: ArrayBuffer | Uint8Array) => Buffer.from(bytes as ArrayBuffer).toString('base64url');

async function makeSigningKey(): Promise<{ jwk: WebCrypto.JsonWebKey; publicKey: string }> {
  const pair = (await subtle.generateKey(SIGNING, true, ['sign', 'verify'])) as WebCrypto.CryptoKeyPair;
  return { jwk: await subtle.exportKey('jwk', pair.privateKey), publicKey: b64(await subtle.exportKey('raw', pair.publicKey)) };
}

function save(path: string, keys: SavedKeys): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, JSON.stringify(keys), { mode: 0o600 });
  chmodSync(path, 0o600);
}

export async function loadOrCreateKeys(): Promise<MacKeys> {
  const path = keyFile();
  let saved: SavedKeys | null = null;
  if (existsSync(path)) {
    try {
      saved = JSON.parse(readFileSync(path, 'utf8')) as SavedKeys;
    } catch {
      // An unreadable key is replaced; phones are asked to approve again.
    }
  }
  if (!saved) {
    const pair = (await subtle.generateKey(CURVE, true, ['deriveBits'])) as WebCrypto.CryptoKeyPair;
    saved = { privateKey: await subtle.exportKey('jwk', pair.privateKey), publicKey: b64(await subtle.exportKey('raw', pair.publicKey)) };
  }
  let { signingPrivate, signingPublic } = saved;
  if (!signingPrivate || !signingPublic) {
    // Offices from before the relay asked the Mac to prove itself have no signing key yet.
    const signing = await makeSigningKey();
    signingPrivate = signing.jwk;
    signingPublic = signing.publicKey;
    save(path, { ...saved, signingPrivate, signingPublic });
  }
  return {
    privateKey: await subtle.importKey('jwk', saved.privateKey, CURVE, false, ['deriveBits']),
    publicKey: saved.publicKey,
    signingKey: await subtle.importKey('jwk', signingPrivate, SIGNING, false, ['sign']),
    signingPublic,
  };
}

/**
 * The keys the Mac and one phone share: one to send with, one to receive
 * with. `me` says which end this is; the tests play the phone.
 */
export async function sessionKeys(privateKey: CryptoKey, theirPublicKey: string, me: 'mac' | 'phone' = 'mac'): Promise<SessionKeys> {
  const theirs = await subtle.importKey('raw', Buffer.from(theirPublicKey, 'base64url'), CURVE, false, []);
  const shared = await subtle.deriveBits({ name: 'ECDH', public: theirs }, privateKey, 256);
  const hkdf = await subtle.importKey('raw', shared, 'HKDF', false, ['deriveKey']);
  const derive = (info: Uint8Array) =>
    subtle.deriveKey({ name: 'HKDF', hash: 'SHA-256', salt: new Uint8Array(0), info }, hkdf, { name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
  const out = await derive(INFO[me === 'mac' ? 'mac-to-phone' : 'phone-to-mac']);
  const back = await derive(INFO[me === 'mac' ? 'phone-to-mac' : 'mac-to-phone']);
  return { send: out, receive: back };
}

export async function seal(key: CryptoKey, message: unknown, now = Date.now()): Promise<Sealed> {
  const iv = webcrypto.getRandomValues(new Uint8Array(12));
  const envelope = { m: message, ts: now, mid: b64(webcrypto.getRandomValues(new Uint8Array(16))) };
  const ct = await subtle.encrypt({ name: 'AES-GCM', iv }, key, enc.encode(JSON.stringify(envelope)));
  return { iv: b64(iv), ct: b64(ct) };
}

/** What is inside, or throws when it was not sealed with this key. */
export async function open(key: CryptoKey, sealed: Sealed): Promise<Opened> {
  const plain = await subtle.decrypt({ name: 'AES-GCM', iv: Buffer.from(sealed.iv, 'base64url') }, key, Buffer.from(sealed.ct, 'base64url'));
  const envelope = JSON.parse(new TextDecoder().decode(plain)) as { m?: unknown; ts?: unknown; mid?: unknown };
  if (typeof envelope.ts !== 'number' || typeof envelope.mid !== 'string') throw new Error('not a sealed message');
  return { message: envelope.m, ts: envelope.ts, mid: envelope.mid };
}

/**
 * Turns away a message seen before, or too old to tell: the relay could
 * deliver a ciphertext twice, and a request such as a hire must run once.
 */
export class ReplayGuard {
  private readonly seen = new Map<string, number>();

  accept(opened: Pick<Opened, 'ts' | 'mid'>, now = Date.now()): boolean {
    if (Math.abs(now - opened.ts) > FRESH_MS) return false;
    for (const [mid, ts] of this.seen) if (now - ts > FRESH_MS) this.seen.delete(mid);
    if (this.seen.has(opened.mid)) return false;
    this.seen.set(opened.mid, opened.ts);
    return true;
  }
}

/**
 * The x-ao-proof header for one request to the relay: the Mac's signing key
 * over the method, path, time and body, which the relay checks.
 */
export async function macProof(keys: Pick<MacKeys, 'signingKey' | 'signingPublic'>, method: string, pathAndQuery: string, body = '', now = Date.now()): Promise<string> {
  const bodyHash = Buffer.from(await subtle.digest('SHA-256', enc.encode(body))).toString('hex');
  const message = enc.encode(`agent-office relay v1\n${method}\n${pathAndQuery}\n${now}\n${bodyHash}`);
  const sig = await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, keys.signingKey, message);
  return `${keys.signingPublic}.${now}.${b64(sig)}`;
}

/**
 * Six characters from a phone's public key, shown on the phone and in the
 * Mac's prompt, so the owner can see it is their phone asking.
 */
export async function deviceCode(publicKey: string): Promise<string> {
  const hash = Buffer.from(await subtle.digest('SHA-256', Buffer.from(publicKey, 'base64url')));
  const hex = hash.subarray(0, 3).toString('hex').toUpperCase();
  return `${hex.slice(0, 3)} ${hex.slice(3)}`;
}
