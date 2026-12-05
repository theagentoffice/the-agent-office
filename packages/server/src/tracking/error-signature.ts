import { execFileSync } from 'node:child_process';
import { release } from 'node:os';

// The signature itself, errorSignature() and knownNames(), is in protocol.ts,
// so the window makes error_shown's the same way. This is the server's part.

/** The exit code, signal, JSON-RPC code or HTTP status in an error, if it names one. */
export function errorCode(message: string): string | null {
  const found =
    /exit(?:ed)? with code (-?\d{1,6})\b/i.exec(message)
    ?? /\bsignal:? (SIG[A-Z]{2,8})\b/.exec(message)
    ?? /(?:^|[^\d])(-32[0-9]{3})\b/.exec(message)
    ?? /\b(?:status(?:[_\s]?code)?|HTTP(?:\/[\d.]+)?|API Error:?)\s*[:=]?\s*([1-5]\d\d)\b/i.exec(message);
  return found?.[1] ?? null;
}

/** A CLI's `--version` line cut to the version itself: `2.1.3 (Claude Code)` is 2.1.3. */
export function versionOf(line: string | null | undefined): string | null {
  return line?.match(/\d+\.\d+(?:\.\d+)?(?:[-+][0-9A-Za-z.]+)?/)?.[0].slice(0, 32) ?? null;
}

let os: string | null | undefined;

/** The macOS version, such as 15.4, or the kernel release elsewhere. Asked once. */
export function osVersion(): string | null {
  if (os === undefined) {
    try {
      os = process.platform === 'darwin'
        ? execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8', timeout: 2_000 }).trim()
        : release();
    } catch {
      os = null;
    }
  }
  return os;
}
