import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { officeSignIn, tellOffice } from './office.js';
import { uploadReport } from './report.js';

const OFFICE = 'http://127.0.0.1:4318';
const answer = (status: number, body: unknown): typeof fetch => async () => new Response(JSON.stringify(body), { status });

describe('the office\'s sign-in, borrowed for each upload', () => {
  it('takes the signed-in token and email', async () => {
    const asked: string[] = [];
    const fetcher: typeof fetch = async (url, init) => {
      asked.push(`${init?.method} ${url}`);
      return new Response(JSON.stringify({ accessToken: 'tok', email: 'qa@example.com' }));
    };
    assert.deepEqual(await officeSignIn(OFFICE, fetcher), { accessToken: 'tok', email: 'qa@example.com' });
    // A POST, as Chrome sends the extension's Origin only then.
    assert.deepEqual(asked, [`POST ${OFFICE}/reporter/session`]);
  });

  it('has none when nobody is signed in, the office is closed, or it answers nonsense', async () => {
    assert.equal(await officeSignIn(OFFICE, answer(401, { error: 'Open The Agent Office and sign in to create reports.' })), null);
    assert.equal(await officeSignIn(OFFICE, async () => { throw new TypeError('Failed to fetch'); }), null);
    assert.equal(await officeSignIn(OFFICE, answer(200, { accessToken: '' })), null);
    assert.equal(await officeSignIn(OFFICE, async () => new Response('<html>')), null);
  });

  it('uploads with the token, and no install id', async () => {
    let headers: Record<string, string> = {};
    const real = globalThis.fetch;
    globalThis.fetch = async (_url, init) => {
      headers = init?.headers as Record<string, string>;
      return new Response(JSON.stringify({ id: 'abcdefghijklmnop', expiresAt: '2026-12-20T00:00:00.000Z' }));
    };
    try {
      const report = { mode: 'buffer', items: [{ kind: 'pin' }, { kind: 'note' }] } as never;
      const uploaded = await uploadReport('https://api.test/bug-report', 'pk', 'tok', { bytes: new Uint8Array([1]), key: 'KEY', report });
      assert.equal(uploaded.link, 'https://theagentoffice.app/r/abcdefghijklmnop#KEY');
    } finally {
      globalThis.fetch = real;
    }
    assert.equal(headers.authorization, 'Bearer tok');
    assert.equal(headers['x-report-counts'], '1,0,1');
    assert.equal('x-install-id' in headers, false);
  });

  it('hands the office the link and password, and shrugs when it is closed', async () => {
    let sent: unknown = null;
    const fetcher: typeof fetch = async (url, init) => {
      assert.equal(String(url), `${OFFICE}/reporter/reports`);
      sent = JSON.parse(String(init?.body));
      return new Response('{"ok":true}');
    };
    assert.equal(await tellOffice(OFFICE, { link: 'https://theagentoffice.app/r/abcdefghijklmnop#KEY', password: 'p' }, fetcher), true);
    assert.deepEqual(sent, { link: 'https://theagentoffice.app/r/abcdefghijklmnop#KEY', password: 'p' });
    assert.equal(await tellOffice(OFFICE, { link: 'x', password: 'p' }, async () => { throw new TypeError('Failed to fetch'); }), false);
  });
});
