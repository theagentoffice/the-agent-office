import { accessSync, chmodSync, constants, existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { userInfo } from 'node:os';
import { basename, dirname, join } from 'node:path';
import type { TerminalFrame, TerminalState } from '../protocol.js';

/** The most output kept for each worker's shell, in characters, so a reopened panel shows what came before. */
export const TERMINAL_KEPT = 256 * 1024;

/** The parts of a node-pty terminal the office uses, so tests can pass a fake. */
export interface Pty {
  readonly process: string;
  onData(fn: (data: string) => void): unknown;
  onExit(fn: (e: { exitCode: number }) => void): unknown;
  write(data: string): void;
  resize(cols: number, rows: number): void;
  kill(signal?: string): void;
}

export type SpawnPty = (file: string, args: string[], opts: { cwd: string; cols: number; rows: number; env: Record<string, string> }) => Pty;

export interface TerminalDeps {
  /** The worker's own folder, or null when it has none (Pam, a notes-folder job) or is not in the office. */
  dir: (agentId: string) => string | null;
  /** node-pty's spawn unless a test passes its own, or a promise of one, loading as node-pty does. */
  spawn?: SpawnPty | Promise<SpawnPty>;
}

/** One window's hold on a worker's shell. */
export interface TerminalLink {
  write(data: string): void;
  resize(cols: number, rows: number): void;
  detach(): void;
}

interface Shell {
  pty: Pty;
  name: string;
  kept: string;
  listeners: Set<(frame: TerminalFrame) => void>;
}

/** Thrown when a worker has no folder of its own to start a shell in. */
export class NoTerminalError extends Error {}

/**
 * One shell per worker, started in the worker's own folder the first time its
 * terminal panel connects, and kept running while the panel is closed. Its
 * recent output is kept, so a reopened panel starts with it. A shell ends when
 * asked, when the worker leaves, or when the office does.
 */
export class Terminals {
  private shells = new Map<string, Shell>();
  /** Shells still starting, so a second window that connects meanwhile joins the same one rather than starting another. */
  private starting = new Map<string, Promise<Shell>>();

  constructor(private deps: TerminalDeps) {}

  /** Joins the worker's shell, starting one first when it has none, and sends `listener` what it kept and everything after. */
  async attach(agentId: string, listener: (frame: TerminalFrame) => void): Promise<TerminalLink> {
    const shell = this.shells.get(agentId) ?? (await this.startOnce(agentId));
    if (shell.kept) listener({ type: 'output', data: shell.kept });
    shell.listeners.add(listener);
    return {
      write: (data) => this.shells.get(agentId) === shell && shell.pty.write(data),
      resize: (cols, rows) => this.shells.get(agentId) === shell && shell.pty.resize(cols, rows),
      detach: () => shell.listeners.delete(listener),
    };
  }

  state(agentId: string): TerminalState {
    const shell = this.shells.get(agentId);
    if (!shell) return { open: false, busy: false };
    // node-pty names the terminal's foreground process: the shell itself, unless a command is running in it.
    return { open: true, busy: basename(shell.pty.process).replace(/^-/, '') !== shell.name };
  }

  /** Ends the worker's shell and whatever runs in it. False when it had none. */
  end(agentId: string): boolean {
    const shell = this.shells.get(agentId);
    if (!shell) return false;
    this.shells.delete(agentId);
    shell.pty.kill();
    for (const fn of shell.listeners) fn({ type: 'exit', code: 0 });
    return true;
  }

  endAll(): void {
    for (const id of [...this.shells.keys()]) this.end(id);
  }

  private startOnce(agentId: string): Promise<Shell> {
    let starting = this.starting.get(agentId);
    if (!starting) {
      starting = this.start(agentId).finally(() => this.starting.delete(agentId));
      this.starting.set(agentId, starting);
    }
    return starting;
  }

  private async start(agentId: string): Promise<Shell> {
    const spawn = await (this.deps.spawn ?? nodePty());
    // Asked after node-pty loads, so a worker who left meanwhile gets no shell nobody would end.
    const cwd = this.deps.dir(agentId);
    if (!cwd) throw new NoTerminalError('This worker has no folder of its own to open a terminal in.');
    const { file, args } = loginShell();
    const pty = spawn(file, args, { cwd, cols: 80, rows: 24, env: shellEnv() });
    const shell: Shell = { pty, name: basename(file).replace(/\.exe$/i, ''), kept: '', listeners: new Set() };
    this.shells.set(agentId, shell);
    pty.onData((data) => {
      shell.kept = (shell.kept + data).slice(-TERMINAL_KEPT);
      for (const fn of shell.listeners) fn({ type: 'output', data });
    });
    pty.onExit(({ exitCode }) => {
      if (this.shells.get(agentId) !== shell) return;
      this.shells.delete(agentId);
      for (const fn of shell.listeners) fn({ type: 'exit', code: exitCode });
    });
    return shell;
  }
}

/** The person's own shell, as a login shell so it has the PATH their Terminal has. */
function loginShell(): { file: string; args: string[] } {
  if (process.platform === 'win32') return { file: process.env.COMSPEC || 'powershell.exe', args: [] };
  return { file: process.env.SHELL || userInfo().shell || '/bin/zsh', args: ['-l'] };
}

/**
 * The office's environment, less its own settings (AGENT_OFFICE_*), which are
 * nothing to the person's commands, and the switch the desktop app runs the
 * office with, which would make Electron apps started from the shell run as Node.
 */
function shellEnv(): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined && k !== 'ELECTRON_RUN_AS_NODE' && !k.startsWith('AGENT_OFFICE_')) env[k] = v;
  return { ...env, TERM: 'xterm-256color', COLORTERM: 'truecolor' };
}

let loaded: Promise<SpawnPty> | null = null;

/**
 * node-pty, loaded on first use so an office without its native part still
 * starts. Its prebuilt spawn-helper can come without its execute bit, which
 * makes every spawn fail with "posix_spawnp failed", so that is set first.
 */
function nodePty(): Promise<SpawnPty> {
  loaded ??= (async () => {
    const root = dirname(createRequire(import.meta.url).resolve('node-pty/package.json'));
    for (const helper of [join(root, 'prebuilds', `${process.platform}-${process.arch}`, 'spawn-helper'), join(root, 'build', 'Release', 'spawn-helper')]) {
      if (!existsSync(helper)) continue;
      try {
        accessSync(helper, constants.X_OK);
      } catch {
        chmodSync(helper, 0o755);
      }
    }
    const pty = await import('node-pty');
    return (file, args, opts) => pty.spawn(file, args, { name: 'xterm-256color', ...opts });
  })();
  return loaded;
}
