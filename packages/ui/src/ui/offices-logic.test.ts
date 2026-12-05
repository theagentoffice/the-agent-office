import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLAUDE_MODEL_MENU, type ModelMenu, type OfficeDetails, type OfficeGeneration, type OfficeSummary } from '@shared';
import {
  briefFrom, byline, finishedWatcher, installedFrom, galleryParams, generationText, showcaseBadge, PICKER_SHOWCASE, listingChip, needsThumbnail, newlyDone, normalizeTag,
  applyLog, buildClock, buildSteps, elapsed, failureKey, tokenNote,
  BUILD_NOTE, BUILD_TRADEOFF, DESIGNER_SETUP_KEY, defaultDesignerSetup, loadDesignerSetup, saveDesignerSetup,
  officeIdFromSearch, pngBase64, publishNote, splitOffices, toggleStyle, validateDetails, validatePrompt, visibleGenerations,
} from './offices-logic.js';

const details: OfficeDetails = { theme: 'Pirate ship', scene: '', people: '', decor: '', notes: '', style: 'cozy' };
const gen = (o: Partial<OfficeGeneration> = {}): OfficeGeneration => ({
  id: 'g1', officeId: null, startedAt: '2026-10-16T02:00:00Z', started: true, line: null, attempt: 2, state: 'running', errors: [], resultId: null, resumable: false, ...o,
});
const office = (o: Partial<OfficeSummary> = {}): OfficeSummary => ({
  id: 'o1', name: 'Ship', description: '', tags: [], base: 'office', source: { kind: 'generated' }, createdAt: '', updatedAt: '', hasThumbnail: false, listingId: null, ...o,
});

describe('office form', () => {
  it('needs a prompt and caps its length', () => {
    assert.ok(validatePrompt('  '));
    assert.ok(validatePrompt('x'.repeat(601)));
    assert.equal(validatePrompt('a cozy pirate ship'), null);
  });
  it('requires the theme only', () => {
    assert.deepEqual(Object.keys(validateDetails({ ...details, theme: ' ' })), ['theme']);
    assert.deepEqual(validateDetails(details), {});
    assert.deepEqual(Object.keys(validateDetails({ ...details, scene: 'x'.repeat(601) })), ['scene']);
  });
  it('trims the brief', () => {
    const b = briefFrom(' hi ', { ...details, theme: ' Pirates ' });
    assert.equal(b.prompt, 'hi');
    assert.equal(b.details.theme, 'Pirates');
  });
  it('toggles a style chip off when pressed again', () => {
    assert.equal(toggleStyle(null, 'retro'), 'retro');
    assert.equal(toggleStyle('retro', 'retro'), null);
    assert.equal(toggleStyle('retro', 'sleek'), 'sleek');
  });
});

describe('generation cards', () => {
  it('shows the attempt', () => {
    const t = generationText(gen());
    assert.equal(t.title, 'Building…');
    assert.equal(t.line, 'Attempt 2 of 3');
  });
  it('names the office being edited', () => {
    assert.equal(generationText(gen({ officeId: 'o1' }), 'Ship').title, 'Updating “Ship”…');
    assert.equal(generationText(gen({ state: 'failed' })).title, "Couldn't build");
    assert.equal(generationText(gen({ state: 'failed' })).line, "The designer couldn't finish it.");
  });
  it('offers to resume a build that was cut off', () => {
    const t = generationText(gen({ state: 'failed', resumable: true }));
    assert.equal(t.title, 'Cut off');
    assert.match(t.line, /Resume it to carry on/);
    assert.match(generationText(gen({ state: 'failed', resumable: true, officeId: 'o1' }), 'Ship').title, /Updating “Ship” was cut off/);
  });
  it('lists only unfinished generations', () => {
    assert.deepEqual(visibleGenerations([gen(), gen({ id: 'g2', state: 'done' }), gen({ id: 'g3', state: 'failed' })]).map((g) => g.id), ['g1', 'g3']);
  });
  it('finds finished ones once', () => {
    const done = gen({ state: 'done', resultId: 'o1' });
    assert.equal(newlyDone([done], new Set()).length, 1);
    assert.equal(newlyDone([done], new Set(['g1'])).length, 0);
  });
});

describe('finished generations', () => {
  const done = (id: string) => gen({ id, state: 'done', resultId: 'o-' + id });
  it('does not announce what the server already held when the list first loaded, even if an earlier update came first', () => {
    const watch = finishedWatcher();
    assert.deepEqual(watch({ officesLoaded: false, generations: [] }), []);
    assert.deepEqual(watch({ officesLoaded: true, generations: [done('g1')] }), []);
    assert.deepEqual(watch({ officesLoaded: true, generations: [done('g1')] }), []);
  });
  it('announces one that finishes afterwards, once', () => {
    const watch = finishedWatcher();
    watch({ officesLoaded: true, generations: [gen({ id: 'g2' })] });
    const now = [done('g2')];
    assert.deepEqual(watch({ officesLoaded: true, generations: now }).map((g) => g.id), ['g2']);
    assert.deepEqual(watch({ officesLoaded: true, generations: now }), []);
  });
});

