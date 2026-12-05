import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { normalizeUsername, usernameSaveError, validateUsername } from './username.js';

describe('validateUsername', () => {
  it('accepts letters, numbers, and underscores from 3 to 20 characters', () => {
    for (const username of ['Ada', 'agent_007', 'abcdefghijklmnopqrst']) {
      assert.deepEqual(validateUsername(username), { valid: true });
    }
  });

  it('trims before validating', () => {
    assert.equal(normalizeUsername('  Ada_7  '), 'Ada_7');
    assert.deepEqual(validateUsername('  Ada_7  '), { valid: true });
  });

  it('rejects invalid lengths and characters with clear messages', () => {
    assert.deepEqual(validateUsername('ab'), { valid: false, message: 'Use 3–20 characters.' });
    assert.deepEqual(validateUsername('abcdefghijklmnopqrstu'), { valid: false, message: 'Use 3–20 characters.' });
    assert.deepEqual(validateUsername('ada-lovelace'), { valid: false, message: 'Use only letters, numbers, and underscores.' });
  });

  it('blocks reserved and offensive names regardless of case', () => {
    assert.deepEqual(validateUsername('AdMiN'), { valid: false, message: 'That username is reserved. Try another.' });
    assert.deepEqual(validateUsername('FUCK'), { valid: false, message: 'That username is reserved. Try another.' });
    assert.deepEqual(validateUsername('f_u_c_k'), { valid: false, message: 'That username is reserved. Try another.' });
  });
});

describe('usernameSaveError', () => {
  it('turns a uniqueness race into useful guidance', () => {
    assert.equal(usernameSaveError('duplicate key value violates unique constraint "profiles_username_lower_key"'), 'That username was just taken. Try another.');
  });
});
