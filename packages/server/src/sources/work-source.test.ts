import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import { DEFAULT_CONFIG, DEFAULT_REPO_AUTOMATION, PR_FOOTER, WORKER_MARK, hasWorkerMark, setActiveUsername, type Config } from '../config.js';
import { CLAUDE_MODEL_MENU } from '../protocol.js';
import { buildAskBrief } from '../agents/ask-brief.js';
import { buildGitHubBrief } from './github/brief.js';
import { houseRules, nextStep, READY_FOR_REVIEW, START_WORK, workerMarkRule } from './work-source.js';

function config(prFooter: boolean): Config {
  const cfg = structuredClone(DEFAULT_CONFIG);
  cfg.agents.prFooter = prFooter;
  return cfg;
}

function githubBrief(cfg: Config): string {
  return buildGitHubBrief(cfg, {
    detail: {
      ticket: {
        key: 'acme/app#12', source: 'github', summary: 'Fix login', description: null, type: 'bug', status: 'Open',
        phase: null, points: null, url: null, assignees: [], assignedToMe: false, repo: null, fetchedAt: '',
      },
      body: 'Do it.',
      pullRequestUrls: [],
    },
    branch: 'acme-app-12-fix-login', baseBranch: 'main', worktreePath: '/w', repoPath: '/r',
  });
}

function askBrief(cfg: Config, kind: 'ask' | 'research'): string {
  return buildAskBrief(cfg, {
    task: 'Make the button blue', key: 'ASK-1', kind,
    branch: 'ask-1', baseBranch: 'main', worktreePath: '/w', repoPath: '/r',
  });
}

describe('signing GitHub comments', () => {
  it('asks every worker to sign what it posts, footer or not', () => {
    for (const on of [true, false]) {
      assert.equal(houseRules(config(on), '/r').at(-1), workerMarkRule());
      assert.ok(githubBrief(config(on)).includes(WORKER_MARK));
    }
  });

  it('tells a signed comment from one without the mark', () => {
    assert.equal(hasWorkerMark(`Pushed the fix\n\n${WORKER_MARK}`), true);
    assert.equal(hasWorkerMark(`Pushed the fix\r\n\r\n  ${WORKER_MARK}  \r\n`), true);
    assert.equal(hasWorkerMark(`Pushed the fix\n\n${WORKER_MARK}\n\n${PR_FOOTER}`), true);
    assert.equal(hasWorkerMark('We always use pnpm here'), false);
    assert.equal(hasWorkerMark(null), false);
  });

  it("doesn't take the user naming the mark for a worker's", () => {
    assert.equal(hasWorkerMark(`Workers end replies with \`${WORKER_MARK}\`, so drop it here`), false);
    assert.equal(hasWorkerMark(`> Done\n>\n> ${WORKER_MARK}\n\nThis isn't done, the test still mocks it`), false);
    assert.equal(hasWorkerMark(`Why does ${WORKER_MARK} show up in the raw email?`), false);
  });
});

describe('PR footer house rule', () => {
  it('is on by default and comes right after the standing instructions', () => {
    const rules = houseRules(DEFAULT_CONFIG, '/r');
    assert.equal(rules.length, DEFAULT_CONFIG.agents.standingInstructions.length + 3);
    assert.equal(rules.at(-2), `End the PR description with the line \`${PR_FOOTER}\`.`);
  });

  it('is left out when the setting is off', () => {
    const cfg = config(false);
    cfg.repos.automation = { '/r': { review: false } };
    assert.deepEqual(houseRules(cfg, '/r'), [...DEFAULT_CONFIG.agents.standingInstructions, workerMarkRule()]);
  });

  it('reaches ticket briefs only while it is on', () => {
    assert.ok(githubBrief(config(true)).includes(PR_FOOTER));
    assert.ok(!githubBrief(config(false)).includes(PR_FOOTER));
  });

  it('reaches Ask briefs only while it is on', () => {
    assert.ok(askBrief(config(true), 'ask').includes(PR_FOOTER));
    assert.ok(!askBrief(config(false), 'ask').includes(PR_FOOTER));
  });

  it('never reaches a research brief, which opens no PR', () => {
    assert.ok(!askBrief(config(true), 'research').includes(PR_FOOTER));
  });
});

