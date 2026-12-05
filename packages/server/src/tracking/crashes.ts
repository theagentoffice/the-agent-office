import { appendFileSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { errorSignature, TRACKING_FRAME } from '../protocol.js';

/**
 * Crashes waiting to be counted. A crashed process cannot send anything, so it
 * leaves a line here, and the window sends app_crashed on its next launch. The
 * desktop app writes the same file. A line keeps the process, the time, the
 * error's first line and its top three function names. The file stays on this
 * machine: the first line is scrubbed into a signature when it is handed over,
 * and the function names never carry a path.
 */
export const CRASH_FILE = 'pending-crashes';
const PROCESSES = ['main', 'server'] as const;
export type CrashProcess = (typeof PROCESSES)[number];
const MAX_CRASHES = 20;
const MAX_LINE = 500;

export interface PendingCrash {
  process: CrashProcess;
  at: string;
  /** The error's scrubbed first line, and its fingerprint; null for a crash noted without an error. */
  signature: string | null;
  fingerprint: string | null;
  /** The top stack frames' function names, at most 3. */
  frames: string[];
}

/** The function names of the top three named stack frames: `at AgentManager.fail (/path/x.js:1:2)` is AgentManager.fail. */
export function stackFrames(stack: string | undefined): string[] {
  return (stack ?? '').split('\n').flatMap((line) => {
    const name = /^\s*at (?:async )?(?:new )?([^\s(]+) \(/.exec(line)?.[1];
    return name && TRACKING_FRAME.test(name) ? [name] : [];
  }).slice(0, 3);
}

function firstLine(error: unknown): string | null {
  if (error === undefined || error === null) return null;
  const text = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  return text.split('\n').find((line) => line.trim())?.trim().slice(0, MAX_LINE) ?? null;
}

/** Never throws: it runs while the process is going down. */
export function noteCrash(dir: string, process: CrashProcess, now = new Date(), error?: unknown): void {
  try {
    mkdirSync(dir, { recursive: true });
    const line = { process, at: now.toISOString(), error: firstLine(error), frames: stackFrames(error instanceof Error ? error.stack : undefined) };
    appendFileSync(join(dir, CRASH_FILE), `${JSON.stringify(line)}\n`);
  } catch {
    // Nothing to be done while crashing.
  }
}

/**
 * The crashes noted since the last call, oldest first, and forgets them. Each
 * error's first line becomes a signature with `known` removed exactly first;
 * with `known` null (the saved secrets could not be read) no signature is made.
 */
export function takeCrashes(dir: string, known: { names?: readonly string[]; secrets?: readonly string[] } | null = {}): PendingCrash[] {
  const file = join(dir, CRASH_FILE);
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
    rmSync(file, { force: true });
  } catch {
    return [];
  }
  const crashes: PendingCrash[] = [];
  for (const line of text.split('\n')) {
    try {
      const given = JSON.parse(line) as Record<string, unknown>;
      const process = PROCESSES.find((p) => p === given.process);
      const at = typeof given.at === 'string' ? new Date(given.at) : null;
      if (!process || !at || Number.isNaN(at.getTime())) continue;
      const signed = known && typeof given.error === 'string' && given.error ? errorSignature(given.error, known) : null;
      const frames = Array.isArray(given.frames)
        ? given.frames.filter((f): f is string => typeof f === 'string' && TRACKING_FRAME.test(f)).slice(0, 3)
        : [];
      crashes.push({ process, at: at.toISOString(), signature: signed?.template ?? null, fingerprint: signed?.fingerprint ?? null, frames });
    } catch {
      // A line cut short by the crash.
    }
  }
  return crashes.slice(-MAX_CRASHES);
}
