import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { NO_FIGMA } from '../protocol.js';
import { FigmaAccounts } from './accounts.js';
import { FigmaWorkerTools } from './worker-tools.js';

const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const LINK = 'https://www.figma.com/design/FiLeKey12345/App?node-id=1-2';

interface Call {
  url: URL;
  method: string;
  token: string | null;
  body: Record<string, unknown> | null;
}

describe('FigmaWorkerTools', () => {
  let dir: string;
  let calls: Call[];
  /** Answers Figma's API by path; Figma's storage answers with PNG bytes. */
  let routes: Record<string, (call: Call) => Response>;
  let repoPath: string | null;
  let accounts: FigmaAccounts;
  let tools: FigmaWorkerTools;

  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  const fakeFetch = (async (input: string, init?: RequestInit) => {
    const url = new URL(input);
    const call: Call = {
      url,
      method: init?.method ?? 'GET',
      token: new Headers(init?.headers).get('x-figma-token'),
      body: init?.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null,
    };
    calls.push(call);
    if (url.hostname === 'figma-renders.example') return new Response(PNG);
    if (url.pathname === '/v1/me') {
      return json(call.token === 'figd_client' ? { id: '2', email: 'me@client.com', handle: 'Client' } : { id: '1', email: 'me@home.dev', handle: 'Me' });
    }
    const route = routes[`${call.method} ${url.pathname}`];
    return route ? route(call) : json({ status: 404, err: 'Not found' }, 404);
  }) as unknown as typeof fetch;

  const run = (name: string, args: Record<string, unknown> = {}) => tools.callTool(name, { url: LINK, ...args });
  const texts = (r: CallToolResult) => (r.content as Array<{ type: string; text?: string }>).filter((c) => c.type === 'text').map((c) => c.text).join('\n');

  beforeEach(async () => {
    dir = mkdtempSync(join(tmpdir(), 'figma-tools-'));
    calls = [];
    routes = {};
    repoPath = '/code/app';
    accounts = new FigmaAccounts({ fetch: fakeFetch, dir });
    tools = new FigmaWorkerTools(accounts, () => repoPath);
    await accounts.add('figd_home');
    calls = [];
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('offers the Figma tools', async () => {
    assert.deepEqual((await tools.listTools()).map((t) => t.name), [
      'figma_whoami', 'figma_get_file', 'figma_get_nodes', 'figma_render', 'figma_get_comments', 'figma_post_comment',
    ]);
  });

  it("answers with the repo's own account, and says so", async () => {
    await accounts.add('figd_client');
    accounts.setRepo('/code/app', '2');
    assert.match(texts(await tools.callTool('figma_whoami', {})), /me@client\.com.*chosen for this repo/);
    routes['GET /v1/files/FiLeKey12345'] = () => json({ name: 'App', lastModified: 'today', document: { id: '0:0', name: 'Doc', type: 'DOCUMENT', children: [] } });
    await run('figma_get_file');
    assert.equal(calls.at(-1)!.token, 'figd_client');

    repoPath = '/code/other';
    assert.match(texts(await tools.callTool('figma_whoami', {})), /me@home\.dev.*the default account/);
    accounts.setRepo('/code/other', NO_FIGMA);
    const none = await tools.callTool('figma_whoami', {});
    assert.equal(none.isError, true);
    assert.match(texts(none), /No Figma account is set for this repo/);
  });

  it('outlines a file as pages and frames with ids and sizes', async () => {
    routes['GET /v1/files/FiLeKey12345'] = (call) => {
      assert.equal(call.url.searchParams.get('depth'), '2');
      return json({
        name: 'App', lastModified: '2026-10-01', editorType: 'figma',
        document: { id: '0:0', name: 'Doc', type: 'DOCUMENT', children: [
          { id: '0:1', name: 'Screens', type: 'CANVAS', children: [
            { id: '1:2', name: 'Home', type: 'FRAME', absoluteBoundingBox: { x: 0, y: 0, width: 1440, height: 900 }, children: [{ id: '1:3', name: 'Nav', type: 'FRAME' }] },
          ] },
        ] },
      });
    };
    const out = texts(await run('figma_get_file'));
    assert.match(out, /- Screens \[0:1\] CANVAS\n {2}- Home \[1:2\] FRAME 1440×900 \(1 inside\)/);
  });

  it("returns a frame's JSON, and an outline when it is too big", async () => {
    routes['GET /v1/files/FiLeKey12345/nodes'] = (call) => {
      assert.equal(call.url.searchParams.get('ids'), '1:2');
      return json({ name: 'App', lastModified: 'today', nodes: { '1:2': { document: { id: '1:2', name: 'Home', type: 'FRAME', fills: [{ type: 'SOLID' }] } } } });
    };
    assert.match(texts(await run('figma_get_nodes')), /"fills"/);

    routes['GET /v1/files/FiLeKey12345/nodes'] = () => json({ name: 'App', lastModified: 'today', nodes: { '1:2': { document: {
      id: '1:2', name: 'Home', type: 'FRAME', children: [{ id: '1:3', name: 'Huge', type: 'TEXT', characters: 'x'.repeat(90_000) }],
    } } } });
    const big = texts(await run('figma_get_nodes'));
    assert.match(big, /too big to send whole/);
    assert.match(big, /- Huge \[1:3\] TEXT/);
  });

  it('asks for a frame when the link is to the whole file', async () => {
    const result = await tools.callTool('figma_get_nodes', { url: 'https://www.figma.com/design/FiLeKey12345/App' });
    assert.equal(result.isError, true);
    assert.match(texts(result), /figma_get_file/);
    assert.equal(calls.length, 0);
  });

  it('renders a frame and returns the PNG itself, fetched without the token', async () => {
    routes['GET /v1/images/FiLeKey12345'] = (call) => {
      assert.equal(call.url.searchParams.get('ids'), '1:2');
      assert.equal(call.url.searchParams.get('scale'), '2');
      assert.equal(call.url.searchParams.get('format'), 'png');
      return json({ err: null, images: { '1:2': 'https://figma-renders.example/abc.png' } });
    };
    const result = await run('figma_render', { scale: 2 });
    const image = (result.content as Array<{ type: string; data?: string; mimeType?: string }>).find((c) => c.type === 'image');
    assert.equal(image?.mimeType, 'image/png');
    assert.equal(image?.data, PNG.toString('base64'));
    assert.equal(calls.at(-1)!.token, null);
  });

  it('marks the account expired when Figma turns its token down, and stops calling Figma', async () => {
    routes['GET /v1/files/FiLeKey12345'] = () => json({ status: 401, err: 'Invalid token' }, 401);
    const result = await run('figma_get_file');
    assert.equal(result.isError, true);
    assert.match(texts(result), /me@home\.dev has expired or was revoked.*Replace token/);
    assert.equal(accounts.view().accounts[0]!.expired, true);

    calls = [];
    assert.match(texts(await run('figma_get_file')), /has expired/);
    assert.equal(calls.length, 0);
  });

  it('names the account that cannot open a file, and where to pick another', async () => {
    const result = await run('figma_get_file');
    assert.match(texts(result), /me@home\.dev cannot open that Figma file.*Settings, Connectors, Figma/);
  });

  it('lists open comments newest first, and pins a new one to the linked frame', async () => {
    routes['GET /v1/files/FiLeKey12345/comments'] = () => json({ comments: [
      { id: 'c1', message: 'Old', created_at: '2026-01-01', user: { handle: 'Ann' } },
      { id: 'c2', message: 'Done', created_at: '2026-02-01', resolved_at: '2026-02-02', user: { handle: 'Bo' } },
      { id: 'c3', message: 'New', created_at: '2026-03-01', user: { handle: 'Cy' }, client_meta: { node_id: '1:2' } },
    ] });
    const listed = texts(await run('figma_get_comments'));
    assert.ok(listed.indexOf('[c3]') < listed.indexOf('[c1]'));
    assert.doesNotMatch(listed, /c2/);
    assert.match(texts(await run('figma_get_comments', { include_resolved: true })), /\[c2\].*\[resolved\]/);

    routes['POST /v1/files/FiLeKey12345/comments'] = (call) => json({ id: call.body!['comment_id'] ? 'r1' : 'c4', message: call.body!['message'], created_at: 'now' });
    assert.match(texts(await run('figma_post_comment', { message: 'Built it' })), /Posted comment c4 as me@home\.dev/);
    assert.deepEqual(calls.at(-1)!.body, { message: 'Built it', client_meta: { node_id: '1:2', node_offset: { x: 0, y: 0 } } });
    await run('figma_post_comment', { message: 'Agreed', reply_to: 'c3' });
    assert.deepEqual(calls.at(-1)!.body, { message: 'Agreed', comment_id: 'c3' });
  });

  it('refuses a link that is not to a Figma file', async () => {
    const result = await tools.callTool('figma_get_file', { url: 'https://example.com/x' });
    assert.equal(result.isError, true);
    assert.match(texts(result), /not a Figma file link/);
  });
});