describe('review before the PR house rule', () => {
  const reviewRule = (cfg: Config) => houseRules(cfg, '/r').find((r) => r.includes(READY_FOR_REVIEW));

  it('is on by default, and asks for a commit and the ready line with no push until the review passes', () => {
    assert.equal(DEFAULT_REPO_AUTOMATION.review, true);
    assert.match(reviewRule(DEFAULT_CONFIG) ?? '', /commit it, print `READY_FOR_REVIEW: <commit sha>` on its own line, and do not push or open a PR until the office says the review passed/);
    assert.ok(githubBrief(config(true)).includes(READY_FOR_REVIEW));
    assert.ok(askBrief(config(true), 'ask').includes(READY_FOR_REVIEW));
  });

  it("is left out with the switch off for the worker's repo, and only that repo", () => {
    const off = config(true);
    off.repos.automation = { '/r': { review: false } };
    assert.equal(reviewRule(off), undefined);
    assert.ok(!githubBrief(off).includes(READY_FOR_REVIEW));
    assert.ok(houseRules(off, '/other').some((r) => r.includes(READY_FOR_REVIEW)));
  });

  it('is left out for work with no repo, which opens no PR', () => {
    assert.ok(!houseRules(DEFAULT_CONFIG, null).some((r) => r.includes(READY_FOR_REVIEW)));
  });

  it('never reaches a research brief, which opens no PR', () => {
    assert.ok(!askBrief(config(true), 'research').includes(READY_FOR_REVIEW));
  });

  it('leaves the saved house rules as they are', () => {
    assert.ok(!DEFAULT_CONFIG.agents.standingInstructions.some((r) => r.includes(READY_FOR_REVIEW)));
  });
});

describe('who the worker works for', () => {
  const line = 'You work for sebastian. Call them sebastian when you talk to them here.';

  afterEach(() => setActiveUsername(null));

  it('opens the house rules with the signed-in username', () => {
    setActiveUsername('sebastian');
    assert.equal(houseRules(DEFAULT_CONFIG, '/r')[0], line);
    assert.ok(githubBrief(DEFAULT_CONFIG).includes(line));
    assert.ok(askBrief(DEFAULT_CONFIG, 'ask').includes(line));
    assert.ok(askBrief(DEFAULT_CONFIG, 'research').includes(line));
  });

  it('is left out when nobody is signed in with a username', () => {
    assert.equal(houseRules(DEFAULT_CONFIG, '/r')[0], DEFAULT_CONFIG.agents.standingInstructions[0]);
    assert.ok(!askBrief(DEFAULT_CONFIG, 'research').includes('You work for'));
  });

  it('never names the user in the default rules', () => {
    assert.ok(!houseRules(DEFAULT_CONFIG, '/r').some((rule) => /\bTom\b/.test(rule)));
  });
});

