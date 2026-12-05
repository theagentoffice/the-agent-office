import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { secretsReply, type SafeStorage } from './secrets.js';

const storage = (backend = 'keychain', available = true): SafeStorage => ({
  isEncryptionAvailable: () => available,
  encryptString: (plain) => Buffer.from(`locked:${plain}`),
  decryptString: (sealed) => {
    const text = sealed.toString();
    if (!text.startsWith('locked:')) throw new Error('bad');
    return text.slice('locked:'.length);
  },
  getSelectedStorageBackend: () => backend,
});

describe("the server's secrets requests", () => {
  it('locks and unlocks a value with safeStorage', () => {
    const locked = secretsReply({ type: 'secrets', id: 1, op: 'encrypt', value: 'tok' }, storage());
    assert.equal(locked?.id, 1);
    assert.equal(locked?.value, Buffer.from('locked:tok').toString('base64'));
    assert.deepEqual(secretsReply({ type: 'secrets', id: 2, op: 'decrypt', value: locked!.value! }, storage()), { type: 'secrets.reply', id: 2, value: 'tok' });
  });

  it('refuses to save on Linux with no keyring, where the lock is plain text', () => {
    const reply = secretsReply({ type: 'secrets', id: 3, op: 'encrypt', value: 'tok' }, storage('basic_text'), 'linux');
    assert.equal(reply?.value, undefined);
    assert.match(reply!.error!, /No keyring/);
    assert.ok(secretsReply({ type: 'secrets', id: 4, op: 'encrypt', value: 'tok' }, storage('gnome_libsecret'), 'linux')?.value);
  });

  it('says so when the keychain is unavailable or a value will not unlock', () => {
    assert.match(secretsReply({ type: 'secrets', id: 5, op: 'encrypt', value: 'tok' }, storage('keychain', false))!.error!, /keychain isn't available/);
    assert.match(secretsReply({ type: 'secrets', id: 6, op: 'decrypt', value: 'bm9wZQ==' }, storage())!.error!, /could not unlock/);
  });

  it('ignores any other message', () => {
    assert.equal(secretsReply({ type: 'other' }, storage()), null);
    assert.equal(secretsReply(null, storage()), null);
  });
});
