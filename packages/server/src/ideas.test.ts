import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { EventBus } from './bus.js';
import { openDb, Repositories } from './db/index.js';
import { IdeaService, shapingBrief } from './ideas.js';
import { draftTemplate, TICKET_FOOTER, type Agent, type HireRequest } from './protocol.js';
import { extractTicketDraft, parseTicketDraft } from './agents/events.js';
import { createdKey } from './sources/jira/jira-source.js';

function board() {
  const repos = new Repositories(openDb(':memory:'));
  const bus = new EventBus();
  const published: string[] = [];
  bus.subscribe((e) => {
    if (e.type === 'idea.updated') published.push(`${e.idea.title}:${e.idea.lane}${e.idea.archived ? ':archived' : ''}`);
  });
  return { ideas: new IdeaService(repos, bus), repos, published };
}

describe('the Idea board', () => {
  it('adds an idea to the Inbox, tidied, and tells every open tab', () => {
    const { ideas, published } = board();
    const idea = ideas.add('  Saved   searches  for reputation ', '  Users keep rebuilding the same filters.\n');
    assert.equal(idea.title, 'Saved searches for reputation');
    assert.equal(idea.notes, 'Users keep rebuilding the same filters.');
    assert.equal(idea.lane, 'inbox');
    assert.equal(idea.archived, false);
    assert.deepEqual(published, ['Saved searches for reputation:inbox']);
    assert.deepEqual(ideas.list().map((i) => i.id), [idea.id]);
  });

  it('refuses an idea with no title or an oversized one', () => {
    const { ideas } = board();
    assert.throws(() => ideas.add('   ', 'notes'), /needs a title/);
    assert.throws(() => ideas.add('x'.repeat(121), ''), /120 characters/);
    assert.throws(() => ideas.add('Fine', 42), /Notes must be text/);
  });

  it('needs no repos or files, just as before', () => {
    const { ideas } = board();
    const idea = ideas.add('Dark mode', '');
    assert.deepEqual(idea.repos, []);
    assert.deepEqual(idea.attachments, []);
  });

  it('keeps the repos picked for an idea, each once and in order, and changes them in Edit', () => {
    const { ideas, repos } = board();
    const { id } = ideas.add('Bulk export', '', [' /repos/web ', '/repos/api', '/repos/web', '']);
    assert.deepEqual(repos.getIdea(id)?.repos, ['/repos/web', '/repos/api']);
    assert.deepEqual(ideas.update(id, { repos: ['/repos/api'] }).repos, ['/repos/api']);
    assert.deepEqual(ideas.update(id, { repos: [] }).repos, []);
    assert.throws(() => ideas.add('Bulk export', '', '/repos/web'), /list of paths/);
    assert.throws(() => ideas.add('Bulk export', '', Array.from({ length: 11 }, (_, i) => `/repos/${i}`)), /10 repos at most/);
  });

  it('edits, moves between Inbox and Ready, and archives and restores', () => {
    const { ideas, published } = board();
    const { id } = ideas.add('Bulk export', '');
    ideas.update(id, { title: 'Bulk CSV export', notes: 'For the weekly report.' });
    assert.throws(() => ideas.update(id, { lane: 'ready' }), /Write a ticket draft first/);
    ideas.update(id, { draft: { title: 'Bulk CSV export', type: 'User Story', labels: [], priority: null, description: '' }, lane: 'ready' });
    ideas.update(id, { archived: true });
    const back = ideas.update(id, { archived: false, lane: 'inbox' });
    assert.equal(back.title, 'Bulk CSV export');
    assert.equal(back.notes, 'For the weekly report.');
    assert.equal(back.lane, 'inbox');
    assert.deepEqual(published.slice(1), [
      'Bulk CSV export:inbox',
      'Bulk CSV export:ready',
      'Bulk CSV export:ready:archived',
      'Bulk CSV export:inbox',
    ]);
  });

  it('leaves Shaping and Ticketed to the office', () => {
    const { ideas, repos } = board();
    const { id } = ideas.add('Dark mode', '');
    assert.throws(() => ideas.update(id, { lane: 'ticket' as never }), /Inbox or Ready by hand/);
    repos.updateIdea(id, { lane: 'shaping' });
    assert.throws(() => ideas.update(id, { lane: 'inbox' }), /A Planner is shaping/);
    repos.updateIdea(id, { lane: 'ticket', ticketSource: 'jira', ticketKey: 'RPT-9001' });
    assert.throws(() => ideas.update(id, { lane: 'ready' }), /already RPT-9001/);
    assert.throws(() => ideas.update(999, { title: 'x' }), /no longer exists/);
  });

  it('keeps a draft as structured data', () => {
    const { ideas, repos } = board();
    const { id } = ideas.add('Landing page', '');
    const draft = { title: 'Reputation Center: landing page', type: 'User Story', labels: ['reputation-center'], priority: null, description: '## Summary' };
    repos.updateIdea(id, { draft, lane: 'ready' });
    assert.deepEqual(repos.getIdea(id)?.draft, draft);
  });
});