describe('the next step for a worker with no worktree yet', () => {
  const ctx = { branch: null, baseBranch: 'main', worktreePath: '/notes', repoPath: '/r' };

  it('asks for a plan straight away on a normal hire', () => {
    const step = nextStep(DEFAULT_CONFIG, ctx);
    assert.match(step, /end your turn with a line starting START_WORK:/);
    assert.doesNotMatch(step, /discuss/i);
  });

  it('asks a Discuss hire for its read and its questions, and holds the plan until the user says go', () => {
    const step = nextStep(DEFAULT_CONFIG, { ...ctx, discuss: true });
    assert.match(step, /discuss this ticket with you before any work starts/);
    assert.match(step, /ask the questions you would want answered/);
    assert.match(step, new RegExp(`Do not write ${START_WORK} until the user tells you to go`));
    assert.match(step, /new branch off main/);
  });

  it('gives workers word for word what they got before the steps could be edited', () => {
    assert.equal(nextStep(DEFAULT_CONFIG, { ...ctx, baseBranch: 'develop', job: 'request' }), [
      'Start by reading the ticket and the code it touches. Change nothing yet.',
      '- If no code change is needed, answer here.',
      '- If code has to change, end your turn with a line starting START_WORK: followed by your plan:',
      '  what you will change, in which files, and how you will verify it. Once the user approves it you',
      '  get a worktree on a new branch off develop.',
      '- If the work belongs in a worktree or branch that already exists, add `WORKTREE: <full path or branch>`',
      "  to your plan and you'll be put there instead of on a new branch.",
    ].join('\n'));
    assert.equal(nextStep(DEFAULT_CONFIG, { ...ctx, baseBranch: 'develop', job: 'request', discuss: true }), [
      'The user wants to discuss this request with you before any work starts.',
      'Start by reading the request and the code it touches. Change nothing yet.',
      '- Tell the user how you read the request in a few sentences: what it asks for, and what it touches.',
      '- Then ask the questions you would want answered before starting: scope, approach, edge cases,',
      '  anything the request leaves open. Ask them; do not guess the answers. Keep asking while there',
      '  are things worth settling.',
      '- Do not write START_WORK: until the user tells you to go. Then end your turn with a line starting',
      '  START_WORK: followed by your plan: what you will change, in which files, and how you will',
      '  verify it. Once the user approves it you get a worktree on a new branch off develop.',
      '- If the work belongs in a worktree or branch that already exists, add `WORKTREE: <full path or branch>`',
      "  to your plan and you'll be put there instead of on a new branch.",
    ].join('\n'));
  });

  it('reaches a ticket brief through its context', () => {
    const brief = buildGitHubBrief(DEFAULT_CONFIG, {
      detail: {
        ticket: {
          key: 'acme/app#12', source: 'github', summary: 'Fix login', description: null, type: 'bug', status: 'Open',
          phase: null, points: null, url: null, assignees: [], assignedToMe: false, repo: null, fetchedAt: '',
        },
        body: 'Do it.',
        pullRequestUrls: [],
      },
      ...ctx,
      discuss: true,
    });
    assert.ok(brief.endsWith(nextStep(DEFAULT_CONFIG, { ...ctx, discuss: true })));
  });

  it("asks the plan for a MODEL: line from the worker's own models and efforts", () => {
    for (const discuss of [false, true]) {
      const step = nextStep(DEFAULT_CONFIG, { ...ctx, discuss, modelMenu: CLAUDE_MODEL_MENU });
      assert.match(step, /Add `MODEL: <model> <effort>` to your plan/);
      assert.match(step, /Models: fable, claude-opus-5-5, opus, sonnet, haiku\. Efforts: low, medium, high, xhigh, max, none for haiku\./);
    }
    assert.doesNotMatch(nextStep(DEFAULT_CONFIG, ctx), /MODEL:/);
    assert.doesNotMatch(nextStep(DEFAULT_CONFIG, { ...ctx, modelMenu: { models: [], efforts: [] } }), /MODEL:/);
  });

  it('asks the plan for a PERMISSION: line beside the MODEL: line, for a hire and a Discuss alike', () => {
    for (const discuss of [false, true]) {
      assert.match(nextStep(DEFAULT_CONFIG, { ...ctx, discuss, modelMenu: CLAUDE_MODEL_MENU }), /Add `PERMISSION: <level>` to your plan .*: Ask first, Standard, Full auto\./);
    }
    assert.doesNotMatch(nextStep(DEFAULT_CONFIG, ctx), /PERMISSION:/);
  });

  it('reaches an ad-hoc brief through its input', () => {
    const brief = buildAskBrief(DEFAULT_CONFIG, {
      task: 'Fix login', key: 'ASK-1', kind: 'ticket', branch: null, baseBranch: 'main', worktreePath: '/notes', repoPath: '/r',
      modelMenu: CLAUDE_MODEL_MENU,
    });
    assert.match(brief, /Add `MODEL: <model> <effort>` to your plan/);
  });
});
