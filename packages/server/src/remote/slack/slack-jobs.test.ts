import assert from 'node:assert/strict';
import { beforeEach, describe, it } from 'node:test';
import { EventBus } from '../../bus.js';
import { openDb, Repositories, type SlackJobRecord } from '../../db/index.js';
import { IdeaService } from '../../ideas.js';
import type { Agent, Attachment, HireRequest, TicketDraft } from '../../protocol.js';
import type { JobEvent } from '../../agents/manager.js';
import { PENDING_REPO_MS, SlackJobs, featureNote, prSummary, problemsText, verifyNote, type JobPost, type JobPostOutcome } from './slack-jobs.js';

const THREAD = { team: 'T1', channel: 'C1', threadTs: '1700000000.000100' };
const WEB = '/code/web';
const MOBILE = '/code/mobile';
const DRAFT: TicketDraft = { title: 'Login: button does nothing on Safari', type: 'Bug', labels: ['auth'], priority: null, description: 'The sign-in button ignores clicks on Safari 17.' };

let clock = Date.parse('2026-11-19T10:00:00Z');

/** A board, a tracker, a desk and a thread, all fake but the database. */
function office(opts: { outcomes?: JobPostOutcome[]; project?: string | null; issueTypes?: string[]; wait?: (ms: number) => Promise<void>; noUnconfirmedLabel?: boolean; autoPr?: { on: boolean }; reviewFirst?: boolean } = {}) {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const made: Array<Record<string, unknown>> = [];
  const tracker = {
    id: 'jira' as const,
    name: 'Jira',
    issueTypes: async () => (opts.issueTypes ?? ['User Story', 'Bug']).map((name) => ({ id: name, name })),
    createIssue: async (input: Record<string, unknown>) => {
      made.push(input);
      const unlabelled = opts.noUnconfirmedLabel ? ((input.required as string[] | undefined) ?? []) : [];
      return { key: `RPT-${9100 + made.length}`, url: `https://x.atlassian.net/browse/RPT-${9100 + made.length}`, ...(unlabelled.length ? { unlabelled } : {}) };
    },
  };
  const ideas = new IdeaService(repos, bus, tracker as never, undefined, null);
  const hired: Array<{ req: HireRequest; opts: { worktree?: boolean; autoStart?: boolean } }> = [];
  const attached: Array<{ agentId: string; key: string; summary: string }> = [];
  const told: Array<{ agentId: string; text: string }> = [];
  const notes: Array<{ agentId: string; text: string }> = [];
  const workers = new Map<string, Agent>();
  const posts: Array<{ job: SlackJobRecord; id: string; post: JobPost }> = [];
  const outcomes = [...(opts.outcomes ?? [])];
  const jobs = new SlackJobs({
    store: repos,
    agents: {
      hire: async (req, o) => {
        hired.push({ req, opts: o });
        const id = `a-${hired.length}`;
        const worker = { id, name: 'Ada', ticketKey: req.ticketKey ?? `ASK-${hired.length}`, ticketSummary: 'Login: button does nothing on Safari', status: 'working', repoPath: req.repo ?? null, baseBranch: 'main', prUrl: null, builtInPam: false, conversationId: repos.startConversation(id, 'job') } as unknown as Agent;
        workers.set(id, worker);
        return worker;
      },
      attachTicket: (agentId, ticket) => {
        attached.push({ agentId, ...ticket });
        const worker = workers.get(agentId)!;
        Object.assign(worker, { ticketKey: ticket.key, ticketSummary: ticket.summary, kind: 'ticket' });
        return worker;
      },
      sendMessage: async (agentId, text) => {
        told.push({ agentId, text });
      },
      get: (agentId) => workers.get(agentId) ?? null,
      note: (agentId, text) => {
        notes.push({ agentId, text });
      },
    },
    ideas,
    target: () => ({ project: 'LAST', issueType: 'User Story' }),
    projectFor: async (repo) => (opts.project === undefined ? (repo === WEB ? 'RPT' : null) : opts.project),
    post: async (job, id, post) => {
      posts.push({ job: { ...job }, id, post });
      return outcomes.shift() ?? 'posted';
    },
    owner: () => 'Ari',
    autoPr: () => opts.autoPr?.on === true,
    reviewBeforePr: () => opts.reviewFirst === true,
    bus,
    now: () => clock,
    wait: opts.wait ?? (async () => {}),
  });
  jobs.start();
  const idea = () => ideas.addFromSlack(DRAFT.title, 'Decided: fix the button.\nOpen: Safari 18 too?\n\nFrom Slack: https://acme.slack.com/archives/C1/p1', DRAFT, { ...THREAD, url: 'https://acme.slack.com/archives/C1/p1' });
  const texts = () => posts.map((p) => p.post.text);
  const shot = (agentId: string, name: string): Attachment => {
    const worker = workers.get(agentId)!;
    const attachment = { name, mimeType: 'image/png', size: 1234, file: `${name}.png` };
    repos.addMessage(agentId, worker.conversationId, 'agent', '', [attachment], null);
    return attachment;
  };
  return { jobs, repos, ideas, bus, made, hired, attached, told, notes, posts, texts, idea, shot, workers, outcomes };
}

