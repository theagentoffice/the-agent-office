import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NO_SLACK, type Agent, type SlackSettings } from '@shared';
import { coveringWorkspace, offersSlackPost } from './slack-post.js';

const settings = (over: Partial<SlackSettings> = {}): SlackSettings => ({
  workspaces: [
    { id: 'T1', team: 'Acme', name: 'The user', needsRelink: false, scope: 'all' },
    { id: 'T2', team: 'Beta', name: 'The user', needsRelink: false, scope: 'picked' },
  ],
  defaultId: 'T1',
  repos: [
    { repoPath: '/code/mobile', workspaceId: 'T2' },
    { repoPath: '/code/secret', workspaceId: NO_SLACK },
  ],
  needsRelink: false,
  autoPr: false,
  ...over,
});

const worker = (over: Partial<Agent> = {}): Agent =>
  ({ id: 'a-ada', name: 'Ada', builtInPam: false, status: 'review', branch: 'feat/x', prUrl: 'https://github.com/a/b/pull/1', repoPath: '/code/web', reviewerId: null, reviewingId: null, ...over }) as Agent;

describe('which workspace covers a repo', () => {
  it('is the one picked for it, else the default, unless the default covers only picked repos', () => {
    const s = settings();
    assert.equal(coveringWorkspace(s, '/code/mobile'), 'T2');
    assert.equal(coveringWorkspace(s, '/code/web'), 'T1');
    assert.equal(coveringWorkspace(settings({ defaultId: 'T2' }), '/code/web'), null);
  });

  it('is none for a repo taken out of Slack, with nothing linked, or with no repo', () => {
    assert.equal(coveringWorkspace(settings(), '/code/secret'), null);
    assert.equal(coveringWorkspace(settings({ workspaces: [], defaultId: null, repos: [] }), '/code/web'), null);
    assert.equal(coveringWorkspace(settings(), null), 'T1', 'no repo falls back to the default, as the office does');
  });
});

describe('the Post in Slack button', () => {
  it('shows exactly when Mark done does, for a worker whose repo a workspace covers', () => {
    assert.equal(offersSlackPost(worker(), settings()), true);
    assert.equal(offersSlackPost(worker({ status: 'pr_merged' }), settings()), true);
    assert.equal(offersSlackPost(worker({ status: 'working' }), settings()), false);
    assert.equal(offersSlackPost(worker({ status: 'in_review' }), settings()), false);
    assert.equal(offersSlackPost(worker({ builtInPam: true }), settings()), false);
  });

  it('stays away with Slack unlinked, for a repo taken out of Slack, or a worker with no repo', () => {
    assert.equal(offersSlackPost(worker(), settings({ workspaces: [], defaultId: null, repos: [] })), false);
    assert.equal(offersSlackPost(worker({ repoPath: '/code/secret' }), settings()), false);
    assert.equal(offersSlackPost(worker({ repoPath: null }), settings()), false);
  });
});
