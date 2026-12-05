import type { AutomationStore, OutboxEntry } from '../db/repositories.js';
import { isTestFile, sha256 } from './verify.js';

export type OpenIssue = { key: string; url: string; body: string };

/** The tracker calls the outbox needs. Each throws when the tracker can't answer. */
export interface IssueTracker {
  createIssue(repo: string, issue: { title: string; body: string; labels: string[] }): Promise<{ key: string; url: string; missingLabels: string[] }>;
  /**
   * The issue whose body carries this marker, or null only when a consistent
   * read (the issue list back to `since`, not search, whose index lags) proves
   * there is none. Throws whenever it can't be sure.
   */
  findByMarker(repo: string, marker: string, since: string): Promise<{ key: string; url: string } | null>;
  /** Open issues any office's QA filed, by their marker, whichever finding it is. */
  openIssues(repo: string): Promise<OpenIssue[]>;
}

/** The hidden line every automated issue carries, searchable on GitHub. */
export function outboxMarker(fingerprint: string): string {
  return `agent-office-finding-${sha256(fingerprint).slice(0, 16)}`;
}

export function markerComment(marker: string): string {
  return `<!-- ${marker} -->`;
}

/**
 * The block a failing test is in: its file, without line and column, and its
 * top-level describe, or the test itself when it has none. Tests failing
 * together in one block, or again after the file's lines moved, are one bug.
 * A name with no test file in it is a group of its own.
 */
export function testGroup(test: string): string {
  const parts = test.split(' › ').map((p) => p.trim());
  const at = parts.findIndex((p) => !/\s/.test(p) && isTestFile(p.replace(/:\d+(?::\d+)?$/, '')));
  if (at < 0) return test.replace(/\s+/g, ' ').trim();
  return [parts[at]!.replace(/:\d+(?::\d+)?$/, ''), ...parts.slice(at + 1, at + 2)].join(' › ');
}

/** The test an automated issue's body names on its Repro line, or null. */
function reproTest(body: string): string | null {
  return /^\*\*Repro:\*\* `([^`]+)`/m.exec(body)?.[1] ?? null;
}

export type FlushResult = {
  fingerprint: string;
  state: OutboxEntry['state'];
  issueKey: string | null;
  note: string;
  /** Linked to an open issue already filed for the same block, rather than filed. */
  linked?: true;
};

/**
 * At most one issue per finding. The entry is marked `posting` before the
 * POST goes out, so after a crash, a timeout or an answer that never came,
 * the next flush looks for the marker before posting again, with a read that
 * can prove a miss. When it can't say, the entry stays `uncertain` and goes
 * to the user rather than risking a second issue.
 *
 * A finding whose block already has an open QA issue, filed by this office
 * or another, is linked to it rather than filed again.
 */
export class IssueOutbox {
  constructor(
    private readonly store: AutomationStore,
    private readonly tracker: IssueTracker,
    /** Asked right before each POST: the toggle, Pause and Stop may have changed. */
    private readonly allowed: (entry: OutboxEntry) => { ok: boolean; reason: string },
  ) {}

  async flush(): Promise<FlushResult[]> {
    const results: FlushResult[] = [];
    // Each repo's open issues are read once, and what this flush files joins them.
    const open = new Map<string, Promise<OpenIssue[]>>();
    for (const entry of this.store.unsettledOutbox()) results.push(await this.flushOne(entry, open));
    return results;
  }

  private async flushOne(entry: OutboxEntry, openIn: Map<string, Promise<OpenIssue[]>>): Promise<FlushResult> {
    const done = (key: string, url: string, note: string): FlushResult => {
      this.store.updateOutbox(entry.fingerprint, { state: 'done', issueKey: key, issueUrl: url, lastError: null });
      return { fingerprint: entry.fingerprint, state: 'done', issueKey: key, note };
    };

    if (entry.state === 'posting' || entry.state === 'uncertain') {
      let found: { key: string; url: string } | null;
      try {
        found = await this.tracker.findByMarker(entry.repo, entry.marker, entry.createdAt);
      } catch (err) {
        const note = `Couldn't tell whether the issue was filed: ${(err as Error).message}`;
        this.store.updateOutbox(entry.fingerprint, { state: 'uncertain', lastError: note });
        return { fingerprint: entry.fingerprint, state: 'uncertain', issueKey: null, note };
      }
      if (found) return done(found.key, found.url, 'Found the issue an earlier attempt filed.');
    }

    const allowed = this.allowed(entry);
    if (!allowed.ok) return { fingerprint: entry.fingerprint, state: entry.state, issueKey: null, note: allowed.reason };

    let open: OpenIssue[];
    try {
      if (!openIn.has(entry.repo)) openIn.set(entry.repo, this.tracker.openIssues(entry.repo));
      open = await openIn.get(entry.repo)!;
    } catch (err) {
      // Without the list, a second issue for the same bug can't be ruled out.
      const note = `Couldn't read the open issues to check it isn't filed already: ${(err as Error).message}`;
      this.store.updateOutbox(entry.fingerprint, { lastError: note });
      return { fingerprint: entry.fingerprint, state: entry.state, issueKey: null, note };
    }
    const test = reproTest(entry.body);
    const group = test === null ? null : testGroup(test);
    const same = group === null ? undefined : open.find((i) => {
      const t = reproTest(i.body);
      return t !== null && testGroup(t) === group;
    });
    if (same) return { ...done(same.key, same.url, `Already on file as ${same.key}.`), linked: true };

    this.store.updateOutbox(entry.fingerprint, { state: 'posting' });
    try {
      const made = await this.tracker.createIssue(entry.repo, { title: entry.title, body: entry.body, labels: entry.labels });
      open.push({ key: made.key, url: made.url, body: entry.body });
      const missing = made.missingLabels.length ? ` The repo has no ${made.missingLabels.map((l) => `"${l}"`).join(', ')} label, so it was left off.` : '';
      return done(made.key, made.url, `Filed ${made.key}.${missing}`);
    } catch (err) {
      // The POST may or may not have landed; the next flush searches before it posts again.
      const note = `Filing failed or didn't answer: ${(err as Error).message}`;
      this.store.updateOutbox(entry.fingerprint, { state: 'uncertain', lastError: note });
      return { fingerprint: entry.fingerprint, state: 'uncertain', issueKey: null, note };
    }
  }
}
