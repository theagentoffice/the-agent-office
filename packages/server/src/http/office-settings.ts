import { AUTO_COMPACT_MAX, AUTO_COMPACT_MIN, EDITORS, PERMISSION_LEVELS, REVIEWER_RUNNERS, RUNNER_CHOICES, WORKER_INSTRUCTIONS, WORKERS_SORTS, compactPercent, runnerLabel, type AutoCompact, type Editor, type MessageStyle, type ReviewerRunner, type RunnerChoice, type RunnerHealth, type Snapshot, type RepoChoice, type VoiceSettings, type WorkerInstructionId, type WorkerSetup, type WorkersSort } from '../protocol.js';
import { enabledRunners, expandPath, repoAutomation, resolveEditor, resolveRunnerChoice, saveConfigFields, saveConfigValue, saveReviewFields, type Config, type RepoAutomation } from '../config.js';
import type { EventBus } from '../bus.js';
import { checkSetup, type AgentManager } from '../agents/manager.js';
import { autoCompact, chooseRunner, runnerDefault, runnerDefaults, runnerSettings, saveAutoCompact, saveRunnerDefault, setRunnerEnabled, type RunnerSettings } from '../agents/runner-settings.js';
import { saveWorkerInstruction, workerInstructions } from '../agents/worker-instructions.js';
import { setSteppingAway } from '../stepping-away.js';

export interface SettingsDeps {
  cfg: Config;
  bus: EventBus;
  agents: AgentManager;
  /** The whole office, for a change every open tab shows at once. */
  snapshot: () => Snapshot;
  voiceSettings: () => VoiceSettings;
  /** Each coding agent's last check, for turning one off. */
  runnerHealth: () => Record<RunnerChoice, RunnerHealth>;
  refreshCliHealth?: () => void;
  recheckRunner?: (id: RunnerChoice) => void;
  /** The office's repos, and a save of one's switches as Settings → Repos makes it, for Review before the PR. */
  repos?: () => Promise<RepoChoice[]>;
  saveRepoAutomation?: (path: string, patch: Partial<RepoAutomation>) => Promise<RepoAutomation>;
}

/** A value a setting does not take. Its Settings route answers 400 with the message. */
export class SettingError extends Error {}

const onOff = (enabled: unknown): boolean => {
  if (typeof enabled !== 'boolean') throw new SettingError('enabled must be true or false.');
  return enabled;
};

/**
 * The changes the office saves itself, as the Settings routes and Pam's
 * set_setting both make them (issue #821), so a setting changed in chat is
 * saved and sent out the same as one changed on its card.
 */
