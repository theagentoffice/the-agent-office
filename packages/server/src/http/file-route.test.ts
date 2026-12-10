import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { WorkerFile } from '../protocol.js';

const home = mkdtempSync(join(tmpdir(), 'agent-office-file-route-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
delete process.env.AGENT_OFFICE_CONFIG;
mkdirSync(process.env.AGENT_OFFICE_HOME, { recursive: true });
writeFileSync(join(process.env.AGENT_OFFICE_HOME, 'config.json'), '{}');
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { buildServer } = await import('./server.js');
const { SESSION_HEADER } = await import('../session.js');
const { uploadsDir } = await import('../uploads.js');

after(() => rmSync(home, { recursive: true, force: true }));

function folder(): string {
  const dir = mkdtempSync(join(home, 'notes-'));
  mkdirSync(join(dir, 'src'));
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  writeFileSync(join(dir, 'doc.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00]));
  writeFileSync(join(dir, 'tool'), Buffer.from([0xcf, 0xfa, 0xed, 0xfe, 0x00]));
  chmodSync(join(dir, 'tool'), 0o755);
  return dir;
}

async function office() {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.port = 0;
  const db = openDb(':memory:');
  const hire = (id: string, worktreePath: string) =>
    db.prepare(
      `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, base_branch, created_at)
       VALUES (?, ?, ?, -1, 'idle', '', ?, '', 'main', '2026-11-18T00:00:00.000Z')`,
    ).run(id, id, id, worktreePath);
  const token = 'test-token';
  const opened: string[] = [];
  const revealed: string[] = [];
  const app = await buildServer({
    cfg,
    repos: new Repositories(db),
    bus: new EventBus(),
    game: {} as never,
    agents: { modelMenu: { models: [], efforts: [] } } as never,
    pollers: [],
    factory: {} as never,
    factoryPoller: {} as never,
    token,
    health: () => ({}) as never,
    openPath: async (path) => void opened.push(path),
    revealPath: async (path) => void revealed.push(path),
  });
  const headers = { [SESSION_HEADER]: token };
  const get = (url: string) => app.inject({ method: 'GET', url, headers });
  const open = (id: string, path: string) => app.inject({ method: 'POST', url: `/api/agents/${id}/file/open`, headers, payload: { path } });
  const reveal = (url: string, payload: object = {}) => app.inject({ method: 'POST', url, headers, payload });
  return { app, hire, get, open, opened, reveal, revealed };
}

describe("a file a worker names, over HTTP", () => {
  it("reads a short path from the worker's folder, and a full path as written, even for a worker with no branch", async () => {
    const { app, hire, get } = await office();
    const dir = folder();
    hire('pam', dir);

    const short = (await get('/api/agents/pam/file?path=src/a.ts')).json() as WorkerFile;
    assert.deepEqual(short, { path: join(dir, 'src', 'a.ts'), rel: 'src/a.ts', status: 'text', contents: 'export const a = 1;\n', bytes: 20 });
    const full = (await get(`/api/agents/pam/file?path=${encodeURIComponent(join(dir, 'src', 'a.ts'))}`)).json() as WorkerFile;
    assert.equal(full.rel, 'src/a.ts');
    assert.equal(((await get('/api/agents/pam/file?path=gone.ts')).json() as WorkerFile).status, 'missing');
    assert.equal(((await get('/api/agents/pam/file?path=doc.pdf')).json() as WorkerFile).status, 'binary');
    assert.equal((await get('/api/agents/pam/file')).statusCode, 400);
    assert.equal((await get('/api/agents/nobody/file?path=a.ts')).statusCode, 404);
    assert.deepEqual((await get('/api/agents/pam/files')).json(), { paths: ['doc.pdf', 'src/a.ts', 'tool'], truncated: false });
    assert.equal((await get('/api/agents/nobody/files')).statusCode, 404);
    await app.close();
  });

  it('opens a binary file in its usual app, but never a text file, a program or one that is not there', async () => {
    const { app, hire, open, opened } = await office();
    const dir = folder();
    hire('pam', dir);

    assert.equal((await open('pam', 'doc.pdf')).statusCode, 200);
    assert.deepEqual(opened, [join(dir, 'doc.pdf')]);
    assert.equal((await open('pam', 'src/a.ts')).statusCode, 400);
    assert.equal((await open('pam', 'tool')).statusCode, 400);
    assert.equal((await open('pam', 'gone.pdf')).statusCode, 404);
    assert.equal((await open('nobody', 'doc.pdf')).statusCode, 404);
    assert.deepEqual(opened, [join(dir, 'doc.pdf')]);
    await app.close();
  });

  it("downloads a file the worker names under its own name, in its folder or out of it", async () => {
    const { app, hire, get } = await office();
    const dir = folder();
    hire('pam', dir);

    const ok = await get('/api/agents/pam/file/download?path=doc.pdf');
    assert.equal(ok.statusCode, 200);
    assert.equal(ok.headers['content-disposition'], "attachment; filename*=UTF-8''doc.pdf");
    assert.deepEqual(ok.rawPayload, Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00]));
    assert.equal((await get(`/api/agents/pam/file/download?path=${encodeURIComponent(join(dir, 'src', 'a.ts'))}`)).body, 'export const a = 1;\n');
    assert.equal((await get('/api/agents/pam/file/download')).statusCode, 400);
    assert.equal((await get('/api/agents/pam/file/download?path=gone.pdf')).statusCode, 404);
    assert.equal((await get('/api/agents/pam/file/download?path=src')).statusCode, 404);
    // A full path out of the folder, as a worker writes in chat, is found too, and so is a link in the folder.
    writeFileSync(join(home, 'report.txt'), 'report');
    const out = await get(`/api/agents/pam/file/download?path=${encodeURIComponent(join(home, 'report.txt'))}`);
    assert.equal(out.statusCode, 200);
    assert.equal(out.headers['content-disposition'], "attachment; filename*=UTF-8''report.txt");
    assert.equal(out.body, 'report');
    assert.equal((await get('/api/agents/pam/file/download?path=~%2Freport.txt')).body, 'report');
    assert.equal((await get('/api/agents/pam/file/download?path=..%2Freport.txt')).body, 'report');
    symlinkSync(join(dir, 'src', 'a.ts'), join(dir, 'a-link.ts'));
    assert.equal((await get('/api/agents/pam/file/download?path=a-link.ts')).body, 'export const a = 1;\n');
    assert.equal((await get('/api/agents/nobody/file/download?path=doc.pdf')).statusCode, 404);
    await app.close();
  });

  it('shows a file the worker names, or a chat upload, in Finder', async () => {
    const { app, hire, reveal, revealed } = await office();
    const dir = folder();
    hire('pam', dir);

    assert.equal((await reveal('/api/agents/pam/file/reveal', { path: 'src/a.ts' })).statusCode, 200);
    assert.equal((await reveal('/api/agents/pam/file/reveal')).statusCode, 400);
    assert.equal((await reveal('/api/agents/pam/file/reveal', { path: '' })).statusCode, 400);
    assert.equal((await reveal('/api/agents/pam/file/reveal', { path: 42 })).statusCode, 400);
    assert.equal((await reveal('/api/agents/pam/file/reveal', { path: 'gone.ts' })).statusCode, 404);
    assert.equal((await reveal('/api/agents/pam/file/reveal', { path: 'src' })).statusCode, 404);
    const config = join(process.env.AGENT_OFFICE_HOME!, 'config.json');
    assert.equal((await reveal('/api/agents/pam/file/reveal', { path: config })).statusCode, 200);
    assert.equal((await reveal('/api/agents/nobody/file/reveal', { path: 'src/a.ts' })).statusCode, 404);

    const uploads = uploadsDir('pam');
    mkdirSync(uploads, { recursive: true });
    writeFileSync(join(uploads, 'shot.png'), 'png');
    assert.equal((await reveal('/api/agents/pam/uploads/shot.png/reveal')).statusCode, 200);
    assert.equal((await reveal('/api/agents/pam/uploads/gone.png/reveal')).statusCode, 404);
    assert.equal((await reveal('/api/agents/pam/uploads/..%2Fshot.png/reveal')).statusCode, 404);
    assert.deepEqual(revealed, [join(realpathSync(dir), 'src', 'a.ts'), realpathSync(config), join(uploads, 'shot.png')]);
    await app.close();
  });
});