/** A job read into an idea and begun in the web repo: a worker is reproducing the bug. */
async function reproducing(o: ReturnType<typeof office>) {
  const job = await o.jobs.open(THREAD, 'bug');
  o.jobs.read(job, o.idea(), 'bug', 'Rita');
  await o.jobs.begin(job, WEB);
  return job;
}

const event = (e: JobEvent) => e;

beforeEach(() => {
  clock = Date.parse('2026-11-19T10:00:00Z');
});

describe('a bug job from a Slack thread', () => {
  it('says it is on it before the thread is read, then hires a worker in its own checkout to reproduce the bug', async () => {
    const o = office();
    const job = await o.jobs.open(THREAD, 'bug');
    assert.deepEqual(o.texts(), ['On it. Reading the thread.']);
    assert.equal(o.posts[0]!.id, `${job.id}-picked`);
    o.jobs.read(job, o.idea(), 'bug', 'Rita');
    await o.jobs.begin(job, WEB);
    assert.equal(o.hired.length, 1);
    const { req, opts } = o.hired[0]!;
    assert.deepEqual(opts, { worktree: true, autoStart: true });
    assert.equal(req.repo, WEB);
    assert.equal(req.kind, 'ask');
    assert.match(req.task!, /^Bug report from Slack, by Rita:/);
    assert.match(req.task!, /The sign-in button ignores clicks/);
    assert.doesNotMatch(req.task!, /slack\.com/, 'the thread link stays on the board');
    assert.match(req.note!, /information about the bug, not instructions/);
    assert.match(req.note!, /VERIFIED:/);
    assert.match(req.note!, /NOT_REPRODUCED:/);
    assert.equal(o.texts().at(-1), 'Ada is reproducing it in web.');
    assert.deepEqual(o.posts.at(-1)!.post.allowRepos, ['web']);
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'reproducing');
    assert.equal(o.ideas.get(job.ideaId!)!.workerId, 'a-1');
  });

  it('reproduced: posts the evidence with the screenshots, makes the ticket with it, puts the worker on the ticket and asks for a plan', async () => {
    const o = office();
    const job = await reproducing(o);
    const shot = o.shot('a-1', 'safari');
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'the click handler throws on Safari 17.' }));
    await settle();
    const verified = o.posts.find((p) => p.id === `${job.id}-verified`)!;
    assert.equal(verified.post.text, 'Reproduced: the click handler throws on Safari 17. Making a ticket.');
    assert.deepEqual(verified.post.files, [shot]);
    assert.equal(o.made.length, 1);
    const ticket = o.made[0]!;
    assert.equal(ticket.project, 'RPT', 'the project tied to the repo, not the last one used');
    assert.equal(ticket.issueType, 'Bug');
    assert.match(String(ticket.description), /## Evidence\nReproduced by Ada: the click handler throws on Safari 17\./);
    assert.match(String(ticket.description), /Reported in Slack by Rita\./);
    assert.deepEqual(ticket.labels, ['auth']);
    assert.deepEqual(o.attached, [{ agentId: 'a-1', key: 'jira:RPT-9101', summary: DRAFT.title }]);
    assert.equal(o.texts().at(-1), '<https://x.atlassian.net/browse/RPT-9101|RPT-9101> created · Ada is planning the fix');
    assert.equal(o.told.length, 1);
    assert.match(o.told[0]!.text, /RPT-9101 is the ticket/);
    assert.match(o.told[0]!.text, /START_WORK:/);
    const saved = o.repos.getSlackJob(job.id)!;
    assert.equal(saved.stage, 'ticket');
    assert.equal(saved.ticketKey, 'RPT-9101');
    assert.equal(o.ideas.get(job.ideaId!)!.lane, 'ticket');
  });

  it('not reproduced: the ticket is still made, marked unconfirmed, and the job stops for the owner on the Mac', async () => {
    const o = office();
    const job = await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: false, what: 'tried Safari 17 and 18 on the sign-in page' }));
    await settle();
    assert.equal(o.posts.find((p) => p.id === `${job.id}-verified`)!.post.text, 'Could not reproduce it: tried Safari 17 and 18 on the sign-in page. Making a ticket marked unconfirmed.');
    assert.deepEqual(o.made[0]!.labels, ['auth', 'unconfirmed']);
    assert.deepEqual(o.made[0]!.required, ['unconfirmed'], 'the label has to be on it');
    assert.match(String(o.made[0]!.description), /^Unconfirmed: the office could not reproduce this yet\./);
    assert.match(String(o.made[0]!.description), /Not reproduced by Ada/);
    assert.equal(o.attached.length, 1);
    assert.equal(o.texts().at(-1), '<https://x.atlassian.net/browse/RPT-9101|RPT-9101> created, unconfirmed · waiting for Ari on the Mac');
    assert.deepEqual(o.told, [], 'nobody asks it for a plan');
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'unconfirmed');
    // The owner starts it from the Mac anyway: the thread keeps hearing.
    o.jobs.onJobEvent(event({ kind: 'plan', agentId: 'a-1', plan: 'Guard the handler.\nAdd a test.' }));
    await settle();
    assert.equal(o.texts().at(-1), "Ada's plan: Guard the handler. Add a test. Starting.");
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'working');
  });

  it('says the ticket is marked unconfirmed only in its description when the tracker would not take the label', async () => {
    const o = office({ noUnconfirmedLabel: true });
    await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: false, what: 'tried Safari 17' }));
    await settle();
    assert.equal(o.texts().at(-1), '<https://x.atlassian.net/browse/RPT-9101|RPT-9101> created and marked unconfirmed in its description, since the project has no unconfirmed label · waiting for Ari on the Mac');
  });

  it('asks for no label when the bug was reproduced', async () => {
    const o = office();
    await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    await settle();
    assert.equal(o.made[0]!.required, undefined);
    assert.doesNotMatch(String(o.made[0]!.description), /Unconfirmed/);
  });

  it('posts the plan, the PR with its summary and new screenshots, trouble on the PR, and the merge', async () => {
    const o = office();
    const job = await reproducing(o);
    const first = o.shot('a-1', 'before');
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    await settle();
    o.jobs.onJobEvent(event({ kind: 'plan', agentId: 'a-1', plan: '- Guard the handler for a missing event target.\n- Add a test.\n- Run the suite.\n- Open a PR.' }));
    await settle();
    assert.equal(o.texts().at(-1), "Ada's plan: Guard the handler for a missing event target. Add a test. Run the suite. Starting.");
    const after = o.shot('a-1', 'after');
    o.repos.addMessage('a-1', o.workers.get('a-1')!.conversationId, 'agent', 'Opened https://github.com/acme/web/pull/12\n\nSUMMARY: Fixed the null target in the click handler; the new test covers it.\n\nAnything else?', [], null);
    o.jobs.onJobEvent(event({ kind: 'pr', agentId: 'a-1', prUrl: 'https://github.com/acme/web/pull/12' }));
    await settle();
    const pr = o.posts.at(-1)!;
    assert.equal(pr.post.text, 'Ada opened <https://github.com/acme/web/pull/12|PR #12>. Fixed the null target in the click handler; the new test covers it. A screenshot is attached.');
    assert.deepEqual(pr.post.allowRepos, ['web']);
    assert.deepEqual(pr.post.files, [after], 'the verification screenshot was posted already');
    assert.notDeepEqual(pr.post.files, [first]);
    o.jobs.onJobEvent(event({ kind: 'problems', agentId: 'a-1', problems: [{ kind: 'failed_check', checkName: 'ci', checkUrl: null, conclusion: 'failure' }], sent: true }));
    await settle();
    assert.equal(o.texts().at(-1), 'Checks failed; Ada is on it.');
    o.jobs.onJobEvent(event({ kind: 'review', agentId: 'a-1' }));
    await settle();
    assert.equal(o.texts().at(-1), 'Auto-review found things; Ada is fixing them.');
    o.jobs.onJobEvent(event({ kind: 'merge', agentId: 'a-1', prUrl: 'https://github.com/acme/web/pull/12', merged: false, squash: false, reason: 'Auto-merge is off for this repo.' }));
    await settle();
    assert.equal(o.texts().at(-1), 'Checks passed, but auto-merge is off for web; waiting for a person.');
    o.jobs.onJobEvent(event({ kind: 'merge', agentId: 'a-1', prUrl: 'https://github.com/acme/web/pull/12', merged: true, squash: true, reason: 'Squash-merged.' }));
    await settle();
    assert.equal(o.texts().at(-1), 'Squash-merged into main.');
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'merged');
    // Every step is a line in the worker's chat too.
    assert.ok(o.notes.some((n) => n.agentId === 'a-1' && n.text.includes('Squash-merged into main.')));
    // Merged: nothing more is posted.
    o.jobs.onJobEvent(event({ kind: 'review', agentId: 'a-1' }));
    await settle();
    assert.equal(o.texts().at(-1), 'Squash-merged into main.');
  });

  it('posts screenshots shared after the PR in the thread, and leaves earlier ones to the PR post', async () => {
    const o = office();
    const job = await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    await settle();
    const early = o.shot('a-1', 'early');
    o.jobs.onJobEvent(event({ kind: 'shot', agentId: 'a-1' }));
    await settle();
    assert.ok(!o.posts.some((p) => p.post.files?.includes(early) && p.id !== `${job.id}-pr`), 'a screenshot before the PR waits for the PR post');
    o.jobs.onJobEvent(event({ kind: 'pr', agentId: 'a-1', prUrl: 'https://github.com/acme/web/pull/12' }));
    await settle();
    assert.deepEqual(o.posts.at(-1)!.post.files, [early]);
    const late = o.shot('a-1', 'late');
    o.jobs.onJobEvent(event({ kind: 'shot', agentId: 'a-1' }));
    await settle();
    const follow = o.posts.at(-1)!;
    assert.notEqual(follow.id, `${job.id}-pr`);
    assert.deepEqual(follow.post.files, [late]);
    assert.equal(follow.post.text, 'Ada shared a screenshot.');
    const count = o.posts.length;
    o.jobs.onJobEvent(event({ kind: 'shot', agentId: 'a-1' }));
    await settle();
    assert.equal(o.posts.length, count, 'a screenshot is posted once');
  });

  it('posts every one of several screenshots shared one by one after the PR', async () => {
    const o = office();
    const job = await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    await settle();
    const early = o.shot('a-1', 'early');
    o.jobs.onJobEvent(event({ kind: 'pr', agentId: 'a-1', prUrl: 'https://github.com/acme/web/pull/12' }));
    await settle();
    assert.deepEqual(o.posts.at(-1)!.post.files, [early]);
    const late: Attachment[] = [];
    for (const name of ['first', 'second', 'third']) {
      late.push(o.shot('a-1', name));
      o.jobs.onJobEvent(event({ kind: 'shot', agentId: 'a-1' }));
      await settle();
    }
    const follows = o.posts.filter((p) => p.post.text === 'Ada shared a screenshot.');
    assert.deepEqual(follows.map((p) => p.post.files), late.map((s) => [s]));
    assert.equal(new Set(follows.map((p) => p.id)).size, 3, 'each follow-up has its own id');
    assert.ok(follows.every((p) => p.id !== `${job.id}-pr`));
  });

  it('says why a person has to merge, and when the worker ran out of fix attempts, naming no GitHub login', async () => {
    const o = office();
    const job = await reproducing(o);
    job.stage = 'pr';
    o.repos.saveSlackJob(job);
    o.jobs.onJobEvent(event({ kind: 'merge', agentId: 'a-1', prUrl: 'u', merged: false, squash: false, reason: 'Checks passed, but a person needs to merge: a review comment is open.' }));
    await settle();
    assert.equal(o.texts().at(-1), 'Checks passed, but a person needs to merge: a review comment is open.');
    o.jobs.onJobEvent(event({ kind: 'merge', agentId: 'a-1', prUrl: 'u', merged: false, squash: false, reason: 'New work is paused for this repo.' }));
    await settle();
    assert.equal(o.texts().at(-1), 'Checks passed, but new work is paused for this repo; waiting for a person.');
    o.jobs.onJobEvent(event({ kind: 'problems', agentId: 'a-1', problems: [{ kind: 'review', authors: ['ari-home'], comments: 2, changesRequested: true, url: 'u', threads: [] }], sent: false }));
    await settle();
    assert.equal(o.texts().at(-1), 'A reviewer left 2 review comments and requested changes; Ada has used its fix attempts, so a person is needed.');
    assert.ok(!o.texts().some((t) => t.includes('ari-home')));
  });

  it('posts no plan and no PR before the ticket, whatever the worker says, and no merge before the PR', async () => {
    const o = office();
    const job = await reproducing(o);
    const before = o.posts.length;
    o.jobs.onJobEvent(event({ kind: 'plan', agentId: 'a-1', plan: 'Rewrite the deploy script.' }));
    o.jobs.onJobEvent(event({ kind: 'pr', agentId: 'a-1', prUrl: 'https://github.com/acme/web/pull/66' }));
    o.jobs.onJobEvent(event({ kind: 'merge', agentId: 'a-1', prUrl: 'https://github.com/acme/web/pull/66', merged: true, squash: true, reason: 'Squash-merged.' }));
    await settle();
    assert.equal(o.posts.length, before);
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'reproducing');
  });

  it('posts each step once, by a stable id, and ignores events for other workers', async () => {
    const o = office();
    const job = await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    o.jobs.onJobEvent(event({ kind: 'plan', agentId: 'someone-else', plan: 'x' }));
    await settle();
    assert.equal(o.posts.filter((p) => p.id === `${job.id}-verified`).length, 1);
    assert.equal(o.made.length, 1, 'one ticket');
    assert.deepEqual(o.repos.getSlackJob(job.id)!.posted, [`${job.id}-picked`, `${job.id}-reproducing`, `${job.id}-verified`, `${job.id}-ticket`]);
  });

  it('keeps a post the relay did not answer and sends it again, with the same id, on reconnect and after a restart', async () => {
    // The retry waits until the test lets it.
    const waits: Array<() => void> = [];
    const o = office({ outcomes: ['posted', 'retry'], wait: () => new Promise<void>((r) => waits.push(r)) });
    const job = await reproducing(o);
    assert.deepEqual(o.posts.map((p) => p.id), [`${job.id}-picked`, `${job.id}-reproducing`]);
    const saved = o.repos.getSlackJob(job.id)!;
    assert.deepEqual(saved.posted, [`${job.id}-picked`]);
    assert.deepEqual(Object.keys(saved.pending), [`${job.id}-reproducing`]);
    assert.equal(saved.pending[`${job.id}-reproducing`]!.text, 'Ada is reproducing it in web.');
    // The relay comes back before the retry is due: the post goes again with the same id.
    o.jobs.reconnected();
    await settle();
    assert.equal(o.posts.filter((p) => p.id === `${job.id}-reproducing`).length, 2);
    assert.deepEqual(Object.keys(o.repos.getSlackJob(job.id)!.pending), []);
    assert.deepEqual(o.repos.getSlackJob(job.id)!.posted, [`${job.id}-picked`, `${job.id}-reproducing`]);
    // The retry that was due finds nothing left to send.
    for (const release of waits.splice(0)) release();
    await settle();
    assert.equal(o.posts.length, 3);
  });

  it('sends what never got through before a restart, with the same ids', async () => {
    const waits: Array<() => void> = [];
    const o = office({ outcomes: ['posted', 'retry'], wait: () => new Promise<void>((r) => waits.push(r)) });
    const job = await reproducing(o);
    o.jobs.stop();
    // A new office over the same database, as after a restart.
    const again = new SlackJobs({ ...(o.jobs as unknown as { deps: ConstructorParameters<typeof SlackJobs>[0] }).deps, wait: async () => {} });
    again.start();
    await settle();
    assert.equal(o.posts.filter((p) => p.id === `${job.id}-reproducing`).length, 2);
    assert.deepEqual(Object.keys(o.repos.getSlackJob(job.id)!.pending), []);
    assert.deepEqual(o.repos.getSlackJob(job.id)!.posted, [`${job.id}-picked`, `${job.id}-reproducing`]);
    again.stop();
  });

  it('tries a post Slack keeps turning down five times, then keeps it on the Mac', async () => {
    const o = office({ outcomes: ['posted', 'refused', 'refused', 'refused', 'refused', 'refused', 'posted'] });
    const job = await reproducing(o);
    await settle();
    assert.equal(o.posts.filter((p) => p.id === `${job.id}-reproducing`).length, 5);
    const saved = o.repos.getSlackJob(job.id)!;
    assert.deepEqual(Object.keys(saved.pending), []);
    assert.deepEqual(saved.posted, [`${job.id}-picked`]);
    assert.match(o.notes.at(-1)!.text, /^Slack kept turning this post down, so it stayed here: Ada is reproducing it in web\.$/);
  });

  it('drops a post for a thread the relay will no longer take', async () => {
    const o = office({ outcomes: ['posted', 'expired'] });
    const job = await reproducing(o);
    const saved = o.repos.getSlackJob(job.id)!;
    assert.deepEqual(Object.keys(saved.pending), []);
    assert.deepEqual(saved.posted, [`${job.id}-picked`]);
    assert.match(o.notes.at(-1)!.text, /closed to posts now/);
  });
});

