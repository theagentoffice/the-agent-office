import { enabledRunners, resolveRunnerChoice, saveConfigFields, type Config } from '../config.js';
import {
  AUTO_COMPACT_DEFAULT,
  AUTO_COMPACT_MAX,
  AUTO_COMPACT_MIN,
  OPUS_5_5,
  RUNNER_CHOICES,
  compactPercent,
  hireableRunners,
  type AutoCompact,
  type RunnerChoice,
  type RunnerDefaults,
  type RunnerHealth,
  type RunnerMode,
  type RunnerSetup,
  type WorkerSetup,
} from '../protocol.js';

/** Which coding agents are on, the default for new hires, and what each one's new hires start on. */
export interface RunnerSettings {
  runner: RunnerChoice;
  enabledRunners: RunnerChoice[];
  runnerDefaults: RunnerDefaults;
  /** What a new hire on the default agent starts as. */
  workerDefaults: WorkerSetup;
  autoCompact: AutoCompact;
}

export function runnerSettings(cfg: Config): RunnerSettings {
  return {
    runner: resolveRunnerChoice(cfg),
    enabledRunners: enabledRunners(cfg),
    runnerDefaults: runnerDefaults(cfg),
    workerDefaults: workerDefaults(cfg),
    autoCompact: autoCompact(cfg),
  };
}

export function autoCompact(cfg: Config): AutoCompact {
  return cfg.agents.autoCompact ?? { percent: AUTO_COMPACT_DEFAULT };
}

/** The percent a worker on this runner compacts at, or null to leave it to the agent. */
export function autoCompactFor(cfg: Config, mode: RunnerMode): number | null {
  return compactPercent(autoCompact(cfg), mode);
}

/** Saves when workers compact, refusing a percent outside the slider's range. */
export function saveAutoCompact(cfg: Config, next: AutoCompact): RunnerSettings {
  const check = (v: unknown): number | null => {
    if (v === null) return null;
    if (typeof v !== 'number' || !Number.isFinite(v) || v < AUTO_COMPACT_MIN || v > AUTO_COMPACT_MAX) {
      throw new Error(`Auto-compact takes a percent from ${AUTO_COMPACT_MIN} to ${AUTO_COMPACT_MAX}, or null for the agent's own default.`);
    }
    return Math.round(v);
  };
  const perRunner = Object.fromEntries(
    Object.entries(next.perRunner ?? {})
      .filter(([id, v]) => RUNNER_CHOICES.includes(id as RunnerChoice) && v !== undefined)
      .map(([id, v]) => [id, check(v)]),
  ) as AutoCompact['perRunner'];
  const saved: AutoCompact = { percent: check(next.percent), ...(Object.keys(perRunner ?? {}).length ? { perRunner } : {}) };
  cfg.agents.autoCompact = saved;
  saveConfigFields('agents', { autoCompact: saved });
  return runnerSettings(cfg);
}

/** What a new hire on an agent starts on until the user picks otherwise in Settings. */
const BUILT_IN: Partial<Record<RunnerChoice, RunnerSetup>> = {
  claude: { model: OPUS_5_5, effort: 'medium' },
  acp: { model: 'opus', effort: 'medium' },
};

/** The model and effort a new hire on this agent starts on. Print mode is Cursor. */
export function runnerDefault(cfg: Config, mode: RunnerMode): RunnerSetup {
  const id: RunnerChoice = mode === 'print' ? 'acp' : mode;
  const own = cfg.agents.runnerDefaults?.[id];
  return { model: own?.model ?? BUILT_IN[id]?.model ?? null, effort: own?.effort ?? BUILT_IN[id]?.effort ?? null };
}

export function runnerDefaults(cfg: Config): RunnerDefaults {
  return Object.fromEntries(RUNNER_CHOICES.map((id) => [id, runnerDefault(cfg, id)])) as RunnerDefaults;
}

