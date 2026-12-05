/**
 * Locks and unlocks check_api's saved secrets for the office server
 * (issue #599), which asks over the IPC channel this app opens when it
 * starts it. Only sealed values ever reach the server's file.
 */

/** The part of Electron's safeStorage used here. */
export interface SafeStorage {
  isEncryptionAvailable(): boolean;
  encryptString(plain: string): Buffer;
  decryptString(sealed: Buffer): string;
  getSelectedStorageBackend?(): string;
}

interface Ask {
  type: 'secrets';
  id: number;
  op: 'encrypt' | 'decrypt';
  value: string;
}

export interface SecretsReply {
  type: 'secrets.reply';
  id: number;
  value?: string;
  error?: string;
}

const isAsk = (m: unknown): m is Ask => {
  const a = m as Partial<Ask> | null;
  return a?.type === 'secrets' && typeof a.id === 'number' && (a.op === 'encrypt' || a.op === 'decrypt') && typeof a.value === 'string';
};

/** The answer to a message from the server, or null when it isn't a secrets request. */
export function secretsReply(message: unknown, storage: SafeStorage, platform: NodeJS.Platform = process.platform): SecretsReply | null {
  if (!isAsk(message)) return null;
  const { id, op, value } = message;
  if (!storage.isEncryptionAvailable()) return { type: 'secrets.reply', id, error: "This computer's keychain isn't available, so secrets can't be saved." };
  // On Linux with no keyring, safeStorage "encrypts" with a key anyone can read.
  if (op === 'encrypt' && platform === 'linux' && storage.getSelectedStorageBackend?.() === 'basic_text') {
    return { type: 'secrets.reply', id, error: 'No keyring is set up on this computer (such as GNOME Keyring or KWallet), so secrets are not saved.' };
  }
  try {
    const out = op === 'encrypt' ? storage.encryptString(value).toString('base64') : storage.decryptString(Buffer.from(value, 'base64'));
    return { type: 'secrets.reply', id, value: out };
  } catch {
    return { type: 'secrets.reply', id, error: op === 'encrypt' ? 'The keychain could not lock the value.' : 'The keychain could not unlock a saved value. Replace it.' };
  }
}
