import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { DEFAULT_PREVIEW_SETTINGS, loadPreviewSettings } from './preview-settings.js';

describe('loadPreviewSettings', () => {
  const made: string[] = [];
  after(() => {
    for (const dir of made) rmSync(dir, { recursive: true, force: true });
  });
  const worktree = (text?: string) => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-preview-settings-'));
    made.push(dir);
    if (text !== undefined) {
      mkdirSync(join(dir, '.agent-office'));
      writeFileSync(join(dir, '.agent-office', 'preview.json'), text);
    }
    return dir;
  };
  const load = (text?: string) => {
    const warnings: string[] = [];
    const settings = loadPreviewSettings(worktree(text), (message) => warnings.push(message));
    return { settings, warnings };
  };

  it('is the defaults with no file', () => {
    assert.deepEqual(load(), { settings: DEFAULT_PREVIEW_SETTINGS, warnings: [] });
    assert.deepEqual(DEFAULT_PREVIEW_SETTINGS, { command: null, cwd: '', port: { env: 'PORT', default: null }, ready: { path: null }, apiUrlEnv: ['API_URL', 'VITE_API_URL', 'NEXT_PUBLIC_API_URL', 'REACT_APP_API_URL'] });
  });

  it('merges the file over the defaults', () => {
    const { settings, warnings } = load(
      JSON.stringify({ command: 'uv run uvicorn app.main:app --port $PORT', cwd: 'services/api/', port: { default: 4000 }, ready: { path: '/health' }, apiUrlEnv: ['VITE_API_URL'] }),
    );
    assert.deepEqual(settings, { command: 'uv run uvicorn app.main:app --port $PORT', cwd: 'services/api', port: { env: 'PORT', default: 4000 }, ready: { path: '/health' }, apiUrlEnv: ['VITE_API_URL'] });
    assert.deepEqual(warnings, []);
    assert.equal(load(JSON.stringify({ port: { env: 'API_PORT' } })).settings.port.env, 'API_PORT');
  });

  it('falls back to the defaults, with a warning, when the file is not JSON or not an object', () => {
    for (const text of ['{ "command": ', '["node ."]']) {
      const { settings, warnings } = load(text);
      assert.deepEqual(settings, DEFAULT_PREVIEW_SETTINGS);
      assert.equal(warnings.length, 1);
    }
  });

  it('keeps the defaults for unknown or unusable fields, with a warning for each', () => {
    const { settings, warnings } = load(
      JSON.stringify({ command: 'node .', commnd: 'typo', port: { env: 'not a name', default: 99999, host: 'x' }, ready: { path: 'health' }, apiUrlEnv: 'VITE_API_URL' }),
    );
    assert.deepEqual(settings, { ...DEFAULT_PREVIEW_SETTINGS, command: 'node .' });
    assert.equal(warnings.length, 6);
    assert.match(warnings.join('\n'), /"commnd"/);
    assert.match(warnings.join('\n'), /"port\.host"/);
  });

  it('rejects a cwd outside the worktree', () => {
    assert.throws(() => load(JSON.stringify({ command: 'node .', cwd: '../other' })), /not inside/);
    assert.throws(() => load(JSON.stringify({ command: 'node .', cwd: '/etc' })), /not inside/);
  });
});
