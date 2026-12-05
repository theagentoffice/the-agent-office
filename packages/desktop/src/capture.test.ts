import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { saveCapture, type SaveAsk } from './capture.js';

const downloads = '/Users/someone/Downloads';
const bytes = new Uint8Array([1, 2, 3]);

describe('saveCapture', () => {
  it('opens the Save window in Downloads on the suggested name, and writes the file where the user says', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capture-'));
    const asked: SaveAsk[] = [];
    const where = await saveCapture('preview-ASK-263-2026-11-23-14.05.png', bytes, downloads, async (options) => {
      asked.push(options);
      return { canceled: false, filePath: join(dir, 'mine.png') };
    });
    assert.deepEqual(asked, [{ defaultPath: join(downloads, 'preview-ASK-263-2026-11-23-14.05.png'), filters: [{ name: 'Image', extensions: ['png'] }] }]);
    assert.equal(where, join(dir, 'mine.png'));
    assert.deepEqual([...readFileSync(where!)], [1, 2, 3]);
  });

  it('offers a recording as a video', async () => {
    let filters: SaveAsk['filters'] = [];
    await saveCapture('preview-2026-11-23-14.05.mp4', bytes, downloads, async (options) => {
      filters = options.filters;
      return { canceled: true };
    });
    assert.deepEqual(filters, [{ name: 'Video', extensions: ['mp4'] }]);
  });

  it('writes nothing when the user cancels', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'capture-'));
    const where = await saveCapture('preview.png', bytes, downloads, async () => ({ canceled: true, filePath: join(dir, 'preview.png') }));
    assert.equal(where, null);
    assert.equal(existsSync(join(dir, 'preview.png')), false);
  });

  it('opens no Save window for a name or file the office doesn’t send', async () => {
    let asked = 0;
    const ask = async () => {
      asked++;
      return { canceled: true };
    };
    for (const name of ['../preview.png', 'a/b.png', '.preview.png', 'preview.exe', 'preview.png.sh', 42]) assert.equal(await saveCapture(name, bytes, downloads, ask), null, String(name));
    assert.equal(await saveCapture('preview.png', 'not bytes', downloads, ask), null);
    assert.equal(await saveCapture('preview.png', new Uint8Array(), downloads, ask), null);
    assert.equal(asked, 0);
  });
});
