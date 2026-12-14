import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { buildFeedbackUrl, FEEDBACK_URL_MAX, feedbackDraftTooLong, feedbackDraftUrl, feedbackSettingsUrl, runnerDisplayName } from './feedback.js';

describe('buildFeedbackUrl', () => {
  it('builds a bug report URL with all params', () => {
    const url = buildFeedbackUrl({
      template: 'bug_report',
      version: '0.6.9',
      runner: 'Claude Code',
      macos: '15.0',
    });
    assert.equal(url, 'https://github.com/theagentoffice/the-agent-office/issues/new?template=bug_report.yml&version=0.6.9&runner=Claude+Code&macos=15.0');
  });

  it('builds a feature request URL with all params', () => {
    const url = buildFeedbackUrl({
      template: 'feature_request',
      version: '0.6.10',
      runner: 'Cursor',
      macos: '14.5',
    });
    assert.equal(url, 'https://github.com/theagentoffice/the-agent-office/issues/new?template=feature_request.yml&version=0.6.10&runner=Cursor&macos=14.5');
  });

  it('omits empty params', () => {
    const url = buildFeedbackUrl({
      template: 'bug_report',
      version: '',
      runner: '',
      macos: '',
    });
    assert.equal(url, 'https://github.com/theagentoffice/the-agent-office/issues/new?template=bug_report.yml');
  });

  it('omits undefined params', () => {
    const url = buildFeedbackUrl({ template: 'bug_report' });
    assert.equal(url, 'https://github.com/theagentoffice/the-agent-office/issues/new?template=bug_report.yml');
  });

  it('fills in a title, a description and form boxes by id', () => {
    const url = new URL(buildFeedbackUrl({ template: 'bug_report', title: 'Crash', body: 'It crashed.', fields: { 'what-happened': 'It crashed.', expected: '' } }));
    assert.equal(url.searchParams.get('title'), 'Crash');
    assert.equal(url.searchParams.get('body'), 'It crashed.');
    assert.equal(url.searchParams.get('what-happened'), 'It crashed.');
    assert.equal(url.searchParams.has('expected'), false);
  });
});

describe('feedbackSettingsUrl', () => {
  it('puts the version, agent and macOS lines in the description', () => {
    const url = new URL(feedbackSettingsUrl({ template: 'bug_report', version: '0.23.0', runner: 'Codex', macos: '15.4' }));
    assert.equal(url.pathname, '/theagentoffice/the-agent-office/issues/new');
    assert.equal(url.searchParams.get('body'), 'App version: 0.23.0\nAgent: Codex\nmacOS: 15.4');
  });

  it('leaves the description out when there are no details', () => {
    assert.equal(new URL(feedbackSettingsUrl({ template: 'feature_request' })).searchParams.has('body'), false);
  });
});

describe('feedbackDraftUrl', () => {
  const bug = { kind: 'bug' as const, title: 'Old', problem: 'Old', wanted: 'Old', version: '0.16.1', runner: 'Codex', macos: '15.4' };

  it("fills the bug form's boxes, and the same under their labels as a plain description", () => {
    const url = new URL(feedbackDraftUrl(bug, '  Hire button does nothing ', [' Nothing happened. ', 'A worker to start.\n']));
    assert.equal(url.searchParams.get('template'), 'bug_report.yml');
    assert.equal(url.searchParams.get('title'), 'Hire button does nothing');
    assert.equal(url.searchParams.get('what-happened'), 'Nothing happened.');
    assert.equal(url.searchParams.get('expected'), 'A worker to start.');
    assert.deepEqual([url.searchParams.get('version'), url.searchParams.get('runner'), url.searchParams.get('macos')], ['0.16.1', 'Codex', '15.4']);
    assert.equal(url.searchParams.get('body'), '### What happened?\n\nNothing happened.\n\n### What did you expect?\n\nA worker to start.\n\nApp version: 0.16.1\nAgent: Codex\nmacOS: 15.4');
  });

  it("fills the feature form's boxes, and leaves out the details it does not have", () => {
    const url = new URL(feedbackDraftUrl({ ...bug, kind: 'feature', version: null, macos: null }, 'Dark mode', ['Too bright at night.', 'A dark look.']));
    assert.equal(url.searchParams.get('template'), 'feature_request.yml');
    assert.equal(url.searchParams.get('problem'), 'Too bright at night.');
    assert.equal(url.searchParams.get('solution'), 'A dark look.');
    assert.equal(url.searchParams.has('version'), false);
    assert.equal(url.searchParams.get('body'), '### What problem does this solve?\n\nToo bright at night.\n\n### How would you want it to work?\n\nA dark look.\n\nAgent: Codex');
  });

  it('never cuts a draft, and says when one is too long for the link', () => {
    const long = 'a'.repeat(FEEDBACK_URL_MAX);
    assert.equal(new URL(feedbackDraftUrl(bug, 'Long', [long, 'Short.'])).searchParams.get('what-happened'), long);
    assert.equal(feedbackDraftTooLong(bug, 'Long', [long, 'Short.']), true);
    // What Pam may write fits: 1,500 characters a box, even in punctuated words.
    const box = 'Words, and more: words! '.repeat(63).slice(0, 1500);
    assert.equal(feedbackDraftTooLong(bug, 'x'.repeat(120), [box, box]), false);
    // Text that takes more room in a link can still be too long, and is said to be.
    assert.equal(feedbackDraftTooLong(bug, 'Long', ['漢'.repeat(1500), '漢'.repeat(1500)]), true);
  });
});

describe('runnerDisplayName', () => {
  it('maps claude to Claude Code', () => {
    assert.equal(runnerDisplayName('claude'), 'Claude Code');
  });

  it('maps acp to Cursor', () => {
    assert.equal(runnerDisplayName('acp'), 'Cursor');
  });

  it('maps codex to Codex', () => {
    assert.equal(runnerDisplayName('codex'), 'Codex');
  });

  it('maps copilot to Copilot', () => {
    assert.equal(runnerDisplayName('copilot'), 'Copilot');
  });

  it('returns unknown runners unchanged', () => {
    assert.equal(runnerDisplayName('unknown'), 'unknown');
  });
});

// getMacOsVersion and getAppVersion are not tested here because they require
// browser globals (navigator.userAgent and window.desktop). They are simple
// wrapper functions whose logic is exercised through manual browser testing.
