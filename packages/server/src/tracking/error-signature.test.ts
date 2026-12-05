import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { errorFingerprint, errorSignature, knownNames, trackingSignature, TRACKING_SIGNATURE_MAX } from '../protocol.js';
import { errorCode, versionOf } from './error-signature.js';

const worker = {
  repoPath: '/Users/dana/code/acme-billing',
  worktreePath: '/Users/dana/.agent-office/worktrees/acme-billing/impl-acme-412',
  branch: 'feat/acme-412-invoice-export',
  name: 'Priya',
  ticketKey: 'github:acme-corp/acme-billing#412',
};
const names = knownNames(worker);
const sign = (raw: string, secrets: string[] = []) => errorSignature(raw, { names, secrets }).template;

/** Everything the spec says may never leave the Mac, in any signature. */
function assertClean(template: string): void {
  assert.equal(trackingSignature(template), template, `rejected by the protocol: ${template}`);
  for (const leak of ['dana', 'acme', 'Priya', '412', 'invoice', '/', '@', '://']) {
    assert.equal(template.toLowerCase().includes(leak.toLowerCase()), false, `${leak} left in: ${template}`);
  }
}

describe('error signatures', () => {
  it('turns the spec example into its template', () => {
    assert.equal(
      sign("Error: ENOENT: no such file or directory, open '/Users/x/acme/.env'"),
      'Error: ENOENT: no such file or directory, open <text>',
    );
  });

  it('removes paths, quoted or not, absolute, relative, home and Windows', () => {
    for (const raw of [
      'Cannot find module /Users/dana/code/acme-billing/node_modules/vite/dist/index.js',
      'EACCES: permission denied, mkdir ~/Library/Caches/acme',
      'Failed to read ./config/acme.toml at line 12',
      'Error in src/billing/invoice.ts:42:7',
      'Could not open C:\\Users\\dana\\acme\\package.json',
      'fatal: not a git repository: "/Users/dana/code/acme-billing/.git/worktrees/x"',
    ]) {
      const template = sign(raw);
      assertClean(template);
      assert.match(template, /<path>|<text>/, raw);
    }
  });

  it('removes web addresses, emails, hosts and IPs', () => {
    const cases: Array<[string, RegExp]> = [
      ['request to https://api.acme.internal/v2/invoices?id=9 failed, reason: socket hang up', /<url>/],
      ['git@github.com:acme-corp/acme-billing.git: Permission denied (publickey)', /<email>/],
      ['Signed in as dana.lee@acme.com but the token belongs to someone else', /<email>/],
      ['connect ECONNREFUSED 10.0.12.7:5432', /<host>/],
      ['getaddrinfo ENOTFOUND db.acme-billing.internal', /<host>/],
      ['connect ECONNREFUSED [::1]:8080', /<host>/],
    ];
    for (const [raw, placeholder] of cases) {
      const template = sign(raw);
      assertClean(template);
      assert.match(template, placeholder, raw);
    }
  });

  it('removes a host whatever it ends in, an IPv6 address without brackets, and the host a lookup failed on', () => {
    const cases: Array<[string, string]> = [
      ['getaddrinfo ENOTFOUND db.staging.example', 'getaddrinfo ENOTFOUND <host>'],
      ['connect ECONNREFUSED fe80::1', 'connect ECONNREFUSED <host>'],
      ['connect ETIMEDOUT 2001:db8:85a3:0:0:8a2e:370:7334', 'connect ETIMEDOUT <host>'],
      ['getaddrinfo ENOTFOUND dbserver', 'getaddrinfo ENOTFOUND <host>'],
      ['could not reach build.corp-cache.lan:8443 in time', 'could not reach <host> in time'],
      ['proxy at registry.mirror.example.org refused us', 'proxy at <host> refused us'],
    ];
    for (const [raw, template] of cases) assert.equal(sign(raw), template, raw);
  });

  it('makes one <path> of a path with spaces in it, leaving none of its folder names', () => {
    assert.equal(sign('Cannot load /Users/dana/Applications/The Agent Office.app/Contents/main.js now'), 'Cannot load <path> now');
    assert.equal(sign('ENOENT /Users/dana/Client Project/src/x.ts'), 'ENOENT <path>');
  });

  it('makes one <path> of a path with a known name inside it', () => {
    assert.equal(sign('Cannot find module /Users/dana/code/acme-billing/node_modules/vite/dist/index.js'), 'Cannot find module <path>');
    assert.equal(sign('open feat/acme-412-invoice-export/src/x.ts failed'), 'open <path> failed');
  });

  it('keeps file names, versions and times that look dotted or have colons', () => {
    assert.equal(sign('Cannot parse vite.config.ts or index.test.tsx'), 'Cannot parse vite.config.ts or index.test.tsx');
    assert.equal(sign('package.json changed at 12:30:45 in v0.9.12'), 'package.json changed at 12:30:45 in v0.9.12');
  });

  it('replaces ids, hashes and long numbers, and keeps short codes', () => {
    const template = sign('Request req_011CUjX8nTq2wR7bZk4pLm9a failed for session 3f6c1a2e-9b7d-4c1e-8f2a-0d5b6e7c8a91 at commit 9fceb02d0ae5 after 125000 ms with status 529');
    assert.equal(template, 'Request <id> failed for session <id> at commit <id> after <n> ms with status 529');
  });

  it('drops the repo, branch, worker name and ticket key wherever they appear', () => {
    const template = sign('Priya could not push feat/acme-412-invoice-export to acme-billing for acme-corp/acme-billing#412 (acme-412-invoice-export)');
    assertClean(template);
    assert.equal(template, '<name> could not push <name> to <name> for <name> (<name>)');
  });

  it('removes anything strip-secrets detects', () => {
    for (const raw of [
      'Invalid API key sk-ant-api03-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789abcd',
      'Bad credentials for ghp_A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8',
      'AWS said no to AKIAIOSFODNN7EXAMPLE',
      'Slack refused xoxb-1234567890-abcdefghijkl',
      'Headers were authorization: Bearer abcdefghijklmnopqrstuvwxyz0123',
    ]) {
      const template = sign(raw);
      assertClean(template);
      assert.match(template, /<secret>/, raw);
    }
  });

  it('replaces a saved secret exactly, even a short one strip-secrets would miss', () => {
    const template = sign('The server answered "denied" for key hunter2-acme and for hunter2-acme again', ['hunter2-acme']);
    assert.equal(template.includes('hunter2'), false);
    assert.match(template, /key <secret> and for <secret> again/);
  });

  it('keeps only the first line, at most the protocol length, without a broken placeholder', () => {
    const long = `${'Something went wrong while compacting the conversation history '.repeat(4)}\n    at foo (/Users/dana/acme/index.js:1:1)`;
    const template = sign(long);
    assert.ok(template.length <= TRACKING_SIGNATURE_MAX);
    assert.equal(template.includes('\n'), false);
    assert.ok(template.endsWith('…'));
    assert.equal(sign('\n\n  Error: boom\nsecond line /Users/dana'), 'Error: boom');
    const cutPlaceholder = sign(`${'x '.repeat(78)}/Users/dana/acme/file.ts`);
    assert.doesNotMatch(cutPlaceholder, /<[a-z]*…$/);
  });

  it('keeps everyday words with a slash and apostrophes, also after a name', () => {
    assert.equal(sign("I/O error: can't read the file"), "I/O error: can't read the file");
    assert.equal(sign("Could not link acme-billing's skills for 'Priya'"), "Could not link <name>'s skills for <text>");
  });

  it('gives the same error from different users the same fingerprint', () => {
    const a = errorSignature("ENOENT: no such file or directory, open '/Users/dana/acme/.env'", { names });
    const b = errorSignature("ENOENT: no such file or directory, open '/Users/sam/other/.env'", { names: ['other'] });
    assert.equal(a.template, b.template);
    assert.equal(a.fingerprint, b.fingerprint);
    assert.match(a.fingerprint, /^[0-9a-f]{8}$/);
    assert.notEqual(errorSignature('Error: boom').fingerprint, a.fingerprint);
    // FNV-1a, so the window computes the same one without Node's crypto.
    assert.equal(errorFingerprint(''), '811c9dc5');
    assert.equal(errorFingerprint('a'), 'e40c292c');
  });
});

describe('error codes and versions', () => {
  it('finds exit codes, signals, JSON-RPC codes and HTTP statuses, not any number', () => {
    assert.equal(errorCode('The agent process exited with code 137.'), '137');
    assert.equal(errorCode('process exited with signal SIGKILL'), 'SIGKILL');
    assert.equal(errorCode('Internal error (-32603): session not found'), '-32603');
    assert.equal(errorCode('API Error: 529 {"type":"overloaded_error"}'), '529');
    assert.equal(errorCode('Unexpected token at line 401'), null);
  });

  it('cuts a CLI version line to the version', () => {
    assert.equal(versionOf('2.1.3 (Claude Code)'), '2.1.3');
    assert.equal(versionOf('codex-cli 0.9.12-alpha.1'), '0.9.12-alpha.1');
    assert.equal(versionOf(null), null);
  });
});
