import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ReplayPage } from '../bug-report-replay.js';
import type { RunnerMode, TrackingFact } from '../protocol.js';
import type { PromptFile } from './runner.js';

// A hire writes notes into the state folder, which is read once on import.
const home = mkdtempSync(join(tmpdir(), 'agent-office-bug-report-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { EventBus } = await import('../bus.js');
const { DEFAULT_CONFIG } = await import('../config.js');
const { openDb, Repositories } = await import('../db/index.js');
const { AgentManager, PAM_ID, REPORT_TICKET_NO, REPORT_TICKET_YES } = await import('./manager.js');
const { BaseRunner } = await import('./runner.js');
const { BugReports } = await import('../bug-report.js');
const { sealedFixture } = await import('../bug-report-fixture.js');

after(() => rmSync(home, { recursive: true, force: true }));

class FakeRunner extends BaseRunner {
  readonly mode: RunnerMode = 'acp';
  readonly prompts: Array<{ text: string; files: PromptFile[] }> = [];
  override async start(): Promise<void> {
    this._started = true;
  }
  override async prompt(text: string, files: PromptFile[] = []): Promise<void> {
    this.prompts.push({ text, files });
  }
  override async cancel(): Promise<void> {}
  override async dispose(): Promise<void> {}
  override async answerPermission(): Promise<void> {}
  override async answerQuestion(): Promise<void> {}
}

const KEY = 'K'.repeat(43);
const LINK = `https://theagentoffice.app/r/abcdefgh12345678#${KEY}`;
/** A report locked with a password, as the extension makes them now. */
const LOCKED = `https://theagentoffice.app/r/lockedlockedlock#${KEY}`;
const PASSWORD = 'abcd-efgh-jkmn-pqrs';

function office() {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const tracked: TrackingFact[] = [];
  bus.subscribe((e) => {
    if (e.type === 'tracking') tracked.push(e.fact);
  });
  const manager = new AgentManager(structuredClone(DEFAULT_CONFIG), repos, { all: () => [] } as never, bus, { onHire() {}, onAnswer() {} } as never);
  const fetched: string[] = [];
  manager.bugReports = new BugReports(async (link) => {
    fetched.push(link.id);
    if (link.id === 'gonegonegonegone') throw new Error('This report expired after 30 days.');
    return sealedFixture(KEY, link.id === 'lockedlockedlock' ? PASSWORD : null);
  });
  const runners: FakeRunner[] = [];
  manager['makeRunner'] = () => {
    const runner = new FakeRunner({ worktreePath: home });
    runners.push(runner);
    return runner;
  };
  return { manager, repos, runners, tracked, fetched, bus };
}

const text = (r: CallToolResult) => (r.content as Array<{ text: string }>)[0]!.text;
const picked = (tracked: TrackingFact[]) => tracked.filter((f) => f.name === 'report_picked_up').map((f) => f.choice);

describe('a bug report link in a ticket', () => {
  it('is picked up when a worker takes the ticket: opened, and its loop in the brief', async () => {
    const { manager, runners, tracked } = office();
    const detail = { ticket: { key: 'MP-9', summary: 'Checkout is broken' }, body: `### Description\nCheckout fails.\n\n### Comments\nReport: ${LINK}`, pullRequestUrls: [] };
    manager['liveTicket'] = async () => detail as never;
    (manager as unknown as { sources: unknown }).sources = { resolve: () => ({ key: 'MP-9', source: { get: async () => detail } }), all: () => [] };

    await manager.hire({ ticketKey: 'jira:MP-9', kind: 'research' });
    const brief = runners[0]!.prompts[0]!.text;
    assert.match(brief, /## Bug report\n\nThe ticket links an issue report from The Agent Office's Chrome extension: https:\/\/theagentoffice\.app\/r\/abcdefgh12345678#K+/);
    assert.match(brief, /1\. Read each note: it says what's wrong or what should change/);
    assert.match(brief, /2\. Run your app with preview_start, then replay_steps\. .* It doesn't judge the notes: you decide what each one asks for and check it\./);
    assert.deepEqual(picked(tracked), ['ticket']);
  });

  it('opens a locked report with the password the ticket carries, and keeps it, with no password to ask for', async () => {
    const { manager, runners, tracked, bus } = office();
    const unlocked: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'report.unlocked') unlocked.push(e.url);
    });
    const detail = { ticket: { key: 'MP-10', summary: 'Cart total' }, body: `### Description\nThe total is wrong.\n\nIssue report: ${LOCKED}\nReport password: ${PASSWORD}`, pullRequestUrls: [] };
    manager['liveTicket'] = async () => detail as never;
    (manager as unknown as { sources: unknown }).sources = { resolve: () => ({ key: 'MP-10', source: { get: async () => detail } }), all: () => [] };

    await manager.hire({ ticketKey: 'jira:MP-10', kind: 'research' });
    const brief = runners[0]!.prompts[0]!.text;
    assert.match(brief, /Pin 1/);
    assert.doesNotMatch(brief, /It is locked with a password/);
    assert.deepEqual(picked(tracked), ['ticket']);
    const [link] = (await import('../bug-report.js')).findReportLinks(LOCKED);
    assert.equal(await manager.bugReports.passwords.get(link!.id), PASSWORD);
    assert.equal(await manager.bugReports.locked(link!), false);
    assert.deepEqual(unlocked, [link!.url], 'the app is told, so a card still asking for the password opens');
  });

  it('falls back to asking on the card when the ticket\'s password is wrong', async () => {
    const { manager, runners, tracked } = office();
    const detail = { ticket: { key: 'MP-11', summary: 'Cart total' }, body: `Issue report: ${LOCKED}\nReport password: wrong-wrong-wrong-wron`, pullRequestUrls: [] };
    manager['liveTicket'] = async () => detail as never;
    (manager as unknown as { sources: unknown }).sources = { resolve: () => ({ key: 'MP-11', source: { get: async () => detail } }), all: () => [] };

    await manager.hire({ ticketKey: 'jira:MP-11', kind: 'research' });
    assert.match(runners[0]!.prompts[0]!.text, /It is locked with a password, which comes separately from the link\./);
    assert.deepEqual(picked(tracked), []);
  });
});

describe('a bug report link in a worker\'s chat', () => {
  it('is picked up once, with the loop told beside the message', async () => {
    const { manager, runners, tracked, fetched } = office();
    const agent = await manager.hire({ task: 'Look at our checkout', kind: 'research' });
    assert.doesNotMatch(runners[0]!.prompts[0]!.text, /Bug report/);

    await manager.sendMessage(agent.id, `fix this ${LINK}`);
    const told = runners[0]!.prompts.at(-1)!.text;
    assert.match(told, /^fix this https:\/\/theagentoffice\.app\/r\/abcdefgh12345678#K+\n\n\[Office note: The user sent an issue report/);
    assert.match(told, /Pin 1 · Note: "The total says "\$0\.00", it should be "\$42\.00""/);
    assert.deepEqual(picked(tracked), ['chat']);

    // The same link again is nothing new.
    await manager.sendMessage(agent.id, `still broken: ${LINK}`);
    assert.doesNotMatch(runners[0]!.prompts.at(-1)!.text, /Office note/);
    assert.deepEqual(picked(tracked), ['chat']);
    assert.deepEqual(fetched, ['abcdefgh12345678']);
  });

  it('says so when the report cannot be opened, and still sends the message', async () => {
    const { manager, runners, tracked } = office();
    const agent = await manager.hire({ task: 'Look at our checkout', kind: 'research' });
    await manager.sendMessage(agent.id, `https://theagentoffice.app/r/gonegonegonegone#${KEY}`);
    assert.match(runners[0]!.prompts.at(-1)!.text, /could not be opened: This report expired after 30 days\. Tell the user/);
    assert.deepEqual(picked(tracked), []);
  });
});

describe('a bug report link pasted to Pam', () => {
  it('has her ask which repo and hire a worker there with the link, who picks it up', async () => {
    const { manager, runners, tracked, fetched } = office();
    const shop = join(home, 'shop');
    execFileSync('git', ['init', '-q', '-b', 'main', shop]);
    execFileSync('git', ['-C', shop, '-c', 'user.email=t@t', '-c', 'user.name=t', 'commit', '-q', '--allow-empty', '-m', 'init']);
    manager['cfg'].repos.known = [{ path: shop, baseBranch: 'main' }];
    manager.restoreFromDb();
    await manager.sendMessage(PAM_ID, `checkout is broken ${LINK}`);
    // Pam wakes for it: the message waits for her to read her brief.
    const told = (manager['live'].get(PAM_ID)!.queued[0]!).text;
    assert.match(told, /\[Office note: The user pasted an issue report link\. Do not open it yourself\./);
    assert.match(told, /the office asks for it on the report's card in this chat\. Never ask for it in your reply/);
    assert.match(told, /call hire_worker with that repo and a task that keeps each link whole, with its #key: https:\/\/theagentoffice\.app\/r\/abcdefgh12345678#K+\./);
    assert.deepEqual(fetched, [], 'Pam does not open it');

    assert.match(told, /QUESTION: line and these choices, one per line:\n\(a\) \S+: \//);
    // The user picks the shop.
    const hired = await manager.officeTools(PAM_ID)!.callTool('hire_worker', { task: `Fix the checkout bug: ${LINK}`, repo: shop });
    assert.equal(hired.isError, undefined, text(hired));
    assert.match(runners.at(-1)!.prompts[0]!.text, /## Bug report\n\nThe user sent an issue report/);
    assert.deepEqual(picked(tracked), ['pam']);
  });
});

describe('read_bug_report and replay_steps', () => {
  it('read the report the worker was given', async () => {
    const { manager } = office();
    const agent = await manager.hire({ task: `Fix this: ${LINK}`, kind: 'research' });
    const tools = manager.officeTools(agent.id)!;
    assert.ok((await tools.listTools()).some((t) => t.name === 'replay_steps'));
    const read = await tools.callTool('read_bug_report', { part: 'network' });
    assert.equal(read.isError, undefined);
    assert.match(text(read), /^## Network \(fetch and XHR, no headers\)\nNetwork call: `POST https:\/\/shop\.example\/api\/orders` → 500/);
  });

  it('say there is no report when the worker has none', async () => {
    const { manager } = office();
    const agent = await manager.hire({ task: 'Read up on CRDTs', kind: 'research' });
    const read = await manager.officeTools(agent.id)!.callTool('read_bug_report', {});
    assert.equal(read.isError, true);
    assert.match(text(read), /You have no issue report/);
  });

  it('give one note with its close-up and full page, and say which numbers there are for an unknown one', async () => {
    const { manager } = office();
    const agent = await manager.hire({ task: `Fix this: ${LINK}`, kind: 'research' });
    const tools = manager.officeTools(agent.id)!;
    const all = text(await tools.callTool('read_bug_report', { part: 'items' }));
    assert.match(all, /### Pin 1[\s\S]*Screenshots: close-up and full page\. read_bug_report with note: 1 shows them\./);
    assert.match(all, /### Box 2[\s\S]*Screenshots: full page\. read_bug_report with note: 2 shows them\./);

    const pin = await tools.callTool('read_bug_report', { note: 1 });
    assert.equal(pin.isError, undefined);
    assert.deepEqual(pin.content.map((c) => c.type), ['text', 'text', 'image', 'text', 'image']);
    assert.match(text(pin), /^### Pin 1 on https:\/\/shop\.example\/cart\?error=1\nPage title: Cart\nNote: The total says "\$0\.00", it should be "\$42\.00"/);
    assert.deepEqual(pin.content[2], { type: 'image', data: '/9j/AAAA', mimeType: 'image/jpeg' });

    // A page note has the full page only.
    assert.deepEqual((await tools.callTool('read_bug_report', { note: 3 })).content.map((c) => c.type), ['text', 'text', 'image']);
    const unknown = await tools.callTool('read_bug_report', { note: 9 });
    assert.equal(unknown.isError, true);
    assert.equal(text(unknown), 'The report has no note 9. Its notes are 1, 2, 3.');
  });

  it('say when a note has no screenshots', async () => {
    const { manager } = office();
    const { fixtureReport } = await import('../bug-report-fixture.js');
    const bare = fixtureReport();
    bare.items = bare.items.map((i) => ({ ...i, page: { ...i.page, shot: null }, ...(i.kind === 'note' ? {} : { crop: null }) }));
    manager.bugReports = new BugReports(async () => sealedFixture(KEY, null, bare));
    const agent = await manager.hire({ task: `Fix this: ${LINK}`, kind: 'research' });
    const read = await manager.officeTools(agent.id)!.callTool('read_bug_report', { note: 2 });
    assert.deepEqual(read.content.map((c) => c.type), ['text', 'text']);
    assert.match(text(read), /Screenshots: none \(Chrome did not allow them\)/);
    assert.match((read.content[1] as { text: string }).text, /^Box 2 has no screenshots: Chrome did not allow them/);
  });

  it('replay against the worker\'s Preview, and track the bug reproducing and then the fix passing, by the failing calls', async () => {
    const { manager, tracked } = office();
    const jobs: unknown[] = [];
    manager.onJob = (e) => void jobs.push(e);
    const agent = await manager.hire({ task: `Fix this: ${LINK}`, kind: 'research' });
    const tools = manager.officeTools(agent.id)!;
    assert.match(text(await tools.callTool('replay_steps', {})), /not running in the Preview tab\. Start it with preview_start/);

    let fixed = false;
    const visited: string[] = [];
    manager.previewUrl = () => 'http://localhost:5173';
    manager.replayBrowser = async () => {
      let url = '';
      let onResponse: Parameters<ReplayPage['on']>[1] | null = null;
      const page = {
        goto: async (to: string) => void visited.push((url = to)),
        reload: async () => {},
        url: () => url,
        waitForURL: async () => void (url = 'http://localhost:5173/cart?error=1'),
        waitForLoadState: async () => {},
        locator: () => ({ first: () => ({
          click: async () => {
            if (!fixed) onResponse?.({ url: () => 'http://localhost:5173/api/orders', status: () => 500, request: () => ({ method: () => 'POST', resourceType: () => 'fetch' }) });
          },
          fill: async () => {}, setChecked: async () => {}, press: async () => {}, innerText: async () => '$0.00',
        }) }),
        screenshot: async () => {},
        on: (_event: string, fn: Parameters<ReplayPage['on']>[1]) => void (onResponse = fn),
      };
      return { newPage: async () => page, latestPage: async () => null, close: async () => {} };
    };

    const before = await tools.callTool('replay_steps', {});
    assert.match(text(before), /^Replayed against http:\/\/localhost:5173\. It got to all 3 notes\./);
    assert.match(text(before), /- POST \/api\/orders → 500: failed again in the replay/);
    assert.equal(visited[0], 'http://localhost:5173/cart');
    fixed = true;
    const afterFix = await tools.callTool('replay_steps', {});
    assert.match(text(afterFix), /- POST \/api\/orders → 500: did not fail in the replay/);
    assert.deepEqual(tracked.filter((f) => f.name.startsWith('replay_')).map((f) => `${f.name}:${f.choice ?? ''}`), ['replay_reproduced:reproduced', 'replay_fix_passed:']);
    // The first replay is the reproduce step's verdict, once.
    assert.deepEqual(jobs, [{ kind: 'verified', agentId: agent.id, ok: true, what: "The issue report's replay reproduced it: POST /api/orders → 500 failed again" }]);
  });

  it('ask the user before replaying against any other address', async () => {
    const { manager } = office();
    const agent = await manager.hire({ task: `Fix this: ${LINK}`, kind: 'research' });
    const call = manager.officeTools(agent.id)!.callTool('replay_steps', { target_url: 'https://staging.shop.example/cart' });
    let pending = null;
    for (let i = 0; i < 100 && !pending; i++) {
      await new Promise((r) => setTimeout(r, 10));
      pending = manager.listAgents().find((a) => a.id === agent.id)!.pendingPermission;
    }
    assert.equal(pending?.title, "Replay the issue report's steps against https://staging.shop.example");
    await manager.answerPermission(agent.id, pending!.id, false);
    assert.match(text(await call), /did not approve replaying against https:\/\/staging\.shop\.example/);
  });
});

describe('Pam\'s ticket draft from a report', () => {
  it('waits for a locked report\'s password, then posts a draft card she never files herself', async () => {
    const { manager, repos } = office();
    const { ReportTickets } = await import('../report-tickets.js');
    const { Trackers } = await import('../sources/tracker.js');
    const made: unknown[] = [];
    const jira = { source: { id: 'jira', issueTypes: async () => [{ id: '1', name: 'Bug' }], createIssue: async (t: unknown) => (made.push(t), { key: 'QA-7', url: 'https://jira.example/QA-7' }) }, poller: {}, settings: { enabled: () => true, view: async () => ({ connected: true }) } };
    const cfg = manager['cfg'];
    manager.reportTickets = new ReportTickets(cfg, new Trackers(cfg, [jira as never]), manager.bugReports, async () => 'TICKET_DRAFT:\nTitle: Cart: total shows $0.00\nType: Bug\n---\nThe total is wrong.');
    manager.reportTickets.save = () => undefined;
    manager.restoreFromDb();
    const pam = manager.officeTools(PAM_ID)!;
    assert.ok((await pam.listTools()).some((t) => t.name === 'draft_ticket_from_report'));

    const locked = await pam.callTool('draft_ticket_from_report', { link: LOCKED });
    assert.equal(locked.isError, true);
    assert.match(text(locked), /The report is locked\. Tell the user to enter its password on the report's card in this chat, never in a message/);

    const [link] = (await import('../bug-report.js')).findReportLinks(LOCKED);
    await manager.bugReports.unlock(link!, PASSWORD);
    const drafted = await pam.callTool('draft_ticket_from_report', { link: LOCKED });
    assert.equal(drafted.isError, undefined, text(drafted));
    assert.match(text(drafted), /You never file it yourself/);
    const card = repos.listMessages(manager['live'].get(PAM_ID)!.record.conversationId).find((m) => m.ticket);
    assert.equal(card?.ticket?.draft.title, 'Cart: total shows $0.00');
    assert.match(card!.ticket!.draft.description, /^The total is wrong\.\n\nIssue report: https:\/\/theagentoffice\.app\/r\/lockedlockedlock#K+\n/);
    assert.ok(!JSON.stringify(card).includes(PASSWORD), 'no password on the card');
    assert.deepEqual(made, [], 'nothing filed until the user presses File ticket');

    manager.ticketFiled(card!.id, { tracker: 'jira', key: 'QA-7', url: 'https://jira.example/QA-7' });
    assert.deepEqual(repos.getMessage(PAM_ID, card!.id)!.ticket!.filed, { tracker: 'jira', key: 'QA-7', url: 'https://jira.example/QA-7' });
  });
});

describe('a report the Chrome reporter just made', () => {
  async function pamWithReport(trackerConnected = true) {
    const { manager, repos, runners } = office();
    const { ReportTickets } = await import('../report-tickets.js');
    const { Trackers } = await import('../sources/tracker.js');
    const jira = { source: { id: 'jira', issueTypes: async () => [{ id: '1', name: 'Bug' }], createIssue: async () => ({ key: 'QA-7', url: null }) }, poller: {}, settings: { enabled: () => true, view: async () => ({ connected: trackerConnected }) } };
    const cfg = manager['cfg'];
    const asked: string[] = [];
    manager.reportTickets = new ReportTickets(cfg, new Trackers(cfg, [jira as never]), manager.bugReports, async (prompt) => (asked.push(prompt), 'TICKET_DRAFT:\nTitle: Cart: total shows $0.00\nType: Bug\n---\n## Summary\nThe total is wrong.'));
    manager.restoreFromDb();
    const [link] = (await import('../bug-report.js')).findReportLinks(LOCKED);
    // What the office's endpoint does with the extension's link and password.
    manager.offerReportTicket(link!, await manager.bugReports.unlock(link!, PASSWORD));
    const messages = () => repos.listMessages(manager['live'].get(PAM_ID)!.record.conversationId);
    const pam = () => manager.listAgents().find((a) => a.id === PAM_ID)!;
    const settle = async () => {
      for (let i = 0; i < 50 && !messages().some((m) => m.ticket || (m.role === 'agent' && /Tickets from/.test(m.text))); i++) await new Promise((r) => setTimeout(r, 10));
    };
    return { manager, runners, messages, pam, asked, settle };
  }

  it('has Pam ask, unprompted, whether to make an issue of it, with Yes and No and no password', async () => {
    const { messages, pam } = await pamWithReport();
    const question = messages().at(-1)!;
    assert.equal(question.role, 'agent');
    assert.equal(question.text, 'You just reported an issue on shop.example: The total says "$0.00", it should be "$42.00". Should I create an issue for this report?');
    assert.deepEqual(pam().suggestions, [REPORT_TICKET_YES, REPORT_TICKET_NO]);
    assert.ok(!JSON.stringify(messages()).includes(PASSWORD), 'the password is never in her chat');
  });

  it('drafts the ticket card from the whole link on Yes, with no turn of hers', async () => {
    const { manager, runners, messages, asked, settle } = await pamWithReport();
    await manager.sendMessage(PAM_ID, REPORT_TICKET_YES);
    await settle();
    const card = messages().find((m) => m.ticket)!;
    assert.equal(card.ticket!.link, LOCKED);
    assert.match(card.ticket!.draft.description, /^## Summary\nThe total is wrong\.\n\nIssue report: https:\/\/theagentoffice\.app\/r\/lockedlockedlock#K+\n/);
    assert.equal(card.ticket!.filed, null, 'the user files it, never Pam');
    assert.equal(asked.length, 1);
    assert.deepEqual(messages().filter((m) => m.role === 'you').map((m) => m.text), ['Yes']);
    assert.deepEqual(runners.flatMap((r) => r.prompts), [], 'Pam was not prompted');
    // Her next turn hears what the office did.
    assert.match(manager['live'].get(PAM_ID)!.pamNote!, /drafted a ticket from the issue report https:\/\/theagentoffice\.app\/r\/lockedlockedlock#K+/);
  });

  it('points to Tickets from on Yes when no tracker is connected', async () => {
    const { manager, messages, asked, settle } = await pamWithReport(false);
    await manager.sendMessage(PAM_ID, REPORT_TICKET_YES);
    await settle();
    assert.match(messages().at(-1)!.text, /No tracker is connected to take it\. Connect Jira, Linear, GitHub Issues or 8090 in \[Tickets from\]\(office:\/\/settings\/ticket-source\)/);
    assert.equal(asked.length, 0);
  });

  it('does nothing more on No', async () => {
    const { manager, runners, messages, pam, asked } = await pamWithReport();
    await manager.sendMessage(PAM_ID, REPORT_TICKET_NO);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual([messages().at(-1)!.role, messages().at(-1)!.text], ['you', 'No']);
    assert.equal(messages().some((m) => m.ticket), false);
    assert.deepEqual(pam().suggestions, []);
    assert.equal(asked.length, 0);
    assert.deepEqual(runners.flatMap((r) => r.prompts), []);
    assert.equal(manager['live'].get(PAM_ID)!.pamNote, null);
  });

  it('leaves anything else the user says to Pam, with the link for a ticket', async () => {
    const { manager, runners, pam } = await pamWithReport();
    await manager.sendMessage(PAM_ID, 'make it a task please');
    // Her first message waits behind her brief, as on any wake.
    const told = manager['live'].get(PAM_ID)!.queued.at(-1)!.text;
    assert.match(told, /\[Office note: before this message, the office asked in your chat whether to draft a ticket from the issue report the user just made with the Chrome reporter: https:\/\/theagentoffice\.app\/r\/lockedlockedlock#K+\. If they want one, call draft_ticket_from_report/);
    assert.ok(!told.includes(PASSWORD));
    assert.deepEqual(pam().suggestions, []);
    // Yes later is just a word to her.
    await manager.sendMessage(PAM_ID, REPORT_TICKET_YES);
    assert.equal(runners.at(-1)!.prompts.at(-1)!.text, 'Yes');
  });
});

describe('a report locked with a password', () => {
  it('briefs the worker that it is locked, waits for the password, and wakes it once the user enters it', async () => {
    const { manager, runners } = office();
    const agent = await manager.hire({ task: `Fix this: ${LOCKED}`, kind: 'research' });
    const brief = runners[0]!.prompts[0]!.text;
    assert.match(brief, /It is locked with a password, which comes separately from the link\. The office asks the user for it in the app/);
    assert.doesNotMatch(brief, /Pin 1/, 'nothing of the report before the password');

    const tools = manager.officeTools(agent.id)!;
    for (const name of ['read_bug_report', 'replay_steps']) {
      const waiting = await tools.callTool(name, {});
      assert.equal(waiting.isError, true);
      assert.match(text(waiting), /^Waiting for the password: the issue report https:\/\/theagentoffice\.app\/r\/lockedlockedlock#K+ is locked/);
    }

    const [link] = (await import('../bug-report.js')).findReportLinks(LOCKED);
    await assert.rejects(manager.bugReports.unlock(link!, 'wrong-wrong-wrong-wron'), /That password doesn't open this report/);
    await manager.bugReports.unlock(link!, PASSWORD.toUpperCase());
    manager.reportUnlocked(link!);
    await new Promise((r) => setTimeout(r, 20));
    assert.match(runners[0]!.prompts.at(-1)!.text, /\[Office note: The user entered the password for the issue report https:\/\/theagentoffice\.app\/r\/lockedlockedlock#K+\. read_bug_report and replay_steps open it now/);
    assert.match(text(await tools.callTool('read_bug_report', { part: 'items' })), /### Pin 1/);
    assert.ok(!runners[0]!.prompts.some((p) => p.text.includes(PASSWORD)), 'the password never reaches the worker');
  });
});