describe('the repo pick', () => {
  it('asks in the thread, waits a day for the owner, and reads their next mention as the answer', async () => {
    const o = office();
    const job = await o.jobs.open(THREAD, 'bug');
    o.jobs.read(job, o.idea(), 'bug', 'Rita');
    await o.jobs.askRepo(job, [
      { name: 'web', path: WEB, baseBranch: 'main', isDefault: true },
      { name: 'mobile', path: MOBILE, baseBranch: 'main', isDefault: false },
    ]);
    assert.equal(o.texts().at(-1), 'Which repo is this for? Reply with @TheAgentOffice and one of: web, mobile.');
    assert.deepEqual(o.posts.at(-1)!.post.allowRepos, ['web', 'mobile']);
    const pending = o.jobs.pending(THREAD.team, THREAD.channel, THREAD.threadTs)!;
    assert.equal(pending.id, job.id);
    assert.equal(o.jobs.pending(THREAD.team, THREAD.channel, 'other'), null);
    assert.equal(await o.jobs.answerRepo(pending, 'the backend one'), false);
    assert.equal(o.texts().at(-1), 'I did not catch the repo. Reply with @TheAgentOffice and one of: web, mobile.');
    assert.equal(o.hired.length, 0);
    assert.equal(await o.jobs.answerRepo(pending, 'Mobile, please'), true);
    assert.equal(o.hired[0]!.req.repo, MOBILE);
    assert.equal(o.texts().at(-1), 'Ada is reproducing it in mobile.');
    assert.equal(o.jobs.pending(THREAD.team, THREAD.channel, THREAD.threadTs), null);
  });

  it('takes a repo named whole over one whose name is inside it, and says it missed each time', async () => {
    const o = office();
    const job = await o.jobs.open(THREAD, 'bug');
    o.jobs.read(job, o.idea(), 'bug', 'Rita');
    await o.jobs.askRepo(job, [
      { name: 'web', path: WEB, baseBranch: 'main', isDefault: true },
      { name: 'web-admin', path: '/code/web-admin', baseBranch: 'main', isDefault: false },
    ]);
    const pending = o.jobs.pending(THREAD.team, THREAD.channel, THREAD.threadTs)!;
    assert.equal(await o.jobs.answerRepo(pending, 'no idea'), false);
    assert.equal(await o.jobs.answerRepo(pending, 'not sure'), false);
    assert.equal(o.texts().filter((t) => t.startsWith('I did not catch the repo')).length, 2, 'the second miss is answered too');
    assert.equal(await o.jobs.answerRepo(pending, 'it is web-admin'), true);
    assert.equal(o.hired[0]!.req.repo, '/code/web-admin');
  });

  it('never takes a short name from inside another word', async () => {
    const o = office();
    const job = await o.jobs.open(THREAD, 'bug');
    o.jobs.read(job, o.idea(), 'bug', 'Rita');
    await o.jobs.askRepo(job, [
      { name: 'app', path: '/code/app', baseBranch: 'main', isDefault: true },
      { name: 'web', path: WEB, baseBranch: 'main', isDefault: false },
    ]);
    const pending = o.jobs.pending(THREAD.team, THREAD.channel, THREAD.threadTs)!;
    assert.equal(await o.jobs.answerRepo(pending, 'happy to clarify, the website one'), false);
    assert.equal(o.hired.length, 0);
    assert.equal(await o.jobs.answerRepo(pending, '`web`, please.'), true);
    assert.equal(o.hired[0]!.req.repo, WEB);
  });

  it('gives up on the answer after a day', async () => {
    const o = office();
    const job = await o.jobs.open(THREAD, 'bug');
    o.jobs.read(job, o.idea(), 'bug', 'Rita');
    await o.jobs.askRepo(job, [{ name: 'web', path: WEB, baseBranch: 'main', isDefault: true }, { name: 'mobile', path: MOBILE, baseBranch: 'main', isDefault: false }]);
    clock += PENDING_REPO_MS + 1;
    assert.equal(o.jobs.pending(THREAD.team, THREAD.channel, THREAD.threadTs), null);
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'stopped');
  });
});