describe('a ticket draft', () => {
  it('is tidied the way Jira will take it', () => {
    const { ideas } = board();
    const { id } = ideas.add('Saved filters', 'People rebuild filters.');
    const saved = ideas.update(id, {
      draft: { title: '  Reputation:  saved filters ', type: '', labels: ['reputation center', 'reputation center', ''], priority: ' ', description: ' ## Summary ' } as never,
      lane: 'ready',
    });
    assert.deepEqual(saved.draft, {
      title: 'Reputation: saved filters',
      type: 'User Story',
      labels: ['reputation-center'],
      priority: null,
      description: '## Summary',
    });
    assert.equal(saved.lane, 'ready');
    assert.throws(() => ideas.update(id, { draft: { title: ' ' } as never }), /needs a title/);
  });

  it('starts from the team template with the idea\'s own words and the footer', () => {
    const draft = draftTemplate('Saved filters', 'People rebuild the same filters.');
    assert.equal(draft.title, 'Saved filters');
    assert.equal(draft.type, 'User Story');
    assert.match(draft.description, /^## Summary\n\nPeople rebuild the same filters\.\n\n## Scope/);
    assert.match(draft.description, /## Acceptance criteria/);
    assert.ok(draft.description.endsWith(TICKET_FOOTER));
  });
});

describe('turning an idea into a tracker ticket', () => {
  const draft = { title: 'Reputation: saved filters', type: 'User Story', labels: ['reputation-center'], priority: 'Low', description: '## Summary\n\nSaved filters.' };

  function withJira(answer: () => Promise<{ key: string; url: string }> = async () => ({ key: 'RPT-9100', url: 'https://x.atlassian.net/browse/RPT-9100' })) {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const sent: unknown[] = [];
    const remembered: unknown[] = [];
    const jira = {
      id: 'jira' as const,
      name: 'Jira',
      issueTypes: async () => [{ id: '10068', name: 'User Story' }],
      createIssue: async (input: unknown) => {
        sent.push(input);
        return answer();
      },
    };
    const refreshed: number[] = [];
    const ideas = new IdeaService(repos, bus, jira, (t) => remembered.push(t), null, undefined, () => refreshed.push(1));
    const { id } = ideas.add('Saved filters', 'People rebuild filters.');
    return { ideas, repos, id, sent, remembered, refreshed };
  }

  it('sends the draft, moves the idea to Ticketed with the key and tracker, and remembers the project', async () => {
    const { ideas, id, sent, remembered, refreshed } = withJira();
    ideas.update(id, { draft, lane: 'ready' });
    const done = await ideas.createTicket(id, 'rpt', 'User Story');
    assert.equal(refreshed.length, 1, 'checks the tracker again so the ticket reaches the Ticket board');
    assert.deepEqual(sent, [
      { project: 'RPT', issueType: 'User Story', summary: draft.title, description: draft.description, labels: ['reputation-center'], priority: 'Low' },
    ]);
    assert.equal(done.lane, 'ticket');
    assert.equal(done.ticketSource, 'jira');
    assert.equal(done.ticketKey, 'RPT-9100');
    assert.equal(done.ticketUrl, 'https://x.atlassian.net/browse/RPT-9100');
    assert.deepEqual(remembered, [{ project: 'RPT', issueType: 'User Story' }]);
    await assert.rejects(ideas.createTicket(id, 'RPT', 'User Story'), /already RPT-9100/);
  });

  it('only makes a ticket from a Ready idea with a draft, a project and a type', async () => {
    const { ideas, id, sent } = withJira();
    await assert.rejects(ideas.createTicket(id, 'RPT', 'User Story'), /Write a ticket draft first/);
    ideas.update(id, { draft, lane: 'ready' });
    await assert.rejects(ideas.createTicket(id, 'not a key', 'User Story'), /Pick a project/);
    await assert.rejects(ideas.createTicket(id, 'RPT', ' '), /Pick an issue type/);
    assert.equal(sent.length, 0);
  });

  it('leaves the idea in Ready when the tracker refuses', async () => {
    const { ideas, repos, id } = withJira(async () => {
      throw new Error('Field priority: not a valid priority');
    });
    ideas.update(id, { draft, lane: 'ready' });
    await assert.rejects(ideas.createTicket(id, 'RPT', 'User Story'), /not a valid priority/);
    assert.equal(repos.getIdea(id)?.lane, 'ready');
    assert.equal(repos.getIdea(id)?.ticketKey, null);
  });

  it('makes one ticket however fast the button is clicked', async () => {
    let release: () => void = () => undefined;
    const { ideas, id, sent } = withJira(
      () => new Promise((resolve) => (release = () => resolve({ key: 'RPT-1', url: 'u' }))),
    );
    ideas.update(id, { draft, lane: 'ready' });
    const first = ideas.createTicket(id, 'RPT', 'User Story');
    await assert.rejects(ideas.createTicket(id, 'RPT', 'User Story'), /already being created/);
    release();
    await first;
    assert.equal(sent.length, 1);
  });
});

describe("reading the new ticket's key", () => {
  it('takes it from JSON, or from the words when the answer is not JSON', () => {
    assert.equal(createdKey('{"id":"1","key":"RPT-42","self":"x"}', 'RPT'), 'RPT-42');
    assert.equal(createdKey('Created issue RPT-43 successfully', 'RPT'), 'RPT-43');
    assert.equal(createdKey('Created something', 'RPT'), null);
  });
});

describe('shaping an idea with a Planner', () => {
  function withPlanners(free = true, spaceFull = false) {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const hired: HireRequest[] = [];
    const fired: string[] = [];
    const toasts: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'toast') toasts.push(e.toast.text);
    });
    const planners = {
      deskFree: () => free,
      // Billing was last viewed; Ops is a space the board can ask for.
      hireSpace: (spaceId?: string) => (spaceId === 's-ops' ? { id: 's-ops', name: 'Ops' } : { id: 's-billing', name: 'Billing' }),
      spaceFull: (spaceId: string) => spaceFull && spaceId === 's-billing',
      hire: async (req: HireRequest) => {
        hired.push(req);
        return { id: 'a-planner' } as Agent;
      },
      fire: async (id: string) => {
        fired.push(id);
        bus.emit({ type: 'agent.removed', agentId: id });
      },
    };
    const ideas = new IdeaService(repos, bus, null, undefined, planners, () => 'planner');
    const { id } = ideas.add('Saved filters', 'People rebuild the same filters.');
    return { ideas, repos, bus, id, hired, fired, toasts };
  }

  it('hires a read-only Planner on the idea and moves it to Shaping', async () => {
    const { ideas, id, hired } = withPlanners();
    const shaping = await ideas.shape(id, '/repo');
    assert.equal(shaping.lane, 'shaping');
    assert.equal(shaping.plannerId, 'a-planner');
    assert.deepEqual(shaping.repos, ['/repo'], 'the repo picked is remembered for the next shaping');
    assert.equal(hired.length, 1);
    assert.equal(hired[0]?.kind, 'research');
    assert.equal(hired[0]?.repo, '/repo');
    assert.equal(hired[0]?.extraRepos, undefined);
    assert.equal(hired[0]?.attachments, undefined);
    assert.equal(hired[0]?.persona, 'planner');
    assert.match(hired[0]?.task ?? '', /Idea: Saved filters/);
    assert.match(hired[0]?.task ?? '', /TICKET_DRAFT:/);
    await assert.rejects(ideas.shape(id, '/repo'), /already shaping/);
  });

  it('seats the Planner in the space the board is on, which the office may not know is viewed yet', async () => {
    const { ideas, id, hired } = withPlanners(true, true);
    await ideas.shape(id, null, 's-ops');
    assert.equal(hired[0]?.spaceId, 's-ops');
  });

  it("works in the idea's first repo and reads the others, and the brief limits it to them", async () => {
    const { ideas, repos, hired } = withPlanners();
    const { id } = ideas.add('Bulk export', '', ['/repos/web', '/repos/api', '/repos/jobs']);
    await ideas.shape(id, '/repos/web');
    assert.equal(hired[0]?.repo, '/repos/web');
    assert.deepEqual(hired[0]?.extraRepos, ['/repos/api', '/repos/jobs']);
    const brief = hired[0]?.task ?? '';
    assert.match(brief, /^- \/repos\/web \(your working repo\)$/m);
    assert.match(brief, /^- \/repos\/api \(read only\)$/m);
    assert.match(brief, /^- \/repos\/jobs \(read only\)$/m);
    assert.match(brief, /cite related tickets and PRs only from them/);
    assert.deepEqual(repos.getIdea(id)?.repos, ['/repos/web', '/repos/api', '/repos/jobs']);
  });

  it('puts the repo picked in the shape form first, ahead of the idea\'s own', async () => {
    const { ideas, repos, hired } = withPlanners();
    const { id } = ideas.add('Bulk export', '', ['/repos/web', '/repos/api']);
    await ideas.shape(id, '/repos/api');
    assert.equal(hired[0]?.repo, '/repos/api');
    assert.deepEqual(hired[0]?.extraRepos, ['/repos/web']);
    assert.deepEqual(repos.getIdea(id)?.repos, ['/repos/api', '/repos/web']);
  });

  it('works from the idea alone with No repo, and keeps the idea\'s repos', async () => {
    const { ideas, repos, hired } = withPlanners();
    const { id } = ideas.add('Bulk export', '', ['/repos/web']);
    await ideas.shape(id, null);
    assert.equal(hired[0]?.repo, undefined);
    assert.equal(hired[0]?.extraRepos, undefined);
    assert.doesNotMatch(hired[0]?.task ?? '', /repos this idea belongs to/);
    assert.deepEqual(repos.getIdea(id)?.repos, ['/repos/web']);
  });

  it('will not queue: shaping waits for a free desk', async () => {
    const { ideas, id, hired } = withPlanners(false);
    await assert.rejects(ideas.shape(id, '/repo'), /Every desk is taken/);
    assert.equal(hired.length, 0);
  });

  it('hires no Planner while the space on screen is full', async () => {
    const { ideas, id, hired } = withPlanners(true, true);
    await assert.rejects(ideas.shape(id, '/repo'), /^IdeaError: Billing is full\. Switch spaces or add one, then shape the idea\.$/);
    assert.equal(hired.length, 0);
  });

  it("takes the Planner's draft and keeps the Planner and the idea in Shaping", async () => {
    const { ideas, repos, id, fired, toasts } = withPlanners();
    await ideas.shape(id, null);
    ideas.draftFromPlanner(
      'a-planner',
      'Title: Reputation Center: saved filters — frontend\nType: User Story\nLabels: reputation-center\nPriority: Low\n---\n## Summary\n\nSaved filters.',
    );
    const shaping = repos.getIdea(id)!;
    assert.equal(shaping.lane, 'shaping');
    assert.equal(shaping.plannerId, 'a-planner');
    assert.deepEqual(shaping.draft, {
      title: 'Reputation Center: saved filters — frontend',
      type: 'User Story',
      labels: ['reputation-center'],
      priority: 'Low',
      description: '## Summary\n\nSaved filters.',
    });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(fired, [], 'the Planner stays for the talk');
    assert.match(toasts.join(), /There is a ticket draft/);
  });

  it('replaces the draft when the Planner sends a revision, still in Shaping', async () => {
    const { ideas, repos, id, toasts } = withPlanners();
    await ideas.shape(id, null);
    ideas.draftFromPlanner('a-planner', 'Title: First\n---\nOne.');
    ideas.draftFromPlanner('a-planner', 'Title: Second\n---\nTwo.');
    const idea = repos.getIdea(id)!;
    assert.equal(idea.lane, 'shaping');
    assert.equal(idea.draft?.title, 'Second');
    assert.equal(idea.draft?.description, 'Two.');
    assert.match(toasts.at(-1) ?? '', /was revised/);
  });

  it('marks the idea Ready, ends the session and sends the Planner home', async () => {
    const { ideas, repos, id, fired } = withPlanners();
    assert.throws(() => ideas.markReady(id), /Only an idea being shaped/);
    await ideas.shape(id, null);
    assert.throws(() => ideas.markReady(id), /Ask the Planner for a ticket draft/);
    ideas.draftFromPlanner('a-planner', 'Title: Saved filters\n---\nBody.');
    const ready = ideas.markReady(id);
    assert.equal(ready.lane, 'ready');
    assert.equal(ready.plannerId, null);
    assert.equal(ready.draft?.title, 'Saved filters');
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(fired, ['a-planner']);
    assert.equal(repos.getIdea(id)?.lane, 'ready', 'the Planner leaving does not move a Ready idea');
  });

  it('keeps the draft in Ready when a Planner is sent home mid-talk', async () => {
    const { ideas, repos, bus, id } = withPlanners();
    await ideas.shape(id, null);
    ideas.draftFromPlanner('a-planner', 'Title: Saved filters\n---\nBody.');
    bus.emit({ type: 'agent.removed', agentId: 'a-planner' });
    assert.equal(repos.getIdea(id)?.lane, 'ready');
    assert.equal(repos.getIdea(id)?.plannerId, null);
    assert.equal(repos.getIdea(id)?.draft?.title, 'Saved filters');
  });

  it('puts the idea back when the Planner is sent home without a draft', async () => {
    const { ideas, repos, bus, id } = withPlanners();
    await ideas.shape(id, null);
    bus.emit({ type: 'agent.removed', agentId: 'a-planner' });
    assert.equal(repos.getIdea(id)?.lane, 'inbox');
    assert.equal(repos.getIdea(id)?.plannerId, null);
  });
});

