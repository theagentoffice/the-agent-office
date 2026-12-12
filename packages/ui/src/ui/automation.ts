/**
 * Settings → Repos: Automatic QA and Auto-development for each repo (issue
 * #418). Both are off until turned on here, one repo at a time. QA runs the
 * repo's confirmed suite on each new base-branch commit and files the bugs it
 * confirms; Auto-development takes issues carrying the Ready label. Nothing
 * is merged unless Auto-merge PRs is on for the repo too (issue #574).
 * Review before the PR, and the skill its reviewer follows, are set here
 * per repo too (issue #36).
 */
import { isMidTurn, type AgentStatus, type AutomationStage, type AutoClaim, type CoverageRow, type CoverageState, type RepoAutomationSettings, type RepoAutomationView, type ReviewSkillChoice } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { bindLive } from './offices.js';
import { TEXT_ICONS, ago, dropdown, el, iconText } from './dom.js';
import { subSetting } from './setting-card.js';

/** What a row's controls do; the list passes its own, a test its fakes. */
export interface AutomationActions {
  save(path: string, patch: Partial<RepoAutomationSettings>, control: HTMLInputElement | HTMLButtonElement | HTMLSelectElement): void;
  runQa(path: string, button: HTMLButtonElement, mode?: QaMode): void;
  release(path: string, issueKey: string, button: HTMLButtonElement, fireAgentId?: string): void;
  worker(agentId: string): ClaimWorker | null;
  /** Paths of the cards opened so far; the list keeps it across redraws so a save doesn't close a card. */
  opened?: Set<string>;
}

export type QaMode = 'discovery' | 'gaps' | 'changes';

const CADENCES: ReadonlyArray<{ value: RepoAutomationSettings['coverageCadence']; label: string }> = [
  { value: 'commit', label: 'Each commit to the base branch' },
  { value: 'day', label: 'Once a day' },
  { value: 'week', label: 'Once a week' },
  { value: 'month', label: 'Once a month' },
  { value: 'manual', label: 'On demand' },
];

const JOINED: Record<QaMode, string> = {
  discovery: 'A QA worker joined. It reports in its chat, and its proposed command lands here.',
  gaps: 'A QA worker joined to close the gaps. It reports in its chat, and the coverage here updates as it goes.',
  changes: 'A QA worker joined to cover what changed in the app. It reports in its chat, and the coverage here updates as it goes.',
};

export interface ClaimWorker {
  name: string;
  status: AgentStatus;
}

export const STAGE_LABELS: Record<AutomationStage, string> = {
  discovery: 'Discovery',
  tests: 'Tests',
  issue_filed: 'Issue filed',
  queued: 'Queued',
  working: 'Working',
  local_commit: 'Local commit',
  verification: 'Verification',
  pr: 'PR',
  blocked: 'Blocked',
  stopped: 'Stopped',
  needs_you: 'Needs you',
  released: 'Released',
};

const COVERAGE_LABELS: Record<CoverageState, string> = {
  covered: 'covered',
  failing: 'failing',
  blocked: 'blocked',
  not_tested: 'not yet tested',
};

/** Said once, under the list: what the office can't hold anyone to. */
export const SPEND_NOTE =
  "Model and token limits can't be enforced: the coding agents don't report their usage to the office, so the cost of QA and development work is unknown. Routine suite runs use no model.";

const OFFICE_CHECKING = new Set<AutomationStage>(['local_commit', 'verification']);

const COVERAGE_NOTE =
  'Blocked: QA could not run the journey because something a test needs is missing, such as a driver, display, login or tool; the line says what. Not yet tested: mapped, but no test covers it yet. The map is kept in the repo, in .agent-office/coverage.json, so every office shares it: a line that says “from .agent-office/coverage.json” is merged, and any other is only on this Mac until QA’s PR is merged.';

export const OFF_NOTE = 'Turning a switch off stops that side at once: its workers stop mid-turn, a suite run in progress is cancelled, and nothing more is committed, pushed, filed or opened for it. The other side carries on.';

/** Under the Auto-merge PRs switch: every guard rail a merge waits on (issue #574). */
export const MERGE_NOTE =
  'Squash, only when checks are green and nothing is open: no failed or pending check, no open review from a person or the auto-review, no conflicts, and the PR still on the base branch. Every decision is logged with the others.';

