import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDb, Repositories } from '../db/index.js';
import { IssueOutbox, outboxMarker, testGroup, type IssueTracker, type OpenIssue } from './outbox.js';

const REPO = '/code/app';

class FakeTracker implements IssueTracker {
  posted: Array<{ title: string; labels: string[]; body: string }> = [];
  searches = 0;
  failPost: 'none' | 'throw-after-create' | 'throw' = 'none';
  failSearch = false;
  /** Open QA issues already on GitHub, as another office filed them. */
  others: OpenIssue[] = [];
  openReads = 0;
  failOpen = false;
  labels = new Set(['ready for development']);
  async createIssue(_repo: string, issue: { title: string; body: string; labels: string[] }) {
    if (this.failPost === 'throw') throw new Error('socket hang up');
    this.posted.push(issue);
    if (this.failPost === 'throw-after-create') throw new Error('timed out');
    return { key: `acme/app#${this.posted.length}`, url: `https://github.com/acme/app/issues/${this.posted.length}`, missingLabels: issue.labels.filter((l) => !this.labels.has(l)) };
  }
  sinces: string[] = [];
  /** A consistent read of the issue list, as the real tracker's is; it throws when it can't reach back far enough. */
  async findByMarker(_repo: string, marker: string, since: string) {
    this.searches++;
    this.sinces.push(since);
    if (this.failSearch) throw new Error('read 1000 issues without reaching the entry');
    const i = this.posted.findIndex((p) => p.body.includes(marker));
    return i < 0 ? null : { key: `acme/app#${i + 1}`, url: '' };
  }
  async openIssues() {
    this.openReads++;
    if (this.failOpen) throw new Error('GitHub refused GET /repos/acme/app/issues (503).');
    return [...this.others, ...this.posted.map((p, i) => ({ key: `acme/app#${i + 1}`, url: '', body: p.body }))];
  }
}

function setup(allowed = () => ({ ok: true, reason: '' })) {
  const store = new Repositories(openDb(':memory:')).automation;
  const tracker = new FakeTracker();
  const marker = outboxMarker('fp');
  store.enqueueIssue({ fingerprint: 'fp', repo: REPO, marker, title: 'Bug', body: `Body <!-- ${marker} -->`, labels: ['ready for development'] });
  return { store, tracker, outbox: new IssueOutbox(store, tracker, allowed) };
}

/** An automated issue's body, as `enqueueIssue` in index.ts writes it. */
const issueBody = (test: string, marker: string) => `**Repro:** \`${test}\`, run with \`npm run test:e2e\` (sha256 \`abc\`)\n\n<!-- ${marker} -->`;

/** An outbox with one entry for each failing test. */
function failing(...tests: string[]) {
  const store = new Repositories(openDb(':memory:')).automation;
  const tracker = new FakeTracker();
  for (const test of tests) {
    const marker = outboxMarker(test);
    store.enqueueIssue({ fingerprint: test, repo: REPO, marker, title: `${test} fails`, body: issueBody(test, marker), labels: [] });
  }
  return { store, tracker, outbox: new IssueOutbox(store, tracker, () => ({ ok: true, reason: '' })) };
}

const NEW_YEAR = '[chromium] › e2e/panels.spec.ts:123:5 › Seasons (Settings → Perks) › on 2026-12-30 New Year is listed "On now"';
const THANKSGIVING = '[chromium] › e2e/panels.spec.ts:143:3 › Seasons (Settings → Perks) › on Nov 7 Thanksgiving is not on yet';

