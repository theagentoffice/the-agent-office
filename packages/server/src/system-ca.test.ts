import assert from 'node:assert/strict';
import { X509Certificate } from 'node:crypto';
import tls from 'node:tls';
import { describe, it } from 'node:test';
import { trustSystemCertificates } from './system-ca.js';

/** Node hands the PEMs back re-encoded once the list is set, so certificates are compared by fingerprint. */
const fingerprints = (pems: string[]) => new Set(pems.map((pem) => new X509Certificate(pem).fingerprint256));

describe('trustSystemCertificates', () => {
  it('adds the system certificates to the ones Node trusts, keeping its own', () => {
    const before = fingerprints(tls.getCACertificates('default'));
    trustSystemCertificates();
    const trusted = fingerprints(tls.getCACertificates('default'));
    for (const cert of fingerprints(tls.getCACertificates('system'))) assert.ok(trusted.has(cert));
    for (const cert of before) assert.ok(trusted.has(cert));
  });
});
