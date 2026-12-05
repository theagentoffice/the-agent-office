import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { stripSecrets, describeStripped } from './strip-secrets.js';

describe('stripSecrets', () => {
  it('leaves plain text unchanged', () => {
    const text = 'This is a normal instruction with no secrets.';
    const result = stripSecrets(text);
    assert.equal(result.text, text);
    assert.equal(result.stripped.length, 0);
  });

  it('strips OpenAI-style API keys', () => {
    const text = 'Use the API key sk-abcdefghijklmnopqrstuvwxyz123456 for authentication.';
    const result = stripSecrets(text);
    assert.ok(result.text.includes('[REDACTED]'));
    assert.ok(!result.text.includes('sk-abcdefghijklmnopqrstuvwxyz123456'));
    assert.ok(result.stripped.length > 0);
  });

  it('strips GitHub PATs', () => {
    const text = 'Clone with ghp_abcdefghijklmnopqrstuvwxyz1234567890';
    const result = stripSecrets(text);
    assert.ok(result.text.includes('[REDACTED]'));
    assert.ok(!result.text.includes('ghp_'));
    assert.equal(result.stripped.some(s => s.kind === 'GitHub PAT'), true);
  });

  it('strips database connection strings', () => {
    const text = 'Connect to postgres://user:password@localhost:5432/mydb';
    const result = stripSecrets(text);
    assert.ok(result.text.includes('[REDACTED]'));
    assert.ok(!result.text.includes('postgres://'));
    assert.equal(result.stripped.some(s => s.kind === 'PostgreSQL connection string'), true);
  });

  it('strips JWT tokens', () => {
    // Test JWT without Bearer prefix to ensure the JWT pattern itself works
    const text = 'Token: eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
    const result = stripSecrets(text);
    assert.ok(result.text.includes('[REDACTED]'));
    assert.ok(result.stripped.length > 0);
  });

  it('strips Bearer tokens', () => {
    const text = 'Authorization: Bearer abcdefghijklmnopqrstuvwxyz1234567890';
    const result = stripSecrets(text);
    assert.ok(result.text.includes('[REDACTED]'));
    assert.ok(result.stripped.length > 0);
  });

  it('strips AWS access keys', () => {
    const text = 'AWS_ACCESS_KEY_ID=AKIAIOSFODNN7EXAMPLE';
    const result = stripSecrets(text);
    assert.ok(result.text.includes('[REDACTED]'));
    assert.ok(!result.text.includes('AKIAIOSFODNN7EXAMPLE'));
    assert.equal(result.stripped.some(s => s.kind === 'AWS access key'), true);
  });

  it('strips multiple secrets from the same text', () => {
    const text = `
API key: sk-test123456789012345678901234567890
Database: postgres://admin:secret@db.example.com/prod
    `.trim();
    const result = stripSecrets(text);
    assert.ok(result.stripped.length >= 2);
    assert.ok(!result.text.includes('sk-test'));
    assert.ok(!result.text.includes('postgres://'));
  });

  it('does not strip short strings that look like secrets', () => {
    const text = 'Use sk-123 for testing.'; // Too short to be a real key
    const result = stripSecrets(text);
    // Short matches are skipped
    assert.equal(result.stripped.length, 0);
  });

  it('strips private keys', () => {
    const text = `
-----BEGIN PRIVATE KEY-----
MIIEvgIBADANBgkqhkiG9w0BAQEFAASCBKgwggSkAgEAAoIBAQC7
-----END PRIVATE KEY-----
    `;
    const result = stripSecrets(text);
    assert.ok(result.text.includes('[REDACTED]'));
    assert.ok(!result.text.includes('MIIEvg'));
    assert.equal(result.stripped.some(s => s.kind === 'Private key'), true);
  });
});

describe('describeStripped', () => {
  it('groups secrets by kind', () => {
    const stripped = [
      { kind: 'API key', position: 0 },
      { kind: 'API key', position: 50 },
      { kind: 'GitHub PAT', position: 100 },
    ];
    const description = describeStripped(stripped);
    assert.ok(description.includes('2 API keys'));
    assert.ok(description.includes('GitHub PAT'));
  });

  it('returns empty array for no secrets', () => {
    assert.equal(describeStripped([]).length, 0);
  });
});
