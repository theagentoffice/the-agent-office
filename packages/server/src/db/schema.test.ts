import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { openDb } from './index.js';
import { Repositories } from './repositories.js';
import { migrate } from './schema.js';

/**
 * Drops the tables later migrations create, and the columns they add to
 * tables a test has not dropped already, so rerunning them from an older
 * version works.
 */
function dropLaterTables(db: ReturnType<typeof openDb>): void {
  for (const table of ['memory_uses', 'worker_toolkit_usage', 'office_events', 'memories_fts', 'memories', 'slack_jobs', 'goal_tasks', 'goals']) db.exec(`DROP TABLE ${table}`);
  for (const [table, column] of [['ideas', 'repos'], ['ideas', 'attachments'], ['ideas', 'ticket_closed_at'], ['ideas', 'worker_id'], ['agents', 'extra_repos'], ['agents', 'needs_brief'], ['agents', 'commands'], ['agents', 'discuss'], ['agents', 'pr_watch'], ['conversations', 'context'], ['automation_runs', 'passing'], ['agents', 'space_id'], ['spaces', 'hire'], ['agents', 'work_setup'], ['agents', 'auto_start'], ['agents', 'pr_study'], ['messages', 'receipt'], ['messages', 'ticket'], ['agents', 'helping_id'], ['agents', 'helper_mode'], ['agents', 'helper_owns'], ['agents', 'approved_sha'], ['agents', 'pr_owned'], ['agents', 'review_stopped'], ['messages', 'feedback'], ['agents', 'goal_id'], ['messages', 'goal_id']] as const) {
    const columns = db.prepare(`PRAGMA table_info('${table}')`).all() as Array<{ name: string }>;
    if (columns.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} DROP COLUMN ${column}`);
  }
}

/** Undoes migrations 49 (Slack jobs, issue #574) to 53, for a test that reruns from just before them. */
function dropSlackJobs(db: ReturnType<typeof openDb>): void {
  db.exec('DROP TABLE slack_jobs');
  db.exec('ALTER TABLE agents DROP COLUMN auto_start');
  db.exec('ALTER TABLE agents DROP COLUMN pr_study');
  db.exec('ALTER TABLE messages DROP COLUMN receipt');
  dropHelpers(db);
}

/** Undoes migrations 52 (helpers, issue #638) and 53. */
function dropHelpers(db: ReturnType<typeof openDb>): void {
  for (const column of ['helping_id', 'helper_mode', 'helper_owns']) db.exec(`ALTER TABLE agents DROP COLUMN ${column}`);
  dropApproval(db);
}

/** Undoes migrations 53 (the approved commit, issue #654) and 54. */
function dropApproval(db: ReturnType<typeof openDb>): void {
  db.exec('ALTER TABLE agents DROP COLUMN approved_sha');
  dropTicketCards(db);
}

/** Undoes migration 54 (Pam's ticket drafts from issue reports, issue #687). */
function dropTicketCards(db: ReturnType<typeof openDb>): void {
  db.exec('ALTER TABLE messages DROP COLUMN ticket');
  dropPrOwned(db);
}

/** Undoes migrations 55 (whether a worker's PR is its own, issue #714) and 56. */
function dropPrOwned(db: ReturnType<typeof openDb>): void {
  db.exec('ALTER TABLE agents DROP COLUMN pr_owned');
  dropReviewStopped(db);
}

/** Undoes migrations 56 (a review that stopped before the PR, ASK-284) and 57. */
function dropReviewStopped(db: ReturnType<typeof openDb>): void {
  db.exec('ALTER TABLE agents DROP COLUMN review_stopped');
  dropFeedbackCards(db);
}

/** Undoes migrations 57 (Pam's feedback drafts, issue #822) and 58. */
function dropFeedbackCards(db: ReturnType<typeof openDb>): void {
  db.exec('ALTER TABLE messages DROP COLUMN feedback');
  dropGoals(db);
}

/** Undoes migrations 58 (goals, issue #72), and 59 and 60, which add to its table. */
function dropGoals(db: ReturnType<typeof openDb>): void {
  db.exec('DROP TABLE goal_tasks');
  db.exec('DROP TABLE goals');
  db.exec('ALTER TABLE agents DROP COLUMN goal_id');
  db.exec('ALTER TABLE messages DROP COLUMN goal_id');
}

describe('migration 10: briefs stored as the user’s', () => {
  it('re-tags a ticket brief that opens a conversation, and nothing the user typed', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE agents DROP COLUMN work_plan');
    db.exec('ALTER TABLE messages DROP COLUMN attachments');
    for (const column of ['permission', 'model', 'effort', 'look', 'persona', 'instructions']) db.exec(`ALTER TABLE agents DROP COLUMN ${column}`);
    db.exec('DROP TABLE ideas');
    db.exec('DROP TABLE onboarding');
    db.exec('ALTER TABLE tickets DROP COLUMN assigned_to_me');
    db.exec('ALTER TABLE messages DROP COLUMN plain');
    db.exec('ALTER TABLE agents DROP COLUMN fired');
    db.exec('ALTER TABLE agents DROP COLUMN built_in_pam');
    db.exec('ALTER TABLE agents DROP COLUMN persona_repo');
    db.exec('ALTER TABLE agents DROP COLUMN error_type');
    db.exec('ALTER TABLE agents DROP COLUMN error_action');
    db.exec('ALTER TABLE agents DROP COLUMN reviewer_id');
    db.exec('ALTER TABLE agents DROP COLUMN reviewing_id');
    db.exec('ALTER TABLE agents DROP COLUMN review_rounds');
    dropLaterTables(db);
    db.pragma('user_version = 9');
    const add = db.prepare(
      "INSERT INTO messages (agent_id, conversation_id, role, text, created_at) VALUES ('a-ada', ?, ?, ?, '2026-10-05T00:00:00Z')",
    );
    add.run(1, 'you', 'You are picking up WO-1622: Add column locking\n\n## Where you are');
    add.run(1, 'agent', 'On it.');
    // A new chat with a hired worker opens on whatever the user typed.
    add.run(2, 'you', 'the figma link is in the ticket');
    add.run(2, 'you', 'You are picking up where you left off, right?');
    // The user's request is inside an ad-hoc brief.
    add.run(3, 'you', 'The user has asked you to do this:\n\nfix the build');

    migrate(db);

    const roles = db.prepare('SELECT role FROM messages ORDER BY id').pluck().all();
    assert.deepEqual(roles, ['brief', 'agent', 'you', 'you', 'you']);
  });
});

describe("a worker's last words, for the phone's Workers row", () => {
  it('passes over a newest reply that is only a picture or blank, as the Classic list does, in that conversation alone', () => {
    const repos = new Repositories(openDb(':memory:'));
    assert.equal(repos.lastSaidIn(1), '');
    repos.addMessage('a-ada', 1, 'agent', '## **PR is up**, checks are green');
    repos.addMessage('a-ada', 1, 'you', 'Thanks');
    repos.addMessage('a-ada', 1, 'agent', '', [{ name: 'shot.png', mimeType: 'image/png', size: 3, file: '1-0-shot.png' }]);
    repos.addMessage('a-ada', 1, 'agent', '  \n---\n');
    repos.addMessage('a-ada', 2, 'agent', 'Another chat');
    assert.equal(repos.lastSaidIn(1), 'PR is up, checks are green');
    assert.equal(repos.lastSaidIn(2), 'Another chat');
  });
});

describe('message attachments', () => {
  it('round-trip, and messages without any carry no attachments field', () => {
    const repos = new Repositories(openDb(':memory:'));
    const file = { name: 'shot.png', mimeType: 'image/png', size: 3, file: '1-0-shot.png' };
    const sent = repos.addMessage('a-ada', 1, 'you', 'look', [file]);
    repos.addMessage('a-ada', 1, 'agent', 'seen');
    assert.deepEqual(sent.attachments, [file]);
    const [withFile, without] = repos.listMessages(1);
    assert.deepEqual(withFile!.attachments, [file]);
    assert.equal('attachments' in without!, false);
  });
});

describe('migration 19: ideas ticketed in any tracker', () => {
  it('moves ideas already in Jira to the Ticketed lane, keeping their key', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE ideas DROP COLUMN ticket_source');
    db.exec('ALTER TABLE ideas RENAME COLUMN ticket_key TO jira_key');
    db.exec('ALTER TABLE ideas RENAME COLUMN ticket_url TO jira_url');
    db.exec('DROP TABLE onboarding');
    db.exec('ALTER TABLE tickets DROP COLUMN assigned_to_me');
    db.exec('ALTER TABLE agents DROP COLUMN built_in_pam');
    db.exec('ALTER TABLE agents DROP COLUMN persona_repo');
    db.exec('ALTER TABLE agents DROP COLUMN error_type');
    db.exec('ALTER TABLE agents DROP COLUMN error_action');
    db.exec('ALTER TABLE agents DROP COLUMN reviewer_id');
    db.exec('ALTER TABLE agents DROP COLUMN reviewing_id');
    db.exec('ALTER TABLE agents DROP COLUMN review_rounds');
    dropLaterTables(db);
    db.pragma('user_version = 18');
    const add = db.prepare(
      "INSERT INTO ideas (title, lane, jira_key, jira_url, created_at, updated_at) VALUES (?, ?, ?, ?, '2026-10-05T00:00:00Z', '2026-10-05T00:00:00Z')",
    );
    add.run('Made', 'jira', 'RPT-1', 'https://x.atlassian.net/browse/RPT-1');
    add.run('Waiting', 'ready', null, null);

    migrate(db);

    const [made, waiting] = new Repositories(db).listIdeas().sort((a, b) => a.id - b.id);
    assert.equal(made?.lane, 'ticket');
    assert.equal(made?.ticketSource, 'jira');
    assert.equal(made?.ticketKey, 'RPT-1');
    assert.equal(made?.ticketUrl, 'https://x.atlassian.net/browse/RPT-1');
    assert.equal(waiting?.lane, 'ready');
    assert.equal(waiting?.ticketSource, null);
  });
});

describe('migration 21: ticket assignment', () => {
  it('keeps whether the signed-in tracker user is assigned in the ticket cache', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE tickets DROP COLUMN assigned_to_me');
    db.exec('ALTER TABLE agents DROP COLUMN built_in_pam');
    db.exec('ALTER TABLE agents DROP COLUMN persona_repo');
    db.exec('ALTER TABLE agents DROP COLUMN error_type');
    db.exec('ALTER TABLE agents DROP COLUMN error_action');
    db.exec('ALTER TABLE agents DROP COLUMN reviewer_id');
    db.exec('ALTER TABLE agents DROP COLUMN reviewing_id');
    db.exec('ALTER TABLE agents DROP COLUMN review_rounds');
    db.prepare("INSERT INTO tickets (key, source, summary, fetched_at) VALUES ('github:acme/old#1', 'github', 'Old issue', '2026-10-08T00:00:00.000Z')").run();
    dropLaterTables(db);
    db.pragma('user_version = 20');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getTicket('github:acme/old#1')?.assignedToMe, null);
    repos.replaceTickets('github', [{
      key: 'acme/app#12', source: 'github', summary: 'Fix login', description: null, type: 'bug', status: 'Open',
      phase: null, points: null, url: 'https://github.com/acme/app/issues/12', assignees: ['ari'], assignedToMe: true,
      repo: '/repos/app', fetchedAt: '2026-10-09T00:00:00.000Z',
    }]);

    assert.equal(repos.getTicket('acme/app#12')?.assignedToMe, true);
  });
});

describe('migration 22: built-in Pam marker', () => {
  it('keeps existing workers ordinary and round-trips the permanent marker', () => {
    const db = openDb(':memory:');
    const columns = db.prepare("PRAGMA table_info('agents')").all() as Array<{ name: string }>;
    assert.equal(columns.some((column) => column.name === 'built_in_pam'), true);

    db.prepare(`
      INSERT INTO agents (
        id, built_in_pam, ticket_key, name, desk_index, status, repo_path, worktree_path,
        branch, runner_mode, created_at
      ) VALUES ('built-in-pam', 1, 'PAM', 'Pam', -1, 'idle', '', '/tmp/pam', '', 'claude', '2026-10-09T00:00:00Z')
    `).run();
    assert.equal(new Repositories(db).builtInPam()?.builtInPam, true);
  });
});

describe('migration 29: ideas with repos and files', () => {
  it("turns an idea's one repo into a list, and gives the new footer to drafts not yet ticketed", () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE ideas DROP COLUMN repos');
    db.exec('ALTER TABLE ideas DROP COLUMN attachments');
    db.exec('ALTER TABLE ideas DROP COLUMN ticket_closed_at');
    db.exec('ALTER TABLE ideas DROP COLUMN worker_id');
    db.exec('ALTER TABLE agents DROP COLUMN extra_repos');
    db.exec('ALTER TABLE agents DROP COLUMN needs_brief');
    db.exec('ALTER TABLE agents DROP COLUMN commands');
    db.exec('ALTER TABLE agents DROP COLUMN discuss');
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 28');
    const old = '_Drafted with AI assistance (Claude Code); reviewed by the reporter._';
    const draft = JSON.stringify({ title: 'T', type: 'User Story', labels: [], priority: null, description: `## Summary\n\n"Quoted".\n\n${old}` });
    const add = db.prepare(
      "INSERT INTO ideas (title, lane, repo, draft, created_at, updated_at) VALUES (?, ?, ?, ?, '2026-10-05T00:00:00Z', '2026-10-05T00:00:00Z')",
    );
    add.run('Shaped', 'ready', '/repos/web', draft);
    add.run('New', 'inbox', null, null);
    add.run('Made', 'ticket', '', draft);
    db.prepare(`
      INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, runner_mode, created_at)
      VALUES ('a-old', 'ASK-1', 'Ada', 0, 'idle', '/repos/web', '/tmp/a', '', 'claude', '2026-10-09T00:00:00Z')
    `).run();

    migrate(db);

    const repos = new Repositories(db);
    const [shaped, fresh, made] = repos.listIdeas().sort((a, b) => a.id - b.id);
    assert.deepEqual(shaped?.repos, ['/repos/web']);
    assert.deepEqual(shaped?.attachments, []);
    assert.equal(shaped?.draft?.description, '## Summary\n\n"Quoted".\n\n_Drafted with AI assistance (The Agent Office); reviewed by the reporter._');
    assert.deepEqual(fresh?.repos, []);
    assert.equal(fresh?.draft, null);
    assert.deepEqual(made?.repos, []);
    assert.ok(made?.draft?.description.endsWith(old), 'a ticket already made keeps the words it was made with');
    assert.deepEqual(repos.getAgent('a-old')?.extraRepos, []);
  });
});

