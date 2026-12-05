import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_CONFIG } from '../config.js';
import { START_WORK } from '../sources/work-source.js';
import { buildAskBrief, type AskBriefInput } from './ask-brief.js';

function brief(input: Partial<AskBriefInput>): string {
  return buildAskBrief(DEFAULT_CONFIG, {
    task: 'Make the button blue', key: 'ASK-1', kind: 'ask',
    branch: null, baseBranch: 'main', worktreePath: '/notes', repoPath: '/r',
    ...input,
  });
}

describe('an Ask hired with Discuss', () => {
  it('asks its questions about the request and holds the plan until the user says go', () => {
    const text = brief({ discuss: true });
    assert.match(text, /discuss this request with you before any work starts/);
    assert.match(text, /ask the questions you would want answered/);
    assert.match(text, new RegExp(`Do not write ${START_WORK} until the user tells you to go`));
    assert.doesNotMatch(text, /ticket and the code/);
  });

  it('gets a researcher to settle the question before it starts looking', () => {
    const text = brief({ kind: 'research', discuss: true });
    assert.match(text, /talk this through before you start looking/);
    assert.doesNotMatch(text, /how you plan to find out/);
  });

  it('leaves the brief as it was without Discuss', () => {
    assert.match(brief({}), /end your turn with a line starting START_WORK:/);
    assert.doesNotMatch(brief({}), /discuss/i);
    assert.match(brief({ kind: 'research' }), /how you plan to find out/);
    assert.equal(brief({ discuss: false }), brief({}));
  });
});

describe('an Ask brief naming tracker tools', () => {
  it('lists the tools of every tracker the worker has', () => {
    const text = brief({ trackers: ['jira', 'github'] });
    assert.match(text, /ticket in Jira and GitHub Issues or an 8090/);
    assert.match(text, /`mcp__jira__\*` and `mcp__github__\*`/);
  });

  it('falls back to the main tracker', () => {
    assert.match(brief({}), /`mcp__jira__\*`/);
  });
});
