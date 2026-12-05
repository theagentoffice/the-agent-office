import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { GLOBAL_REPO, type Memory, type MemoryInput, type RepoChoice } from '@shared';
import {
  defaultMemoryRepo,
  exportFileName,
  MemoryBook,
  memoryAboutDismissed,
  memoryIdQuery,
  memoryQuery,
  memorySaved,
  memorySource,
  memoryUsage,
  parseFiles,
  repoName,
  setMemoryAboutDismissed,
  type MemoryApi,
} from './memory.js';

const REPO = '/code/agent-office';

function lesson(id: number, text: string, extra: Partial<Memory> = {}): Memory {
  return {
    id, repo: REPO, lesson: text, kind: 'convention', source: 'user',
    workerId: null, workerName: null, ticketKey: null, reviewer: null, threadUrl: null,
    files: [], createdAt: '2026-10-01T00:00:00Z', updatedAt: '2026-10-01T00:00:00Z',
    lastUsedAt: null, useCount: 0, embeddingModel: null, stale: false, unseenByUser: false,
    ...extra,
  };
}

/** A memory api over an in-memory list, recording what was asked of it. */
function stubApi(start: Memory[] = []) {
  let rows = [...start];
  let nextId = 100;
  const calls: string[] = [];
  const memoryApi: MemoryApi = {
    memoryStudyStatus: async () => ({ github: null, readable: false, lessons: rows.length }),
    memoryStudy: async () => {
      throw new Error('not in these tests');
    },
    memories: async (repo) => {
      calls.push(`list ${repo}`);
      return { memories: rows };
    },
    memorySearch: async (repo, query) => {
      calls.push(`search ${repo} ${query}`);
      return { matches: rows.filter((m) => m.lesson.includes(query)).map((memory) => ({ memory, score: 1 })) };
    },
    memoryCreate: async (repo, input: MemoryInput) => {
      calls.push(`create ${repo}`);
      const m = lesson(nextId++, input.lesson, { kind: input.kind ?? 'convention', files: input.files ?? [] });
      rows = [m, ...rows];
      return { memory: m };
    },
    memoryUpdate: async (id, input) => {
      calls.push(`update ${id}`);
      const m = { ...rows.find((r) => r.id === id)!, ...input } as Memory;
      rows = rows.map((r) => (r.id === id ? m : r));
      return { memory: m };
    },
    memoryDelete: async (id) => {
      calls.push(`delete ${id}`);
      rows = rows.filter((r) => r.id !== id);
      return { ok: true };
    },
    memoryExport: async (repo) => {
      calls.push(`export ${repo}`);
      return new Blob([rows.map((r) => `- ${r.lesson}`).join('\n')], { type: 'text/markdown' });
    },
    memoriesSeen: async (ids) => {
      calls.push(`seen ${ids.join(',')}`);
      rows = rows.map((r) => (ids.includes(r.id) ? { ...r, unseenByUser: false } : r));
      return { ok: true };
    },
  };
  return { memoryApi, calls };
}

describe('memory helpers', () => {
  it('lists everything for an empty or blank search, and searches otherwise', () => {
    assert.equal(memoryQuery(''), null);
    assert.equal(memoryQuery('   '), null);
    assert.equal(memoryQuery('  flaky test '), 'flaky test');
  });

  it('reads a lesson id as 131 or #131, and nothing else', () => {
    assert.equal(memoryIdQuery('131'), 131);
    assert.equal(memoryIdQuery(' #131 '), 131);
    assert.equal(memoryIdQuery('#'), null);
    assert.equal(memoryIdQuery('# 131'), null);
    assert.equal(memoryIdQuery('ASK-131'), null);
    assert.equal(memoryIdQuery('13.1'), null);
    assert.equal(memoryIdQuery(''), null);
  });

  it("opens on the asked repo, then the open worker's, then the default", () => {
    const repos: RepoChoice[] = [
      { name: 'a', path: '/a', baseBranch: 'main', isDefault: false },
      { name: 'b', path: '/b', baseBranch: 'main', isDefault: true },
    ];
    assert.equal(defaultMemoryRepo('/x', '/w', repos), '/x');
    assert.equal(defaultMemoryRepo(null, '/w', repos), '/w');
    assert.equal(defaultMemoryRepo(null, null, repos), '/b');
    assert.equal(defaultMemoryRepo(null, null, [repos[0]!]), '/a');
    assert.equal(defaultMemoryRepo(null, null, []), null);
  });

  it('reads files from commas and lines, without blanks or repeats', () => {
    assert.deepEqual(parseFiles(' src/a.ts, src/b.ts\nsrc/a.ts,, '), ['src/a.ts', 'src/b.ts']);
    assert.deepEqual(parseFiles(''), []);
  });

  it('names the export after the repo folder', () => {
    assert.equal(exportFileName('/code/agent-office/'), 'agent-office-memories.md');
    assert.equal(exportFileName(GLOBAL_REPO), 'global-memories.md');
  });

  it('names the global repo as all repos', () => {
    assert.equal(repoName(GLOBAL_REPO), 'all repos');
    assert.equal(repoName('/code/agent-office'), 'agent-office');
  });

  it('says where a lesson came from', () => {
    assert.equal(memorySource(lesson(1, 'x')), 'Added by you');
    assert.equal(memorySource(lesson(1, 'x', { source: 'worker', workerName: 'Ada', ticketKey: 'ASK-12' })), 'Saved by Ada on ASK-12');
    assert.equal(memorySource(lesson(1, 'x', { source: 'worker' })), 'Saved by a worker');
    assert.equal(memorySource(lesson(1, 'x', { source: 'review', reviewer: 'Sam' })), "From Sam's review");
    assert.equal(memorySource(lesson(1, 'x', { source: 'review' })), 'From a PR review');
  });

  it('says who saved a lesson and when', () => {
    const since = (iso: string | null) => (iso === '2026-10-17T09:00:00Z' ? '3h ago' : 'wrong');
    assert.equal(memorySaved(lesson(1, 'x', { createdAt: '2026-10-17T09:00:00Z' }), since), 'Added by you, 3h ago');
    assert.equal(
      memorySaved(lesson(1, 'x', { source: 'worker', workerName: 'Ada', ticketKey: 'ASK-12', createdAt: '2026-10-17T09:00:00Z' }), since),
      'Saved by Ada on ASK-12, 3h ago',
    );
  });

  it('says how much a lesson has been used', () => {
    const since = () => '2h ago';
    assert.equal(memoryUsage(lesson(1, 'x'), since), 'Not used yet');
    assert.equal(memoryUsage(lesson(1, 'x', { useCount: 1, lastUsedAt: '2026-10-01T00:00:00Z' }), since), 'Used once, last 2h ago');
    assert.equal(memoryUsage(lesson(1, 'x', { useCount: 4 }), since), 'Used 4 times');
  });
});