describe('migration 23: repo agent badge', () => {
  it('leaves existing workers without a repo agent', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE agents DROP COLUMN persona_repo');
    db.exec('ALTER TABLE agents DROP COLUMN error_type');
    db.exec('ALTER TABLE agents DROP COLUMN error_action');
    db.exec('ALTER TABLE agents DROP COLUMN reviewer_id');
    db.exec('ALTER TABLE agents DROP COLUMN reviewing_id');
    db.exec('ALTER TABLE agents DROP COLUMN review_rounds');
    db.prepare(`
      INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, runner_mode, created_at)
      VALUES ('a-old', 'ASK-1', 'Ada', 0, 'idle', '', '/tmp/a', '', 'claude', '2026-10-09T00:00:00Z')
    `).run();
    dropLaterTables(db);
    db.pragma('user_version = 22');
    migrate(db);
    assert.equal(new Repositories(db).getAgent('a-old')?.personaRepo, null);
  });
});

describe('migration 30: closed tickets', () => {
  it('leaves existing ideas with an open ticket', () => {
    const db = openDb(':memory:');
    const repos = new Repositories(db);
    const { id } = repos.insertIdea('Old', '');
    repos.updateIdea(id, { lane: 'ticket', ticketSource: 'github', ticketKey: 'a/b#1', ticketUrl: 'u' });
    dropLaterTables(db);
    db.pragma('user_version = 29');
    migrate(db);
    assert.equal(new Repositories(db).getIdea(id)?.ticketClosedAt, null);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 31: the worker on an idea', () => {
  it('leaves existing ideas without a worker, and keeps the one set on a new idea', () => {
    const db = openDb(':memory:');
    const repos = new Repositories(db);
    const { id } = repos.insertIdea('Old', '');
    db.exec('ALTER TABLE ideas DROP COLUMN worker_id');
    db.exec('ALTER TABLE agents DROP COLUMN needs_brief');
    db.exec('ALTER TABLE agents DROP COLUMN commands');
    db.exec('ALTER TABLE agents DROP COLUMN discuss');
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 30');
    migrate(db);
    const after = new Repositories(db);
    assert.equal(after.getIdea(id)?.workerId, null);
    assert.equal(after.updateIdea(id, { workerId: 'a-ada' })?.workerId, 'a-ada');
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 32: a switched worker still to be briefed', () => {
  it('leaves existing workers briefed, and keeps the flag once it is set', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE agents DROP COLUMN needs_brief');
    db.exec('ALTER TABLE agents DROP COLUMN commands');
    db.exec('ALTER TABLE agents DROP COLUMN discuss');
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.prepare(`
      INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, runner_mode, created_at)
      VALUES ('a-ada', 'ASK-1', 'Ada', 0, 'idle', '', '/tmp/a', '', 'claude', '2026-10-09T00:00:00Z')
    `).run();
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 31');
    migrate(db);
    const after = new Repositories(db);
    assert.equal(after.getAgent('a-ada')?.needsBrief, false);
    after.updateAgent('a-ada', { needsBrief: true });
    assert.equal(after.getAgent('a-ada')?.needsBrief, true);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe("migration 33: a worker's saved slash commands", () => {
  it('gives existing workers an empty list', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE agents DROP COLUMN commands');
    db.exec('ALTER TABLE agents DROP COLUMN discuss');
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.prepare(`
      INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, runner_mode, created_at)
      VALUES ('a-ada', 'ASK-1', 'Ada', 0, 'idle', '', '/tmp/a', '', 'claude', '2026-10-26T00:00:00Z')
    `).run();
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 32');
    migrate(db);
    assert.deepEqual(new Repositories(db).getAgent('a-ada')?.commands, []);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 34: a worker hired to discuss first', () => {
  it('leaves existing workers off, and keeps the flag until it is cleared', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE agents DROP COLUMN discuss');
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.prepare(`
      INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, runner_mode, created_at)
      VALUES ('a-ada', 'ASK-1', 'Ada', 0, 'idle', '', '/tmp/a', '', 'claude', '2026-10-26T00:00:00Z')
    `).run();
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 33');
    migrate(db);
    const after = new Repositories(db);
    assert.equal(after.getAgent('a-ada')?.discuss, false);
    after.updateAgent('a-ada', { discuss: true });
    assert.equal(after.getAgent('a-ada')?.discuss, true);
    after.updateAgent('a-ada', { discuss: false });
    assert.equal(after.getAgent('a-ada')?.discuss, false);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 35: PR watches and review threads that outlive a restart', () => {
  it('starts with none, keeps what is saved, and runs again over its own tables', () => {
    const db = openDb(':memory:');
    db.exec('DROP TABLE pr_watches');
    db.exec('DROP TABLE review_threads');
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 34');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getPrWatch('https://github.com/acme/app/pull/1'), null);
    assert.equal(repos.reviewThreadReviewer('a-ada', 'https://github.com/acme/app/pull/1#discussion_r1'), null);

    for (const n of [1, 2]) repos.savePrWatch(`https://github.com/acme/app/pull/${n}`, `{"fixAttempts":${n}}`);
    repos.savePrWatch('https://github.com/acme/app/pull/1', '{"fixAttempts":3}');
    repos.addReviewThreads('a-ada', [{ reviewer: 'lead', url: 'https://github.com/acme/app/pull/1#discussion_r1' }]);
    repos.addReviewThreads('a-bo', [{ reviewer: 'ada', url: 'https://github.com/acme/app/pull/2#discussion_r2' }]);
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 34');
    migrate(db);

    assert.equal(repos.getPrWatch('https://github.com/acme/app/pull/1'), '{"fixAttempts":3}');
    repos.keepPrWatches(['https://github.com/acme/app/pull/1']);
    assert.equal(repos.getPrWatch('https://github.com/acme/app/pull/2'), null);
    repos.deletePrWatch('https://github.com/acme/app/pull/1');
    assert.equal(repos.getPrWatch('https://github.com/acme/app/pull/1'), null);

    assert.equal(repos.reviewThreadReviewer('a-ada', 'https://github.com/acme/app/pull/1#discussion_r1'), 'lead');
    assert.equal(repos.reviewThreadReviewer('a-bo', 'https://github.com/acme/app/pull/1#discussion_r1'), null);
    repos.deleteReviewThreads('a-ada');
    assert.equal(repos.reviewThreadReviewer('a-ada', 'https://github.com/acme/app/pull/1#discussion_r1'), null);
    assert.equal(repos.reviewThreadReviewer('a-bo', 'https://github.com/acme/app/pull/2#discussion_r2'), 'ada');
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe("migration 36: watching a worker's PR", () => {
  it('leaves existing workers unwatched, and keeps the toggle until it is turned off', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE agents DROP COLUMN pr_watch');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.prepare(`
      INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, pr_url, runner_mode, created_at)
      VALUES ('a-ada', 'ASK-1', 'Ada', 0, 'idle', '', '/tmp/a', 'fix-x', 'https://github.com/acme/app/pull/3', 'claude', '2026-11-02T00:00:00Z')
    `).run();
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 35');
    migrate(db);
    const after = new Repositories(db);
    assert.deepEqual(after.getAgent('a-ada')?.prWatch, { on: false, checking: false, lastCheckedAt: null, lastResult: null });
    after.updateAgent('a-ada', { prWatchOn: true });
    assert.equal(after.getAgent('a-ada')?.prWatch?.on, true);
    after.updateAgent('a-ada', { prWatchOn: false });
    assert.equal(after.getAgent('a-ada')?.prWatch?.on, false);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe("migration 39: a chat's context usage", () => {
  it('starts existing conversations empty, and keeps what is saved', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE conversations DROP COLUMN context');
    db.exec('ALTER TABLE automation_runs DROP COLUMN passing');
    db.prepare("INSERT INTO conversations (agent_id, chat_id, title, created_at) VALUES ('a-ada', NULL, 'Old chat', '2026-11-02T00:00:00Z')").run();
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 38');
    migrate(db);
    const after = new Repositories(db);
    const id = after.listConversations('a-ada')[0]!.id;
    assert.equal(after.conversationContext(id), null);
    after.setConversationContext(id, { used: 45213, size: 200000 });
    assert.deepEqual(after.conversationContext(id), { used: 45213, size: 200000 });
    after.setConversationContext(id, null);
    assert.equal(after.conversationContext(id), null);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 44: Telegram removed', () => {
  it("drops the Telegram Operator's history", () => {
    const db = openDb(':memory:');
    db.exec('CREATE TABLE IF NOT EXISTS telegram_messages (id INTEGER PRIMARY KEY, role TEXT, text TEXT, created_at TEXT)');
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 43');
    migrate(db);
    assert.equal(db.prepare(`SELECT name FROM sqlite_master WHERE name = 'telegram_messages'`).get(), undefined);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 45: spaces', () => {
  it('puts everyone already here in Default, which every office starts with', () => {
    const db = openDb(':memory:');
    db.exec('DROP TABLE spaces');
    db.exec('ALTER TABLE agents DROP COLUMN space_id');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    db.prepare("INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at) VALUES ('a-ada', 'ASK-1', 'Ada', 3, 'idle', '', '/tmp', '', '2026-11-14T00:00:00Z')").run();
    dropSlackJobs(db);
    db.pragma('user_version = 44');
    migrate(db);
    const repos = new Repositories(db);
    assert.deepEqual(repos.listSpaces(), [{ id: 'main', name: 'Default', style: null, sort: 0 }]);
    assert.equal(repos.getAgent('a-ada')?.spaceId, 'main');
    assert.equal(repos.getAgent('a-ada')?.deskIndex, 3);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });

  it('keeps a worker’s space and each space’s name, style and order', () => {
    const repos = new Repositories(openDb(':memory:'));
    repos.insertSpace({ id: 's-billing', name: 'Billing', style: null, sort: 1 });
    repos.insertSpace({ id: 's-ops', name: 'Ops', style: 'future', sort: 2 });
    repos.updateSpace('s-billing', { name: 'Payments', style: 'mono' });
    repos.reorderSpaces(['s-ops', 'main', 's-billing']);
    assert.deepEqual(repos.listSpaces().map((s) => [s.id, s.name, s.style]), [['s-ops', 'Ops', 'future'], ['main', 'Default', null], ['s-billing', 'Payments', 'mono']]);
    assert.equal(repos.restyleSpaces('future', 'office'), true);
    assert.equal(repos.restyleSpaces('future', 'office'), false);
    assert.equal(repos.getSpace('s-ops')?.style, 'office');
    repos.deleteSpace('s-ops');
    assert.equal(repos.getSpace('s-ops'), null);
  });

  it('keeps each space’s hire settings, none for a new one, and drops them with the space', () => {
    const repos = new Repositories(openDb(':memory:'));
    repos.insertSpace({ id: 's-billing', name: 'Billing', style: null, sort: 1 });
    assert.equal(repos.getSpace('s-billing')?.hire, undefined);
    repos.setSpaceHire('s-billing', { filterSource: 'github', runner: 'codex' });
    assert.deepEqual(repos.getSpace('s-billing')?.hire, { filterSource: 'github', runner: 'codex' });
    assert.equal(repos.getSpace('main')?.hire, undefined);
    assert.deepEqual(repos.listSpaces().find((s) => s.id === 's-billing')?.hire, { filterSource: 'github', runner: 'codex' });
    repos.deleteSpace('s-billing');
    repos.insertSpace({ id: 's-billing', name: 'Billing', style: null, sort: 1 });
    assert.equal(repos.getSpace('s-billing')?.hire, undefined);
  });

  it('migration 46 starts every space with no hire settings', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE spaces DROP COLUMN hire');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.pragma('user_version = 45');
    migrate(db);
    assert.equal(new Repositories(db).getSpace('main')?.hire, undefined);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 47: the model and effort a plan recommends', () => {
  it('leaves existing workers with none, and keeps one until it is cleared', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE agents DROP COLUMN work_setup');
    dropSlackJobs(db);
    db.prepare("INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at) VALUES ('a-ada', 'ASK-1', 'Ada', 3, 'idle', '', '/tmp', '', '2026-11-14T00:00:00Z')").run();
    db.pragma('user_version = 46');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getAgent('a-ada')?.workSetup, null);
    repos.updateAgent('a-ada', { workPlan: 'fix it', workSetup: { model: 'sonnet', effort: 'high' } });
    assert.deepEqual(repos.getAgent('a-ada')?.workSetup, { model: 'sonnet', effort: 'high' });
    repos.updateAgent('a-ada', { workPlan: null, workSetup: null });
    assert.equal(repos.getAgent('a-ada')?.workSetup, null);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 48: the Slack thread an idea came from', () => {
  it('leaves existing ideas without one, and links a new one with the follow-ups posted in it', () => {
    const db = openDb(':memory:');
    db.exec('DROP TABLE slack_threads');
    dropSlackJobs(db);
    db.prepare("INSERT INTO ideas (title, notes, created_at, updated_at) VALUES ('Old idea', '', '2026-11-14T00:00:00Z', '2026-11-14T00:00:00Z')").run();
    db.pragma('user_version = 47');
    migrate(db);
    const repos = new Repositories(db);
    const [old] = repos.listIdeas();
    assert.equal(old!.slackUrl, null);
    assert.equal(repos.slackThread(old!.id), null);
    const idea = repos.insertIdea('From Slack', 'Summary');
    repos.addSlackThread(idea.id, { team: 'T1', channel: 'C1', threadTs: '1.000100', url: 'https://acme.slack.com/archives/C1/p1000100' });
    repos.markSlackPosted(idea.id, 'pr');
    repos.markSlackPosted(idea.id, 'pr');
    assert.equal(repos.getIdea(idea.id)!.slackUrl, 'https://acme.slack.com/archives/C1/p1000100');
    assert.deepEqual(repos.slackThread(idea.id), { ideaId: idea.id, team: 'T1', channel: 'C1', threadTs: '1.000100', url: 'https://acme.slack.com/archives/C1/p1000100', posted: ['pr'] });
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 49: Slack jobs', () => {
  it('leaves existing workers starting nothing by themselves, and keeps a job across what it posted', () => {
    const db = openDb(':memory:');
    dropSlackJobs(db);
    db.prepare("INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at) VALUES ('a-ada', 'ASK-1', 'Ada', 3, 'idle', '', '/tmp', '', '2026-11-14T00:00:00Z')").run();
    db.pragma('user_version = 48');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getAgent('a-ada')?.autoStart, undefined);
    repos.updateAgent('a-ada', { autoStart: true, ticketKey: 'jira:RPT-1', kind: 'ticket' });
    assert.equal(repos.getAgent('a-ada')?.autoStart, true);
    assert.equal(repos.getAgent('a-ada')?.ticketKey, 'jira:RPT-1');
    assert.equal(repos.getAgent('a-ada')?.kind, 'ticket');
    const at = '2026-11-19T10:00:00.000Z';
    repos.insertSlackJob({ id: 'j-1', team: 'T1', channel: 'C1', threadTs: '1.000100', ideaId: null, agentId: 'a-ada', repo: '/code/web', kind: 'bug', stage: 'reproducing', ticketKey: null, ticketUrl: null, reporter: 'Rita', candidates: [], posted: ['j-1-picked'], pending: { 'j-1-reproducing': { text: 'Ada is reproducing it in web.', files: [], allowRepos: ['web'] } }, counters: { shots: 1 }, createdAt: at, updatedAt: at, expiresAt: null });
    const job = repos.getSlackJob('j-1')!;
    assert.deepEqual(job.posted, ['j-1-picked']);
    assert.deepEqual(job.pending['j-1-reproducing'], { text: 'Ada is reproducing it in web.', files: [], allowRepos: ['web'] });
    assert.deepEqual(job.counters, { shots: 1 });
    assert.equal(repos.slackJobByThread('T1', 'C1', '1.000100')?.id, 'j-1');
    assert.equal(repos.slackJobByAgent('a-ada')?.id, 'j-1');
    job.stage = 'merged';
    repos.saveSlackJob(job);
    assert.deepEqual(repos.listOpenSlackJobs(), []);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 52: helpers', () => {
  it('leaves existing workers helping nobody, and reads back who a helper helps and its branch once it has left', () => {
    const db = openDb(':memory:');
    dropHelpers(db);
    const add = db.prepare("INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at) VALUES (?, ?, ?, ?, 'idle', '/code/web', ?, ?, '2026-11-21T00:00:00Z')");
    add.run('a-ava', 'ASK-1', 'Ava', 3, '/wt/ask-1', 'ask-1');
    add.run('h-ben', 'HELP-ASK-1', 'Ben', -1, '/wt/ask-1-ben', 'ask-1-ben');
    db.pragma('user_version = 51');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getAgent('a-ava')?.helpingId, undefined);
    db.prepare("UPDATE agents SET helping_id = 'a-ava', helper_mode = 'split', helper_owns = 'API · services/orders' WHERE id = 'h-ben'").run();
    const ben = repos.getAgent('h-ben');
    assert.deepEqual([ben?.helpingId, ben?.helperMode, ben?.helperOwns], ['a-ava', 'split', 'API · services/orders']);
    // A helper still at work keeps its branch out of the clean-up.
    assert.deepEqual(repos.helperBranches('a-ava'), []);
    repos.updateAgent('h-ben', { status: 'done', endedAt: '2026-11-21T01:00:00Z' });
    assert.deepEqual(repos.helperBranches('a-ava'), ['ask-1-ben']);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 53: the approved commit', () => {
  it('leaves existing workers with no approval, and reads back the commit a review approved', () => {
    const db = openDb(':memory:');
    dropApproval(db);
    db.prepare("INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at) VALUES ('a-ava', 'ASK-1', 'Ava', 3, 'review', '/code/web', '/wt/ask-1', 'ask-1', '2026-11-22T00:00:00Z')").run();
    db.pragma('user_version = 52');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getAgent('a-ava')?.approvedSha, undefined);
    repos.updateAgent('a-ava', { approvedSha: 'abc123' });
    assert.equal(repos.getAgent('a-ava')?.approvedSha, 'abc123');
    repos.updateAgent('a-ava', { approvedSha: null });
    assert.equal(repos.getAgent('a-ava')?.approvedSha, undefined);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 54: ticket drafts from issue reports', () => {
  it('leaves existing messages without a card, and reads back a draft and then its filed ticket', () => {
    const db = openDb(':memory:');
    dropTicketCards(db);
    db.prepare("INSERT INTO messages (agent_id, conversation_id, role, text, created_at) VALUES ('pam', 1, 'agent', 'Hello', '2026-11-23T00:00:00Z')").run();
    db.pragma('user_version = 53');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.listMessages(1)[0]!.ticket, undefined);
    const draft = { title: 'Cart: total', type: 'Bug', labels: [], priority: null, description: 'Wrong.' };
    const card = repos.addMessage('pam', 1, 'agent', 'A draft', [], null, null, { link: 'https://theagentoffice.app/r/x#k', draft, filed: null });
    assert.deepEqual(repos.getMessage('pam', card.id)!.ticket, { link: 'https://theagentoffice.app/r/x#k', draft, filed: null });
    repos.setMessageTicket('pam', card.id, { ...card.ticket!, filed: { tracker: 'jira', key: 'QA-7', url: 'https://jira.example/QA-7' } });
    assert.equal(repos.getMessage('pam', card.id)!.ticket!.filed?.key, 'QA-7');
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 56: a review that stopped before the PR', () => {
  it('leaves existing workers unmarked, and reads back a stopped review and then its clearing', () => {
    const db = openDb(':memory:');
    dropReviewStopped(db);
    db.prepare("INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at) VALUES ('a-ava', 'ASK-1', 'Ava', 3, 'needs_you', '/code/web', '/wt/ask-1', 'ask-1', '2026-11-26T00:00:00Z')").run();
    db.pragma('user_version = 55');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getAgent('a-ava')?.reviewStopped, undefined);
    repos.updateAgent('a-ava', { reviewStopped: true });
    assert.equal(repos.getAgent('a-ava')?.reviewStopped, true);
    repos.updateAgent('a-ava', { reviewStopped: false });
    assert.equal(repos.getAgent('a-ava')?.reviewStopped, undefined);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 57: feedback drafts', () => {
  it('leaves existing messages without a card, and reads back a draft', () => {
    const db = openDb(':memory:');
    dropFeedbackCards(db);
    db.prepare("INSERT INTO messages (agent_id, conversation_id, role, text, created_at) VALUES ('pam', 1, 'agent', 'Hello', '2026-12-03T00:00:00Z')").run();
    db.pragma('user_version = 56');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.listMessages(1)[0]!.feedback, undefined);
    const draft = { kind: 'feature' as const, title: 'Dark mode', problem: 'Too bright.', wanted: 'A dark look.', version: '0.16.1', runner: 'Claude Code', macos: '15.4' };
    const card = repos.addMessage('pam', 1, 'agent', 'A draft', [], null, null, null, draft);
    assert.deepEqual(repos.getMessage('pam', card.id)!.feedback, draft);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 58: goals', () => {
  it('leaves existing workers and messages off any goal, and reads back a goal, its tasks and who works them', () => {
    const db = openDb(':memory:');
    dropGoals(db);
    db.prepare("INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at) VALUES ('a-ava', 'ASK-1', 'Ava', 3, 'idle', '/code/web', '/wt/ask-1', 'ask-1', '2026-12-12T00:00:00Z')").run();
    db.prepare("INSERT INTO messages (agent_id, conversation_id, role, text, created_at) VALUES ('pam', 1, 'agent', 'Hello', '2026-12-12T00:00:00Z')").run();
    db.pragma('user_version = 57');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getAgent('a-ava')?.goalId, undefined);
    assert.equal(repos.listMessages(1)[0]!.goalId, undefined);
    assert.equal(repos.hasGoals(), false);

    const task = { title: 'API', repo: '/code/api', brief: 'Add the endpoint', after: [], size: 'S' as const, state: 'waiting' as const, reason: null, agentId: null, prUrl: null };
    const goal = repos.insertGoal({ title: 'Dark mode', state: 'proposed', warnings: ['api has no CI checks'], newRepos: [], tasks: [{ ...task, n: 1 }, { ...task, n: 2, title: 'Web', repo: '/code/web', after: [1], size: null }] });
    assert.equal(repos.hasGoals(), true);
    const card = repos.addMessage('pam', 1, 'agent', 'A plan', [], null, null, null, null, goal.id);
    assert.equal(repos.getMessage('pam', card.id)!.goalId, goal.id);

    goal.state = 'running';
    goal.tasks[0] = { ...goal.tasks[0]!, state: 'pr_open', agentId: 'a-ava', prUrl: 'https://github.com/acme/api/pull/1' };
    repos.saveGoal(goal);
    const back = repos.getGoal(goal.id)!;
    assert.equal(back.state, 'running');
    assert.deepEqual(back.warnings, ['api has no CI checks']);
    assert.deepEqual(back.tasks.map((t) => [t.n, t.state, t.after, t.size, t.agentId]), [[1, 'pr_open', [], 'S', 'a-ava'], [2, 'waiting', [1], null, null]]);
    assert.deepEqual(repos.listGoals(['running']).map((g) => g.id), [goal.id]);
    assert.deepEqual(repos.listGoals(['done']), []);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 59: repos a goal makes', () => {
  it('gives a goal from before it no new repos, and reads back the ones a plan names', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE goals DROP COLUMN removed');
    db.exec('ALTER TABLE goals DROP COLUMN new_repos');
    db.prepare("INSERT INTO goals (title, state, created_at, updated_at) VALUES ('Old', 'running', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')").run();
    db.pragma('user_version = 58');
    migrate(db);
    const repos = new Repositories(db);
    assert.deepEqual(repos.listGoals().map((g) => g.newRepos), [[]]);

    const newRepos = [{ github: 'acme/sitekit-api', path: '/code/sitekit-api' }];
    const goal = repos.insertGoal({ title: 'New', state: 'proposed', warnings: [], newRepos, tasks: [] });
    assert.deepEqual(repos.getGoal(goal.id)!.newRepos, newRepos);
    repos.saveGoal({ ...goal, newRepos: [] });
    assert.deepEqual(repos.getGoal(goal.id)!.newRepos, []);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 60: missions the user removed', () => {
  it('leaves a goal from before it shown, and reads back one the user removed', () => {
    const db = openDb(':memory:');
    db.exec('ALTER TABLE goals DROP COLUMN removed');
    db.prepare("INSERT INTO goals (title, state, created_at, updated_at) VALUES ('Old', 'done', '2026-12-12T00:00:00Z', '2026-12-12T00:00:00Z')").run();
    db.pragma('user_version = 59');
    migrate(db);
    const repos = new Repositories(db);
    const [old] = repos.listGoals();
    assert.equal(old!.removed, false);
    repos.saveGoal({ ...old!, removed: true });
    assert.equal(repos.getGoal(old!.id)!.removed, true);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});

describe('migration 61: Opus 5.6', () => {
  it('keeps Claude workers on Opus, and their plans, on Opus 5.5, and leaves the rest alone', () => {
    const db = openDb(':memory:');
    const insert = db.prepare(
      "INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, runner_mode, model, work_setup, created_at) VALUES (?, ?, ?, ?, 'idle', '', '/tmp', '', ?, ?, ?, '2026-12-20T00:00:00Z')",
    );
    insert.run('a-ada', 'ASK-1', 'Ada', 1, 'claude', 'opus', JSON.stringify({ model: 'opus', effort: 'high' }));
    insert.run('a-bo', 'ASK-2', 'Bo', 2, 'claude', 'sonnet', JSON.stringify({ model: 'sonnet', effort: null }));
    insert.run('a-cy', 'ASK-3', 'Cy', 3, 'acp', 'opus', JSON.stringify({ model: 'opus', effort: null }));
    insert.run('a-di', 'ASK-4', 'Di', 4, 'claude', null, null);
    db.pragma('user_version = 60');
    migrate(db);
    const repos = new Repositories(db);
    assert.equal(repos.getAgent('a-ada')?.chosenModel, 'claude-opus-5-5');
    assert.deepEqual(repos.getAgent('a-ada')?.workSetup, { model: 'claude-opus-5-5', effort: 'high' });
    assert.equal(repos.getAgent('a-bo')?.chosenModel, 'sonnet');
    assert.deepEqual(repos.getAgent('a-bo')?.workSetup, { model: 'sonnet', effort: null });
    // Cursor names its models itself.
    assert.equal(repos.getAgent('a-cy')?.chosenModel, 'opus');
    assert.deepEqual(repos.getAgent('a-cy')?.workSetup, { model: 'opus', effort: null });
    assert.equal(repos.getAgent('a-di')?.chosenModel, null);
    assert.equal(repos.getAgent('a-di')?.workSetup, null);
    assert.equal(db.pragma('user_version', { simple: true }), 61);
  });
});
