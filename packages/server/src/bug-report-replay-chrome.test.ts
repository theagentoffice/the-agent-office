import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';
import { launchChrome, replayPlan, runReplay } from './bug-report-replay.js';
import type { Report } from './bug-report-format.js';

// A real headless Chrome: two links that each open a new tab.
const pages: Record<string, string> = {
  '/': '<a id="help" href="/help" target="_blank">Help</a> <a id="docs" href="/docs" target="_blank">Docs</a>',
  '/help': '<h1>Help</h1><button id="contact">Contact</button>',
  '/docs': '<h1>Docs</h1><p>Install guide</p>',
};
const server = createServer((req, res) => res.writeHead(pages[req.url ?? ''] ? 200 : 404, { 'content-type': 'text/html' }).end(pages[req.url ?? ''] ?? ''));
let base = '';

before(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
after(() => server.close());

const at = (n: number) => 1_000 + n;
const url = (path: string) => `https://shop.example${path}`;

describe('replay_steps in Chrome', () => {
  it('replays each new tab\'s steps in the tab that step opened', async () => {
    const report: Report = {
      version: 2, createdAt: at(0), mode: 'record', signedIn: false, userAgent: 'Chrome',
      steps: [
        { kind: 'open', at: at(1), url: url('/'), title: '', how: 'typed' },
        { kind: 'click', at: at(2), url: url('/'), selector: '#help', label: 'Help' },
        { kind: 'open', at: at(3), url: url('/help'), title: '', how: 'new_tab' },
        { kind: 'open', at: at(4), url: url('/'), title: '', how: 'back_forward' },
        { kind: 'click', at: at(5), url: url('/'), selector: '#docs', label: 'Docs' },
        { kind: 'open', at: at(6), url: url('/docs'), title: '', how: 'new_tab' },
      ],
      items: [{ kind: 'note', number: 1, at: at(7), url: url('/docs'), title: '', note: 'Link the install guide from Help', page: { shot: null, viewport: { width: 1280, height: 800 }, scroll: { x: 0, y: 0 } } }],
    };
    const r = await runReplay(replayPlan(report), base, report, { outDir: mkdtempSync(join(tmpdir(), 'replay-chrome-')), title: 't', launch: launchChrome });
    assert.deepEqual(r.problems, []);
    assert.deepEqual(r.notes.map((n) => [n.reached, n.reasons]), [[true, []]]);
    assert.ok(r.notes[0]!.screenshot, 'a screenshot on the docs page');
  });
});
