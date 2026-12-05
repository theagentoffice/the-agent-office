/**
 * Prompts and answers with no desk: a runner started in a scratch folder,
 * asked, read until each turn ends, then thrown away.
 *
 * It never waits on a person. A permission request is refused and a question
 * form is dismissed the moment it arrives, so a model that tries to use a
 * tool just carries on without it. `oneShot` asks once, for small jobs such
 * as suggesting the details of an office from a one-line idea; a session
 * keeps the conversation for jobs that take a few turns, such as designing
 * the office itself.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { type Config } from '../config.js';
import { runnerDefault } from './runner-settings.js';
import { runnerLabel, type PermissionLevel, type RunnerMode } from '../protocol.js';
import { runnerFor } from './make-runner.js';
import { explainRunnerError, type AgentRunner, type PromptFile, type RunnerOptions } from './runner.js';

export interface OneShotOptions {
  /** How long to wait for the whole answer. */
  timeoutMs?: number;
  /** A test seam: what makes the runner. */
  make?: (mode: RunnerMode, opts: RunnerOptions) => AgentRunner;
}

/** A picture sent with a one-off prompt, written into its scratch folder and attached as a worker's upload is. */
export interface OneShotFile {
  name: string;
  mimeType: string;
  data: Buffer;
}

export interface SessionOptions extends OneShotOptions {
  /** Leave a field out for the one in Settings, which belongs to the runner in Settings only. */
  model?: string | null;
  effort?: string | null;
  /** `ask` reads only; `standard` may also write files in its own folder. */
  permission?: PermissionLevel;
  /** Carry on an earlier session: its folder, kept when it closed, and its chat. */
  resume?: { workdir: string; chatId: string };
}

/** What the model did, as it happens: text as it streams, a tool as it starts, or a request it was refused. */
export type SessionActivity = { kind: 'text'; text: string } | { kind: 'tool'; line: string } | { kind: 'refused'; line: string };

/** A conversation with a runner nobody sees. */
export interface HeadlessSession {
  /** Its scratch folder, removed on close unless kept. */
  readonly workdir: string;
  /** The runner's chat, to resume it by, once the runner has said it. */
  readonly chatId: string | null;
  /** Sends a turn, with any files, and resolves with what the model said in it. */
  ask(prompt: string, files?: PromptFile[]): Promise<string>;
  onActivity(listener: (activity: SessionActivity) => void): void;
  /** Stops the runner, ending a turn in flight, and removes the folder, unless `keepFolder` so it can be resumed. */
  close(opts?: { keepFolder?: boolean }): Promise<void>;
}

export const ONE_SHOT_TIMEOUT_MS = 90_000;
const SCRATCH_PREFIX = 'agent-office-one-shot-';

/** Removes a scratch folder a session kept, and only a scratch folder: never anything else a path might point at. */
export function removeScratch(dir: string): void {
  const full = resolve(dir);
  if (dirname(full) !== resolve(tmpdir()) || !basename(full).startsWith(SCRATCH_PREFIX)) return;
  rmSync(full, { recursive: true, force: true });
}

export async function openSession(cfg: Config, mode: RunnerMode, options: SessionOptions = {}): Promise<HeadlessSession> {
  const timeoutMs = options.timeoutMs ?? ONE_SHOT_TIMEOUT_MS;
  const make = options.make ?? runnerFor;
  const resume = options.resume ?? null;
  let dir: string;
  if (resume) {
    dir = resume.workdir;
    mkdirSync(dir, { recursive: true });
  } else {
    dir = mkdtempSync(join(tmpdir(), SCRATCH_PREFIX));
  }
  const own = runnerDefault(cfg, mode);
  const runner = make(mode, {
    worktreePath: dir,
    chatId: resume?.chatId ?? null,
    model: options.model !== undefined ? options.model : own.model,
    effort: options.effort !== undefined ? options.effort : own.effort,
    permission: options.permission ?? 'ask',
    readOnlyRepo: null,
    mcpServers: () => [],
  });

  /** The turn in flight: what it has said so far, and how it ends. */
  let turn: { text: string; resolve: (text: string) => void; reject: (err: Error) => void } | null = null;
  const activity: Array<(activity: SessionActivity) => void> = [];
  const tell = (a: SessionActivity): void => {
    for (const l of activity) l(a);
  };
  let closed = false;
  const finish = (end: (t: NonNullable<typeof turn>) => void): void => {
    const t = turn;
    turn = null;
    if (t) end(t);
  };

  runner.onEvent((event) => {
    switch (event.kind) {
      case 'text_delta':
        if (turn) turn.text += event.text;
        tell({ kind: 'text', text: event.text });
        break;
      case 'tool_start': {
        const line = (event.plain || event.label).trim();
        if (line) tell({ kind: 'tool', line });
        break;
      }
      case 'permission_request':
        tell({ kind: 'refused', line: event.request.title });
        void runner.answerPermission(event.request.id, false).catch(() => undefined);
        break;
      case 'question_request':
        void runner.answerQuestion(event.request.id, null).catch(() => undefined);
        break;
      case 'turn_end':
        finish((t) => t.resolve(t.text || event.text || ''));
        break;
      case 'error':
        finish((t) => t.reject(new Error(explainRunnerError(mode, event.message))));
        break;
    }
  });

  const close = async (opts: { keepFolder?: boolean } = {}): Promise<void> => {
    if (closed) return;
    closed = true;
    finish((t) => t.reject(new Error('The session was closed.')));
    await runner.dispose().catch(() => undefined);
    // Only ever a scratch folder: a resumed session may be sitting in a worker's worktree.
    if (!opts.keepFolder) removeScratch(dir);
  };

  try {
    await runner.start();
  } catch (err) {
    // A resumed folder outlives a failed start, so it can be tried again.
    await close({ keepFolder: resume !== null });
    // Said the way a worker's error is, so "authentication required" reads as how to sign in.
    throw new Error(explainRunnerError(mode, (err as Error).message));
  }

  return {
    workdir: dir,
    get chatId() {
      return runner.chatId;
    },
    onActivity: (listener) => void activity.push(listener),
    close,
    async ask(prompt: string, files: PromptFile[] = []): Promise<string> {
      if (closed) throw new Error('The session was closed.');
      if (turn) throw new Error('A turn is already in flight.');
      let timer: NodeJS.Timeout | null = null;
      const answer = new Promise<string>((resolve, reject) => {
        turn = { text: '', resolve, reject };
        timer = setTimeout(() => {
          finish((t) => t.reject(new Error(`${runnerLabel(mode)} did not answer within ${Math.round(timeoutMs / 1000)} seconds.`)));
          void runner.cancel().catch(() => undefined);
        }, timeoutMs);
      });
      // If prompt() itself throws, the rejection below is never awaited; mark it handled.
      answer.catch(() => undefined);
      try {
        await runner.prompt(prompt, files);
        return await answer;
      } catch (err) {
        finish(() => undefined);
        throw err;
      } finally {
        if (timer) clearTimeout(timer);
      }
    },
  };
}

export async function oneShot(cfg: Config, mode: RunnerMode, prompt: string, options: OneShotOptions & { files?: OneShotFile[] } = {}): Promise<string> {
  const session = await openSession(cfg, mode, options);
  try {
    // Into the scratch folder, which goes with the session.
    const files = (options.files ?? []).map((f) => {
      const path = join(session.workdir, basename(f.name));
      writeFileSync(path, f.data);
      return { name: f.name, mimeType: f.mimeType, path };
    });
    return await session.ask(prompt, files);
  } finally {
    await session.close();
  }
}