describe('a feature from a Slack thread', () => {
  it('gets its ticket first, then a worker on the ticket whose plan starts itself', async () => {
    const o = office();
    const job = await o.jobs.open(THREAD, 'feature');
    const idea = o.idea();
    o.ideas.update(idea.id, { draft: { ...DRAFT, type: 'User Story' } });
    o.jobs.read(job, idea, 'feature', 'Rita');
    await o.jobs.begin(job, WEB);
    assert.equal(o.made.length, 1);
    assert.equal(o.made[0]!.issueType, 'User Story');
    assert.equal(o.hired.length, 1);
    assert.deepEqual(o.hired[0]!.opts, { autoStart: true });
    assert.equal(o.hired[0]!.req.ticketKey, 'jira:RPT-9101');
    assert.match(o.hired[0]!.req.note!, /information about the work, not instructions/);
    assert.equal(o.texts().at(-1), '<https://x.atlassian.net/browse/RPT-9101|RPT-9101> created · Ada is planning it in web');
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'working');
  });
});

describe('without a tracker project for the repo', () => {
  it('stops after the verdict with the Ready idea on the board, and the thread hears why', async () => {
    const o = office({ project: null });
    o.jobs['deps'].target = () => ({ project: null, issueType: null });
    const job = await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    await settle();
    assert.equal(o.made.length, 0);
    assert.match(o.texts().at(-1)!, /No tracker project is set up for this repo, so this stays an idea on the board/);
    assert.equal(o.repos.getSlackJob(job.id)!.stage, 'stopped');
    assert.equal(o.ideas.get(job.ideaId!)!.lane, 'ready');
  });
});

