import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DEFAULT_LOOK, decodeDayMoments, type OfficeDay } from '@shared';
import { DAY_LENGTH, dayTemplate, isDayPrerender, isDayTitles, postText, progressText, setDayPrerender, setDayTitles, xPostUrl, yesterday } from './day.js';

/** In memory, as localStorage would keep it. */
function storage(): Storage {
  const m = new Map<string, string>();
  return { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => void m.set(k, v), removeItem: (k) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 } as Storage;
}

const START = new Date(2026, 9, 14);
const at = (h: number, m = 0): string => new Date(2026, 9, 14, h, m).toISOString();

const DAY: OfficeDay = {
  from: START.toISOString(),
  to: new Date(2026, 9, 15).toISOString(),
  events: [
    { kind: 'hire', workerId: 'a-bo', workerName: 'Bo', at: at(9) },
    { kind: 'hire', workerId: 'a-ada', workerName: 'Ada', at: at(9, 30) },
    { kind: 'question', workerId: 'a-bo', workerName: 'Bo', at: at(10) },
    { kind: 'approval', workerId: 'a-bo', workerName: 'Bo', at: at(10, 2) },
    { kind: 'pr', workerId: 'a-ada', workerName: 'Ada', at: at(11) },
    { kind: 'done', workerId: 'a-ada', workerName: 'Ada', at: at(12), title: 'Add dark mode' },
    { kind: 'done', workerId: null, workerName: '', at: at(13), title: 'Old ticket' },
    { kind: 'done', workerId: 'a-ada', workerName: 'Ada', at: at(17, 45) },
  ],
  workers: [
    { id: 'a-bo', name: 'Bo', look: null },
    { id: 'a-ada', name: 'Frontend Engineer - Ada', look: { ...DEFAULT_LOOK, hair: 'bun' } },
  ],
};

describe('Your day', () => {
  it('covers yesterday, the local calendar day', () => {
    const day = yesterday(new Date(2026, 9, 15, 8, 30));
    assert.equal(day.date, '2026-10-14');
    assert.equal(day.from, new Date(2026, 9, 14).toISOString());
    assert.equal(day.to, new Date(2026, 9, 15).toISOString());
    // Just after midnight, yesterday is still the day before.
    assert.equal(yesterday(new Date(2026, 9, 15, 0, 1)).date, '2026-10-14');
    assert.equal(yesterday(new Date(2026, 0, 1, 12)).date, '2025-12-31');
  });

  it('asks the stage for the day with its counts, top worker and moments, in seconds since midnight', () => {
    const { query, totals } = dayTemplate(DAY, { date: '2026-10-14', start: START, theme: 'garage', code: 'AB12CD34', titles: false });
    assert.deepEqual(totals, { workers: 2, tickets: 3, prs: 1, top: 'Frontend Engineer - Ada' });
    const q = new URLSearchParams(query);
    assert.equal(q.get('theme'), 'garage');
    assert.equal(q.get('recap'), 'day');
    assert.equal(q.get('len'), String(DAY_LENGTH));
    assert.equal(q.get('date'), '2026-10-14');
    assert.equal(q.get('ref'), 'AB12CD34');
    assert.deepEqual(JSON.parse(q.get('look') ?? ''), { ...DEFAULT_LOOK, hair: 'bun' });
    // Ada, the top worker, is 0; Bo is next; the ticket nobody is left for has no worker.
    assert.deepEqual(decodeDayMoments(q.get('ev')).map((m) => [m.kind, m.worker, m.at]), [
      ['hire', 1, 9 * 3600],
      ['hire', 0, 9.5 * 3600],
      ['question', 1, 10 * 3600],
      ['approval', 1, 10 * 3600 + 120],
      ['pr', 0, 11 * 3600],
      ['done', 0, 12 * 3600],
      ['done', null, 13 * 3600],
      ['done', 0, 17.75 * 3600],
    ]);
    assert.deepEqual(JSON.parse(q.get('crew') ?? ''), [DEFAULT_LOOK]);
  });

  it('is private by default: titles go to the stage only when opted in to', () => {
    const without = dayTemplate(DAY, { date: '2026-10-14', start: START, theme: 'office', code: null, titles: false }).query;
    assert.equal(without.includes('dark'), false);
    assert.equal(new URLSearchParams(without).has('titles'), false);
    const opted = new URLSearchParams(dayTemplate(DAY, { date: '2026-10-14', start: START, theme: 'office', code: null, titles: true }).query);
    assert.deepEqual(JSON.parse(opted.get('titles') ?? ''), ['Add dark mode', 'Old ticket', '']);
  });

  it('keeps a quiet day quiet', () => {
    const { query, totals } = dayTemplate({ ...DAY, events: [], workers: [] }, { date: '2026-10-14', start: START, theme: 'office', code: null, titles: false });
    assert.deepEqual(totals, { workers: 0, tickets: 0, prs: 0, top: null });
    assert.equal(new URLSearchParams(query).get('ev'), '');
  });

  it('writes the post with the invite link, ready for X', () => {
    const link = 'https://theagentoffice.app/signup?ref=AB12CD34&v=2';
    const text = postText({ workers: 2, tickets: 3, prs: 1, top: 'Ada' }, link);
    assert.equal(text, `My day in The Agent Office: 3 tickets done and 1 PR opened. Get your own office of AI coding agents: ${link}`);
    assert.equal(postText({ workers: 0, tickets: 0, prs: 0, top: null }, link).startsWith('My day in The Agent Office. '), true);
    assert.equal(new URL(xPostUrl(text)).searchParams.get('text'), text);
  });

  it('says why a render is going slowly', () => {
    assert.equal(progressText({ progress: 0.42, waiting: null }), 'Making your day… 42%');
    assert.equal(progressText({ progress: 0.5, waiting: 'battery' }), 'Making your day slowly while your Mac is on battery… 50%');
    assert.equal(progressText({ progress: 1, waiting: 'workers' }), 'Making your day slowly while your workers work… 100%');
    assert.equal(progressText({ progress: 0, waiting: 'power' }), 'Waiting until your Mac is plugged in… 0%');
  });

  it('pre-renders and shows titles only once turned on', () => {
    const s = storage();
    assert.equal(isDayPrerender(s), false);
    assert.equal(isDayTitles(s), false);
    setDayPrerender(true, s);
    setDayTitles(true, s);
    assert.equal(isDayPrerender(s), true);
    assert.equal(isDayTitles(s), true);
  });
});
