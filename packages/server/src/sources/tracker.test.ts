import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';
import { DEFAULT_CONFIG, type Config } from '../config.js';
import type { TicketPoller } from './poller.js';
import { Trackers, type Tracker, type TrackerSource, type TrackerSettingsService } from './tracker.js';

describe('Trackers', () => {
  let dir: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'trackers-'));
    process.env.AGENT_OFFICE_CONFIG = join(dir, 'config.json');
    writeFileSync(process.env.AGENT_OFFICE_CONFIG, '{}');
  });

  afterEach(() => {
    delete process.env.AGENT_OFFICE_CONFIG;
    rmSync(dir, { recursive: true, force: true });
  });

  /** A tracker that polls when it is enabled, regardless of which tracker is selected. */
  function fake(cfg: Config, id: 'jira' | 'linear', on = true) {
    const polling: boolean[] = [];
    const source = { id, name: id, createIssue: async () => ({ key: `${id}-1`, url: 'u' }) } as unknown as TrackerSource;
    const settings = {
      enabled: () => on,
      apply: async () => void polling.push(on),
    } as unknown as TrackerSettingsService;
    const poller = { getHealth: () => ({ status: 'ok', error: null, lastPoll: 'then' }) } as unknown as TicketPoller;
    const tracker: Tracker = { source, settings, poller };
    return { tracker, polling };
  }

  it('switches the active tracker, saves the choice, and re-applies every tracker', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const jira = fake(cfg, 'jira');
    const linear = fake(cfg, 'linear');
    const trackers = new Trackers(cfg, [jira.tracker, linear.tracker]);
    await trackers.start();
    assert.deepEqual(jira.polling, [true]);
    assert.deepEqual(linear.polling, [true]);

    await trackers.setActive('linear');
    assert.equal(cfg.tracker, 'linear');
    assert.deepEqual(JSON.parse(readFileSync(process.env.AGENT_OFFICE_CONFIG!, 'utf8')), { tracker: 'linear' });
    assert.deepEqual(jira.polling, [true, true]);
    assert.deepEqual(linear.polling, [true, true]);
  });

  it('refuses a tracker that is coming but not supported, and one that does not exist', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const trackers = new Trackers(cfg, [fake(cfg, 'jira').tracker]);
    await assert.rejects(trackers.setActive('github'), /GitHub Issues is not supported yet/);
    await assert.rejects(trackers.setActive('trello'), /Pick one of Jira, Linear, GitHub Issues/);
    assert.equal(cfg.tracker, 'jira');
    assert.deepEqual(JSON.parse(readFileSync(process.env.AGENT_OFFICE_CONFIG!, 'utf8')), {});
  });

  it('reports the active tracker as disabled while it is off, and makes no tickets in it', async () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const trackers = new Trackers(cfg, [fake(cfg, 'jira', false).tracker]);
    assert.deepEqual(trackers.health(), { id: 'jira', status: 'disabled', error: null, lastPoll: null });
    await assert.rejects(
      trackers.createIssue({ project: 'X', issueType: 'Bug', summary: 's', description: '', labels: [], priority: null }),
      /Jira is not connected/,
    );
  });

  it('reports a tracker that is turned off as disabled, whatever its idle poller says, so the board does not list it', () => {
    const cfg = structuredClone(DEFAULT_CONFIG);
    const trackers = new Trackers(cfg, [fake(cfg, 'jira').tracker, fake(cfg, 'linear', false).tracker]);
    const healths = trackers.healths();
    assert.equal(healths.jira.status, 'ok');
    assert.equal(healths.linear.status, 'disabled');
    assert.equal(healths.github.status, 'disabled');
  });

  it('says so when the active tracker is one the office cannot use yet', async () => {
    const cfg = { ...structuredClone(DEFAULT_CONFIG), tracker: 'github' as const };
    const trackers = new Trackers(cfg, [fake(cfg, 'jira').tracker]);
    assert.equal(trackers.active(), null);
    assert.equal(trackers.health().status, 'disabled');
    await assert.rejects(trackers.issueTypes('X'), /GitHub Issues is not supported yet/);
  });
});