/** What a new hire on the default agent starts as: the office's permission level and that agent's model and effort. */
export function workerDefaults(cfg: Config): WorkerSetup {
  return { permission: cfg.agents.permission, ...runnerDefault(cfg, resolveRunnerChoice(cfg)) };
}

/** Saves one agent's model and effort for new hires. */
export function saveRunnerDefault(cfg: Config, id: RunnerChoice, setup: RunnerSetup): RunnerSettings {
  const next = { ...cfg.agents.runnerDefaults, [id]: { model: setup.model, effort: setup.effort } };
  cfg.agents.runnerDefaults = next;
  saveConfigFields('agents', { runnerDefaults: next });
  return runnerSettings(cfg);
}

/**
 * An office from before each agent had its own model and effort saved one
 * for every new hire. It meant the default agent, so it moves there, once.
 * Returns whether it moved anything.
 */
export function adoptRunnerDefaults(cfg: Config): boolean {
  const { model, effort } = cfg.agents;
  if (!model && !effort) return false;
  const id = resolveRunnerChoice(cfg);
  const next = cfg.agents.runnerDefaults?.[id]
    ? cfg.agents.runnerDefaults
    : { ...cfg.agents.runnerDefaults, [id]: { model: model ?? null, effort: effort ?? null } };
  cfg.agents = { ...cfg.agents, model: null, effort: null, runnerDefaults: next };
  saveConfigFields('agents', { model: null, effort: null, runnerDefaults: next });
  return true;
}

/**
 * Turns one agent on or off, and saves it. Turning the default off moves the
 * default to another agent that is on and ready; with none, the default stays
 * and the hire panel asks the user to set one up. Turning one on while the default
 * is off makes it the default.
 */
export function setRunnerEnabled(
  cfg: Config,
  id: RunnerChoice,
  on: boolean,
  runners: Record<RunnerChoice, RunnerHealth>,
): RunnerSettings {
  const before = enabledRunners(cfg);
  const enabled = RUNNER_CHOICES.filter((r) => (r === id ? on : before.includes(r)));
  let runner = resolveRunnerChoice(cfg);
  if (!enabled.includes(runner)) {
    runner = on ? id : (hireableRunners(enabled, runners)[0] ?? runner);
  }
  save(cfg, runner, enabled);
  return runnerSettings(cfg);
}

/** Makes an agent the default for new hires, turning it on: onboarding sets up the agent the user picked. */
export function chooseRunner(cfg: Config, id: RunnerChoice): RunnerSettings {
  const before = enabledRunners(cfg);
  const enabled = RUNNER_CHOICES.filter((r) => r === id || before.includes(r));
  save(cfg, id, enabled, true);
  return runnerSettings(cfg);
}

/**
 * An office from before the enabled list has none saved: once every agent has
 * been checked, turn on the ones that passed, and the default, so nothing
 * The user used goes missing. Returns whether it set the list.
 */
export function adoptEnabledRunners(cfg: Config, runners: Record<RunnerChoice, RunnerHealth>): boolean {
  if (Array.isArray(cfg.agents.enabledRunners)) return false;
  if (RUNNER_CHOICES.some((id) => runners[id].status === 'checking')) return false;
  const runner = resolveRunnerChoice(cfg);
  const enabled = RUNNER_CHOICES.filter((id) => id === runner || runners[id].status === 'ok');
  cfg.agents.enabledRunners = enabled;
  saveConfigFields('agents', { enabledRunners: enabled });
  return true;
}

function save(cfg: Config, runner: RunnerChoice, enabled: RunnerChoice[], pick = false): void {
  const changed = pick || resolveRunnerChoice(cfg) !== runner;
  cfg.agents.enabledRunners = enabled;
  if (changed) cfg.agents.runnerMode = runner;
  saveConfigFields('agents', changed ? { enabledRunners: enabled, runnerMode: runner } : { enabledRunners: enabled });
}
