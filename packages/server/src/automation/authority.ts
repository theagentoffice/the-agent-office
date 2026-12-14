import { repoAutomation, type Config, type RepoAutomation } from '../config.js';
import type { AutomationStore } from '../db/repositories.js';

/** Automatic QA, Auto-development, or Auto-merge (issue #574). Each is its own opt-in. */
export type AutomationFlow = 'qa' | 'dev' | 'merge';

/**
 * What the office is about to do for a flow. `start` hires or runs
 * something new; `commit` is local; the rest reach outside this Mac.
 */
export type AutomationAction = 'start' | 'issue' | 'commit' | 'push' | 'pr' | 'merge';

export interface Decision {
  ok: boolean;
  reason: string;
}

/** Each flow's switch in the repo's settings, and its name in Settings. */
const FLOWS: Record<AutomationFlow, { name: string; on: (a: RepoAutomation) => boolean }> = {
  qa: { name: 'Automatic QA', on: (a) => a.qa },
  dev: { name: 'Auto-development', on: (a) => a.autoDev },
  merge: { name: 'Auto-merge', on: (a) => a.autoMerge },
};

/**
 * Whether a flow may take this action on this repo right now. Read from the
 * config the office holds, which is what config.json says, so a restart sees
 * the same answer and can't bypass a switch turned off.
 *
 * - Off: nothing new for that flow, and no writes for it.
 * - Pause new work: no starts and no outside writes; a local commit of a turn
 *   already running may still land.
 * - Stop now: no commit, push, issue, PR or merge at all until it is cleared.
 * - Auto-development only starts on an issue that still carries Ready.
 *   Ready taken off later doesn't stop work already running.
 * - Auto-merge is an outside write like a push: Pause and Stop both refuse it,
 *   and the guard rails on the PR itself are the caller's to check first.
 * - A goal the user approved (issue #72) counts as Auto-merge on for that
 *   goal's own PRs, `ctx.goal`, with the switch off. Pause and Stop still hold.
 *
 * Global auto mode has no part in it: no flow ever inherits `autoApprove`.
 */
export function canWrite(
  cfg: Config,
  repoPath: string,
  flow: AutomationFlow,
  action: AutomationAction,
  ctx: { ready?: boolean; goal?: boolean } = {},
): Decision {
  const a = repoAutomation(cfg, repoPath);
  const { name, on } = FLOWS[flow];
  const byGoal = flow === 'merge' && ctx.goal === true && !on(a);
  if (a.stopped) return { ok: false, reason: 'Stopped for this repo.' };
  if (!on(a) && !byGoal) return { ok: false, reason: `${name} is off for this repo.` };
  if (a.paused && action !== 'commit') return { ok: false, reason: 'New work is paused for this repo.' };
  if (flow === 'dev' && action === 'start' && ctx.ready !== true) {
    return { ok: false, reason: `The issue no longer has the "${a.readyLabel}" label.` };
  }
  return { ok: true, reason: byGoal ? `${name} is on for this mission's PRs.` : `${name} is on.` };
}

/** `canWrite`, written to the audit log, for every decision the office acts on. */
export function decide(
  cfg: Config,
  store: AutomationStore,
  repoPath: string,
  flow: AutomationFlow,
  action: AutomationAction,
  subject: string,
  ctx: { ready?: boolean; goal?: boolean } = {},
): Decision {
  const d = canWrite(cfg, repoPath, flow, action, ctx);
  store.recordDecision({ repo: repoPath, flow, action, subject, allowed: d.ok, reason: d.reason });
  return d;
}
