import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RepoAutomationSettings, RepoAutomationView } from '@shared';

/** Enough of a DOM for the rows: elements with text, classes, values and children, and their events. */
class FakeNode {
  className = '';
  textContent = '';
  innerHTML = '';
  title = '';
  type = '';
  value = '';
  checked = false;
  disabled = false;
  hidden = false;
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  private handlers = new Map<string, Array<() => void>>();
  constructor(readonly tagName: string) {}
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  addEventListener(type: string, fn: () => void): void {
    this.handlers.set(type, [...(this.handlers.get(type) ?? []), fn]);
  }
  fire(type: string): void {
    for (const fn of this.handlers.get(type) ?? []) fn();
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  text(): string {
    return [this.textContent, ...this.children.map((c) => c.text())].filter(Boolean).join(' ');
  }
  all(): FakeNode[] {
    return [this, ...this.children.flatMap((c) => c.all())];
  }
}
(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => new FakeNode(tag.toUpperCase()),
  createTextNode: (text: string) => Object.assign(new FakeNode('#text'), { textContent: text }),
};

const { automationRows, coverageSummary, SPEND_NOTE } = await import('./automation.js');
type ClaimWorker = import('./automation.js').ClaimWorker;

const OFF: RepoAutomationSettings = {
  qa: false, autoDev: false, autoMerge: false, readyLabel: 'ready for development', qaCommand: null, proposedQaCommand: null, maxFixAttempts: 2, maxOpenPrs: 3, paused: false, stopped: false, coverageCadence: 'day', review: true, reviewSkill: null,
};

function view(settings: Partial<RepoAutomationSettings> = {}, extra: Partial<RepoAutomationView> = {}): RepoAutomationView {
  return {
    path: '/code/app', name: 'app', github: 'acme/app', settings: { ...OFF, ...settings }, reviewSkills: [], reviewSkillMissing: false, readyLabelExists: true, blocked: null,
    runs: [], coverage: [], findings: [], claims: [], coverageRound: null, commitsSinceCoverage: null, ...extra,
  };
}

function render(v: RepoAutomationView, workers: Record<string, ClaimWorker> = {}) {
  const saved: Array<Partial<RepoAutomationSettings>> = [];
  const qa: string[] = [];
  const released: string[] = [];
  const [row] = automationRows([v], { save: (_p, patch) => void saved.push(patch), runQa: (p, _button, mode) => void qa.push(mode ? `${p}:${mode}` : p), release: (_p, key, _button, fireId) => void released.push(fireId ? `${key}:fire ${fireId}` : key), worker: (id) => workers[id] ?? null }) as unknown as FakeNode[];
  const nodes = row!.all();
  const input = (aria: string) => nodes.find((n) => n.tagName === 'INPUT' && n.attrs.get('aria-label') === aria)!;
  const button = (text: string) => nodes.find((n) => n.tagName === 'BUTTON' && n.textContent === text);
  return { row: row!, saved, qa, released, input, button };
}

describe('Settings → Repos automation', () => {
  it('starts collapsed, with the switches that are on listed beside the name', () => {
    const { row } = render(view({ qa: true, autoMerge: true }));
    const [head, body] = row.children;
    assert.equal(head!.attrs.get('aria-expanded'), 'false');
    assert.equal(body!.hidden, true);
    assert.match(head!.text(), /QA · Review · Auto-merge/);
    assert.doesNotMatch(head!.text(), /Auto-dev/);
  });

  it('opens on a click, and a redraw keeps it open', () => {
    const opened = new Set<string>();
    const draw = () => automationRows([view()], { save() {}, runQa() {}, release() {}, worker: () => null, opened })[0] as unknown as FakeNode;
    const first = draw();
    first.children[0]!.fire('click');
    assert.equal(first.children[0]!.attrs.get('aria-expanded'), 'true');
    assert.equal(first.children[1]!.hidden, false);
    assert.equal(draw().children[1]!.hidden, false);
    first.children[0]!.fire('click');
    assert.equal(draw().children[1]!.hidden, true);
  });

  it('shows a repo with both switches off, and nothing else, by default', () => {
    const { row, input, button } = render(view());
    assert.equal(input('Automatic QA').checked, false);
    assert.equal(input('Auto-development').checked, false);
    assert.match(row.text(), /Off/);
    assert.equal(button('Stop now'), undefined);
  });

  it('saves each switch on its own', () => {
    const { saved, input } = render(view());
    const qa = input('Automatic QA');
    qa.checked = true;
    qa.fire('change');
    const dev = input('Auto-development');
    dev.checked = true;
    dev.fire('change');
    assert.deepEqual(saved, [{ qa: true }, { autoDev: true }]);
  });

  it('warns when the repo lacks the Ready label, and saves a new one', () => {
    const { row, saved, input } = render(view({ autoDev: true }, { readyLabelExists: false }));
    assert.match(row.text(), /acme\/app has no "ready for development" label/);
    const label = input('The label that lets Auto-development take an issue');
    label.value = 'ready';
    label.fire('change');
    assert.deepEqual(saved, [{ readyLabel: 'ready' }]);
  });

  it("offers QA's proposed command to confirm, and runs nothing until it is", () => {
    const { row, saved, button } = render(view({ qa: true, proposedQaCommand: 'npx playwright test' }));
    assert.match(row.text(), /QA command/);
    assert.doesNotMatch(row.text(), /optional/i);
    assert.match(row.text(), /Needed before anything QA writes is checked and published/);
    assert.match(row.text(), /QA proposes +npx playwright test/);
    button('Confirm')!.fire('click');
    assert.deepEqual(saved, [{ qaCommand: 'npx playwright test', proposedQaCommand: null }]);
  });

  it('puts each switch’s settings under it, and only while it is on', () => {
    const order = (v: RepoAutomationView) => render(v).row.all().filter((n) => n.tagName === 'INPUT').map((n) => n.attrs.get('aria-label'));
    const qa = 'The command that runs this repo’s end-to-end suite';
    const label = 'The label that lets Auto-development take an issue';
    assert.deepEqual(order(view({ qa: true, autoDev: true })), ['Automatic QA', qa, 'Auto-development', label, 'Fix rounds after a failed verification', 'Open PRs automation may hold in this repo at once', 'Review before the PR', 'Auto-merge PRs']);
    assert.deepEqual(order(view({ qa: true })), ['Automatic QA', qa, 'Auto-development', 'Review before the PR', 'Auto-merge PRs']);
    assert.equal(render(view({ autoDev: true })).button('Run QA discovery'), undefined);
    assert.doesNotMatch(render(view({ qa: true, qaCommand: 'npm test' })).row.text(), /Needed before anything QA writes/);
  });

  it('saves the fix attempts as a number, and ignores anything else', () => {
    const { saved, input } = render(view({ autoDev: true }));
    const attempts = input('Fix rounds after a failed verification');
    attempts.value = 'lots';
    attempts.fire('change');
    attempts.value = '3';
    attempts.fire('change');
    assert.deepEqual(saved, [{ maxFixAttempts: 3 }]);
  });

  it('saves the open-PR cap', () => {
    const { saved, input } = render(view({ autoDev: true }));
    const cap = input('Open PRs automation may hold in this repo at once');
    assert.equal(cap.value, '3');
    cap.value = '5';
    cap.fire('change');
    assert.deepEqual(saved, [{ maxOpenPrs: 5 }]);
  });

  it('fires an Auto-development worker the same way, and sets Auto-development apart with a divider', () => {
    const claims = [{ issueKey: 'acme/app#5', stage: 'working' as const, attempt: 1, fixAttempts: 0, agentId: 'd', baseSha: null, candidateSha: null, verification: null, prUrl: null, detail: '', updatedAt: '' }];
    const { row, released, button } = render(view({ autoDev: true }, { claims }), { d: { name: 'Dev', status: 'working' } });
    const fire = button('Fire')!;
    fire.fire('click');
    fire.fire('click');
    assert.deepEqual(released, ['acme/app#5:fire d']);
    const devToggle = row.children[1]!.children.find((n) => n.className.includes('perk-row') && n.text().includes('Auto-development'))!;
    assert.match(devToggle.className, /\bautomation-divider\b/);
    const qaToggle = row.children[1]!.children.find((n) => n.className.includes('perk-row') && n.text().includes('Automatic QA'))!;
    assert.doesNotMatch(qaToggle.className, /automation-divider/);
  });

  it('offers QA discovery only until the repo has a coverage map', () => {
    const row = { feature: 'Export', screen: '', role: '', journey: 'download csv', state: 'covered' as const, sha: null, environment: '', evidence: '', updatedAt: '' };
    assert.ok(render(view({ qa: true })).button('Run QA discovery'));
    const mapped = render(view({ qa: true }, { coverage: [row] }));
    assert.equal(mapped.button('Run QA discovery'), undefined);
    assert.match(mapped.row.text(), /Coverage is compared with the base branch on the office’s next check/);
  });

  it('fires the worker on a claim, asking once before it does', () => {
    const claims = [{ issueKey: 'qa:/code/app', stage: 'needs_you' as const, attempt: 1, fixAttempts: 0, agentId: 'q', baseSha: null, candidateSha: null, verification: null, prUrl: null, detail: '', updatedAt: '' }];
    const { released, button } = render(view({ qa: true }, { claims }), { q: { name: 'Quinn', status: 'idle' } });
    assert.equal(button('Release'), undefined);
    const fire = button('Fire')!;
    assert.match(fire.title, /Sends Quinn home and lets go of this work\. The worktree and its commits are kept/);
    fire.fire('click');
    assert.equal(fire.textContent, 'Fire Quinn?');
    assert.deepEqual(released, []);
    fire.fire('click');
    assert.deepEqual(released, ['qa:/code/app:fire q']);
  });

  it('lets go of a stuck claim from its line', () => {
    const { released, button } = render(view({ autoDev: true }, {
      claims: [{ issueKey: 'acme/app#5', stage: 'stopped', attempt: 1, fixAttempts: 0, agentId: null, baseSha: null, candidateSha: null, verification: null, prUrl: null, detail: '', updatedAt: '' }],
    }));
    button('Release')!.fire('click');
    assert.deepEqual(released, ['acme/app#5']);
  });

  it('has no Pause or Stop buttons: the switches do it, and say so', () => {
    const on = render(view({ qa: true }));
    for (const text of ['Pause new work', 'Stop now', 'Resume new work', 'Clear stop']) assert.equal(on.button(text), undefined, text);
    assert.match(on.row.text(), /Turning a switch off stops that side at once/);
    on.button('Run QA discovery')!.fire('click');
    assert.deepEqual(on.qa, ['/code/app']);
    assert.doesNotMatch(render(view()).row.text(), /Turning a switch off/);
  });

  it('shows each piece of work by its stage, the last run by SHA, and filed findings', () => {
    const { row } = render(view({ autoDev: true, qa: true }, {
      claims: [
        { issueKey: 'acme/app#4', stage: 'verification', attempt: 1, fixAttempts: 1, agentId: 'a-1', baseSha: 'b'.repeat(40), candidateSha: 'c'.repeat(40), verification: null, prUrl: null, detail: '', updatedAt: '' },
        { issueKey: 'acme/app#5', stage: 'needs_you', attempt: 1, fixAttempts: 0, agentId: null, baseSha: null, candidateSha: null, verification: null, prUrl: null, detail: 'Unclear issue.', updatedAt: '' },
      ],
      runs: [{ id: 1, sha: 'abcdef1234', kind: 'suite', status: 'failed', detail: '1 failing', failing: ['x'], evidenceHash: null, modelCalls: 0, createdAt: '' }],
      findings: [{ fingerprint: 'f', classification: 'bug', title: 'Export says bad', sha: 'abcdef1234', test: 't', reproPath: null, reproHash: null, reproCommand: null, evidence: '', issueKey: 'acme/app#9', issueUrl: null, outbox: 'done' }],
    }));
    const text = row.text();
    assert.match(text, /acme\/app#4: Verification\. commit ccccccc\. 1 fix attempt/);
    assert.match(text, /acme\/app#5: Needs you\. Unclear issue\./);
    assert.match(text, /abcdef1: failed\. 1 failing/);
    assert.match(text, /bug: Export says bad \(abcdef1\)\. Issue filed: acme\/app#9/);
  });

  it('never claims coverage complete, and counts what is red, blocked and untested', () => {
    assert.match((coverageSummary([]) as unknown as FakeNode).text(), /never claimed complete/);
    const rows = (['covered', 'failing', 'blocked', 'not_tested'] as const).map((state, i) => ({ feature: 'F', screen: '', role: '', journey: `j${i}`, state, sha: 'abc1234', environment: '', evidence: '', updatedAt: '' }));
    assert.equal((coverageSummary(rows) as unknown as FakeNode).text(), '1 covered, 1 failing, 1 blocked, 1 not yet tested of 4 journeys mapped so far.');
  });

  it('keeps QA’s worker, last run and coverage under QA, and development work under Auto-development', () => {
    const claim = { attempt: 1, fixAttempts: 0, agentId: null, baseSha: null, candidateSha: null, verification: null, prUrl: null, detail: '', updatedAt: '' };
    const { row } = render(view({ qa: true, autoDev: true }, {
      claims: [{ ...claim, issueKey: 'qa:/code/app', stage: 'discovery', agentId: 'q' }, { ...claim, issueKey: 'acme/app#4', stage: 'working' }],
      runs: [{ id: 1, sha: 'abcdef1234', kind: 'suite', status: 'blocked', detail: 'No command.', failing: [], evidenceHash: null, modelCalls: 0, createdAt: '' }],
    }), { q: { name: 'Quinn', status: 'working' } });
    const marks = row.all().map((n) => n.attrs.get('aria-label') ?? (n.tagName === 'B' ? n.textContent : '')).filter((t) => ['Automatic QA', 'QA worker', 'Last suite run', 'Coverage', 'Auto-development', 'Work'].includes(t));
    assert.deepEqual(marks, ['Automatic QA', 'QA worker', 'Last suite run', 'Coverage', 'Auto-development', 'Work']);
    assert.match(row.text(), /QA worker Quinn is working: mapping features into coverage and writing missing tests/);
    assert.match(row.text(), /acme\/app#4: Working/);
  });

  it('spins only while the QA worker is mid-turn, and says when it is waiting instead', () => {
    const claims = [{ issueKey: 'qa:/code/app', stage: 'discovery' as const, attempt: 1, fixAttempts: 0, agentId: 'q', baseSha: null, candidateSha: null, verification: null, prUrl: null, detail: '', updatedAt: '' }];
    const spins = (status: ClaimWorker['status']) => {
      const { row } = render(view({ qa: true }, { claims }), { q: { name: 'Quinn', status } });
      return { text: row.text(), spinner: row.all().some((n) => n.className === 'spinner') };
    };
    assert.deepEqual(spins('working').spinner, true);
    assert.deepEqual(spins('idle'), { spinner: false, text: spins('idle').text });
    assert.match(spins('idle').text, /Quinn finished a turn and is waiting in the chat: mapping features/);
    assert.match(spins('needs_you').text, /Quinn needs you in the chat/);
    assert.equal(spins('needs_you').spinner, false);
  });

  it('folds the coverage lines into a closed accordion headed by the summary', () => {
    const coverage = [{ feature: 'Export', screen: '', role: '', journey: 'download csv', state: 'covered' as const, sha: 'abc1234', environment: '', evidence: '', updatedAt: '' }];
    const { row } = render(view({ qa: true }, { coverage }));
    const fold = row.all().find((n) => n.tagName === 'DETAILS')!;
    assert.equal(fold.attrs.has('open'), false);
    const [summary, ...lines] = fold.children;
    assert.equal(summary!.tagName, 'SUMMARY');
    assert.equal(summary!.text(), 'Coverage 1 covered, 0 failing, 0 blocked, 0 not yet tested of 1 journeys mapped so far.');
    assert.match(lines.map((l) => l.text()).join('\n'), /Export: download csv: covered at abc1234/);
  });

  it('explains blocked and untested, shows why a journey is blocked, and offers to close the gaps', () => {
    const row = { feature: 'Export', screen: '', role: '', sha: null, environment: '', updatedAt: '' };
    const coverage = [
      { ...row, journey: 'download csv', state: 'covered' as const, evidence: '' },
      { ...row, journey: 'download pdf', state: 'blocked' as const, evidence: 'No headless browser.' },
      { ...row, journey: 'cancel export', state: 'not_tested' as const, evidence: '' },
    ];
    const on = render(view({ qa: true }, { coverage }));
    assert.match(on.row.text(), /Blocked: QA could not run the journey because something a test needs is missing/);
    assert.match(on.row.text(), /The map is kept in the repo, in \.agent-office\/coverage\.json/);
    assert.match(on.row.text(), /Export: download pdf: blocked\. No headless browser\./);
    on.button('Close 2 gaps')!.fire('click');
    assert.deepEqual(on.qa, ['/code/app:gaps']);
    const busy = render(view({ qa: true }, { coverage, claims: [{ issueKey: 'qa:/code/app', stage: 'tests', attempt: 1, fixAttempts: 0, agentId: 'a', baseSha: null, candidateSha: null, verification: null, prUrl: null, detail: '', updatedAt: '' }] }), { a: { name: 'Quinn', status: 'working' } });
    assert.equal(busy.button('Close 2 gaps'), undefined, 'the worker on it is already closing them');
    assert.equal(busy.button('Run QA discovery'), undefined, 'discovery is only for a repo with no map yet');
    assert.match(busy.row.text(), /Quinn is working: closing coverage gaps/);
    const line = busy.row.all().find((n) => n.className === 'automation-claim')!;
    assert.equal(line.children[0]!.className, 'spinner');
    assert.equal(render(view({ qa: true }, { coverage: [coverage[0]!] })).button('Close 0 gaps'), undefined);
  });

  it('turns Review before the PR on or off for the repo, on by default (issue #36)', () => {
    const on = render(view());
    assert.equal(on.input('Review before the PR').checked, true);
    assert.match(on.row.text(), /Every worker's finished work in this repo is reviewed first/);
    on.input('Review before the PR').checked = false;
    on.input('Review before the PR').fire('change');
    assert.deepEqual(on.saved, [{ review: false }]);
    assert.match(render(view({ review: false })).row.text(), /open their PR as soon as the work is done\. You can still ask for a review/);
  });

  it('picks the review skill from the repo’s skills, or none (issue #36)', () => {
    const skills = [
      { id: 'checklist', name: 'App checklist', from: 'repo' as const },
      { id: 'security', name: 'Security', from: 'committed' as const },
      { id: 'style', name: 'Style', from: 'global' as const },
    ];
    const { saved, row } = render(view({}, { reviewSkills: skills }));
    const select = row.all().find((n) => n.tagName === 'SELECT' && n.attrs.get('aria-label') === 'Review skill')!;
    assert.deepEqual(select.children.map((o) => o.textContent), ['None', 'App checklist (this repo)', 'Security (in the repo)', 'Style (general)']);
    assert.equal(select.value, '');
    select.value = 'security';
    select.fire('change');
    select.value = '';
    select.fire('change');
    assert.deepEqual(saved, [{ reviewSkill: 'security' }, { reviewSkill: null }]);
    assert.doesNotMatch(row.text(), /not found/);
  });

  it('says when the picked review skill is gone, and keeps it picked (issue #36)', () => {
    const { row } = render(view({ reviewSkill: 'security' }, { reviewSkillMissing: true }));
    const select = row.all().find((n) => n.tagName === 'SELECT' && n.attrs.get('aria-label') === 'Review skill')!;
    assert.equal(select.value, 'security');
    assert.equal(select.children.at(-1)!.textContent, 'security (not found)');
    assert.match(row.text(), /Review skill not found/);
  });

  it('saves how often coverage is updated, from a dropdown of five', () => {
    const { saved, row } = render(view({ qa: true }));
    const select = row.all().find((n) => n.tagName === 'SELECT')!;
    assert.equal(select.attrs.get('aria-label'), 'How often a QA worker updates coverage with what changed in the app');
    assert.deepEqual(select.children.map((o) => o.textContent), ['Each commit to the base branch', 'Once a day', 'Once a week', 'Once a month', 'On demand']);
    assert.equal(select.value, 'day');
    select.value = 'week';
    select.fire('change');
    assert.deepEqual(saved, [{ coverageCadence: 'week' }]);
  });

  it('says when coverage last caught up, and keeps Update coverage now in view, enabled only when commits have landed since', () => {
    const at = new Date(Date.now() - 5 * 60_000).toISOString();
    const behind = render(view({ qa: true }, { coverageRound: { sha: 'abcdef1234', at }, commitsSinceCoverage: 3 }));
    assert.match(behind.row.text(), /Coverage last updated at abcdef1, 5m ago\. 3 commits since\./);
    behind.button('Update coverage now')!.fire('click');
    assert.deepEqual(behind.qa, ['/code/app:changes']);
    const current = render(view({ qa: true }, { coverageRound: { sha: 'abcdef1234', at }, commitsSinceCoverage: 0 }));
    assert.match(current.row.text(), /Up to date\./);
    const idle = current.button('Update coverage now')!;
    assert.equal(idle.disabled, true, 'shown, so On demand always has it, but there is nothing to cover');
    assert.equal(idle.title, 'Coverage is already up to date with the base branch.');
    const never = render(view({ qa: true }));
    assert.match(never.row.text(), /Coverage hasn’t been mapped yet: Run QA discovery first/);
    assert.equal(never.button('Update coverage now'), undefined);
  });

  it('offers Auto-merge PRs as its own switch under Auto-development, with every guard rail spelled out beneath it', () => {
    const { row, saved, input } = render(view());
    const merge = input('Auto-merge PRs');
    assert.equal(merge.checked, false);
    merge.checked = true;
    merge.fire('change');
    assert.deepEqual(saved, [{ autoMerge: true }]);
    const mergeToggle = row.children[1]!.children.find((n) => n.className.includes('perk-row') && n.text().includes('Auto-merge PRs'))!;
    assert.match(mergeToggle.className, /\bautomation-divider\b/);
    const note = row.children[1]!.children[row.children[1]!.children.indexOf(mergeToggle) + 1]!;
    assert.match(note.text(), /^Squash, only when checks are green and nothing is open: no failed or pending check, no open review from a person or the auto-review, no conflicts, and the PR still on the base branch\. Every decision is logged with the others\.$/);
    // The merge switch alone counts as on: the pill says so, and the note on turning a switch off shows.
    const alone = render(view({ autoMerge: true }));
    assert.match(alone.row.text(), /Auto-merge on/);
    assert.match(alone.row.text(), /Turning a switch off stops that side at once/);
    assert.match(render(view({ autoDev: true, autoMerge: true })).row.text(), /Development and auto-merge on/);
    assert.match(render(view({ qa: true, autoDev: true, autoMerge: true })).row.text(), /QA, development and auto-merge on/);
    // The words for the switches that were there before are unchanged.
    assert.match(render(view({ qa: true, autoDev: true })).row.text(), /QA and development on/);
    assert.match(render(view({ qa: true })).row.text(), /QA on/);
    assert.match(render(view({ autoDev: true })).row.text(), /Development on/);
    assert.match(render(view({ autoMerge: true, paused: true })).row.text(), /Paused/);
  });

  it('says model and token limits cannot be enforced, with no dollar figure', () => {
    assert.match(SPEND_NOTE, /can't be enforced/);
    assert.doesNotMatch(SPEND_NOTE, /\$/);
  });
});