describe('installed offices', () => {
  it('finds the office a listing was installed as', () => {
    const mine = office({ id: 'o2', source: { kind: 'installed', listingId: 'L1', creator: 'ada', installedAt: '' } });
    assert.equal(installedFrom([office(), mine], 'L1')?.id, 'o2');
    assert.equal(installedFrom([office(), mine], 'L2'), undefined);
    assert.equal(installedFrom([], 'L1'), undefined);
  });
});

describe('office cards', () => {
  it('chips published offices', () => {
    const s = new Map([['L1', 'public' as const]]);
    assert.equal(listingChip(office(), s), null);
    assert.equal(listingChip(office({ listingId: 'L1' }), s), 'Public');
    assert.equal(listingChip(office({ listingId: 'L2' }), s), 'In review');
  });
  it('credits the creator of an installed office', () => {
    assert.equal(byline(office()), null);
    assert.equal(byline(office({ source: { kind: 'installed', listingId: 'L', creator: 'ann', installedAt: '' } })), 'by @ann');
  });
  it('keeps installed offices apart from the user\'s own, in order', () => {
    const installed = (id: string) => office({ id, source: { kind: 'installed', listingId: id, creator: 'doge', installedAt: '' } });
    const ids = (list: OfficeSummary[]) => list.map((o) => o.id);
    const mixed = splitOffices([office({ id: 'a' }), installed('b'), office({ id: 'c' }), installed('d')]);
    assert.deepEqual(ids(mixed.own), ['a', 'c']);
    assert.deepEqual(ids(mixed.installed), ['b', 'd']);
    const own = splitOffices([office({ id: 'a' }), office({ id: 'b' })]);
    assert.deepEqual([ids(own.own), own.installed], [['a', 'b'], []]);
    const all = splitOffices([installed('a'), installed('b')]);
    assert.deepEqual([all.own, ids(all.installed)], [[], ['a', 'b']]);
  });
  it('asks for thumbnails once', () => {
    assert.equal(needsThumbnail([office(), office({ id: 'o2', hasThumbnail: true })], new Set()).length, 1);
    assert.equal(needsThumbnail([office()], new Set(['o1'])).length, 0);
  });
});

describe('showcase', () => {
  it('builds paging params', () => {
    assert.deepEqual(galleryParams({ sort: 'new', tag: ' #Pirate Ship ', page: 2 }), { p_sort: 'new', p_tag: 'pirate-ship', p_limit: 24, p_offset: 48 });
    assert.equal(galleryParams({ sort: 'trending', tag: '', page: 0 }).p_tag, null);
  });
  it('normalizes tags', () => {
    assert.equal(normalizeTag('  '), null);
    assert.equal(normalizeTag('Sci-Fi!'), 'sci-fi');
  });
  it('reads a deep link id', () => {
    const id = 'k3v9x0q2ab';
    assert.equal(officeIdFromSearch(`?office=${id}`), id);
    assert.equal(officeIdFromSearch('?office=../x'), null);
    assert.equal(officeIdFromSearch(''), null);
  });
  it('strips the data url prefix', () => {
    assert.equal(pngBase64('data:image/png;base64,AAAA'), 'AAAA');
    assert.equal(pngBase64('data:text/html;base64,AAAA'), null);
  });
  it('words the publish result', () => {
    assert.match(publishNote({ status: 'pending' }), /Submitted for review/);
    assert.match(publishNote({ status: 'rejected', reason: 'Off topic' }), /Off topic/);
  });
});