export function officeSettings(d: SettingsDeps) {
  const { cfg, bus, agents } = d;
  return {
    editor(editor: unknown): Editor {
      if (!EDITORS.includes(editor as Editor)) throw new SettingError('editor must be cursor, vscode or jetbrains.');
      cfg.editors = { ...cfg.editors, preferred: editor as Editor };
      saveConfigFields('editors', { preferred: editor as Editor });
      return editor as Editor;
    },

    messageStyle(style: unknown): MessageStyle {
      if (style !== 'technical' && style !== 'plain') throw new SettingError('style must be technical or plain.');
      cfg.messageStyle = style;
      saveConfigValue('messageStyle', style);
      // Every open tab switches at once.
      bus.emit({ type: 'snapshot', snapshot: d.snapshot() });
      return style;
    },

    autoApprove(enabled: unknown): boolean {
      agents.setAutoApprove(onOff(enabled));
      saveConfigFields('agents', { autoApprove: enabled as boolean });
      // Every open tab's permission pickers follow it, as when Pam changes it.
      bus.emit({ type: 'snapshot', snapshot: d.snapshot() });
      return enabled as boolean;
    },

    /** Whether finished work in a repo, by its name or path, is reviewed before its PR; every repo's without one, by name. */
    async repoReview(repo: string | undefined): Promise<boolean | Record<string, boolean>> {
      if (repo) return repoAutomation(cfg, (await needRepo(d, repo)).path).review;
      const all = (await d.repos?.()) ?? [];
      // By name, or by path for a name two repos share, so neither hides the other.
      const key = (r: RepoChoice) => (all.filter((o) => o.name === r.name).length > 1 ? r.path : r.name);
      return Object.fromEntries(all.map((r) => [key(r), repoAutomation(cfg, r.path).review]));
    },

    /** Turns Review before the PR on or off for one repo, as its row in Settings → Repos does. */
    async setRepoReview(repo: string | undefined, enabled: unknown): Promise<boolean> {
      const on = onOff(enabled);
      const { path } = await needRepo(d, repo);
      if (!d.saveRepoAutomation) throw new SettingError('Repos can only be changed in Settings → Repos.');
      return (await d.saveRepoAutomation(path, { review: on })).review;
    },

    /** The agent new reviewers run on, and its model: none for the agent's own. */
    reviewer(runner: unknown, model: unknown = ''): { runner: ReviewerRunner; model: string } {
      if (!REVIEWER_RUNNERS.includes(runner as ReviewerRunner)) throw new SettingError(`runner must be one of ${REVIEWER_RUNNERS.join(', ')}.`);
      if (typeof model !== 'string') throw new SettingError('model must be text.');
      const reviewerModel = model.trim();
      if (reviewerModel && (runner === 'different' || runner === 'same')) {
        throw new SettingError(`A model can only be set for a reviewer on one agent, not "${runner}".`);
      }
      agents.setReviewer(runner as ReviewerRunner, reviewerModel);
      saveReviewFields({ reviewerRunner: runner as ReviewerRunner, reviewerModel });
      return { runner: runner as ReviewerRunner, model: reviewerModel };
    },

    workersSort(sort: unknown): WorkersSort {
      const picked = WORKERS_SORTS.find((s) => s.value === sort);
      if (!picked) throw new SettingError('sort must be oldest, newest or needs_you.');
      // Saved first: one config.json refuses is not the office's order, here or on the phone.
      saveConfigValue('workersSort', picked.value);
      cfg.workersSort = picked.value;
      // Every open tab re-sorts, and the phone's list reloads.
      bus.emit({ type: 'snapshot', snapshot: d.snapshot() });
      return picked.value;
    },

    /** Stepping away: keeps the Mac awake until turned off. Returns when it was turned on, or null. */
    steppingAway(enabled: unknown): string | null {
      return setSteppingAway(cfg, bus, onOff(enabled));
    },

    /** The coding agent new hires run on. Picking one turns it on, so the agent set up in onboarding can be hired. */
    runner(mode: unknown): RunnerSettings {
      if (mode !== 'claude' && mode !== 'acp' && mode !== 'copilot' && mode !== 'codex') throw new SettingError('mode must be claude, acp, copilot or codex.');
      const saved = chooseRunner(cfg, mode);
      bus.emit({ type: 'runners', ...saved });
      d.refreshCliHealth?.();
      return saved;
    },

    /** The model and effort one coding agent's new hires start on. */
    runnerDefaults(id: RunnerChoice, body: Partial<WorkerSetup>): RunnerSettings {
      const own = runnerDefault(cfg, id);
      const { model, effort } = checkSetup(agents.fillSetup({
        permission: cfg.agents.permission,
        model: body.model === undefined ? own.model : body.model,
        effort: body.effort === undefined ? own.effort : body.effort,
      }, id), agents.menuFor(id).efforts);
      const saved = saveRunnerDefault(cfg, id, { model, effort });
      bus.emit({ type: 'runners', ...saved });
      return saved;
    },

    /** Turns a coding agent on or off; Pam moves off one turned off. */
    async runnerEnabled(id: RunnerChoice, enabled: unknown): Promise<RunnerSettings> {
      if (typeof enabled !== 'boolean') throw new SettingError('Pass enabled: true or false.');
      const before = resolveRunnerChoice(cfg);
      const saved = setRunnerEnabled(cfg, id, enabled, d.runnerHealth());
      bus.emit({ type: 'runners', ...saved });
      // A new default needs its own model menu and lights; one turned on needs its models for its dropdowns.
      if (saved.runner !== before) d.refreshCliHealth?.();
      if (enabled && id !== saved.runner) d.recheckRunner?.(id);
      if (!enabled) await agents.moveOffRunner().catch((err: Error) => console.warn('[agents] could not move Pam off', id, err.message));
      return saved;
    },

    prFooter(enabled: unknown): boolean {
      agents.setPrFooter(onOff(enabled));
      saveConfigFields('agents', { prFooter: enabled as boolean });
      return enabled as boolean;
    },

    autoWatch(enabled: unknown): boolean {
      agents.setAutoWatch(onOff(enabled));
      saveConfigFields('prWatch', { autoWatch: enabled as boolean });
      return enabled as boolean;
    },

    /** New hires' permission level, and the default agent's model and effort when sent. */
    workerDefaults(body: Partial<WorkerSetup>): WorkerSetup {
      const id = resolveRunnerChoice(cfg);
      const own = runnerDefault(cfg, id);
      const next = checkSetup(agents.fillSetup({
        permission: body.permission ?? cfg.agents.permission,
        model: body.model === undefined ? own.model : body.model,
        effort: body.effort === undefined ? own.effort : body.effort,
      }, id), agents.menuFor(id).efforts);
      cfg.agents = { ...cfg.agents, permission: next.permission };
      saveConfigFields('agents', { permission: next.permission });
      // A model or effort sent here is the default agent's.
      if (body.model !== undefined || body.effort !== undefined) saveRunnerDefault(cfg, id, next);
      bus.emit({ type: 'runners', ...runnerSettings(cfg) });
      return next;
    },

    workerInstruction(id: string, text: unknown) {
      try {
        return saveWorkerInstruction(cfg, id, text);
      } catch (err) {
        throw new SettingError((err as Error).message);
      }
    },

    voice(change: { enabled?: unknown; rewrite?: unknown }): VoiceSettings {
      const { enabled, rewrite } = change;
      if ((enabled !== undefined && typeof enabled !== 'boolean') || (rewrite !== undefined && typeof rewrite !== 'boolean')) {
        throw new SettingError('enabled and rewrite must be true or false.');
      }
      const fields = { ...(enabled !== undefined ? { enabled } : {}), ...(rewrite !== undefined ? { rewrite } : {}) };
      cfg.voice = { ...cfg.voice, ...fields };
      saveConfigFields('voice', fields);
      const voice = d.voiceSettings();
      bus.emit({ type: 'voice', voice });
      return voice;
    },

    autoCompact(next: AutoCompact): RunnerSettings {
      try {
        const saved = saveAutoCompact(cfg, next);
        bus.emit({ type: 'runners', ...saved });
        return saved;
      } catch (err) {
        throw new SettingError((err as Error).message);
      }
    },
  };
}

