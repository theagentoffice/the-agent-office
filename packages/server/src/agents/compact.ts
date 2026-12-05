/**
 * Compacting a worker's context before it fills, at the percent set in
 * Settings. Claude Code and Codex are told the percent and compact by
 * themselves; for the rest, or when theirs did not fire, the office does it
 * at the end of a turn: with the session's own `compact` command when it has
 * one, else by asking the worker for a checkpoint and starting it a fresh
 * session on its brief and that checkpoint.
 */

import type { ContextUsage, RunnerMode } from '../protocol.js';

/** About this many characters make a token, for a CLI that reports no usage. */
export const CHARS_PER_TOKEN = 4;

/** The window assumed for a model the CLI says nothing about. */
const DEFAULT_WINDOW = 200_000;

/** How far past the percent an agent that compacts by itself may get before the office steps in. */
const NATIVE_SLACK = 10;

/** The context window of a model, by its name, for a CLI that does not report one. */
export function contextWindow(model: string | null | undefined): number {
  return /gemini|\b1m\b|\[1m\]/i.test(model ?? '') ? 1_000_000 : DEFAULT_WINDOW;
}

/** Whether the CLI behind a runner compacts at the percent by itself. */
export function compactsItself(mode: RunnerMode): boolean {
  return mode === 'claude' || mode === 'codex';
}

/** Whether a context this full is past the point the office compacts it. */
export function compactDue(context: ContextUsage | null | undefined, percent: number | null, mode: RunnerMode): boolean {
  if (!context || percent === null || context.size <= 0) return false;
  const at = compactsItself(mode) ? Math.min(percent + NATIVE_SLACK, 100) : percent;
  return (context.used / context.size) * 100 >= at;
}

/** Whether a context has come back under the percent, so the next crossing may compact again. */
export function belowCompact(context: ContextUsage | null | undefined, percent: number | null): boolean {
  return !context || percent === null || context.size <= 0 || (context.used / context.size) * 100 < percent;
}

const KEEP = 'the ticket requirements, the decisions made so far, and the work that remains';

/** Sent as a turn to a session that offers its own `compact` command. */
export const COMPACT_PROMPT = `/compact Keep ${KEEP}.`;

/** What a worker without one is asked before its session is replaced. */
export const CHECKPOINT_PROMPT = [
  'Your context is getting full, so the office is about to start you a fresh session. It will see your brief and what you write now, and nothing else of this conversation.',
  `Write yourself a checkpoint: ${KEEP}, with anything you would need to carry on, such as files you changed and commands that matter.`,
  'Do not use any tools or change any files. Reply with the checkpoint only.',
].join('\n\n');

const RESTART_NOTE = 'Your context was cleared to keep you sharp. Here is the checkpoint you wrote just before:';

/** The first turn of the fresh session: the worker's brief, when there was one, then its checkpoint. */
export function restartPrompt(brief: string | null, checkpoint: string): string {
  const note = `${RESTART_NOTE}\n\n${checkpoint.trim()}\n\nCarry on from there.`;
  return brief ? `${brief}\n\n---\n\n${note}` : note;
}

/** Whether a brief is one restartPrompt() wrote, which is never the ticket's own. */
export function isRestartPrompt(text: string): boolean {
  return text.includes(RESTART_NOTE);
}
