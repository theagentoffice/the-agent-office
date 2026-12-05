import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { CLAUDE_ACP } from './acp-runner.js';

export interface SignInState {
  /** A sign-in is waiting for the user to finish it in their browser. */
  running: boolean;
  /** The sign-in page, for when the browser did not open by itself. */
  url: string | null;
  /** Why the last sign-in did not work, if it did not. */
  error: string | null;
  /** What the sign-in said after a code was pasted, such as that the code was wrong. */
  note: string | null;
  /** The same sign-in, to run in a terminal instead. */
  command: string;
}

/** How long a sign-in may wait for the user before it is given up. */
const WAIT_MS = 15 * 60_000;

/**
 * Signs Claude Code in from the office, so nobody needs a terminal or
 * `claude` on their PATH: the office's own copy of Claude Code runs
 * `auth login`, which opens Anthropic's sign-in page in the browser.
 *
 * When the page cannot hand the result back by itself, it shows a code to
 * paste; that comes in through `submitCode`. When the sign-in ends, either
 * way, `onFinished` runs so the office checks the CLI again.
 */
export class ClaudeSignIn {
  private proc: ChildProcess | null = null;
  private url: string | null = null;
  private error: string | null = null;
  private out = '';
  /** Where the output stood when the last code was sent, so `note` is only what came after. */
  private sentAt: number | null = null;
  /** Set by `cancel`, so stopping a sign-in on purpose is not reported as a failure. */
  private cancelled = false;

  constructor(
    private readonly onFinished: (error: string | null) => void,
    /** The sign-in to run: Claude Code's own, unless a test brings a stand-in. */
    private readonly command: string[] = [process.execPath, CLAUDE_ACP, '--cli', 'auth', 'login'],
  ) {}

  state(): SignInState {
    const note = this.sentAt === null ? null : lastLine(this.out.slice(this.sentAt)) || null;
    return { running: this.proc !== null, url: this.url, error: this.error, note, command: terminalCommand() };
  }

  /** Starts the sign-in, or returns the one already waiting. Resolves once its page link is known. */
  async start(): Promise<SignInState> {
    if (this.proc) return this.state();
    this.url = null;
    this.error = null;
    this.out = '';
    this.sentAt = null;
    this.cancelled = false;

    const [cmd, ...args] = this.command;
    const proc = spawn(cmd!, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, NODE_NO_WARNINGS: '1' },
    });
    this.proc = proc;
    const read = (chunk: Buffer): void => {
      this.out += chunk.toString();
      this.url ??= /https:\/\/\S+/.exec(this.out)?.[0] ?? null;
    };
    proc.stdout?.on('data', read);
    proc.stderr?.on('data', read);
    const giveUp = setTimeout(() => proc.kill(), WAIT_MS);
    giveUp.unref();

    proc.on('error', (err) => {
      clearTimeout(giveUp);
      if (this.proc === proc) this.proc = null;
      this.error = err.message;
      this.onFinished(this.error);
    });
    // 'close', not 'exit': by then its last words have been read, which the error is made of.
    proc.on('close', (code, signal) => {
      clearTimeout(giveUp);
      if (this.proc === proc) this.proc = null;
      // Cancelled or given up: not a failure worth showing. Claude Code exits with a code, not a signal, when stopped.
      this.error = code === 0 || signal || this.cancelled ? null : lastLine(this.out) || `Sign-in stopped (exit ${code}).`;
      this.onFinished(this.error);
    });

    // Wait a moment for the link, so the page can offer it if no browser opened.
    for (let i = 0; i < 40 && !this.url && this.proc === proc; i++) await new Promise((r) => setTimeout(r, 100));
    return this.state();
  }

  /** Passes on the code Anthropic's page showed, for a sign-in that asks for one. */
  submitCode(code: string): void {
    const clean = code.trim();
    if (!clean) throw new Error('Paste the code from the sign-in page.');
    if (!this.proc?.stdin) throw new Error('No sign-in is waiting. Start it again.');
    this.sentAt = this.out.length;
    this.proc.stdin.write(`${clean}\n`);
  }

  cancel(): void {
    if (!this.proc) return;
    this.cancelled = true;
    this.proc.kill();
  }
}

/** The sign-in for a terminal: the user's own `claude` if it is where the installer puts it, else the office's copy. */
export function terminalCommand(): string {
  if (existsSync(join(homedir(), '.local', 'bin', 'claude'))) return '~/.local/bin/claude auth login';
  return `node "${CLAUDE_ACP}" --cli auth login`;
}

function lastLine(text: string): string {
  return (
    text
      .split('\n')
      // The prompt has no line break after it, so what follows lands on its line: keep that part.
      .map((l) => l.replace(/^.*Paste code here if prompted >/, '').trim())
      // The sign-in link and its preamble are instructions, not news.
      .filter((l) => l && !/ExperimentalWarning|trace-warnings|Opening browser|If the browser didn't open|https?:\/\//.test(l))
      .at(-1) ?? ''
  );
}