export type OfficeSettings = ReturnType<typeof officeSettings>;

/** A setting Pam may read and change, by its capability id. */
export interface PamSetting {
  /** What it takes, for her and for an error. */
  takes: string;
  now(part?: string): unknown | Promise<unknown>;
  /**
   * For a setting marked `confirm`: refuses a value it won't take before the
   * user is asked about it, and gives the new value as their card shows it.
   */
  check?(value: unknown, part?: string): string;
  change(value: unknown, part?: string): unknown | Promise<unknown>;
}

/** One of the office's repos, by its name or checkout path. */
async function needRepo(d: SettingsDeps, repo: string | undefined): Promise<RepoChoice> {
  const all = (await d.repos?.()) ?? [];
  const names = all.map((r) => r.name).join(', ') || 'none yet';
  if (!repo) throw new SettingError(`Say which repo, as part: ${names}. Each repo has its own switch in Settings → Repos.`);
  const found = all.filter((r) => r.path === expandPath(repo) || r.name === repo);
  if (found.length === 1) return found[0]!;
  if (found.length > 1) throw new SettingError(`More than one repo is called ${repo}. Give its path: ${found.map((r) => r.path).join(', ')}.`);
  throw new SettingError(`${repo} is not one of the office's repos: ${names}.`);
}