describe("a Planner's hand-off", () => {
  it('reads the headers and the description, leniently', () => {
    assert.deepEqual(parseTicketDraft('**Title:** A: b — c\nLabels: x, y\n---\nBody', 'Fallback'), {
      title: 'A: b — c',
      type: 'User Story',
      labels: ['x', 'y'],
      priority: null,
      description: 'Body',
    });
    assert.equal(parseTicketDraft('Just a description with no headers', 'Fallback').title, 'Fallback');
    assert.equal(parseTicketDraft('Just a description with no headers', 'Fallback').description, 'Just a description with no headers');
    assert.equal(extractTicketDraft('Done.\n\nTICKET_DRAFT:\nTitle: X\n---\nY'), 'Title: X\n---\nY');
    assert.equal(extractTicketDraft('No hand-off here'), null);
  });
});

describe('the shaping brief', () => {
  it('names the repos, the working one first, and keeps related tickets and PRs to them', () => {
    const brief = shapingBrief({ title: 'Saved filters', notes: '' }, 'github', ['/repos/web', '/repos/api']);
    assert.match(brief, /The repos this idea belongs to:\n- \/repos\/web \(your working repo\)\n- \/repos\/api \(read only\)/);
    assert.match(brief, /Read code only in the repos above, and cite related tickets and PRs only from them\./);
    assert.match(brief, /Leave all of those out of the draft/);
    assert.match(brief, /related tickets and PRs you found in those repos\./);
  });

  it('reads anywhere it needs when the idea names no repo, as before', () => {
    const brief = shapingBrief({ title: 'Saved filters', notes: '' });
    assert.doesNotMatch(brief, /repos this idea belongs to|in those repos|read only/);
    assert.match(brief, /Read whatever code you need to ground it/);
  });

  it('asks for a short conversation, one question at a time, and a draft only when it is time', () => {
    const brief = shapingBrief({ title: 'Saved filters', notes: '' });
    assert.match(brief, /1-3 short sentences, with no headings and no lists/);
    assert.match(brief, /Ask one question at a time/);
    assert.match(brief, /state your assumption/);
    assert.match(brief, /Options: first \| second \| third/);
    assert.match(brief, /Write it when the user asks for it, or when you know enough/);
    assert.match(brief, /Revise the draft by sending the whole draft again/);
    assert.match(brief, /The user marks the idea Ready when the draft is good/);
  });

  it("names the idea's files, which come with it", () => {
    const attachments = [
      { name: 'prd.pdf', mimeType: 'application/pdf', size: 3, file: '1-0-prd.pdf' },
      { name: 'mock.png', mimeType: 'image/png', size: 3, file: '1-1-mock.png' },
    ];
    assert.match(shapingBrief({ title: 'Saved filters', notes: '', attachments }), /^Files: prd\.pdf, mock\.png\. They come with this message/m);
    assert.doesNotMatch(shapingBrief({ title: 'Saved filters', notes: '', attachments: [] }), /^Files:/m);
  });

  it('ends the ticket with the footer that names the office', () => {
    assert.equal(TICKET_FOOTER, '_Drafted with AI assistance (The Agent Office); reviewed by the reporter._');
    assert.ok(shapingBrief({ title: 'Saved filters', notes: '' }).includes(`End with this line: ${TICKET_FOOTER}`));
    assert.doesNotMatch(draftTemplate('Saved filters', '').description, /Claude Code/);
  });

  it("asks for a draft in the active tracker's words", () => {
    const idea = { title: 'Saved filters', notes: '' };
    const jira = shapingBrief(idea, 'jira');
    assert.match(jira, /Type: <the issue type, usually User Story>/);
    assert.match(jira, /Priority: <Highest, High, Medium, Low or Lowest, or leave blank>/);
    const linear = shapingBrief(idea, 'linear');
    assert.match(linear, /^Type: Issue$/m);
    assert.match(linear, /Priority: <Urgent, High, Medium or Low, or leave blank>/);
  });
});