describe('build progress', () => {
  it('walks the steps as the designer starts, designs and is sent back', () => {
    const states = (g: { state: 'running' | 'done' | 'failed'; attempt: number; started: boolean }) => buildSteps(g).map((s) => s.state);
    assert.deepEqual(states({ state: 'running', attempt: 1, started: false }), ['now', 'todo', 'todo']);
    assert.deepEqual(states({ state: 'running', attempt: 1, started: true }), ['done', 'now', 'todo']);
    assert.deepEqual(states({ state: 'running', attempt: 2, started: true }), ['done', 'done', 'now', 'todo']);
    assert.match(buildSteps({ state: 'running', attempt: 2, started: true })[2]!.label, /try 2 of 3/);
    assert.deepEqual(states({ state: 'done', attempt: 1, started: false }), ['done', 'done', 'done']);
  });
  it('says how long it has been', () => {
    const t0 = Date.parse('2026-10-16T02:00:00Z');
    assert.equal(elapsed('2026-10-16T02:00:00Z', t0 + 45_000), '45 s');
    assert.equal(elapsed('2026-10-16T02:00:00Z', t0 + 185_000), '3 min 05 s');
    assert.equal(elapsed('2026-10-16T02:00:00Z', t0 - 5_000), '0 s');
  });
  it('names the runner whose tokens it uses', () => {
    assert.equal(tokenNote('Claude Code'), 'Runs on your Claude Code, using your own tokens.');
  });
  it('rebuilds the designer log from what is sent, and asks for all of it after a gap', () => {
    const e = (text: string) => ({ kind: 'said' as const, text, at: '2026-10-16T02:00:00Z' });
    let held = applyLog([], 0, [e('a'), e('b')])!;
    held = applyLog(held, 1, [e('bc'), e('d')])!;
    assert.deepEqual(held.map((x) => x.text), ['a', 'bc', 'd']);
    assert.deepEqual(applyLog(held, 0, [e('z')])!.map((x) => x.text), ['z']);
    assert.equal(applyLog(held, 5, [e('lost')]), null);
  });
  it('tells a failure apart from what came after it', () => {
    const before = failureKey(gen({ state: 'failed', errors: ['The designer stopped: timed out'] }));
    assert.equal(failureKey(gen({ state: 'failed', errors: ['The designer stopped: timed out'] })), before);
    assert.notEqual(failureKey(gen({ state: 'running', errors: [] })), before);
    assert.notEqual(failureKey(gen({ state: 'failed', errors: ['Could not start the designer: no'] })), before);
  });
  it('puts the usual build time beside the clock', () => {
    assert.equal(buildClock('2026-10-16T02:00:00Z', Date.parse('2026-10-16T02:03:05Z')), '3 min 05 s · usually 5 to 15 min');
  });
});

describe('the picker showcase row', () => {
  it('asks for just the newest few', () => {
    assert.deepEqual(galleryParams({ sort: 'new', tag: null, page: 0, limit: PICKER_SHOWCASE }), { p_sort: 'new', p_tag: null, p_limit: 3, p_offset: 0 });
  });
  it('marks offices already installed here, or published from here', () => {
    const installed = office({ id: 'a', source: { kind: 'installed', listingId: 'l1', creator: 'bob', installedAt: '' } });
    const mine = office({ id: 'b', listingId: 'l2' });
    assert.equal(showcaseBadge('l1', [installed, mine]), 'Installed');
    assert.equal(showcaseBadge('l2', [installed, mine]), 'Yours');
    assert.equal(showcaseBadge('l3', [installed, mine]), null);
  });
});

describe('the designer model and effort', () => {
  /** In memory, as localStorage would keep it. */
  const memory = (raw?: string) => {
    const items = new Map<string, string>(raw === undefined ? [] : [[DESIGNER_SETUP_KEY, raw]]);
    return { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v), items };
  };

  it('defaults to the strongest model at high effort', () => {
    assert.deepEqual(defaultDesignerSetup(CLAUDE_MODEL_MENU), { model: 'fable', effort: 'high' });
    const haikuOnly: ModelMenu = { models: [{ value: null, label: 'Default' }, { value: 'haiku', label: 'Haiku' }], efforts: CLAUDE_MODEL_MENU.efforts };
    assert.deepEqual(defaultDesignerSetup(haikuOnly), { model: 'haiku', effort: null });
    assert.deepEqual(defaultDesignerSetup({ models: [{ value: null, label: 'Default' }], efforts: [{ value: null, label: 'Default' }] }), { model: null, effort: null });
  });

  it('remembers the last choice', () => {
    const store = memory();
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, store), { model: 'fable', effort: 'high' });
    saveDesignerSetup({ model: 'sonnet', effort: 'low' }, store);
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, store), { model: 'sonnet', effort: 'low' });
    saveDesignerSetup({ model: null, effort: null }, store);
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, store), { model: 'fable', effort: 'high' });
  });

  it('falls back to the default for a model the menu no longer has, or a broken entry', () => {
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, memory('{"model":"gpt-9","effort":"low"}')), { model: 'fable', effort: 'high' });
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, memory('not json')), { model: 'fable', effort: 'high' });
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, memory('{"model":"opus","effort":"huge"}')), { model: 'opus', effort: 'high' });
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, memory('{"model":"haiku","effort":"max"}')), { model: 'haiku', effort: null });
    assert.deepEqual(loadDesignerSetup(CLAUDE_MODEL_MENU, undefined), { model: 'fable', effort: 'high' });
  });

  it('says the quality tradeoff in one sentence', () => {
    assert.match(BUILD_TRADEOFF, /^A stronger model and higher effort build a better office but use more tokens\.$/);
  });

  it('says higher effort makes the build take longer, and only in the build note', () => {
    assert.match(BUILD_NOTE, /^Building usually takes 5 to 15 minutes\. Higher effort and a stronger model take longer/);
    assert.doesNotMatch(BUILD_TRADEOFF, /longer/);
  });
});
