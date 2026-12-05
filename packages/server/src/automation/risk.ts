/**
 * How risky a worker's PR is, for Auto-merge (issue #654). The rules are the
 * repo's own, in POLICY_FILE, read from the base branch so a PR can't loosen
 * the rules it is judged by. Only a low-risk PR merges without a person.
 */

/** The repo's approval policy, at its root. */
export const POLICY_FILE = 'APPROVAL_POLICY.md';

/** Low risk is at most this many changed lines when the policy doesn't say. */
const DEFAULT_MAX_LINES = 300;

export interface RiskPolicy {
  /** Paths a PR touching is never merged without a person. */
  never: string[];
  /** Paths a PR touching needs a person. */
  high: string[];
  /** The most changed lines a low-risk PR has. */
  maxLines: number;
}

export interface ChangedFile {
  path: string;
  /** Lines added plus removed; 0 for a binary file. */
  lines: number;
}

export type RiskLevel = 'low' | 'high' | 'never';

export interface Risk {
  level: RiskLevel;
  /** Why, in plain words: what made it risky, or what it is when low. */
  reasons: string[];
}

/**
 * Reads the policy's Markdown: the first `code` on each bullet under a
 * "Never auto-merge" or "High risk" heading is a path pattern, and "at most
 * N changed lines" anywhere sets the size.
 */
export function parsePolicy(md: string): RiskPolicy {
  const policy: RiskPolicy = { never: [], high: [], maxLines: DEFAULT_MAX_LINES };
  let list: string[] | null = null;
  for (const line of md.split('\n')) {
    const heading = /^#+\s+(.*)$/.exec(line)?.[1]?.toLowerCase();
    if (heading !== undefined) {
      list = heading.startsWith('never auto-merge') ? policy.never : heading.startsWith('high risk') ? policy.high : null;
      continue;
    }
    const pattern = /^\s*[-*]\s+`([^`]+)`/.exec(line)?.[1];
    if (list && pattern) list.push(pattern);
  }
  const max = /at most (\d+) changed lines/i.exec(md)?.[1];
  if (max) policy.maxLines = Number(max);
  return policy;
}

/**
 * Whether a path matches a policy pattern. Ending in `/` is a folder and all
 * under it; with no `/` it is a file name anywhere; otherwise the whole path.
 * `*` stays within a folder and `**` crosses them.
 */
export function matchesPattern(pattern: string, path: string): boolean {
  if (pattern.endsWith('/')) return path.startsWith(pattern);
  const target = pattern.includes('/') ? path : path.slice(path.lastIndexOf('/') + 1);
  const source = pattern
    .replace(/[.+^${}()|[\]\\?]/g, '\\$&')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\0/g, '.*');
  return new RegExp(`^${source}$`).test(target);
}

const CODE_FILE = /\.(ts|tsx|js|jsx|mjs|cjs|sql|sh|py|go|rs|swift|kt|java|rb)$/i;
const TEST_FILE = /\.(test|spec)\.[^./]+$|(^|\/)(e2e|tests?|__tests__)\//i;

/** The package a path belongs to: `packages/<name>` in a monorepo, else the repo as a whole (''). */
function area(path: string): string {
  const parts = path.split('/');
  return parts[0] === 'packages' && parts.length > 2 ? `packages/${parts[1]}` : '';
}

/** A list of up to three paths, and how many more. */
function some(paths: string[]): string {
  const shown = paths.slice(0, 3).join(', ');
  return paths.length > 3 ? `${shown} and ${paths.length - 3} more` : shown;
}

/** Judges a PR's changed files against the policy. */
export function assessRisk(policy: RiskPolicy, files: ChangedFile[]): Risk {
  if (!files.length) return { level: 'high', reasons: ['no changed files were found'] };
  const paths = files.map((f) => f.path);

  const never = paths.filter((p) => p === POLICY_FILE || policy.never.some((pattern) => matchesPattern(pattern, p)));
  if (never.length) return { level: 'never', reasons: [`it changes ${some(never)}, which is never merged without a person`] };

  const reasons: string[] = [];
  const high = paths.filter((p) => policy.high.some((pattern) => matchesPattern(pattern, p)));
  if (high.length) reasons.push(`it changes ${some(high)}, which is high risk`);
  const lines = files.reduce((sum, f) => sum + f.lines, 0);
  if (lines > policy.maxLines) reasons.push(`${lines} lines changed, over the ${policy.maxLines} for low risk`);
  // A test only counts for code in its own package: one elsewhere doesn't cover the change.
  const tested = new Set(paths.filter((p) => TEST_FILE.test(p)).map(area));
  const code = paths.filter((p) => CODE_FILE.test(p) && !TEST_FILE.test(p));
  const untested = [...new Set(code.map(area))].filter((a) => !tested.has(a));
  if (untested.length) {
    const named = untested.filter(Boolean);
    reasons.push(named.length ? `code changed in ${some(named)} with no test changed there` : 'code changed with no test changed');
  }
  if (reasons.length) return { level: 'high', reasons };

  const size = `${files.length} file${files.length === 1 ? '' : 's'}, ${lines} line${lines === 1 ? '' : 's'}`;
  return { level: 'low', reasons: [code.length ? `${size}, with tests` : `${size}, no code`] };
}