/** A value as Pam's tool sends it, text, read as the setting takes it; anything else is left for the setting to refuse. */
const asOnOff = (v: unknown): unknown => (v === 'true' ? true : v === 'false' ? false : v);
const asPercent = (v: unknown): unknown => (v === null || v === 'null' ? null : typeof v === 'string' && /^\s*\d+(\.\d+)?\s*$/.test(v) ? Number(v) : v);

const needRunner = (part: string): RunnerChoice => {
  if (!RUNNER_CHOICES.includes(part as RunnerChoice)) throw new SettingError(`There is no coding agent called "${part}". Use ${RUNNER_CHOICES.join(', ')}.`);
  return part as RunnerChoice;
};

/** A coding agent's part, `<agent>` or `<agent>.model` / `<agent>.effort`. */
const agentPart = (part: string): [RunnerChoice, 'model' | 'effort' | undefined] => {
  const [id, field] = part.split('.');
  if (field !== undefined && field !== 'model' && field !== 'effort') throw new SettingError(`Use part ${id}, ${id}.model or ${id}.effort.`);
  return [needRunner(id!), field];
};
const needVoicePart = (part: string | undefined): 'enabled' | 'rewrite' => {
  if (part && part !== 'rewrite') throw new SettingError('Use part rewrite for Clean up with AI, or no part for voice input.');
  return part ? 'rewrite' : 'enabled';
};

const PARTS = `part: ${WORKER_INSTRUCTIONS.join(', ')}`;
const needPart = (part: string | undefined): WorkerInstructionId => {
  if (!(WORKER_INSTRUCTIONS as readonly string[]).includes(part ?? '')) throw new SettingError(`Say which instruction to change, as ${PARTS}.`);
  return part as WorkerInstructionId;
};

/**
 * Every capability marked `change` has one, read from the config as Settings
 * shows it and changed through `settings`. Anything else stays a screen Pam
 * opens for the user.
 */