/** The office's repos with their automation, loaded once the list is built. */
export function automationList(store: Store): { element: HTMLElement; reload: () => void } {
  const wrap = el('div', 'automation');
  const refresh = el('button', 'btn small', 'Refresh');
  refresh.type = 'button';
  const status = el('span', 'msg-line m', 'Loading…');
  const body = el('div', 'automation-rows');
  wrap.append(
    subSetting(
      'Automatic QA and Auto-development',
      'Per repo, and off until you turn them on. Automatic QA keeps a coverage map, runs the confirmed suite on each new commit to the base branch, and files the bugs it confirms. Auto-development takes issues carrying the Ready label, verifies the commit in a fresh checkout and opens a PR. Nothing is merged unless Auto-merge PRs is on for the repo.',
      [refresh],
    ),
    status,
    body,
    el('p', 'm automation-note', SPEND_NOTE),
  );
  const say = (text: string, bad = false) => {
    status.className = bad ? 'msg-line why' : 'msg-line m';
    status.textContent = text;
  };
  let claimed: string[] = [];
  const workersKey = () => JSON.stringify(claimed.map((id) => store.state.agents.find((a) => a.id === id)?.status ?? null));
  let lastWorkers = '';
  const load = (): Promise<void> => {
    refresh.disabled = true;
    return api
      .automation()
      .then(({ repos }) => {
        say('');
        claimed = repos.flatMap((r) => r.claims.filter((c) => c.stage !== 'released' && c.agentId).map((c) => c.agentId!));
        lastWorkers = workersKey();
        body.replaceChildren(...automationRows(repos, actions));
      })
      .catch((err) => say((err as Error).message, true))
      .finally(() => (refresh.disabled = false));
  };
  const actions: AutomationActions = {
    opened: new Set<string>(),
    save: (path, patch, control) => {
      control.disabled = true;
      api
        .saveAutomation(path, patch)
        .then(() => load())
        .catch((err) => say((err as Error).message, true))
        .finally(() => (control.disabled = false));
    },
    runQa: (path, button, mode = 'discovery') => {
      button.disabled = true;
      api
        .startQa(path, mode)
        .then(() => load())
        .then(() => say(JOINED[mode]))
        .catch((err) => say((err as Error).message, true))
        .finally(() => (button.disabled = false));
    },
    release: (path, issueKey, button, fireAgentId) => {
      button.disabled = true;
      api
        .releaseAutomationClaim(path, issueKey)
        .then(() => (fireAgentId ? api.fire(fireAgentId, false) : undefined))
        .then(() => load())
        .catch((err) => {
          say((err as Error).message, true);
          button.disabled = false;
        });
    },
    worker: (agentId) => {
      const agent = store.state.agents.find((a) => a.id === agentId);
      return agent ? { name: agent.name, status: agent.status } : null;
    },
  };
  bindLive(store, wrap, () => {
    if (!claimed.length || workersKey() === lastWorkers || wrap.contains(document.activeElement)) return;
    void load();
  });
  refresh.addEventListener('click', () => void load());
  void load();
  return { element: wrap, reload: () => void load() };
}

export function automationRows(repos: RepoAutomationView[], actions: AutomationActions): HTMLElement[] {
  if (!repos.length) return [el('span', 'm', 'No repos found yet.')];
  return repos.map((r) => repoRow(r, actions));
}

