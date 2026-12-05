import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { promisify } from 'node:util';
import type { RunnerMode } from '../protocol.js';
import { truncate } from './events.js';

const run = promisify(execFile);

/** One command a worker's CLI has running, as `ps` sees it. */
export interface RunningCommand {
  /** As it would have been typed, e.g. `git push origin HEAD`. */
  command: string;
  seconds: number;
  /** Everything under it added together, so a hook doing the real work counts. */
  cpu: number;
}

export interface PsRow {
  pid: number;
  ppid: number;
  seconds: number;
  cpu: number;
  command: string;
}

/** A process on its way out, which `ps` shows by its name in brackets, e.g. `(zsh)`. */
const EXITING = /^\(.*\)$/;

/** How the CLI wraps every shell command it runs: `zsh -c …`, or Codex's `zsh -lc …`. */
const TOOL_SHELL = /^(?:\S*\/)?(?:zsh|bash|sh) -l?c /;

/** Where a runner's CLI sits below the process the office starts, and how it runs a command. */
export interface CliShape {
  /** The CLI's own program, which the office's process starts, maybe through a wrapper of its own. */
  program: string;
  /**
   * It runs a simple command with nothing in between: the shell replaces
   * itself with the command, so the command is the CLI's own child.
   */
  bare?: boolean;
}

/**
 * The runners whose shells are not the office process's own children. Cursor's
 * `agent acp` is the CLI itself. Claude Code's adapter starts `claude`;
 * Copilot's loader starts the `copilot` binary; Codex's adapter starts
 * `node codex.js app-server`, which starts the `codex` binary.
 */
export const CLI_SHAPES: Partial<Record<RunnerMode, CliShape>> = {
  claude: { program: 'claude' },
  copilot: { program: 'copilot', bare: true },
  codex: { program: 'codex', bare: true },
};

/** How far below the office's process the CLI is looked for. */
const CLI_DEPTH = 3;
/**
 * A bare child this close to the CLI's own start started with it: an MCP
 * server from the user's own CLI config, kept up all session, not a command.
 */
const STARTED_WITH_CLI_S = 5;

/**
 * What a worker's CLI is running right now.
 *
 * Each shell command the CLI runs gets a `-c` shell of its own, so the
 * commands are those shells and what they started. Anything else below the
 * CLI is an MCP server it keeps up for the whole session, which is not work
 * in progress, except under a CLI whose shells replace themselves with the
 * command they run.
 *
 * `shape` is for a pid that is an ACP adapter rather than the CLI, from
 * CLI_SHAPES.
 */
export async function runningCommands(pid: number, shape?: CliShape): Promise<RunningCommand[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,etime=,%cpu=,command='], {
    // A decimal comma would not parse.
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 16 * 1024 * 1024,
  });
  return commandsUnder(parsePs(stdout), pid, shape);
}

export function parsePs(text: string): PsRow[] {
  const rows: PsRow[] = [];
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s+(\d+)\s+(\S+)\s+([\d.]+)\s+(.+)$/.exec(line);
    if (!m) continue;
    rows.push({
      pid: Number(m[1]),
      ppid: Number(m[2]),
      seconds: etimeSeconds(m[3] ?? ''),
      cpu: Number(m[4]),
      command: (m[5] ?? '').trim(),
    });
  }
  return rows;
}

export function commandsUnder(rows: PsRow[], pid: number, shape?: CliShape): RunningCommand[] {
  const children = new Map<number, PsRow[]>();
  for (const row of rows) {
    const siblings = children.get(row.ppid);
    if (siblings) siblings.push(row);
    else children.set(row.ppid, [row]);
  }
  const seen = new Set<number>();
  const tree = (row: PsRow): PsRow[] => {
    if (seen.has(row.pid)) return [];
    seen.add(row.pid);
    return [row, ...(children.get(row.pid) ?? []).flatMap(tree)];
  };

  const cli = shape ? findCli(children, pid, shape.program) : null;
  const below = children.get(cli?.pid ?? pid) ?? [];
  const cpu = (row: PsRow): number => Math.round(tree(row).reduce((sum, r) => sum + r.cpu, 0));
  const shells = below
    .filter((shell) => TOOL_SHELL.test(shell.command))
    .map((shell) => {
      const first = children.get(shell.pid)?.find((row) => !EXITING.test(row.command));
      return { command: first ? typed(first.command) : 'a shell command', seconds: shell.seconds, cpu: cpu(shell) };
    });
  const bare =
    cli && shape?.bare
      ? below
          .filter((row) => !TOOL_SHELL.test(row.command) && !EXITING.test(row.command) && row.seconds < cli.seconds - STARTED_WITH_CLI_S)
          .map((row) => ({ command: typed(row.command), seconds: row.seconds, cpu: cpu(row) }))
      : [];
  return [...shells, ...bare];
}

