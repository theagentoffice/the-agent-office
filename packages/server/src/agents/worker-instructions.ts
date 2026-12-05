import { DEFAULT_CONFIG, saveConfigFields, type Config } from '../config.js';
import { WORKER_INSTRUCTIONS, type WorkerInstructions } from '../protocol.js';
import { DISCUSS_STEP, START_STEP, STEP_TAGS, unknownStepTags } from '../sources/work-source.js';

/** The house rules and both first steps, as Settings shows them. */
export function workerInstructions(cfg: Config): WorkerInstructions {
  return {
    houseRules: {
      text: cfg.agents.standingInstructions.join('\n'),
      default: DEFAULT_CONFIG.agents.standingInstructions.join('\n'),
      tags: [],
    },
    discuss: { text: cfg.agents.discussInstructions || DISCUSS_STEP, default: DISCUSS_STEP, tags: [...STEP_TAGS] },
    start: { text: cfg.agents.startInstructions || START_STEP, default: START_STEP, tags: [...STEP_TAGS] },
  };
}

/**
 * Saves one of them. Empty or missing text puts the default back. Text that
 * is the default is saved as none, so a later change to the default still
 * reaches it.
 */
export function saveWorkerInstruction(cfg: Config, id: string, text: unknown): WorkerInstructions {
  if (!(WORKER_INSTRUCTIONS as readonly string[]).includes(id)) throw new Error(`There is no worker instruction called ${id}.`);
  if (text !== undefined && text !== null && typeof text !== 'string') throw new Error('text must be a string.');
  const trimmed = (text ?? '').trim();

  if (id === 'houseRules') {
    const defaults = DEFAULT_CONFIG.agents.standingInstructions;
    const rules = trimmed.split('\n').map((s) => s.trim()).filter(Boolean);
    const own = rules.length && rules.join('\n') !== defaults.join('\n');
    cfg.agents.standingInstructions = own ? rules : [...defaults];
    saveConfigFields('agents', { standingInstructions: own ? rules : undefined });
    return workerInstructions(cfg);
  }

  const unknown = unknownStepTags(trimmed);
  if (unknown.length) {
    throw new Error(`${unknown.join(', ')} ${unknown.length > 1 ? 'are not tags' : 'is not a tag'} the office fills in. Use ${STEP_TAGS.join(' or ')}.`);
  }
  const fallback = id === 'discuss' ? DISCUSS_STEP : START_STEP;
  const saved = trimmed && trimmed !== fallback ? trimmed : undefined;
  if (id === 'discuss') {
    cfg.agents.discussInstructions = saved;
    saveConfigFields('agents', { discussInstructions: saved });
  } else {
    cfg.agents.startInstructions = saved;
    saveConfigFields('agents', { startInstructions: saved });
  }
  return workerInstructions(cfg);
}
