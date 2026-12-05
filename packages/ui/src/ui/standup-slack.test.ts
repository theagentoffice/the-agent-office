import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SlackSettings, SlackStandupDraft } from '@shared';
import { applyStandupResults, canPost, offersStandupSlack, standupPosts, standupRowNote, standupRows } from './standup-slack.js';

const settings = (over: Partial<SlackSettings> = {}): SlackSettings => ({
  workspaces: [{ id: 'T1', team: 'Acme', name: 'The user', needsRelink: false, scope: 'all' }],
  defaultId: 'T1',
  repos: [],
  needsRelink: false,
  autoPr: false,
  ...over,
});

const item = { ticketKey: 'k', title: 'Login fixed', prUrl: null, doneAt: '2026-10-17T05:00:00.000Z', repoPath: '/code/web' };
const worker = { agentId: 'a-ada', name: 'Ada', ticketKey: 'k', summary: 'Dark mode', status: 'working' as const, repoPath: '/code/web' };

const draft = (over: Partial<SlackStandupDraft> = {}): SlackStandupDraft => ({
  team: 'T1',
  teamName: 'Acme',
  channels: [{ id: 'C1', name: 'eng', private: false, team: 'T1' }],
  channel: null,
  text: '*Done (1)*\n• Login fixed',
  repos: ['/code/web'],
  problem: null,
  ...over,
});

describe('the Post to Slack button on the standup', () => {
  it('shows when a workspace is linked and there is finished or in-progress work', () => {
    assert.equal(offersStandupSlack({ done: [item], inProgress: [] }, settings()), true);
    assert.equal(offersStandupSlack({ done: [], inProgress: [worker] }, settings()), true);
  });

  it('stays away with no workspace linked, or with nothing finished or in progress', () => {
    assert.equal(offersStandupSlack({ done: [item], inProgress: [worker] }, settings({ workspaces: [], defaultId: null })), false);
    assert.equal(offersStandupSlack({ done: [], inProgress: [] }, settings()), false);
  });
});

describe('the workspaces in the box', () => {
  it('ticks each workspace with something to share, on the channel used last', () => {
    const [row] = standupRows([draft({ channel: 'C1' })]);
    assert.deepEqual({ checked: row!.checked, channel: row!.channel, text: row!.text }, { checked: true, channel: 'C1', text: '*Done (1)*\n• Login fixed' });
  });

  it('greys out a workspace with nothing to share, and one that cannot be posted to, each with its note', () => {
    const empty = draft({ text: '', repos: [] });
    const relink = draft({ problem: 'Add to Slack again in Settings to post in channels.' });
    assert.match(standupRowNote(empty) ?? '', /Nothing to share/);
    assert.equal(standupRowNote(relink), 'Add to Slack again in Settings to post in channels.');
    assert.equal(standupRowNote(draft()), null);
    const rows = standupRows([empty, relink]);
    assert.deepEqual(rows.map((r) => r.checked), [false, false]);
    rows.forEach((r) => (r.channel = 'C1'));
    assert.equal(canPost(rows, false), false, 'greyed out rows never post, even with a channel');
  });
});

describe('when Post is enabled', () => {
  it('waits for a ticked workspace with a channel picked', () => {
    const rows = standupRows([draft(), draft({ team: 'T2', teamName: 'Other' })]);
    assert.equal(canPost(rows, false), false, 'no channel yet');
    rows[0]!.channel = 'C1';
    assert.equal(canPost(rows, false), true);
    rows[0]!.checked = false;
    assert.equal(canPost(rows, false), false, 'a channel on an unticked workspace is not enough');
    rows[1]!.channel = 'C9';
    assert.equal(canPost(rows, false), true);
  });

  it('is off while posting, and with the message cleared', () => {
    const rows = standupRows([draft({ channel: 'C1' })]);
    assert.equal(canPost(rows, true), false);
    rows[0]!.text = '  ';
    assert.equal(canPost(rows, false), false);
  });
});

describe('after posting', () => {
  it('sends only the ticked messages, as edited, with the repos they are about', () => {
    const rows = standupRows([draft({ channel: 'C1' }), draft({ team: 'T2', teamName: 'Other', channel: 'D1', repos: ['/code/mobile'] })]);
    rows[0]!.text = 'My own words';
    rows[1]!.checked = false;
    assert.deepEqual(standupPosts(rows), [{ team: 'T1', channel: 'C1', text: 'My own words', repos: ['/code/web'] }]);
  });

  it('keeps the edits, tick and channel of a workspace that failed, shows why, and posts only that one again', () => {
    const rows = standupRows([draft({ channel: 'C1' }), draft({ team: 'T2', teamName: 'Other', channel: 'D1', repos: ['/code/mobile'] })]);
    rows[0]!.text = 'My own words';
    applyStandupResults(rows, [
      { team: 'T1', ok: false, message: 'Invite @TheAgentOffice to #eng. Nothing was posted.' },
      { team: 'T2', ok: true, message: 'Posted in #mobile-team.' },
    ]);
    assert.deepEqual({ text: rows[0]!.text, checked: rows[0]!.checked, channel: rows[0]!.channel, message: rows[0]!.result?.message }, { text: 'My own words', checked: true, channel: 'C1', message: 'Invite @TheAgentOffice to #eng. Nothing was posted.' });
    assert.equal(rows[1]!.result?.message, 'Posted in #mobile-team.');
    assert.deepEqual(standupPosts(rows).map((p) => p.team), ['T1'], 'the one that went out is not sent twice');
    assert.equal(canPost(rows, false), true);
    applyStandupResults(rows, [{ team: 'T1', ok: true, message: 'Posted in #eng.' }]);
    assert.equal(canPost(rows, false), false, 'everything has gone out');
  });
});