function repoRow(r: RepoAutomationView, actions: AutomationActions): HTMLElement {
  const s = r.settings;
  const row = el('div', 'automation-row');
  const body = el('div', 'automation-body');
  const opened = actions.opened ?? new Set<string>();
  const head = el('button', 'automation-head');
  head.type = 'button';
  const arrow = el('span', 'automation-arrow', '▸');
  arrow.setAttribute('aria-hidden', 'true');
  const name = el('span', 'mono', r.name);
  name.title = r.path;
  head.append(arrow, name, el('span', `pill ${s.stopped || s.paused ? 'pill-warn' : s.qa || s.autoDev || s.autoMerge ? 'pill-ok' : 'pill-off'}`, stateWord(s)));
  if (r.github) head.appendChild(el('span', 'm', r.github));
  const on = [s.qa && 'QA', s.autoDev && 'Auto-dev', s.review && 'Review', s.autoMerge && 'Auto-merge'].filter((w): w is string => !!w);
  if (on.length) head.appendChild(el('span', 'm automation-summary', on.join(' · ')));
  const show = (open: boolean) => {
    body.hidden = !open;
    head.setAttribute('aria-expanded', String(open));
    row.className = open ? 'automation-row open' : 'automation-row';
  };
  show(opened.has(r.path));
  head.addEventListener('click', () => {
    const open = body.hidden;
    if (open) opened.add(r.path);
    else opened.delete(r.path);
    show(open);
  });
  row.append(head, body);

  if (r.blocked && (s.qa || s.autoDev)) body.appendChild(warning(r.blocked));

  const qaClaims = r.claims.filter((c) => c.stage !== 'released' && isQaClaim(c));
  const devClaims = r.claims.filter((c) => c.stage !== 'released' && !isQaClaim(c));
  body.appendChild(toggle('Automatic QA', s.qa, (on, input) => actions.save(r.path, { qa: on }, input)));
  const qa = s.qa || s.autoDev ? qaGroup(r, actions) : null;
  const qaState = s.qa || qaClaims.length || r.runs.length || r.findings.length ? qaStatus(r, qaClaims, actions) : null;
  if (qa && qaState) qa.appendChild(qaState);
  const qaPart = qa ?? qaState;
  if (qaPart) body.appendChild(qaPart);
  const devToggle = toggle('Auto-development', s.autoDev, (on, input) => actions.save(r.path, { autoDev: on }, input));
  devToggle.className += ' automation-divider';
  body.appendChild(devToggle);
  const dev = s.autoDev ? devGroup(r, actions) : null;
  const devState = devClaims.length ? workList('Work', devClaims, r.path, actions) : null;
  if (dev && devState) dev.appendChild(devState);
  const devPart = dev ?? devState;
  if (devPart) body.appendChild(devPart);
  const reviewToggle = toggle('Review before the PR', s.review, (on, input) => actions.save(r.path, { review: on }, input));
  reviewToggle.className += ' automation-divider';
  body.append(reviewToggle, reviewGroup(r, actions));
  const mergeToggle = toggle('Auto-merge PRs', s.autoMerge, (on, input) => actions.save(r.path, { autoMerge: on }, input));
  mergeToggle.className += ' automation-divider';
  body.append(mergeToggle, el('p', 'm automation-note', MERGE_NOTE));
  if (s.qa || s.autoDev || s.autoMerge) body.appendChild(el('p', 'm automation-note', OFF_NOTE));
  return row;
}

const SKILL_FROM: Record<ReviewSkillChoice['from'], string> = { global: 'general', repo: 'this repo', committed: 'in the repo' };

/** Under Review before the PR: what it does here, and the skill the repo's reviewer follows, if any (issue #36). */
function reviewGroup(r: RepoAutomationView, actions: AutomationActions): HTMLElement {
  const s = r.settings;
  const group = el('div', 'automation-group');
  group.appendChild(el('p', 'm automation-note', s.review
    ? "Every worker's finished work in this repo is reviewed first. The worker opens its PR only after the reviewer approves."
    : "Workers here open their PR as soon as the work is done. You can still ask for a review from a worker's panel."));
  const options = [
    { value: '', label: 'None' },
    ...r.reviewSkills.map((k) => ({ value: k.id, label: `${k.name} (${SKILL_FROM[k.from]})` })),
    ...(r.reviewSkillMissing && s.reviewSkill ? [{ value: s.reviewSkill, label: `${s.reviewSkill} (not found)` }] : []),
  ];
  const line = el('label', 'automation-field');
  line.appendChild(el('span', 'settings-label', 'Review skill'));
  const select: HTMLSelectElement = dropdown(options, s.reviewSkill ?? '', 'Review skill', (value) => actions.save(r.path, { reviewSkill: value || null }, select));
  line.appendChild(select);
  group.appendChild(line);
  if (r.reviewSkillMissing) group.appendChild(warning('Review skill not found. Reviews here run without it until you pick another or it is back.'));
  group.appendChild(el('p', 'm automation-note', 'A skill the reviewer follows for every review in this repo, asked for or not, such as a review checklist or security guide. None gives the usual review.'));
  return group;
}

