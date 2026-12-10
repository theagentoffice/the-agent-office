import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { FILE_READ_CAP, listWorkerFiles, readWorkerFile, resolveWorkerPath, workerFileOnDisk } from './worker-file.js';

const folder = mkdtempSync(join(tmpdir(), 'agent-office-worker-file-'));
after(() => rmSync(folder, { recursive: true, force: true }));

describe('resolveWorkerPath', () => {
  it("takes a short path from the worker's folder", () => {
    assert.deepEqual(resolveWorkerPath(folder, 'src/a.ts'), { path: join(folder, 'src/a.ts'), rel: 'src/a.ts' });
    assert.deepEqual(resolveWorkerPath(folder, './src/a.ts'), { path: join(folder, 'src/a.ts'), rel: 'src/a.ts' });
  });

  it('uses a full path as written, keeping where it sits in the folder', () => {
    assert.deepEqual(resolveWorkerPath(folder, join(folder, 'b.json')), { path: join(folder, 'b.json'), rel: 'b.json' });
    assert.deepEqual(resolveWorkerPath(folder, '/etc/hosts'), { path: '/etc/hosts', rel: null });
    assert.deepEqual(resolveWorkerPath(folder, '~/notes.md'), { path: join(homedir(), 'notes.md'), rel: null });
  });

  it('has no folder path for a short path that climbs out of it', () => {
    assert.equal(resolveWorkerPath(folder, '../elsewhere.ts').rel, null);
  });
});

describe('listWorkerFiles', () => {
  it("lists a repo's tracked and new files, leaving out what it ignores", async () => {
    const repo = mkdtempSync(join(folder, 'repo-'));
    execFileSync('git', ['init', '-q', repo]);
    mkdirSync(join(repo, 'src'));
    mkdirSync(join(repo, 'dist'));
    writeFileSync(join(repo, '.gitignore'), 'dist/\n');
    writeFileSync(join(repo, 'src', 'a.ts'), '');
    writeFileSync(join(repo, 'dist', 'a.js'), '');
    execFileSync('git', ['-C', repo, 'add', '.gitignore']);
    assert.deepEqual(await listWorkerFiles(repo), { paths: ['.gitignore', 'src/a.ts'], truncated: false });
  });

  it('walks a folder that is not a repo, skipping installed packages, up to the cap', async () => {
    const notes = mkdtempSync(join(folder, 'notes-'));
    mkdirSync(join(notes, 'node_modules', 'x'), { recursive: true });
    mkdirSync(join(notes, 'week'));
    writeFileSync(join(notes, 'node_modules', 'x', 'i.js'), '');
    writeFileSync(join(notes, 'week', 'b.md'), '');
    writeFileSync(join(notes, 'a.md'), '');
    assert.deepEqual(await listWorkerFiles(notes), { paths: ['a.md', 'week/b.md'], truncated: false });
    assert.deepEqual(await listWorkerFiles(notes, 1), { paths: ['a.md'], truncated: true });
  });
});

describe('readWorkerFile', () => {
  it('reads a text file', () => {
    writeFileSync(join(folder, 'a.json'), '{"a":1}\n');
    assert.deepEqual(readWorkerFile(folder, 'a.json'), { path: join(folder, 'a.json'), rel: 'a.json', status: 'text', contents: '{"a":1}\n', bytes: 8 });
  });

  it('says missing for a file that is not there, or a folder', () => {
    mkdirSync(join(folder, 'dir'));
    assert.equal(readWorkerFile(folder, 'nope.ts').status, 'missing');
    assert.equal(readWorkerFile(folder, 'dir').status, 'missing');
  });

  it('says binary, without its contents, for a file with a NUL byte', () => {
    writeFileSync(join(folder, 'doc.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0x00, 0x01]));
    const file = readWorkerFile(folder, 'doc.pdf');
    assert.deepEqual([file.status, file.contents, file.bytes], ['binary', '', 6]);
  });

  it('says too large, without its contents, for text past the cap', () => {
    writeFileSync(join(folder, 'big.log'), 'x'.repeat(FILE_READ_CAP + 1));
    const file = readWorkerFile(folder, 'big.log');
    assert.deepEqual([file.status, file.contents, file.bytes], ['too large', '', FILE_READ_CAP + 1]);
  });
});

describe('workerFileOnDisk', () => {
  it('finds a file in the folder, or anywhere by its full path, following links', () => {
    const notes = mkdtempSync(join(tmpdir(), 'agent-office-on-disk-'));
    const elsewhere = mkdtempSync(join(tmpdir(), 'agent-office-elsewhere-'));
    writeFileSync(join(notes, 'a.md'), 'a');
    writeFileSync(join(elsewhere, 'b.md'), 'b');
    symlinkSync(join(elsewhere, 'b.md'), join(notes, 'b-link.md'));
    assert.deepEqual(workerFileOnDisk(notes, 'a.md'), { path: realpathSync(join(notes, 'a.md')) });
    assert.deepEqual(workerFileOnDisk(notes, join(elsewhere, 'b.md')), { path: realpathSync(join(elsewhere, 'b.md')) });
    assert.deepEqual(workerFileOnDisk(notes, 'b-link.md'), { path: realpathSync(join(elsewhere, 'b.md')) });
    rmSync(notes, { recursive: true, force: true });
    rmSync(elsewhere, { recursive: true, force: true });
  });

  it('turns down a file that is not there, or a folder', () => {
    assert.deepEqual(workerFileOnDisk(folder, 'gone.md'), { status: 404, error: `${join(folder, 'gone.md')} is not there.` });
    assert.equal((workerFileOnDisk(folder, tmpdir()) as { status: number }).status, 404);
  });
});
