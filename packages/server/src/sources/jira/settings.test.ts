import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// config.json and the sign-in tokens are in the office's state folder, which is read once on import, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-jira-settings-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { DEFAULT_CONFIG } = await import('../../config.js');
const { JiraSettingsService } = await import('./settings.js');
type JiraSource = import('./jira-source.js').JiraSource;
type TicketPoller = import('../poller.js').TicketPoller;

after(() => rmSync(home, { recursive: true, force: true }));

describe('Jira settings', () => {
  it('saves only what the form changed, and applies it at once', async () => {
    const file = join(home, 'config.json');
    writeFileSync(file, JSON.stringify({ jira: { enabled: true } }));
    const cfg = structuredClone(DEFAULT_CONFIG);
    const polling: boolean[] = [];
    const source = { reset: async () => {}, defaultQuery: () => 'assignee = currentUser()' } as unknown as JiraSource;
    const poller = { setEnabled: async (on: boolean) => void polling.push(on) } as unknown as TicketPoller;
    const settings = new JiraSettingsService(cfg, source, poller);

    const view = await settings.update({ query: ' project = APP ', enabled: false });

    assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { jira: { enabled: false, jql: 'project = APP' } });
    assert.equal(cfg.jira.jql, 'project = APP');
    assert.equal(cfg.jira.enabled, false);
    assert.equal(cfg.jira.mcpUrl, DEFAULT_CONFIG.jira.mcpUrl);
    assert.deepEqual(polling, [false]);
    assert.equal(view.query, 'project = APP');
  });
});