function qaGroup(r: RepoAutomationView, actions: AutomationActions): HTMLElement {
  const s = r.settings;
  const group = el('div', 'automation-group');
  group.appendChild(field('QA command', s.qaCommand ?? '', 'The command that runs this repo’s end-to-end suite', (value, input) => actions.save(r.path, { qaCommand: value || null }, input)));
  if (!s.qaCommand) {
    group.appendChild(el('p', 'm automation-note', 'The command that runs the end-to-end tests from the repo root, such as npm run test:e2e. The office installs the repo’s dependencies itself first. Needed before anything QA writes is checked and published, and before suite runs and Auto-development’s verification. Leave it empty and Run QA discovery proposes one for you to confirm.'));
  }
  if (s.proposedQaCommand && s.proposedQaCommand !== s.qaCommand) {
    const line = el('div', 'automation-proposal');
    line.append(el('span', null, 'QA proposes '), el('code', null, s.proposedQaCommand));
    const confirm = el('button', 'btn small primary', 'Confirm');
    confirm.type = 'button';
    confirm.addEventListener('click', () => actions.save(r.path, { qaCommand: s.proposedQaCommand, proposedQaCommand: null }, confirm));
    const dismiss = el('button', 'btn small', 'Dismiss');
    dismiss.type = 'button';
    dismiss.addEventListener('click', () => actions.save(r.path, { proposedQaCommand: null }, dismiss));
    line.append(confirm, dismiss);
    group.appendChild(line);
  }
  if (s.qa) {
    const busy = r.claims.some((c) => isQaClaim(c) && c.stage !== 'released');
    const cadence = el('label', 'automation-field');
    cadence.appendChild(el('span', 'settings-label', 'Update coverage'));
    const select: HTMLSelectElement = dropdown(CADENCES, s.coverageCadence, 'How often a QA worker updates coverage with what changed in the app', (value) => actions.save(r.path, { coverageCadence: value }, select));
    cadence.appendChild(select);
    group.append(cadence, el('p', 'm automation-note', coverageNote(r)));
    const controls = el('div', 'automation-controls');
    if (!r.coverage.length) {
      const qa = el('button', 'btn small', 'Run QA discovery');
      qa.type = 'button';
      qa.disabled = s.paused || s.stopped || busy;
      qa.title = busy ? 'A QA worker is already working on this repo.' : 'Hires a QA worker now to map features and write missing tests.';
      qa.addEventListener('click', () => actions.runQa(r.path, qa));
      controls.appendChild(qa);
    }
    if (r.coverageRound) {
      const current = r.commitsSinceCoverage === 0;
      const update = el('button', 'btn small', 'Update coverage now');
      update.type = 'button';
      update.disabled = s.paused || s.stopped || busy || current;
      update.title = busy
        ? 'A QA worker is already working on this repo.'
        : current
          ? 'Coverage is already up to date with the base branch.'
          : 'Hires a QA worker now to cover what changed in the app since coverage was last updated.';
      update.addEventListener('click', () => actions.runQa(r.path, update, 'changes'));
      controls.appendChild(update);
    }
    if (controls.children.length) group.appendChild(controls);
  }
  return group;
}

/** When coverage last caught up with the base branch, and how far behind it is now. */
export function coverageNote(r: RepoAutomationView): string {
  const how = 'A QA worker reviews what changed in the app, adds and updates journeys and their tests, and drops removed ones. A change to tests or docs alone hires nobody.';
  if (!r.coverageRound && !r.coverage.length) return `Coverage hasn’t been mapped yet: Run QA discovery first. After that: ${how}`;
  if (!r.coverageRound) return `Coverage is compared with the base branch on the office’s next check. ${how}`;
  const since = r.commitsSinceCoverage === null ? '' : r.commitsSinceCoverage === 0 ? ' Up to date.' : ` ${r.commitsSinceCoverage} commit${r.commitsSinceCoverage === 1 ? '' : 's'} since.`;
  return `Coverage last updated at ${r.coverageRound.sha.slice(0, 7)}, ${ago(r.coverageRound.at)}.${since} ${how}`;
}

function devGroup(r: RepoAutomationView, actions: AutomationActions): HTMLElement {
  const s = r.settings;
  const group = el('div', 'automation-group');
  group.appendChild(field('Ready label', s.readyLabel, 'The label that lets Auto-development take an issue', (value, input) => actions.save(r.path, { readyLabel: value }, input)));
  if (r.readyLabelExists === false) {
    group.appendChild(warning(`${r.github ?? 'This repo'} has no "${s.readyLabel}" label, so no issue can carry it. Create it on GitHub, or name one the repo has.`));
  }
  group.appendChild(field('Fix attempts', String(s.maxFixAttempts), 'Fix rounds after a failed verification', (value, input) => {
    const n = Number(value);
    if (Number.isInteger(n) && n >= 0) actions.save(r.path, { maxFixAttempts: n }, input);
  }));
  group.appendChild(field('Open PR cap', String(s.maxOpenPrs), 'Open PRs automation may hold in this repo at once', (value, input) => {
    const n = Number(value);
    if (Number.isInteger(n) && n >= 0) actions.save(r.path, { maxOpenPrs: n }, input);
  }));
  return group;
}

