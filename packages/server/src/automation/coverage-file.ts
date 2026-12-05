import type { CoverageRow, CoverageState } from '../protocol.js';

export const COVERAGE_FILE = '.agent-office/coverage.json';

export type CoverageEntry = Pick<CoverageRow, 'feature' | 'screen' | 'role' | 'journey' | 'state' | 'evidence' | 'sha'>;

export interface CoverageFile {
  mappedAt: string | null;
  journeys: CoverageEntry[];
}

const STATES: readonly CoverageState[] = ['covered', 'failing', 'blocked', 'not_tested'];

const key = (e: CoverageEntry) => [e.feature, e.screen, e.role, e.journey].join('\u0000');

/** One journey per line, sorted, so two PRs touching different journeys merge cleanly. */
export function serializeCoverage(file: CoverageFile): string {
  const journeys = [...file.journeys]
    .sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0))
    .map((e) => `    ${JSON.stringify({ feature: e.feature, screen: e.screen, role: e.role, journey: e.journey, state: e.state, evidence: e.evidence, sha: e.sha })}`);
  return [
    '{',
    '  "version": 1,',
    `  "mappedAt": ${JSON.stringify(file.mappedAt)},`,
    journeys.length ? `  "journeys": [\n${journeys.join(',\n')}\n  ]` : '  "journeys": []',
    '}',
    '',
  ].join('\n');
}

/** The map as the repo holds it, or null when the file is missing a part or is not this format. */
export function parseCoverage(text: string): CoverageFile | null {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    return null;
  }
  if (!data || typeof data !== 'object') return null;
  const { version, mappedAt, journeys } = data as Record<string, unknown>;
  if (version !== 1 || !Array.isArray(journeys)) return null;
  const text_ = (v: unknown) => (typeof v === 'string' ? v : '');
  const entries: CoverageEntry[] = [];
  for (const j of journeys) {
    if (!j || typeof j !== 'object') continue;
    const r = j as Record<string, unknown>;
    if (!text_(r.feature) || !text_(r.journey) || !STATES.includes(r.state as CoverageState)) continue;
    entries.push({
      feature: text_(r.feature), screen: text_(r.screen), role: text_(r.role), journey: text_(r.journey),
      state: r.state as CoverageState, evidence: text_(r.evidence), sha: typeof r.sha === 'string' ? r.sha : null,
    });
  }
  return { mappedAt: typeof mappedAt === 'string' && mappedAt ? mappedAt : null, journeys: entries };
}
