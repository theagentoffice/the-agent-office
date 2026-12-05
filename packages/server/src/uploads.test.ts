import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { promptBlocks } from './agents/acp-runner.js';
import { testPng } from './test-png.js';
import { MAX_UPLOAD_BYTES, imageType, saveUploads, shrinkImage, uploadFile } from './uploads.js';

const b64 = (s: string | Buffer) => Buffer.from(s).toString('base64');

describe('uploads', () => {
  it('saves files under safe names and keeps what the user called them', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-uploads-'));
    try {
      const [a] = saveUploads(dir, [{ name: '../../etc/my report.csv', mimeType: 'text/csv', data: b64('a,b\n') }]);
      assert.equal(a!.name, '../../etc/my report.csv');
      assert.match(a!.file, /^\d+-[0-9a-f]{8}-my-report\.csv$/);
      assert.equal(readFileSync(join(dir, a!.file), 'utf8'), 'a,b\n');
      assert.equal(uploadFile(dir, a!.file)?.contentType, 'text/plain; charset=utf-8');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps every file when saves into one folder land in the same millisecond', (t) => {
    t.mock.method(Date, 'now', () => 1_800_000_000_000);
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-uploads-'));
    try {
      const [first] = saveUploads(dir, [{ name: 'notes.md', mimeType: 'text/markdown', data: b64('first') }]);
      const [second] = saveUploads(dir, [{ name: 'notes.md', mimeType: 'text/markdown', data: b64('second') }]);
      const both = saveUploads(dir, [
        { name: 'notes.md', mimeType: 'text/markdown', data: b64('third') },
        { name: 'notes.md', mimeType: 'text/markdown', data: b64('fourth') },
      ]);
      const files = [first!, second!, ...both].map((a) => a.file);
      assert.equal(new Set(files).size, 4);
      assert.deepEqual(files.map((f) => readFileSync(join(dir, f), 'utf8')), ['first', 'second', 'third', 'fourth']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('serves nothing outside the agent folder', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-uploads-'));
    try {
      writeFileSync(join(dir, '.hidden'), 'x');
      assert.equal(uploadFile(dir, '../office.db'), null);
      assert.equal(uploadFile(dir, '.hidden'), null);
      assert.equal(uploadFile(dir, 'missing.png'), null);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('refuses malformed or oversized uploads', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-uploads-'));
    try {
      assert.throws(() => saveUploads(dir, 'nope'));
      assert.throws(() => saveUploads(dir, [{ name: 'x.txt' }]));
      assert.throws(() => saveUploads(dir, [{ name: 'big.bin', mimeType: '', data: b64(Buffer.alloc(MAX_UPLOAD_BYTES + 1)) }]));
      assert.deepEqual(saveUploads(dir, undefined), []);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // Linux has no sips, so an empty PATH stands in for it here on the Mac.
  it('shrinks a screenshot for the phone without macOS tools', async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-uploads-'));
    const path = process.env.PATH;
    process.env.PATH = dir;
    t.after(() => {
      process.env.PATH = path;
      rmSync(dir, { recursive: true, force: true });
    });
    const big = testPng(3000, 2000);
    writeFileSync(join(dir, 'shot.png'), big);
    const bytes = await shrinkImage(join(dir, 'shot.png'), 220 * 1024);
    assert.equal(imageType(bytes), 'image/jpeg');
    assert.ok(bytes.length <= 220 * 1024 && bytes.length < big.length);
  });
});

describe('what an attachment becomes in an ACP prompt', () => {
  it('inlines images and text, links everything else, and puts the message last', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-blocks-'));
    try {
      writeFileSync(join(dir, 'shot.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0]));
      writeFileSync(join(dir, 'data.csv'), 'a,b\n1,2\n');
      writeFileSync(join(dir, 'doc.pdf'), Buffer.from([0x25, 0x50, 0x44, 0x46, 0, 0xff]));
      const files = [
        { name: 'shot.png', mimeType: 'image/png', path: join(dir, 'shot.png') },
        { name: 'data.csv', mimeType: 'text/csv', path: join(dir, 'data.csv') },
        { name: 'doc.pdf', mimeType: 'application/pdf', path: join(dir, 'doc.pdf') },
      ];
      const blocks = promptBlocks('look', files, { image: true, embeddedContext: true }) as Array<Record<string, any>>;
      assert.deepEqual(blocks.map((b) => b['type']), ['image', 'resource_link', 'resource', 'resource_link', 'text']);
      assert.equal(blocks[2]!['resource'].text, 'a,b\n1,2\n');
      assert.equal(blocks[3]!['uri'], `file://${join(dir, 'doc.pdf')}`);

      const plain = promptBlocks('', files, {}) as Array<Record<string, any>>;
      assert.deepEqual(plain.map((b) => b['type']), ['resource_link', 'resource_link', 'resource_link']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