/** Fire, asked twice: the first click turns it into "Fire <name>?", the second sends them home. */
function fireButton(name: string, fire: () => void): HTMLButtonElement {
  const button = el('button', 'btn small', 'Fire');
  button.title = `Sends ${name} home and lets go of this work. The worktree and its commits are kept, and Rehire on the Previous tab brings ${name} back.`;
  let armed = false;
  button.addEventListener('click', () => {
    if (armed) return fire();
    armed = true;
    button.textContent = `Fire ${name}?`;
    button.className = 'btn small danger filled';
  });
  return button;
}

function workerState(w: ClaimWorker): string {
  if (isMidTurn(w.status)) return `${w.name} is working`;
  if (w.status === 'needs_you') return `${w.name} needs you in the chat`;
  return `${w.name} finished a turn and is waiting in the chat`;
}

/** "QA on", "Development and auto-merge on", "QA, development and auto-merge on": whichever switches are on. */
function stateWord(s: RepoAutomationSettings): string {
  if (s.stopped) return 'Stopped';
  if (s.paused) return 'Paused';
  const on = [s.qa && 'QA', s.autoDev && 'development', s.autoMerge && 'auto-merge'].filter((w): w is string => !!w);
  if (!on.length) return 'Off';
  const list = on.length > 1 ? `${on.slice(0, -1).join(', ')} and ${on.at(-1)}` : on[0]!;
  return `${list[0]!.toUpperCase()}${list.slice(1)} on`;
}

function isQaClaim(c: AutoClaim): boolean {
  return c.issueKey.startsWith('qa:');
}

/** QA's side: its worker, the last suite run by SHA, coverage and findings. */
function qaStatus(r: RepoAutomationView, claims: AutoClaim[], actions: AutomationActions): HTMLElement {
  const box = claims.length ? workList('QA worker', claims, r.path, actions) : el('div', 'automation-status');
  const [last] = r.runs;
  if (last) {
    box.appendChild(el('b', null, 'Last suite run'));
    box.appendChild(el('div', 'automation-line', `${last.sha.slice(0, 7)}: ${last.status}. ${last.detail}`));
  }
  const coverage = el('details', 'automation-coverage');
  const head = el('summary');
  head.append(el('b', null, 'Coverage'), coverageSummary(r.coverage));
  coverage.appendChild(head);
  if (r.coverage.length) coverage.appendChild(el('p', 'm automation-note', COVERAGE_NOTE));
  for (const c of r.coverage.slice(0, 50)) coverage.appendChild(coverageLine(c));
  box.appendChild(coverage);
  const gaps = r.coverage.filter((c) => c.state === 'blocked' || c.state === 'not_tested').length;
  if (r.settings.qa && gaps && !claims.length) {
    const close = el('button', 'btn small', `Close ${gaps} gap${gaps === 1 ? '' : 's'}`);
    close.type = 'button';
    close.disabled = r.settings.paused || r.settings.stopped;
    close.title = 'Hires a QA worker to write tests for the journeys not yet tested, and to unblock the blocked ones or say what they need from you.';
    close.addEventListener('click', () => actions.runQa(r.path, close, 'gaps'));
    const controls = el('div', 'automation-controls');
    controls.appendChild(close);
    box.appendChild(controls);
  }
  if (r.findings.length) {
    box.appendChild(el('b', null, 'Findings'));
    for (const f of r.findings.slice(0, 20)) {
      const filed = f.issueKey ? `${STAGE_LABELS.issue_filed}: ${f.issueKey}` : f.outbox === 'uncertain' ? 'Filing uncertain: needs you' : f.classification === 'bug' ? 'Filing' : 'Kept here for review';
      box.appendChild(el('div', 'automation-line', `${f.classification}: ${f.title} (${f.sha.slice(0, 7)}). ${filed}.`));
    }
  }
  return box;
}

