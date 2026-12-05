import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { FigmaApi, FigmaError, parseFigmaLink } from './api.js';

describe('parseFigmaLink', () => {
  it('reads the file key and node of each kind of link', () => {
    assert.deepEqual(parseFigmaLink('https://www.figma.com/design/AbCdEf123456/My-App?node-id=12-34&t=x'), { fileKey: 'AbCdEf123456', nodeIds: ['12:34'] });
    assert.deepEqual(parseFigmaLink('https://figma.com/file/AbCdEf123456/Old'), { fileKey: 'AbCdEf123456', nodeIds: [] });
    assert.deepEqual(parseFigmaLink('https://www.figma.com/board/BoArD1234567/Jam?node-id=0%3A1'), { fileKey: 'BoArD1234567', nodeIds: ['0:1'] });
    assert.deepEqual(parseFigmaLink('https://www.figma.com/proto/PrOtO1234567/Flow?node-id=5-6'), { fileKey: 'PrOtO1234567', nodeIds: ['5:6'] });
    assert.deepEqual(parseFigmaLink('  AbCdEf1234567890  '), { fileKey: 'AbCdEf1234567890', nodeIds: [] });
  });

  it("uses a branch's own key", () => {
    assert.deepEqual(parseFigmaLink('https://www.figma.com/design/MaIn12345678/branch/BrAnCh123456/App?node-id=1-2'), { fileKey: 'BrAnCh123456', nodeIds: ['1:2'] });
  });

  it('refuses what is not a Figma file link', () => {
    assert.equal(parseFigmaLink('https://example.com/design/AbCdEf123456/x'), null);
    assert.equal(parseFigmaLink('https://www.figma.com/files/recent'), null);
    assert.equal(parseFigmaLink('not a link'), null);
    assert.equal(parseFigmaLink(''), null);
  });
});

describe('FigmaApi errors', () => {
  const answering = (status: number, body: unknown, headers: Record<string, string> = {}) =>
    (async () => new Response(JSON.stringify(body), { status, headers })) as unknown as typeof fetch;

  const kindOf = async (api: FigmaApi): Promise<FigmaError> => {
    try {
      await api.file('KEY', 1);
    } catch (err) {
      assert.ok(err instanceof FigmaError);
      return err;
    }
    throw new Error('should have failed');
  };

  it('tells an expired or revoked token from a missing permission and a file out of reach', async () => {
    assert.equal((await kindOf(new FigmaApi('t', { fetch: answering(401, { status: 401, err: 'Invalid token' }) }))).kind, 'token');
    const scope = await kindOf(new FigmaApi('t', { fetch: answering(403, { status: 403, err: 'Invalid scope(s): file_content:read' }) }));
    assert.equal(scope.kind, 'scope');
    assert.match(scope.message, /File content to Read-only/);
    assert.equal((await kindOf(new FigmaApi('t', { fetch: answering(404, { status: 404, err: 'Not found' }) }))).kind, 'access');
    assert.equal((await kindOf(new FigmaApi('t', { fetch: answering(403, { status: 403, err: 'Forbidden' }) }))).kind, 'access');
  });

  it('says how long to wait on a rate limit, and why a low seat runs out', async () => {
    const err = await kindOf(new FigmaApi('t', { fetch: answering(429, {}, { 'retry-after': '30', 'x-figma-rate-limit-type': 'low' }) }));
    assert.equal(err.kind, 'rate');
    assert.match(err.message, /30 seconds/);
    assert.match(err.message, /View or Collab seat/);
  });

  it('sends the token in X-Figma-Token', async () => {
    let sent: Headers | null = null;
    const api = new FigmaApi('figd_secret', {
      fetch: (async (_url: string, init?: RequestInit) => {
        sent = new Headers(init?.headers);
        return new Response(JSON.stringify({ id: '1', email: 'a@b.c', handle: 'A' }));
      }) as unknown as typeof fetch,
    });
    await api.me();
    assert.equal(sent!.get('x-figma-token'), 'figd_secret');
  });
});