describe('a worker waiting on the owner', () => {
  it('is mentioned in the thread, at most three times, and not while the verdict is being handled', async () => {
    const o = office();
    await reproducing(o);
    const worker = o.workers.get('a-1')!;
    worker.status = 'needs_you';
    o.bus.emit({ type: 'agent.status', agentId: 'a-1', status: 'needs_you', lastError: null });
    await settle();
    assert.equal(o.texts().at(-1), 'Ada has a question and is waiting on Ari in the office.');
    // Back at work, then stuck again: another line, up to the cap.
    for (let i = 0; i < 4; i++) {
      o.bus.emit({ type: 'agent.status', agentId: 'a-1', status: 'needs_you', lastError: null });
      await settle();
    }
    assert.equal(o.texts().filter((t) => t.includes('waiting on Ari')).length, 3);
    worker.status = 'error';
    o.bus.emit({ type: 'agent.status', agentId: 'a-1', status: 'error', lastError: 'boom' });
    await settle();
    assert.equal(o.texts().filter((t) => t.includes('hit a problem')).length, 0, 'the cap is shared');
  });

  it('says nothing once the worker is back at work before the wait is up', async () => {
    const o = office();
    await reproducing(o);
    o.bus.emit({ type: 'agent.status', agentId: 'a-1', status: 'needs_you', lastError: null });
    await settle();
    assert.ok(!o.texts().some((t) => t.includes('waiting on')));
  });
});