export function pamSettings(cfg: Config, settings: OfficeSettings): Record<string, PamSetting> {
  return {
    editor: { takes: EDITORS.join(', '), now: () => resolveEditor(cfg), change: (v) => settings.editor(v) },
    'message-style': { takes: 'technical or plain', now: () => cfg.messageStyle, change: (v) => settings.messageStyle(v) },
    'auto-approve': {
      takes: 'true or false',
      now: () => cfg.agents.autoApprove === true,
      check: (v) => {
        if (typeof asOnOff(v) !== 'boolean') throw new SettingError('enabled must be true or false.');
        return asOnOff(v) ? 'On: every worker goes ahead with everything without asking.' : 'Off: each worker follows its own permission level.';
      },
      change: (v) => settings.autoApprove(asOnOff(v)),
    },
    'review-before-pr': {
      takes: 'true or false, with part set to the repo, by its name or path. Ask the user which repo first',
      now: (part) => settings.repoReview(part),
      change: (v, part) => settings.setRepoReview(part, asOnOff(v)),
    },
    reviewer: {
      takes: `${REVIEWER_RUNNERS.join(', ')}, then a model for one agent when wanted, such as "claude opus"`,
      now: () => [cfg.agents.review.reviewerRunner, cfg.agents.review.reviewerModel].filter(Boolean).join(' '),
      change: (v) => {
        const [runner, ...model] = String(v ?? '').trim().split(/\s+/);
        const saved = settings.reviewer(runner, model.join(' '));
        return [saved.runner, saved.model].filter(Boolean).join(' ');
      },
    },
    'workers-sort': { takes: WORKERS_SORTS.map((s) => `${s.value} (${s.label})`).join(', '), now: () => cfg.workersSort, change: (v) => settings.workersSort(v) },
    'coding-agents': {
      takes: `the agent new hires run on: ${RUNNER_CHOICES.map((id) => `${id} (${runnerLabel(id)})`).join(', ')}. With part set to one of them, true or false to turn it on or off; with part <agent>.model or <agent>.effort, the model or effort that agent's new hires start on`,
      now: (part) => {
        const on = enabledRunners(cfg);
        if (!part) return { default: resolveRunnerChoice(cfg), on, ...runnerDefaults(cfg) };
        const [id, field] = agentPart(part);
        return field ? runnerDefault(cfg, id)[field] : on.includes(id);
      },
      change: async (v, part) => {
        if (!part) return settings.runner(v).runner;
        const [id, field] = agentPart(part);
        if (!field) return (await settings.runnerEnabled(id, asOnOff(v))).enabledRunners;
        return settings.runnerDefaults(id, { [field]: v }).runnerDefaults[id][field];
      },
    },
    'pr-footer': { takes: 'true or false', now: () => cfg.agents.prFooter !== false, change: (v) => settings.prFooter(asOnOff(v)) },
    'auto-watch': { takes: 'true or false', now: () => cfg.prWatch.autoWatch === true, change: (v) => settings.autoWatch(asOnOff(v)) },
    'new-workers': {
      takes: PERMISSION_LEVELS.map((p) => `${p.value} (${p.label})`).join(', '),
      now: () => cfg.agents.permission,
      check: (v) => {
        const level = PERMISSION_LEVELS.find((p) => p.value === v);
        if (!level) throw new SettingError(`"${String(v)}" is not a permission level.`);
        return `${level.label}: ${level.hint}`;
      },
      change: (v) => settings.workerDefaults({ permission: v as WorkerSetup['permission'] }).permission,
    },
    'worker-instructions': {
      takes: `the text, with ${PARTS}; empty text puts the default back`,
      now: (part) => {
        const all = workerInstructions(cfg);
        return part ? all[needPart(part)].text : Object.fromEntries(WORKER_INSTRUCTIONS.map((id) => [id, all[id].text]));
      },
      check: (v, part) => {
        needPart(part);
        if (v !== undefined && v !== null && typeof v !== 'string') throw new SettingError('text must be a string.');
        return String(v ?? '').trim() || 'The default text';
      },
      change: (v, part) => settings.workerInstruction(needPart(part), v)[needPart(part)].text,
    },
    voice: {
      takes: 'true or false for voice input; with part rewrite, true or false for Clean up with AI',
      now: (part) => (needVoicePart(part) === 'rewrite' ? cfg.voice?.rewrite === true : cfg.voice?.enabled === true),
      change: (v, part) => {
        const field = needVoicePart(part);
        return settings.voice({ [field]: asOnOff(v) })[field];
      },
    },
    'auto-compact': {
      takes: `a percent from ${AUTO_COMPACT_MIN} to ${AUTO_COMPACT_MAX}, or null to leave it to the agent's own default. With no part it is the office's; with part set to an agent (${RUNNER_CHOICES.join(', ')}) it is that agent's, and "office" makes it follow the office's again`,
      now: (part) => (part ? compactPercent(autoCompact(cfg), needRunner(part)) : autoCompact(cfg).percent),
      change: (v, part) => {
        const now = autoCompact(cfg);
        if (!part) return settings.autoCompact({ ...now, percent: asPercent(v) as number | null }).autoCompact.percent;
        const id = needRunner(part);
        const perRunner = { ...now.perRunner };
        if (v === 'office') delete perRunner[id];
        else perRunner[id] = asPercent(v) as number | null;
        return compactPercent(settings.autoCompact({ percent: now.percent, perRunner }).autoCompact, id);
      },
    },
  };
}
