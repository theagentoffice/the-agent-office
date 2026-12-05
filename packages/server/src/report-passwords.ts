/**
 * Issue report passwords the user entered in the office (issue #687), kept on
 * this computer only until each report expires, so a worker can open the
 * report again after a restart without asking.
 *
 * Locked with the desktop app's keychain cipher (secrets.ts) and written
 * sealed to a 0600 file; where there is no keychain (a browser-only office or
 * the sandbox), kept in memory only. Never in the database, chat or logs.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { STATE_DIR } from './config.js';
import { officeCipher, type SecretCipher } from './secrets.js';

interface Saved {
  sealed: string;
  /** When the report expires, in ms. */
  expiresAt: number;
}

export class ReportPasswords {
  private saved: Record<string, Saved>;
  /** Where there is no keychain to seal with, or it failed: this run only. */
  private memory = new Map<string, { password: string; expiresAt: number }>();

  constructor(
    private readonly cipher: SecretCipher | null,
    private readonly file: string | null,
    private readonly now: () => number = Date.now,
  ) {
    this.saved = file ? read(file) : {};
    this.prune();
  }

  /** The password saved for a report, or null when there is none or it has expired. */
  async get(id: string): Promise<string | null> {
    this.prune();
    const kept = this.memory.get(id);
    if (kept) return kept.password;
    const saved = this.saved[id];
    if (!saved || !this.cipher) return null;
    try {
      return await this.cipher.decrypt(saved.sealed);
    } catch {
      return null;
    }
  }

  /** Keeps a password that opened its report until the report expires, sealed when the keychain can, else in memory. */
  async save(id: string, password: string, expiresAt: number): Promise<void> {
    if (this.cipher && this.file) {
      try {
        this.saved = { ...this.live(), [id]: { sealed: await this.cipher.encrypt(password), expiresAt } };
        this.write();
        return;
      } catch {
        // The keychain didn't answer: this run still has it.
      }
    }
    this.memory.set(id, { password, expiresAt });
  }

  /** Drops the passwords of reports that have expired, from memory and from the file. */
  prune(): void {
    for (const [key, kept] of this.memory) if (kept.expiresAt <= this.now()) this.memory.delete(key);
    const live = this.live();
    if (Object.keys(live).length === Object.keys(this.saved).length) return;
    this.saved = live;
    try {
      this.write();
    } catch {
      // The disk said no: get() has dropped them already, and the next save writes the file again.
    }
  }

  private live(): Record<string, Saved> {
    return Object.fromEntries(Object.entries(this.saved).filter(([, s]) => s.expiresAt > this.now()));
  }

  private write(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true, mode: 0o700 });
    const next = `${this.file}.tmp`;
    writeFileSync(next, JSON.stringify({ reports: this.saved }, null, 2), { encoding: 'utf8', mode: 0o600 });
    renameSync(next, this.file);
  }
}

function read(file: string): Record<string, Saved> {
  if (!existsSync(file)) return {};
  try {
    const reports = (JSON.parse(readFileSync(file, 'utf8')) as { reports?: unknown }).reports;
    return reports && typeof reports === 'object' ? (reports as Record<string, Saved>) : {};
  } catch {
    return {};
  }
}

/** The office's: sealed with the desktop app's keychain in ~/.agent-office, or in memory without one. */
export function officeReportPasswords(env: NodeJS.ProcessEnv = process.env): ReportPasswords {
  const { cipher, persist } = officeCipher(env);
  const passwords = new ReportPasswords(persist ? cipher : null, persist && cipher ? join(STATE_DIR, 'report-passwords.json') : null);
  // A report can expire with nobody opening it: its password still leaves the file within the hour.
  setInterval(() => passwords.prune(), 60 * 60_000).unref();
  return passwords;
}