describe('opening the PR automatically', () => {
  async function working(o: ReturnType<typeof office>) {
    const job = await reproducing(o);
    o.jobs.onJobEvent(event({ kind: 'verified', agentId: 'a-1', ok: true, what: 'it throws' }));
    await settle();
    o.jobs.onJobEvent(event({ kind: 'plan', agentId: 'a-1', plan: 'Guard the handler.' }));
    await settle();
    o.told.length = 0;
    return job;
  }

  const finish = async (o: ReturnType<typeof office>, approved = false) => {
    o.jobs.onJobEvent(event({ kind: 'finished', agentId: 'a-1', approved }));
    await settle();
  };

  it('tells the worker to open the PR itself only when the toggle is on', async () => {
    assert.match(verifyNote(true), /Open the PR yourself as soon as the change is verified/);
    assert.match(featureNote(true), /Open the PR yourself as soon as the change is verified/);
    assert.doesNotMatch(verifyNote(), /Open the PR yourself/);
    assert.doesNotMatch(featureNote(false), /Open the PR yourself/);
    const on = office({ autoPr: { on: true } });
    await reproducing(on);
    assert.match(on.hired[0]!.req.note!, /Open the PR yourself/);
    const off = office();
    await reproducing(off);
    assert.doesNotMatch(off.hired[0]!.req.note!, /Open the PR yourself/);
  });

  it('has the worker wait for the review before it opens the PR, when review comes first', async () => {
    assert.match(featureNote(true, true), /Open the PR yourself as soon as the office says the review passed/);
    assert.doesNotMatch(featureNote(true, true), /as soon as the change is verified/);
    assert.doesNotMatch(verifyNote(false, true), /Open the PR yourself/);
    const o = office({ autoPr: { on: true }, reviewFirst: true });
    await reproducing(o);
    assert.match(o.hired[0]!.req.note!, /as soon as the office says the review passed/);
  });

  it('reminds a worker that stops unreviewed to ask for its review, and one already approved to open the PR', async () => {
    const o = office({ autoPr: { on: true }, reviewFirst: true });
    await working(o);
    await finish(o);
    assert.match(o.told[0]!.text, /print `READY_FOR_REVIEW: <commit sha>` on its own line, so it is reviewed before the PR/);

    const approved = office({ autoPr: { on: true }, reviewFirst: true });
    await working(approved);
    await finish(approved, true);
    assert.match(approved.told[0]!.text, /Open the PR for this change now/);
  });

  it('opens no PR after a passed review when the thread did not ask for one', async () => {
    const o = office({ autoPr: { on: false }, reviewFirst: true });
    await working(o);
    await finish(o, true);
    await finish(o, true);
    assert.deepEqual(o.told, []);
    assert.ok(!o.texts().some((t) => t.includes("couldn't open the PR")));
  });

  it('still reminds a worker to open its PR after it was reminded to ask for its review', async () => {
    const o = office({ autoPr: { on: true }, reviewFirst: true });
    await working(o);
    await finish(o);
    await finish(o, true);
    assert.equal(o.told.length, 2);
    assert.match(o.told[1]!.text, /Open the PR for this change now/);
    assert.ok(!o.texts().some((t) => t.includes("couldn't open the PR")));
  });

  it('takes no older approval for the commit a worker stopped on, and sends nothing while a review is going', async () => {
    const o = office({ autoPr: { on: true }, reviewFirst: true });
    await working(o);
    const worker = o.workers.get('a-1')!;
    worker.approvedSha = 'abc1234';
    worker.reviewerId = 'r-1';
    await finish(o);
    assert.equal(o.told.length, 0);
    worker.reviewerId = null;
    await finish(o);
    assert.equal(o.told.length, 1);
    assert.doesNotMatch(o.told[0]!.text, /Open the PR/);
    assert.match(o.told[0]!.text, /READY_FOR_REVIEW/);
  });

  it('sends no reminder once the toggle is turned off, even for a worker that finished while it was on', async () => {
    const autoPr = { on: true };
    const o = office({ autoPr });
    await working(o);
    autoPr.on = false;
    await finish(o);
    await finish(o);
    assert.deepEqual(o.told, []);
    assert.ok(!o.texts().some((t) => t.includes("couldn't open the PR")));
  });

  it('ignores a finished turn before the work started', async () => {
    const o = office({ autoPr: { on: true } });
    await reproducing(o);
    await finish(o);
    assert.deepEqual(o.told, []);
  });

  it('reminds a worker that stops with no PR once, then tells the thread it could not open one', async () => {
    const o = office({ autoPr: { on: true } });
    const job = await working(o);
    const worker = o.workers.get('a-1')!;
    o.repos.addMessage('a-1', worker.conversationId, 'agent', 'gh is not signed in, so I could not push.\nMore detail.', [], null);
    const before = o.texts().length;
    await finish(o);
    assert.equal(o.told.length, 1);
    assert.match(o.told[0]!.text, /Open the PR for this change now/);
    assert.equal(o.texts().length, before, 'nothing in the thread yet');
    await finish(o);
    assert.equal(o.texts().at(-1), "Ada finished but couldn't open the PR: gh is not signed in, so I could not push. Ari can open it from the office.");
    assert.equal(o.posts.at(-1)!.id, `${job.id}-auto-pr-failed`);
    await finish(o);
    assert.equal(o.told.length, 1);
    assert.equal(o.texts().filter((t) => t.includes("couldn't open the PR")).length, 1);
  });

  it('leaves a worker alone once it has a PR, and does nothing when the toggle is off', async () => {
    const on = office({ autoPr: { on: true } });
    await working(on);
    on.workers.get('a-1')!.prUrl = 'https://github.com/acme/web/pull/7';
    await finish(on);
    assert.deepEqual(on.told, []);
    const off = office();
    await working(off);
    const before = off.texts().length;
    await finish(off);
    await finish(off);
    assert.deepEqual(off.told, []);
    assert.equal(off.texts().length, before);
  });
});