describe('managing memories', () => {
  it('lists a repo, then searches it, and goes through loading on the way', async () => {
    const { memoryApi, calls } = stubApi([lesson(1, 'Run tests with tsx'), lesson(2, 'Avoid the flaky e2e suite')]);
    const seen: string[] = [];
    const book = new MemoryBook(memoryApi, () => seen.push(book.view.status));

    await book.load(REPO, '');
    assert.deepEqual(book.view.memories.map((m) => m.id), [1, 2]);
    assert.equal(book.view.query, null);

    await book.load(REPO, ' flaky ');
    assert.deepEqual(book.view.memories.map((m) => m.id), [2]);
    assert.equal(book.view.query, 'flaky');
    assert.deepEqual(calls, [`list ${REPO}`, `search ${REPO} flaky`]);
    assert.deepEqual(seen, ['loading', 'ready', 'loading', 'ready']);
  });

  it('puts the lesson with the searched id first, then the text matches once each', async () => {
    const { memoryApi, calls } = stubApi([lesson(130, 'Follow up ASK-131'), lesson(131, 'Run tests with tsx, see 131'), lesson(132, 'Ship #131 notes')]);
    const book = new MemoryBook(memoryApi);

    await book.load(REPO, '#131');
    assert.deepEqual(book.view.memories.map((m) => m.id), [131, 132]);
    assert.equal(book.view.query, '#131');
    assert.deepEqual(calls, [`list ${REPO}`, `search ${REPO} #131`]);

    await book.load(REPO, '131');
    assert.deepEqual(book.view.memories.map((m) => m.id), [131, 130, 132]);
  });

  it('falls back to the text matches when no lesson has the searched id', async () => {
    const { memoryApi } = stubApi([lesson(1, 'Follow up ASK-131'), lesson(2, 'Run tests with tsx')]);
    const book = new MemoryBook(memoryApi);
    await book.load(REPO, '131');
    assert.deepEqual(book.view.memories.map((m) => m.id), [1]);
    await book.load(REPO, '#999');
    assert.deepEqual(book.view.memories, []);
    assert.equal(book.view.status, 'ready');
  });

  it('keeps only the newest answer when searches overlap', async () => {
    const { memoryApi } = stubApi([lesson(1, 'alpha'), lesson(2, 'beta')]);
    let release!: () => void;
    const slow: MemoryApi = {
      ...memoryApi,
      memorySearch: async (repo, query) => {
        if (query === 'alpha') await new Promise<void>((r) => (release = r));
        return memoryApi.memorySearch(repo, query);
      },
    };
    const book = new MemoryBook(slow);
    const first = book.load(REPO, 'alpha');
    await book.load(REPO, 'beta');
    release();
    await first;
    assert.deepEqual(book.view.memories.map((m) => m.lesson), ['beta']);
  });

  it('shows an error when the list cannot be loaded', async () => {
    const { memoryApi } = stubApi();
    const book = new MemoryBook({ ...memoryApi, memories: async () => { throw new Error('server offline'); } });
    await book.load(REPO, '');
    assert.equal(book.view.status, 'error');
    assert.equal(book.view.error, 'server offline');
  });

  it('adds a lesson to the top of the list and edits one in place', async () => {
    const { memoryApi, calls } = stubApi([lesson(1, 'Old lesson')]);
    const book = new MemoryBook(memoryApi);
    await book.load(REPO, '');

    const added = await book.save(REPO, null, { lesson: 'Use pnpm', kind: 'gotcha', files: ['package.json'] });
    assert.deepEqual(book.view.memories.map((m) => m.id), [added.id, 1]);
    assert.equal(book.view.memories[0]!.kind, 'gotcha');

    await book.save(REPO, 1, { lesson: 'New lesson', kind: 'correction', files: [] });
    assert.deepEqual(book.view.memories.map((m) => m.lesson), ['Use pnpm', 'New lesson']);
    assert.deepEqual(calls.slice(1), [`create ${REPO}`, 'update 1']);
  });

  it('leaves the list alone when a save fails, so the form can say why', async () => {
    const { memoryApi } = stubApi([lesson(1, 'Keep me')]);
    const book = new MemoryBook({ ...memoryApi, memoryCreate: async () => { throw new Error('lesson is required.'); } });
    await book.load(REPO, '');
    await assert.rejects(book.save(REPO, null, { lesson: ' ' }), /lesson is required/);
    assert.deepEqual(book.view.memories.map((m) => m.id), [1]);
  });

  it('deletes a lesson, and keeps it when the delete fails', async () => {
    const { memoryApi } = stubApi([lesson(1, 'a'), lesson(2, 'b')]);
    const book = new MemoryBook(memoryApi);
    await book.load(REPO, '');
    await book.remove(1);
    assert.deepEqual(book.view.memories.map((m) => m.id), [2]);

    const failing = new MemoryBook({ ...memoryApi, memoryDelete: async () => { throw new Error('locked'); } });
    await failing.load(REPO, '');
    await assert.rejects(failing.remove(2), /locked/);
    assert.deepEqual(failing.view.memories.map((m) => m.id), [2]);
  });

  it('marks the New lessons it shows as seen, keeping the badges up for this visit', async () => {
    const { memoryApi, calls } = stubApi([
      lesson(1, 'a', { unseenByUser: true }),
      lesson(2, 'b'),
      lesson(3, 'c', { unseenByUser: true }),
    ]);
    const book = new MemoryBook(memoryApi);
    await book.load(REPO, '');
    assert.ok(calls.includes('seen 1,3'));
    assert.deepEqual(book.view.memories.map((m) => m.unseenByUser), [true, false, true]);

    calls.length = 0;
    await book.load(REPO, '');
    assert.deepEqual(calls, ['list /code/agent-office']);
    assert.deepEqual(book.view.memories.map((m) => m.unseenByUser), [false, false, false]);
  });

  it('still lists the lessons when marking them seen fails', async () => {
    const { memoryApi } = stubApi([lesson(1, 'a', { unseenByUser: true })]);
    const book = new MemoryBook({ ...memoryApi, memoriesSeen: async () => { throw new Error('offline'); } });
    await book.load(REPO, '');
    assert.equal(book.view.status, 'ready');
    assert.equal(book.view.memories.length, 1);
  });

  it('exports the repo as Markdown', async () => {
    const { memoryApi, calls } = stubApi([lesson(1, 'Run tests with tsx')]);
    const blob = await new MemoryBook(memoryApi).exportFile(REPO);
    assert.equal(blob.type, 'text/markdown');
    assert.equal(await blob.text(), '- Run tests with tsx');
    assert.deepEqual(calls, [`export ${REPO}`]);
  });
});

