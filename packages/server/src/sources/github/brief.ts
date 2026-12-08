import type { Config } from '../../config.js';
import { houseRules, nextStep, whereYouAre, type BriefContext, type TicketDetail } from '../work-source.js';
import { parseIssueKey } from './keys.js';

export interface GitHubBriefInput extends BriefContext {
  detail: TicketDetail;
}

export function buildGitHubBrief(cfg: Config, input: GitHubBriefInput): string {
  const { detail, note } = input;
  const { ticket } = detail;
  const issue = parseIssueKey(ticket.key);
  const facts = [ticket.type, ticket.status && `status ${ticket.status}`].filter(Boolean).join(', ');

  const parts = [
    `You are picking up GitHub issue ${ticket.key}: ${ticket.summary}`,
    '',
    '## Where you are',
    ...whereYouAre(input),
    `- Issue: ${ticket.key}${facts ? ` (${facts})` : ''}${ticket.url ? `, ${ticket.url}` : ''}`,
    ...(issue
      ? [
          `- GitHub: the issue is below; for more, \`gh issue view ${issue.number} --repo ${issue.repo} --comments\` if the \`gh\` CLI is signed in`,
          `- Put \`Fixes ${ticket.key}\` in the PR description, so merging the PR closes the issue`,
        ]
      : []),
    ...(detail.pullRequestUrls.length ? [`- Already linked: ${detail.pullRequestUrls.join(', ')}`] : []),
    '',
    '## The issue, as GitHub has it',
    '',
    detail.body ||
      'The issue has no description or comments. Ask the user what done looks like before you change anything.',
  ];

  if (note?.trim()) parts.push('', '## Note from the user', note.trim());

  const rules = houseRules(cfg, input.repoPath);
  if (rules.length) {
    parts.push('', '## House rules', ...rules.map((s) => `- ${s}`));
  }

  parts.push('', nextStep(cfg, input));
  return parts.join('\n');
}

/**
 * The task for Automatic QA's worker on a repo (issue #418): find the repo's
 * harness, keep its coverage map, and write tests from requirements. It only
 * ever changes tests; app fixes are Auto-development's, and only when that is
 * on too.
 */
export function buildQaBrief(input: {
  repoName: string;
  baseBranch: string;
  qaCommand: string | null;
  coverage: string[];
  gaps?: string[];
  changes?: { from: string; to: string; files: string[] };
}): string {
  const gaps = input.gaps ?? [];
  const changes = input.changes;
  return [
    changes
      ? `Automatic QA for ${input.repoName}: the app changed on ${input.baseBranch} between \`${changes.from}\` and \`${changes.to}\`. Bring the coverage map and the end-to-end tests up to date with those changes.`
      : gaps.length
        ? `Automatic QA for ${input.repoName}: close the coverage gaps listed below. Write the end-to-end tests the not-yet-tested journeys are missing, and unblock the blocked ones.`
        : `Automatic QA for ${input.repoName}. You find what the app does, keep a map of how well it is tested, and add the end-to-end tests it is missing.`,
    '',
    '## What to do',
    input.qaCommand
      ? `- The confirmed suite command is \`${input.qaCommand}\`. Use it.`
      : '- Find how this repo runs its end-to-end and integration tests. Print the one command that runs them as `QA_COMMAND: <command>` on its own line, such as `npm run test:e2e`. The office runs it from the repo root in a fresh checkout with a private home, after installing the locked dependencies itself and with this Mac\'s npm and Playwright caches, so the command only runs the tests: no install step, and no browser path. The office asks the user to confirm it before running it on every new commit.',
    changes
      ? `- Read what changed with \`git diff ${changes.from} ${changes.to}\` and \`git log ${changes.from}..${changes.to}\`, starting from the files under "App files that changed". Do not remap the whole app.`
      : gaps.length
        ? '- Work only through the journeys under "Gaps to close". Do not remap the whole app.'
        : '- Build the feature map from the code, the running UI, the README, docs and issues: each feature, screen, role and integration, with its happy, error, permission, cancel and recovery journeys.',
    ...(changes
      ? [
          '- For a journey the changes add, print its QA_COVERAGE line and write its test.',
          '- For a journey already in the map whose code changed, run its test, fix the test when the change made it stale and the new behaviour is what was intended, and print its QA_COVERAGE line with the state it is in now.',
          '- For a journey whose feature the changes removed, print its QA_COVERAGE line with `"state":"removed"`, and the office drops it from the map. Deleting that journey\'s tests is the one time you may remove assertions; the office sends that commit to the user to review.',
        ]
      : []),
    ...(gaps.length
      ? ['- A blocked journey is missing something a test needs: a driver, display, login or tool. When it is a test dependency or harness piece, set it up inside your worktree. When only the user can provide it, such as an account or a secret, leave it blocked and print `QUESTION:` naming exactly what is needed.']
      : []),
    '- For each journey print `QA_COVERAGE: {"feature":"…","screen":"…","role":"…","journey":"…","state":"covered|failing|blocked|not_tested","evidence":"…"}` on its own line. Say blocked, never covered, when a driver, display, login or tool you need is missing.',
    '- Write tests for journeys that are not tested. Each assertion must state what the requirement says should happen, quoting where it says so, not whatever the app does now. When the intended behaviour is unclear, leave the test out and list it under a QUESTION: line for review.',
    '- Never weaken, skip or delete an existing assertion.',
    '- Leave `.agent-office/coverage.json` alone: the office writes the coverage map there from your QA_COVERAGE lines and commits it with your work.',
    '- Change only test files and test-runner configs (playwright, vitest, jest or cypress `.config` files). Never change package.json, lockfiles, app config or app code, and never fix the app, even when a test shows a bug. Run a new suite through its runner directly, such as `npx playwright test -c <config>`, not through a new package script.',
    `- Commit the tests that pass on a branch of your worktree, based on ${input.baseBranch}. Do not push or open a PR: print \`CANDIDATE_READY: <full commit sha>\` on its own line and the office checks and publishes it.`,
    '- A test that fails because the app is wrong is a bug repro. Commit it on its own and print `QA_REPRO: {"path":"<test file>","command":"<command that runs just it>","title":"…","expected":"…","actual":"…"}` on its own line. Keep it out of the commit you mark CANDIDATE_READY.',
    '- Stop after three rounds of writing and fixing the same test; report what is left.',
    '- Never use port 4317, ~/.agent-office, production data or real accounts. Use scratch data and the private home the office gives your commands.',
    ...(gaps.length ? ['', '## Gaps to close', ...gaps.map((g) => `- ${g}`)] : []),
    ...(changes ? ['', '## App files that changed', ...changes.files.slice(0, 200).map((f) => `- ${f}`), ...(changes.files.length > 200 ? [`- and ${changes.files.length - 200} more`] : [])] : []),
    ...(input.coverage.length ? ['', '## Coverage the office already has', ...input.coverage.map((c) => `- ${c}`)] : []),
  ].join('\n');
}