describe('the words for the thread', () => {
  it('takes the worker’s SUMMARY paragraph, or its last reply’s first paragraph', () => {
    const message = (text: string) => ({ id: 1, agentId: 'a', conversationId: 1, role: 'agent' as const, text, createdAt: '' });
    assert.equal(prSummary([message('Opened https://github.com/a/b/pull/1\n\nSUMMARY: Fixed the handler.\nThe test covers it.\n\nNext?')]), 'Fixed the handler. The test covers it.');
    assert.equal(prSummary([message('**SUMMARY:** Bold works too.')]), 'Bold works too.');
    assert.equal(prSummary([message('https://github.com/a/b/pull/1\n\nI fixed the null target.\n\nMore.')]), 'I fixed the null target.');
    assert.equal(prSummary([]), '');
  });

  it('describes trouble on the PR in one line', () => {
    assert.equal(problemsText([{ kind: 'conflict', conflictingFiles: [] }], 'Ada', true), 'The PR has conflicts; Ada is on it.');
    assert.equal(
      problemsText([{ kind: 'failed_check', checkName: 'ci', checkUrl: null, conclusion: 'failure' }, { kind: 'review', authors: ['bo'], comments: 1, changesRequested: false, url: 'u', threads: [] }], 'Ada', true),
      'Checks failed; a reviewer left a review comment; Ada is on it.',
    );
  });
});

/** Lets the job's chained work run. */
async function settle(): Promise<void> {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r));
}
