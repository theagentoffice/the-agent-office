import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { parseCoverage, serializeCoverage, type CoverageEntry } from './coverage-file.js';

const entry = (feature: string, journey: string, state: CoverageEntry['state'] = 'covered'): CoverageEntry => ({ feature, screen: '', role: '', journey, state, evidence: 'e', sha: null });

describe('the coverage file', () => {
  it('writes one journey per line, sorted, and reads back what it wrote', () => {
    const text = serializeCoverage({ mappedAt: 'abc', journeys: [entry('Import', 'csv'), entry('Export', 'pdf', 'blocked'), entry('Export', 'csv')] });
    const lines = text.split('\n').filter((l) => l.includes('"journey"'));
    assert.deepEqual(lines.map((l) => JSON.parse(l.trim().replace(/,$/, '')).journey), ['csv', 'pdf', 'csv']);
    assert.deepEqual(lines.map((l) => JSON.parse(l.trim().replace(/,$/, '')).feature), ['Export', 'Export', 'Import']);
    const back = parseCoverage(text);
    assert.equal(back?.mappedAt, 'abc');
    assert.equal(back?.journeys.length, 3);
    assert.equal(serializeCoverage(back!), text, 'writing what was read changes nothing');
  });

  it('refuses what is not this format, and skips journeys it cannot use', () => {
    assert.equal(parseCoverage('not json'), null);
    assert.equal(parseCoverage('{"version":2,"journeys":[]}'), null);
    const file = parseCoverage(JSON.stringify({ version: 1, journeys: [{ feature: 'A', journey: 'j', state: 'covered' }, { feature: 'A', journey: 'k', state: 'done' }, { journey: 'no feature', state: 'covered' }] }));
    assert.deepEqual(file?.journeys.map((j) => j.journey), ['j']);
    assert.equal(file?.mappedAt, null);
  });
});
