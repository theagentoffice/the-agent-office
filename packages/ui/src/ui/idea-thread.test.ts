import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SHAPING_BRIEF_OPENING, draftTemplate, type Message } from '@shared';
import { draftGaps, splitPlannerReply, threadLines } from './idea-thread-text.js';

let seq = 0;
const say = (role: Message['role'], text: string, attachments?: Message['attachments']): Message => ({
  id: ++seq,
  agentId: 'a-planner',
  conversationId: 1,
  role,
  text,
  ...(attachments ? { attachments } : {}),
  createdAt: '2026-10-15T00:00:00Z',
});

describe("a Planner's reply on the card", () => {
  it('keeps the draft out of the thread and says so in one line', () => {
    const reply = splitPlannerReply('Draft is ready: see the card.\n\nTICKET_DRAFT:\nTitle: X\n---\nBody');
    assert.deepEqual(reply, { say: 'Draft is ready: see the card.', options: [], drafted: true });
  });

  it('hides a draft that is still streaming in', () => {
    assert.equal(splitPlannerReply('Here you go.\nTICKET_DR').say, 'Here you go.\nTICKET_DR');
    assert.equal(splitPlannerReply('Here you go.\nTICKET_DRAFT:\nTitle: Sav').say, 'Here you go.');
  });

  it('says something when the reply was only a draft', () => {
    assert.equal(splitPlannerReply('TICKET_DRAFT:\nTitle: X\n---\nBody').say, 'The ticket draft is updated.');
  });

  it('turns a last Options line into at most three short quick replies', () => {
    const reply = splitPlannerReply('Should filters be shared?\nOptions: Per user | Shared by team | **Both** | Skip it');
    assert.equal(reply.say, 'Should filters be shared?');
    assert.deepEqual(reply.options, ['Per user', 'Shared by team', 'Both']);
  });

  it('leaves an Options line in the middle of the words alone', () => {
    const reply = splitPlannerReply('Options: A | B\nWhich one?');
    assert.deepEqual(reply.options, []);
    assert.equal(reply.say, 'Options: A | B\nWhich one?');
  });
});

describe('the thread on a shaping card', () => {
  it("leaves out the Planner's brief, its tool steps and its drafts", () => {
    const { lines, options } = threadLines(
      [
        say('you', `${SHAPING_BRIEF_OPENING} with the user, like a whiteboarding session.`),
        // A brief saved before the wording changed.
        say('you', 'Talk this idea from the Idea board through with the user, like a whiteboarding session.'),
        say('brief', 'You are a Planner…'),
        say('tool', 'rg filters'),
        say('agent', 'Who needs saved filters?\nOptions: Admins | Everyone'),
        say('you', 'Everyone'),
        say('agent', 'Got it.\nTICKET_DRAFT:\nTitle: X\n---\nBody'),
      ],
      undefined,
    );
    assert.deepEqual(lines.map((l) => [l.who, l.text]), [
      ['planner', 'Who needs saved filters?'],
      ['you', 'Everyone'],
      ['planner', 'Got it.'],
    ]);
    assert.deepEqual(options, [], 'a reply the user already gave needs no quick replies');
  });

  it('offers the options of the last Planner reply until the user answers', () => {
    const { options } = threadLines([say('agent', 'Per user or shared?\nOptions: Per user | Shared')], undefined);
    assert.deepEqual(options, ['Per user', 'Shared']);
  });

  it('shows the files sent with a message, and a reply still arriving last', () => {
    const { lines } = threadLines(
      [say('you', 'See this', [{ name: 'mock.png', mimeType: 'image/png', size: 3, file: '1-0-mock.png' }])],
      'Nice mock. One question',
    );
    assert.deepEqual(lines[0]?.files, ['mock.png']);
    assert.deepEqual([lines[1]?.key, lines[1]?.text], ['live', 'Nice mock. One question']);
  });
});

describe('what a draft is missing', () => {
  const full = draftTemplate('Saved filters', 'People rebuild filters.');
  const done = { ...full, description: '## Summary\n\nSaved.\n\n## Scope\n\n* **Filters:** save them.\n\n## Acceptance criteria\n\n* A saved filter comes back after a reload.' };

  it('is silent about a complete draft in an idea with a repo', () => {
    assert.deepEqual(draftGaps(done, { repos: ['/repos/web'] }), []);
  });

  it('names the sections and the repo that are not there yet', () => {
    assert.deepEqual(draftGaps({ ...full, description: '## Summary\n\nSaved.' }, { repos: [] }), ['acceptance criteria', 'a scope', 'a repo for the worker']);
    assert.deepEqual(draftGaps({ ...full, description: '' }, { repos: ['/r'] }), ['a description']);
  });

  it("notices the template's placeholders left in", () => {
    assert.ok(draftGaps(full, { repos: ['/r'] }).includes('the template filled in'));
  });
});