/** The CLI's own process below `pid`, found by its program's name, or null when it is not there. */
function findCli(children: Map<number, PsRow[]>, pid: number, program: string): PsRow | null {
  let level = children.get(pid) ?? [];
  for (let depth = 0; depth < CLI_DEPTH && level.length; depth++) {
    const cli = level.find((row) => basename(row.command.split(' ')[0] ?? '') === program);
    if (cli) return cli;
    level = level.filter((row) => !TOOL_SHELL.test(row.command)).flatMap((row) => children.get(row.pid) ?? []);
  }
  return null;
}

/** Every process below `pid`, deepest first, so a parent never restarts a child already killed. */
export function descendantsOf(rows: PsRow[], pid: number): number[] {
  const out: number[] = [];
  const walk = (parent: number) => {
    for (const row of rows) {
      if (row.ppid !== parent || out.includes(row.pid) || row.pid === pid) continue;
      walk(row.pid);
      out.push(row.pid);
    }
  };
  walk(pid);
  return out;
}

/** The command line a process runs, as `ps` shows it, or null when it is gone. */
export async function commandOf(pid: number): Promise<string | null> {
  const { stdout } = await run('ps', ['-o', 'command=', '-p', String(pid)]).catch(() => ({ stdout: '' }));
  return stdout.trim() || null;
}

/**
 * Kills a process and everything it started, for automation's Stop now. A
 * process already gone is fine. With `expect`, nothing is signalled unless
 * the pid still runs that command line, so a pid the OS has since handed to
 * another process is left alone. Returns the pids it signalled.
 */
export async function killTree(pid: number, signal: NodeJS.Signals = 'SIGTERM', expect?: string): Promise<number[]> {
  const { stdout } = await run('ps', ['-A', '-o', 'pid=,ppid=,etime=,%cpu=,command='], {
    env: { ...process.env, LC_ALL: 'C' },
    maxBuffer: 16 * 1024 * 1024,
  });
  const rows = parsePs(stdout);
  if (expect !== undefined && rows.find((r) => r.pid === pid)?.command !== expect) return [];
  const pids = [...descendantsOf(rows, pid), pid];
  for (const p of pids) {
    try {
      process.kill(p, signal);
    } catch {
      // Already gone.
    }
  }
  return pids;
}

/** "`git push origin HEAD` has been running for 3m 10s and is busy (87% CPU)". */
export function describeCommand(c: RunningCommand): string {
  const state = c.cpu > 0 ? `is busy (${c.cpu}% CPU)` : 'is using no CPU, so it may be waiting on the network or for input';
  return `\`${c.command}\` has been running for ${duration(c.seconds)} and ${state}`;
}

function duration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ${seconds % 60}s`;
  return `${Math.floor(minutes / 60)}h ${minutes % 60}m`;
}

/** `ps` elapsed time, `[[dd-]hh:]mm:ss`. */
function etimeSeconds(etime: string): number {
  const [days, clock] = etime.includes('-') ? etime.split('-') : ['0', etime];
  const [s = 0, m = 0, h = 0] = (clock ?? '').split(':').map(Number).reverse();
  return Number(days) * 86_400 + h * 3_600 + m * 60 + s;
}

/** `/Library/Developer/CommandLineTools/usr/bin/git push` reads as `git push`. */
function typed(command: string): string {
  const [program = '', ...args] = command.split(' ');
  return truncate([basename(program), ...args].join(' '), 80);
}