describe('issue outbox', () => {
  it('files once, and a repeat flush files nothing more', async () => {
    const { store, tracker, outbox } = setup();
    assert.equal((await outbox.flush())[0]?.issueKey, 'acme/app#1');
    await outbox.flush();
    assert.equal(tracker.posted.length, 1);
    assert.equal(store.getOutbox('fp')?.state, 'done');
  });

  it('after a POST whose answer never came, finds the issue by its marker instead of posting again', async () => {
    const { store, tracker, outbox } = setup();
    tracker.failPost = 'throw-after-create';
    assert.equal((await outbox.flush())[0]?.state, 'uncertain');
    tracker.failPost = 'none';
    const [r] = await outbox.flush();
    assert.equal(r?.state, 'done');
    assert.equal(r?.issueKey, 'acme/app#1');
    assert.equal(tracker.posted.length, 1);
    assert.equal(store.getOutbox('fp')?.issueKey, 'acme/app#1');
  });

  it('after a crash mid-POST that never reached GitHub, posts again only once a consistent read back to the entry proves there is no issue', async () => {
    const { store, tracker, outbox } = setup();
    store.updateOutbox('fp', { state: 'posting' }); // the office died here
    await outbox.flush();
    assert.equal(tracker.searches, 1);
    assert.deepEqual(tracker.sinces, [store.getOutbox('fp')!.createdAt]);
    assert.equal(tracker.posted.length, 1);
  });

  it('after a crash mid-POST that did reach GitHub, finds that issue and files no second one', async () => {
    const { store, tracker, outbox } = setup();
    await tracker.createIssue(REPO, { title: 'Bug', body: `Body <!-- ${outboxMarker('fp')} -->`, labels: [] });
    store.updateOutbox('fp', { state: 'posting' });
    const [r] = await outbox.flush();
    assert.equal(r?.issueKey, 'acme/app#1');
    assert.equal(tracker.posted.length, 1);
  });

  it('stays uncertain, without posting, while the lookup cannot prove a miss', async () => {
    const { store, tracker, outbox } = setup();
    store.updateOutbox('fp', { state: 'posting' });
    tracker.failSearch = true;
    const [r] = await outbox.flush();
    assert.equal(r?.state, 'uncertain');
    assert.equal(tracker.posted.length, 0);
    assert.match(store.getOutbox('fp')?.lastError ?? '', /Couldn't tell whether the issue was filed/);
  });

  it('posts nothing while authority says no, and keeps the entry for later', async () => {
    const { store, tracker, outbox } = setup(() => ({ ok: false, reason: 'New work is paused for this repo.' }));
    const [r] = await outbox.flush();
    assert.equal(r?.note, 'New work is paused for this repo.');
    assert.equal(tracker.posted.length, 0);
    assert.equal(store.getOutbox('fp')?.state, 'pending');
  });

  it('says when the repo lacks the Ready label rather than dropping it silently', async () => {
    const { tracker, outbox } = setup();
    tracker.labels.clear();
    assert.match((await outbox.flush())[0]?.note ?? '', /no "ready for development" label/);
  });
});

describe('issue outbox, one issue per failing block', () => {
  it('files one issue for two failures in one block in the same run, and links the second to it', async () => {
    const { store, tracker, outbox } = failing(NEW_YEAR, THANKSGIVING);
    const results = await outbox.flush();
    assert.equal(tracker.posted.length, 1);
    assert.equal(tracker.openReads, 1);
    assert.deepEqual(results.map((r) => [r.issueKey, r.linked ?? false]), [['acme/app#1', false], ['acme/app#1', true]]);
    assert.equal(store.getOutbox(THANKSGIVING)?.state, 'done');
    assert.equal(store.getOutbox(THANKSGIVING)?.issueKey, 'acme/app#1');
  });

  it("links a failure to the open issue another office filed for its block, under that office's own marker, and posts nothing", async () => {
    const { store, tracker, outbox } = failing(THANKSGIVING);
    tracker.others = [{ key: 'acme/app#486', url: 'https://github.com/acme/app/issues/486', body: issueBody(NEW_YEAR, 'agent-office-finding-6551e2b60c84aef3') }];
    const [r] = await outbox.flush();
    assert.equal(tracker.posted.length, 0);
    assert.equal(r?.linked, true);
    assert.equal(r?.note, 'Already on file as acme/app#486.');
    const entry = store.getOutbox(THANKSGIVING);
    assert.deepEqual([entry?.state, entry?.issueKey, entry?.issueUrl], ['done', 'acme/app#486', 'https://github.com/acme/app/issues/486']);
  });

  it('files a failure in another block of the same file', async () => {
    const { tracker, outbox } = failing('[chromium] › e2e/panels.spec.ts:300:3 › Room styles › draws each thumbnail');
    tracker.others = [{ key: 'acme/app#486', url: '', body: issueBody(NEW_YEAR, 'agent-office-finding-6551e2b60c84aef3') }];
    const [r] = await outbox.flush();
    assert.equal(tracker.posted.length, 1);
    assert.equal(r?.linked, undefined);
  });

  it('leaves the entry pending, posting nothing, while the open issues cannot be read', async () => {
    const { store, tracker, outbox } = failing(NEW_YEAR, THANKSGIVING);
    tracker.failOpen = true;
    const results = await outbox.flush();
    assert.deepEqual(results.map((r) => r.state), ['pending', 'pending']);
    assert.equal(tracker.posted.length, 0);
    assert.equal(tracker.openReads, 1, 'read once per flush, even when it fails');
    assert.match(store.getOutbox(NEW_YEAR)?.lastError ?? '', /Couldn't read the open issues/);
    tracker.failOpen = false;
    await outbox.flush();
    assert.equal(tracker.posted.length, 1);
  });
});

describe('testGroup', () => {
  it('is the test file without its line and column, and the top-level describe', () => {
    assert.equal(testGroup(NEW_YEAR), 'e2e/panels.spec.ts › Seasons (Settings → Perks)');
    assert.equal(testGroup(THANKSGIVING), testGroup(NEW_YEAR));
    assert.equal(testGroup(NEW_YEAR.replace(':123:5', ':131:5')), testGroup(NEW_YEAR), 'the same test after its lines moved');
  });

  it('keeps top-level tests in one file apart', () => {
    const board = '[chromium] › e2e/home.spec.ts:10:3 › shows the board';
    assert.equal(testGroup(board), 'e2e/home.spec.ts › shows the board');
    assert.notEqual(testGroup('[chromium] › e2e/home.spec.ts:20:3 › opens Settings'), testGroup(board));
  });

  it('gives a name with no test file in it a group of its own', () => {
    for (const name of ['export works', 'the suite (exit 1)', 'Seasons › on Nov 7 Thanksgiving is not on yet', 'reads tests/fixtures › parses it']) {
      assert.equal(testGroup(name), name);
    }
    assert.equal(testGroup('tests/export.test.sh'), 'tests/export.test.sh', "a QA repro's path");
  });
});