describe('memory intro', () => {
  function memStorage() {
    const items = new Map<string, string>();
    return {
      getItem: (k: string) => items.get(k) ?? null,
      setItem: (k: string, v: string) => void items.set(k, v),
      removeItem: (k: string) => void items.delete(k),
    };
  }

  it('is shown until dismissed, and stays dismissed', () => {
    const storage = memStorage();
    assert.equal(memoryAboutDismissed(storage), false);
    setMemoryAboutDismissed(storage, true);
    assert.equal(memoryAboutDismissed(storage), true);
  });

  it('can be reopened', () => {
    const storage = memStorage();
    setMemoryAboutDismissed(storage, true);
    setMemoryAboutDismissed(storage, false);
    assert.equal(memoryAboutDismissed(storage), false);
  });

  it('shows the intro when storage is missing or throws', () => {
    const broken = {
      getItem: () => { throw new Error('blocked'); },
      setItem: () => { throw new Error('blocked'); },
      removeItem: () => { throw new Error('blocked'); },
    };
    assert.doesNotThrow(() => setMemoryAboutDismissed(broken, true));
    assert.equal(memoryAboutDismissed(broken), false);
    assert.doesNotThrow(() => setMemoryAboutDismissed(null, true));
    assert.equal(memoryAboutDismissed(undefined), false);
  });
});