describe('starting work on an idea', () => {
  function withWorkers(opts: { free?: boolean; spaceFull?: boolean; hire?: () => Promise<Agent> } = {}) {
    const repos = new Repositories(openDb(':memory:'));
    const bus = new EventBus();
    const hired: HireRequest[] = [];
    const toasts: string[] = [];
    bus.subscribe((e) => {
      if (e.type === 'toast') toasts.push(`${e.toast.kind}:${e.toast.text}`);
    });
    const desk = {
      free: opts.free ?? true,
      spaceFull: opts.spaceFull ?? false,
      hire: opts.hire ?? (async () => ({ id: 'a-ada' }) as Agent),
    };
    const planners = {
      deskFree: () => desk.free,
      hireSpace: (spaceId?: string) => (spaceId === 's-ops' ? { id: 's-ops', name: 'Ops' } : { id: 's-billing', name: 'Billing' }),
      spaceFull: (spaceId: string) => desk.spaceFull && spaceId === 's-billing',
      hire: async (req: HireRequest) => {
        hired.push(req);
        return desk.hire();
      },
      fire: async () => undefined,
    };
    const made: unknown[] = [];
    const jira = {
      id: 'jira' as const,
      name: 'Jira',
      issueTypes: async () => [],
      createIssue: async (input: unknown) => {
        made.push(input);
        return { key: 'RPT-9100', url: 'https://x.atlassian.net/browse/RPT-9100' };
      },
    };
    const ideas = new IdeaService(repos, bus, jira, undefined, planners);
    const { id } = ideas.add('Saved filters', 'People rebuild filters.', ['/repos/web', '/repos/api']);
    ideas.update(id, {
      draft: { title: 'Saved filters', type: 'User Story', labels: [], priority: null, description: '## Summary\n\nSaved.' },
      lane: 'ready',
    });
    return { ideas, repos, bus, id, hired, made, toasts, desk };
  }

  it('creates the ticket, hires a worker on it in the idea\'s repo with the draft as its note, and records the worker', async () => {
    const { ideas, repos, id, hired } = withWorkers();
    const idea = await ideas.createTicket(id, 'RPT', 'User Story', true);
    assert.equal(idea.lane, 'ticket');
    assert.equal(idea.workerId, 'a-ada');
    assert.equal(repos.getIdea(id)?.workerId, 'a-ada');
    assert.equal(hired.length, 1);
    assert.equal(hired[0]?.ticketKey, 'jira:RPT-9100');
    assert.equal(hired[0]?.repo, '/repos/web');
    assert.match(hired[0]?.note ?? '', /# Saved filters\n\n## Summary/);
  });

  it('makes a ticket and no worker when only the ticket is asked for', async () => {
    const { ideas, id, hired } = withWorkers();
    const idea = await ideas.createTicket(id, 'RPT', 'User Story');
    assert.equal(idea.workerId, null);
    assert.equal(hired.length, 0);
  });

  it('makes no ticket at all when there is no free desk to start work', async () => {
    const { ideas, repos, id, made } = withWorkers({ free: false });
    await assert.rejects(() => ideas.createTicket(id, 'RPT', 'User Story', true), /Every desk is taken/);
    assert.equal(made.length, 0);
    assert.equal(repos.getIdea(id)?.lane, 'ready');
  });

  it('makes no ticket at all to start work in a full space, and starts none on a ticket already made', async () => {
    const { ideas, repos, id, made, desk, hired } = withWorkers({ spaceFull: true });
    await assert.rejects(() => ideas.createTicket(id, 'RPT', 'User Story', true), /Billing is full\. Switch spaces or add one, then start work\./);
    assert.equal(made.length, 0);
    assert.equal(repos.getIdea(id)?.lane, 'ready');
    desk.spaceFull = false;
    await ideas.createTicket(id, 'RPT', 'User Story');
    desk.spaceFull = true;
    await assert.rejects(() => ideas.startWork(id), /Billing is full/);
    assert.equal(hired.length, 0);
  });

  it('starts work in the space the board is on, with the ticket or after it', async () => {
    const withStart = withWorkers({ spaceFull: true });
    await withStart.ideas.createTicket(withStart.id, 'RPT', 'User Story', true, 's-ops');
    assert.equal(withStart.hired[0]?.spaceId, 's-ops');
    const later = withWorkers({ spaceFull: true });
    await later.ideas.createTicket(later.id, 'RPT', 'User Story');
    await later.ideas.startWork(later.id, 's-ops');
    assert.equal(later.hired[0]?.spaceId, 's-ops');
  });

  it('stays Ticketed when the hire fails, says why, and starts work later without a second ticket', async () => {
    let fail = true;
    const { ideas, repos, id, made, hired, toasts } = withWorkers({
      hire: async () => {
        if (fail) throw new Error('No repo is mapped.');
        return { id: 'a-bea' } as Agent;
      },
    });
    const idea = await ideas.createTicket(id, 'RPT', 'User Story', true);
    assert.equal(idea.lane, 'ticket');
    assert.equal(idea.ticketKey, 'RPT-9100');
    assert.equal(idea.workerId, null);
    assert.match(toasts.at(-1) ?? '', /^error:RPT-9100 was created, but no worker could start on it: No repo is mapped\./);
    fail = false;
    const started = await ideas.startWork(id);
    assert.equal(started.workerId, 'a-bea');
    assert.equal(made.length, 1, 'no second ticket');
    assert.equal(hired.length, 2);
    await assert.rejects(() => ideas.startWork(id), /already on this ticket/);
    assert.equal(repos.getIdea(id)?.workerId, 'a-bea');
  });

  it('only starts work on a ticketed idea, and needs a free desk', async () => {
    const { ideas, id, desk } = withWorkers();
    await assert.rejects(() => ideas.startWork(id), /Make the ticket first/);
    await ideas.createTicket(id, 'RPT', 'User Story');
    desk.free = false;
    await assert.rejects(() => ideas.startWork(id), /Every desk is taken/);
  });

  it('frees the idea to start work again when its worker is sent home', async () => {
    const { ideas, repos, bus, id } = withWorkers();
    await ideas.createTicket(id, 'RPT', 'User Story', true);
    bus.emit({ type: 'agent.removed', agentId: 'a-ada' });
    assert.equal(repos.getIdea(id)?.workerId, null);
    assert.equal(repos.getIdea(id)?.lane, 'ticket');
  });
});

describe('closed tickets', () => {
  /** A tracker whose tickets are open or finished as the test says; a ticket listed in `broken` fails to look up. */
  function tracked() {
    const { ideas, repos } = board();
    const published: Array<{ title: string; closed: string | null }> = [];
    const bus = (ideas as unknown as { bus: EventBus }).bus;
    bus.subscribe((e) => {
      if (e.type === 'idea.updated') published.push({ title: e.idea.title, closed: e.idea.ticketClosedAt });
    });
    const finished = new Set<string>();
    const broken = new Set<string>();
    const looked: string[] = [];
    const source = {
      id: 'github' as const,
      isFinished: async (key: string) => {
        looked.push(key);
        if (broken.has(key)) throw new Error('rate limited');
        return finished.has(key);
      },
    };
    const ticketed = (title: string, key: string, tracker: 'github' | 'jira' = 'github') => {
      const { id } = ideas.add(title, '');
      repos.updateIdea(id, { lane: 'ticket', ticketSource: tracker, ticketKey: key, ticketUrl: `https://x/${key}` });
      published.length = 0;
      return id;
    };
    return { ideas, repos, source, finished, broken, looked, ticketed, published };
  }

  it('hides the idea of a ticket that is finished, and tells every tab', async () => {
    const t = tracked();
    const id = t.ticketed('Done work', 'a/b#1');
    t.finished.add('a/b#1');
    await t.ideas.syncTickets(t.source, []);
    assert.ok(t.repos.getIdea(id)?.ticketClosedAt);
    assert.equal(t.repos.getIdea(id)?.archived, false);
    assert.deepEqual(t.published.map((p) => p.title), ['Done work']);
    assert.ok(t.published[0]?.closed);
  });

  it('keeps an open ticket that is not on the board, and says nothing', async () => {
    const t = tracked();
    const id = t.ticketed('Someone else’s', 'a/b#2');
    await t.ideas.syncTickets(t.source, []);
    assert.equal(t.repos.getIdea(id)?.ticketClosedAt, null);
    assert.deepEqual(t.looked, ['a/b#2']);
    assert.deepEqual(t.published, []);
  });

  it('changes nothing when the lookup fails, for a hidden or a visible idea', async () => {
    const t = tracked();
    const visible = t.ticketed('Visible', 'a/b#3');
    const hidden = t.ticketed('Hidden', 'a/b#4');
    t.repos.updateIdea(hidden, { ticketClosedAt: '2026-10-01T00:00:00Z' });
    t.published.length = 0;
    t.broken.add('a/b#3');
    t.broken.add('a/b#4');
    await t.ideas.syncTickets(t.source, []);
    assert.equal(t.repos.getIdea(visible)?.ticketClosedAt, null);
    assert.equal(t.repos.getIdea(hidden)?.ticketClosedAt, '2026-10-01T00:00:00Z');
    assert.deepEqual(t.published, []);
  });

  it('brings an idea back when its ticket is back on the open list, with no lookup', async () => {
    const t = tracked();
    const id = t.ticketed('Reopened', 'a/b#5');
    t.repos.updateIdea(id, { ticketClosedAt: '2026-10-01T00:00:00Z' });
    t.published.length = 0;
    await t.ideas.syncTickets(t.source, ['A/B#5']);
    assert.equal(t.repos.getIdea(id)?.ticketClosedAt, null);
    assert.deepEqual(t.looked, []);
    assert.deepEqual(t.published, [{ title: 'Reopened', closed: null }]);
  });

  it('brings an idea back when a lookup says the ticket is open again', async () => {
    const t = tracked();
    const id = t.ticketed('Reopened off board', 'a/b#6');
    t.repos.updateIdea(id, { ticketClosedAt: '2026-10-01T00:00:00Z' });
    await t.ideas.syncTickets(t.source, []);
    assert.equal(t.repos.getIdea(id)?.ticketClosedAt, null);
  });

  it('looks up only ideas that dropped off the open list, once, and leaves other trackers and lanes alone', async () => {
    const t = tracked();
    t.ticketed('On the board', 'a/b#7');
    t.ticketed('Dropped', 'a/b#8');
    t.ticketed('Jira one', 'ASK-1', 'jira');
    t.ideas.add('Still an idea', '');
    await t.ideas.syncTickets(t.source, ['a/b#7']);
    assert.deepEqual(t.looked, ['a/b#8']);
    // Already closed and still closed: no write, no event.
    t.finished.add('a/b#8');
    await t.ideas.syncTickets(t.source, ['a/b#7']);
    t.published.length = 0;
    await t.ideas.syncTickets(t.source, ['a/b#7']);
    assert.deepEqual(t.published, []);
  });

  it('writes nothing if the account switched while a lookup was out', async () => {
    const t = tracked();
    const id = t.ticketed('Old account', 'a/b#10');
    let release: (v: boolean) => void = () => undefined;
    const slow = { id: 'github' as const, isFinished: () => new Promise<boolean>((r) => (release = r)) };
    const pending = t.ideas.syncTickets(slow, []);
    // Another account's database, where the same idea id is a different idea.
    const next = openDb(':memory:');
    const other = new Repositories(next);
    const same = other.insertIdea('New account', '');
    other.updateIdea(same.id, { lane: 'ticket', ticketSource: 'github', ticketKey: 'a/b#10', ticketUrl: 'u' });
    assert.equal(same.id, id);
    t.repos.switchDatabase(next);
    t.published.length = 0;
    release(true);
    await pending;
    assert.equal(t.repos.getIdea(id)?.ticketClosedAt, null);
    assert.deepEqual(t.published, []);
  });

  it('keeps archive and closed apart', async () => {
    const t = tracked();
    const id = t.ticketed('Both', 'a/b#9');
    t.ideas.update(id, { archived: true });
    t.finished.add('a/b#9');
    await t.ideas.syncTickets(t.source, []);
    assert.equal(t.repos.getIdea(id)?.archived, true);
    assert.ok(t.repos.getIdea(id)?.ticketClosedAt);
    t.ideas.update(id, { archived: false });
    assert.ok(t.repos.getIdea(id)?.ticketClosedAt, 'restoring does not reopen it');
  });
});