/** Claims by stage, each with Fire for the worker on it, or Release when nobody is at a desk yet. */
function workList(title: string, claims: AutoClaim[], path: string, actions: AutomationActions): HTMLElement {
  const box = el('div', 'automation-status');
  box.appendChild(el('b', null, title));
  for (const c of claims) {
    const line = el('div', 'automation-claim');
    const worker = c.agentId ? actions.worker(c.agentId) : null;
    const release = worker && c.agentId ? fireButton(worker.name, () => actions.release(path, c.issueKey, release, c.agentId!)) : el('button', 'btn small', 'Release');
    release.type = 'button';
    if (!worker) {
      release.title = 'Lets go of this work so the issue, or QA, can be taken again.';
      release.addEventListener('click', () => actions.release(path, c.issueKey, release));
    }
    if (OFFICE_CHECKING.has(c.stage) || (worker && isMidTurn(worker.status))) {
      const spinner = el('span', 'spinner');
      spinner.setAttribute('aria-hidden', 'true');
      line.appendChild(spinner);
    }
    line.append(claimLine(c, worker), release);
    box.appendChild(line);
  }
  return box;
}

export function claimLine(c: AutoClaim, worker: ClaimWorker | null = null): HTMLElement {
  const task = c.stage === 'discovery' ? 'mapping features into coverage and writing missing tests' : c.stage === 'tests' ? 'closing coverage gaps, writing missing tests and unblocking journeys' : null;
  const bits = isQaClaim(c) && task
    ? [`${worker ? workerState(worker) : 'A QA worker is joining'}: ${task}`]
    : isQaClaim(c)
      ? [`QA worker: ${STAGE_LABELS[c.stage] ?? c.stage}`]
      : [`${c.issueKey}: ${STAGE_LABELS[c.stage] ?? c.stage}`];
  if (!isQaClaim(c) && worker && c.stage === 'working') bits.push(workerState(worker));
  if (c.candidateSha) bits.push(`commit ${c.candidateSha.slice(0, 7)}`);
  if (c.fixAttempts) bits.push(`${c.fixAttempts} fix attempt${c.fixAttempts === 1 ? '' : 's'}`);
  if (c.prUrl) bits.push(c.prUrl);
  if (c.detail) bits.push(c.detail);
  const line = el('div', `automation-line stage-${c.stage}`, bits.join('. '));
  return line;
}

/** Never "all covered": only what has been seen, and how much of it is red, blocked or untested. */
export function coverageSummary(rows: CoverageRow[]): HTMLElement {
  if (!rows.length) return el('div', 'automation-line m', 'Nothing mapped yet. Coverage is never claimed complete.');
  const count = (s: CoverageState) => rows.filter((r) => r.state === s).length;
  const parts = (['covered', 'failing', 'blocked', 'not_tested'] as const).map((s) => `${count(s)} ${COVERAGE_LABELS[s]}`);
  return el('div', 'automation-line', `${parts.join(', ')} of ${rows.length} journeys mapped so far.`);
}

function coverageLine(c: CoverageRow): HTMLElement {
  const where = [c.feature, c.screen, c.role].filter(Boolean).join(' / ');
  const why = c.state === 'blocked' && c.evidence ? `. ${c.evidence}` : '';
  return el('div', `automation-line coverage-${c.state}`, `${where}: ${c.journey}: ${COVERAGE_LABELS[c.state]}${c.sha ? ` at ${c.sha.slice(0, 7)}` : ''}${c.environment ? `, ${c.environment}` : ''}${why}`);
}

function toggle(text: string, on: boolean, onChange: (on: boolean, input: HTMLInputElement) => void): HTMLElement {
  const row = el('div', 'perk-row');
  row.appendChild(el('span', 'perk-name', text));
  const sw = el('label', 'perk-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = on;
  input.setAttribute('aria-label', text);
  input.addEventListener('change', () => onChange(input.checked, input));
  sw.append(input, el('span', 'perk-slider'));
  row.appendChild(sw);
  return row;
}

/** A labelled text field, saved when it changes: on Enter or leaving the box. */
function field(text: string, value: string, aria: string, onSave: (value: string, input: HTMLInputElement) => void): HTMLElement {
  const row = el('label', 'automation-field');
  row.appendChild(el('span', 'settings-label', text));
  const input = el('input', 'ask-path');
  input.type = 'text';
  input.value = value;
  input.setAttribute('aria-label', aria);
  let saved = value;
  input.addEventListener('change', () => {
    const next = input.value.trim();
    if (next === saved) return;
    saved = next;
    onSave(next, input);
  });
  row.appendChild(input);
  return row;
}

function warning(text: string): HTMLElement {
  return iconText(el('span', 'gh-account-warning'), TEXT_ICONS.warning, text);
}
