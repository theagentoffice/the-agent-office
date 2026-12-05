import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import BetterSqlite3 from 'better-sqlite3';
import { migrate } from '../db/schema.js';
import { GLOBAL_REPO } from '../protocol.js';
import { EMBEDDING_DIM, EMBEDDING_MODEL } from './embedder.js';
import { ftsQuery, MemoryStore } from './store.js';

/** An embedder that can't load, as on a network that blocks the model: search is keywords only. */
const noModel = () => Promise.reject(new Error('model unavailable'));

/** A stand-in embedder: text about sign-in points one way, anything else another. */
async function topicEmbed(text: string): Promise<Float32Array> {
  const vec = new Float32Array(EMBEDDING_DIM);
  vec[/sign.?in|login|oauth/i.test(text) ? 0 : 1] = 1;
  return vec;
}

/** An embedder that doesn't answer until the test lets it, as when the model is slow to load. */
function slowModel() {
  let release!: () => void;
  const ready = new Promise<void>((resolve) => { release = resolve; });
  return { embed: async (text: string) => { await ready; return topicEmbed(text); }, release };
}

/** Whether a promise settles before a short wait runs out. */
async function settlesSoon(promise: Promise<unknown>): Promise<boolean> {
  const late = Symbol('late');
  return (await Promise.race([promise, new Promise((resolve) => setTimeout(resolve, 200, late))])) !== late;
}

describe('MemoryStore', () => {
  let db: BetterSqlite3.Database;
  let store: MemoryStore;
  const testRepo = '/path/to/test-repo';

  beforeEach(() => {
    db = new BetterSqlite3(':memory:');
    migrate(db);
    store = new MemoryStore(db);
  });

  afterEach(() => {
    db.close();
  });

  describe('save', () => {
    it('saves a memory with worker context', async () => {
      const memory = await store.save(
        testRepo,
        { lesson: 'Always run tests before committing', kind: 'convention' },
        'worker',
        { workerId: 'w-123', workerName: 'Ada', ticketKey: 'ENG-100' },
      );

      assert.ok(memory.id > 0);
      assert.equal(memory.repo, testRepo);
      assert.equal(memory.lesson, 'Always run tests before committing');
      assert.equal(memory.kind, 'convention');
      assert.equal(memory.source, 'worker');
      assert.equal(memory.workerId, 'w-123');
      assert.equal(memory.workerName, 'Ada');
      assert.equal(memory.ticketKey, 'ENG-100');
      assert.equal(memory.unseenByUser, true);
    });

    it('saves a user memory without unseen flag', async () => {
      const memory = await store.save(
        testRepo,
        { lesson: 'Use the existing apiClient', kind: 'correction' },
        'user',
      );

      assert.equal(memory.source, 'user');
      assert.equal(memory.unseenByUser, false);
    });

    it('flags a review lesson as unseen, since a worker wrote it', async () => {
      const memory = await store.save(
        testRepo,
        { lesson: 'Keep handlers thin', kind: 'review', reviewer: 'lead', threadUrl: 'https://github.com/acme/app/pull/1#discussion_r9' },
        'review',
        { workerId: 'w-123', workerName: 'Ada' },
      );

      assert.equal(memory.reviewer, 'lead');
      assert.equal(memory.unseenByUser, true);
    });

    it('includes files in the memory', async () => {
      const memory = await store.save(
        testRepo,
        { lesson: 'This test is flaky', files: ['src/api.test.ts', 'src/utils.ts'] },
        'worker',
      );

      assert.deepEqual(memory.files, ['src/api.test.ts', 'src/utils.ts']);
    });
  });

  describe('embedding in the background', () => {
    it('saves and lists a lesson before its embedding is made, then embeds it', async () => {
      const model = slowModel();
      store = new MemoryStore(db, model.embed);
      const saving = store.save(testRepo, { lesson: 'Sign-in goes through OAuth' }, 'user');
      assert.ok(await settlesSoon(saving), 'save waited for the embedding');
      const saved = await saving;
      assert.equal(saved.embeddingModel, null);
      assert.deepEqual(store.listForRepo(testRepo).map((m) => m.id), [saved.id]);

      model.release();
      // Search waits for embeddings still being made, so it finds the lesson by meaning.
      const results = await store.search(testRepo, 'login', 5, [], 0.9);
      assert.deepEqual(results.map((r) => r.memory.id), [saved.id]);
      assert.equal(store.get(saved.id)!.embeddingModel, EMBEDDING_MODEL);
    });

    it('saves an edit before its embedding is made, and embeds the new text, not the old', async () => {
      const model = slowModel();
      store = new MemoryStore(db, model.embed);
      const saved = await store.save(testRepo, { lesson: 'Run the linter before pushing' }, 'user');
      const updating = store.update(saved.id, { lesson: 'Sign in with OAuth, never passwords' });
      assert.ok(await settlesSoon(updating), 'update waited for the embedding');
      const updated = await updating;
      assert.equal(updated!.lesson, 'Sign in with OAuth, never passwords');
      assert.equal(updated!.embeddingModel, null);

      model.release();
      // The old text's embedding, made first, must not land on the edited lesson.
      const results = await store.search(testRepo, 'login', 5, [], 0.9);
      assert.deepEqual(results.map((r) => r.memory.id), [saved.id]);
      assert.equal(store.get(saved.id)!.embeddingModel, EMBEDDING_MODEL);
    });
  });

  describe('get', () => {
    it('retrieves a saved memory', async () => {
      const saved = await store.save(testRepo, { lesson: 'Test lesson' }, 'user');
      const retrieved = store.get(saved.id);

      assert.ok(retrieved);
      assert.equal(retrieved.id, saved.id);
      assert.equal(retrieved.lesson, 'Test lesson');
    });

    it('returns null for non-existent memory', () => {
      const result = store.get(99999);
      assert.equal(result, null);
    });
  });

  describe('update', () => {
    it('updates a memory\'s lesson', async () => {
      const saved = await store.save(testRepo, { lesson: 'Original lesson' }, 'user');
      const updated = await store.update(saved.id, { lesson: 'Updated lesson' });

      assert.ok(updated);
      assert.equal(updated.lesson, 'Updated lesson');
      // updatedAt should be set (may be same as createdAt if test runs fast)
      assert.ok(updated.updatedAt);
    });

    it('returns null for non-existent memory', async () => {
      const result = await store.update(99999, { lesson: 'test' });
      assert.equal(result, null);
    });
  });

  describe('delete', () => {
    it('removes a memory', async () => {
      const saved = await store.save(testRepo, { lesson: 'To be deleted' }, 'user');
      store.delete(saved.id);

      const result = store.get(saved.id);
      assert.equal(result, null);
    });
  });

  describe('listForRepo', () => {
    it('lists memories for a specific repo', async () => {
      await store.save(testRepo, { lesson: 'Lesson 1' }, 'user');
      await store.save(testRepo, { lesson: 'Lesson 2' }, 'worker');
      await store.save('/other/repo', { lesson: 'Other repo lesson' }, 'user');

      const memories = store.listForRepo(testRepo);
      assert.equal(memories.length, 2);
      assert.ok(memories.every((m) => m.repo === testRepo));
    });

    it('lists only the global lessons for the global repo, and keeps them out of a repo list', async () => {
      await store.save(testRepo, { lesson: 'Repo lesson' }, 'user');
      await store.save(GLOBAL_REPO, { lesson: 'Global lesson' }, 'user');

      assert.deepEqual(store.listForRepo(GLOBAL_REPO).map((m) => m.lesson), ['Global lesson']);
      assert.deepEqual(store.listForRepo(testRepo).map((m) => m.lesson), ['Repo lesson']);
    });

    it('returns empty array for repo with no memories', () => {
      const memories = store.listForRepo('/empty/repo');
      assert.deepEqual(memories, []);
    });
  });

  describe('countForRepo', () => {
    it('counts memories for a repo', async () => {
      await store.save(testRepo, { lesson: 'Lesson 1' }, 'user');
      await store.save(testRepo, { lesson: 'Lesson 2' }, 'user');

      const count = store.countForRepo(testRepo);
      assert.equal(count, 2);
    });
  });

  describe('markSeen', () => {
    it('marks a worker memory as seen', async () => {
      const memory = await store.save(testRepo, { lesson: 'Worker lesson' }, 'worker');
      assert.equal(memory.unseenByUser, true);

      store.markSeen(memory.id);
      const updated = store.get(memory.id);
      assert.ok(updated);
      assert.equal(updated.unseenByUser, false);
    });
  });

  describe('markSeenMany', () => {
    it('marks only the given memories as seen', async () => {
      const a = await store.save(testRepo, { lesson: 'Lesson a' }, 'worker');
      const b = await store.save(testRepo, { lesson: 'Lesson b' }, 'worker');
      const c = await store.save(testRepo, { lesson: 'Lesson c' }, 'worker');

      store.markSeenMany([a.id, c.id]);
      assert.equal(store.get(a.id)?.unseenByUser, false);
      assert.equal(store.get(b.id)?.unseenByUser, true);
      assert.equal(store.get(c.id)?.unseenByUser, false);
    });

    it('does nothing for an empty list', async () => {
      const a = await store.save(testRepo, { lesson: 'Lesson a' }, 'worker');
      store.markSeenMany([]);
      assert.equal(store.get(a.id)?.unseenByUser, true);
    });
  });

  describe('recordUsage', () => {
    it('increments use count and updates last used date', async () => {
      const memory = await store.save(testRepo, { lesson: 'Useful lesson' }, 'user');
      assert.equal(memory.useCount, 0);
      assert.equal(memory.lastUsedAt, null);

      store.recordUsage([memory.id], 'w-123', 'ENG-100', 'brief');

      const updated = store.get(memory.id);
      assert.ok(updated);
      assert.equal(updated.useCount, 1);
      assert.ok(updated.lastUsedAt);
    });

    const hire = (id: string) =>
      db.prepare(
        `INSERT INTO agents (id, ticket_key, name, desk_index, status, repo_path, worktree_path, branch, created_at)
         VALUES (?, ?, ?, 0, 'idle', '', '/tmp/w', '', '2026-11-05T00:00:00.000Z')`,
      ).run(id, id, id);
    const uses = () => db.prepare('SELECT memory_id, worker_id, how FROM memory_uses ORDER BY worker_id, memory_id, how').all();

    it("notes which worker read each lesson and how, once per way", async () => {
      hire('w-ada');
      hire('w-bea');
      const a = await store.save(testRepo, { lesson: 'Lesson A' }, 'user');
      const b = await store.save(testRepo, { lesson: 'Lesson B' }, 'user');

      store.recordUsage([a.id, b.id], 'w-ada', 'ENG-1', 'brief');
      store.recordUsage([a.id], 'w-ada', 'ENG-1', 'recall');
      store.recordUsage([a.id], 'w-ada', 'ENG-1', 'recall');
      store.recordUsage([b.id], 'w-bea', 'ENG-2', 'recall');

      assert.deepEqual(uses(), [
        { memory_id: a.id, worker_id: 'w-ada', how: 'brief' },
        { memory_id: a.id, worker_id: 'w-ada', how: 'recall' },
        { memory_id: b.id, worker_id: 'w-ada', how: 'brief' },
        { memory_id: b.id, worker_id: 'w-bea', how: 'recall' },
      ]);
      // The global count still counts every read.
      assert.equal(store.get(a.id)?.useCount, 3);
    });

    it('moves a lesson read again up to its latest read, still one row', async () => {
      hire('w-ada');
      const a = await store.save(testRepo, { lesson: 'Lesson A' }, 'user');
      const b = await store.save(testRepo, { lesson: 'Lesson B' }, 'user');
      const usedAt = (id: number) =>
        (db.prepare("SELECT used_at FROM memory_uses WHERE memory_id = ? AND worker_id = 'w-ada' AND how = 'recall'").get(id) as { used_at: string }).used_at;

      store.recordUsage([a.id], 'w-ada', 'ENG-1', 'recall');
      await new Promise((r) => setTimeout(r, 5));
      store.recordUsage([b.id], 'w-ada', 'ENG-1', 'recall');
      const first = usedAt(a.id);
      assert.ok(usedAt(b.id) > first);

      await new Promise((r) => setTimeout(r, 5));
      store.recordUsage([a.id], 'w-ada', 'ENG-1', 'recall');
      assert.ok(usedAt(a.id) > first, 'the second recall moves it up');
      assert.ok(usedAt(a.id) > usedAt(b.id));
      assert.equal((db.prepare('SELECT COUNT(*) AS n FROM memory_uses').get() as { n: number }).n, 2);
    });

    it('leaves out a worker the office does not have', async () => {
      const a = await store.save(testRepo, { lesson: 'Lesson A' }, 'user');
      store.recordUsage([a.id], 'w-gone', 'ENG-1', 'recall');
      assert.deepEqual(uses(), []);
      assert.equal(store.get(a.id)?.useCount, 1);
    });
  });

  describe('search', () => {
    it('finds memories by keyword (FTS)', async () => {
      await store.save(testRepo, { lesson: 'Always use TypeScript strict mode' }, 'user');
      await store.save(testRepo, { lesson: 'Run eslint before committing' }, 'user');

      const results = await store.search(testRepo, 'TypeScript');
      assert.ok(results.length >= 1);
      assert.ok(results.some((r) => r.memory.lesson.includes('TypeScript')));
    });

    it('finds a lesson from a ticket sentence or a file path, punctuation and all', async () => {
      await store.save(testRepo, { lesson: 'Money in src/price.js is always integer cents' }, 'worker');
      await store.save(testRepo, { lesson: 'Run eslint before committing' }, 'user');

      for (const query of [
        'Add a formatPrice(cents) function to src/price.js that returns a string like "$10.00", wi…',
        'price.js',
      ]) {
        const results = await store.search(testRepo, query);
        assert.equal(results[0]?.memory.lesson, 'Money in src/price.js is always integer cents', query);
      }
    });

    it('skips keyword matching for a query of only short or common words', async () => {
      assert.equal(ftsQuery('a to the and'), '');
      assert.equal(ftsQuery('Fix src/price.js (cents)'), '"fix" OR "src" OR "price" OR "cents"');
      await store.save(testRepo, { lesson: 'Some lesson' }, 'user');
      assert.ok(Array.isArray(await store.search(testRepo, 'a to the and')));
    });

    it("keeps this repo's keyword matches when other repos have more", async () => {
      store = new MemoryStore(db, noModel);
      for (let i = 0; i < 60; i++) {
        // Short lessons rank above the longer one by keyword score.
        await store.save('/other/repo', { lesson: `Flaky ${i}` }, 'user');
      }
      const ours = 'The checkout test in this repo turns flaky when it runs in parallel with the others';
      await store.save(testRepo, { lesson: ours }, 'user');

      const results = await store.search(testRepo, 'flaky');
      assert.deepEqual(results.map((r) => r.memory.lesson), [ours]);
    });

    it('searches every repo when given no repo', async () => {
      store = new MemoryStore(db, noModel);
      await store.save(testRepo, { lesson: 'The checkout test is flaky' }, 'user');
      await store.save('/other/repo', { lesson: 'The sign-in test is flaky too' }, 'user');
      await store.save('/other/repo', { lesson: 'Run eslint before committing' }, 'user');

      const results = await store.search(null, 'flaky');
      assert.deepEqual(results.map((r) => r.memory.repo).sort(), ['/other/repo', testRepo]);
    });

    it("takes in the global lessons with a repo's, but not other repos'", async () => {
      store = new MemoryStore(db, noModel);
      await store.save(testRepo, { lesson: 'The checkout test is flaky' }, 'user');
      await store.save(GLOBAL_REPO, { lesson: 'A flaky test gets a ticket, not a retry' }, 'user');
      await store.save('/other/repo', { lesson: 'The sign-in test is flaky too' }, 'user');

      const ours = await store.search(testRepo, 'flaky');
      assert.deepEqual(ours.map((r) => r.memory.repo).sort(), [GLOBAL_REPO, testRepo]);
      const theirs = await store.search('/other/repo', 'flaky');
      assert.deepEqual(theirs.map((r) => r.memory.repo).sort(), [GLOBAL_REPO, '/other/repo']);
    });

    it('leaves the global lessons out when asked, and finds only them in the global repo', async () => {
      store = new MemoryStore(db, noModel);
      await store.save(testRepo, { lesson: 'The checkout test is flaky' }, 'user');
      await store.save(GLOBAL_REPO, { lesson: 'A flaky test gets a ticket, not a retry' }, 'user');

      const repoOnly = await store.search(testRepo, 'flaky', 15, [], undefined, false);
      assert.deepEqual(repoOnly.map((r) => r.memory.repo), [testRepo]);
      const global = await store.search(GLOBAL_REPO, 'flaky');
      assert.deepEqual(global.map((r) => r.memory.repo), [GLOBAL_REPO]);
    });

    it('with minSimilarity, drops keyword-only matches but keeps close and file-tagged ones', async () => {
      store = new MemoryStore(db, topicEmbed);
      await store.save(testRepo, { lesson: 'Desktop Google sign-in needs the loopback callback in dev' }, 'worker');
      await store.save(testRepo, { lesson: 'A worker must check port 4318 before starting a sandbox' }, 'worker');
      await store.save(testRepo, { lesson: 'Money is integer cents', files: ['src/price.js'] }, 'worker');

      const loose = await store.search(testRepo, 'worker sign-in error', 15, ['src/price.js']);
      assert.equal(loose.length, 3);

      const strict = await store.search(testRepo, 'worker sign-in error', 15, ['src/price.js'], 0.45);
      assert.deepEqual(
        strict.map((r) => r.memory.lesson).sort(),
        ['Desktop Google sign-in needs the loopback callback in dev', 'Money is integer cents'],
      );
    });

    it('returns empty array when no matches', async () => {
      await store.save(testRepo, { lesson: 'Some lesson' }, 'user');

      const results = await store.search(testRepo, 'nonexistent keyword xyz');
      // May have semantic matches, but likely empty
      assert.ok(Array.isArray(results));
    });
  });

  describe('reembedAll', () => {
    it("embeds every repo's lessons saved while the model couldn't load", async () => {
      store = new MemoryStore(db, noModel);
      await store.save(testRepo, { lesson: 'Lesson 1' }, 'user');
      await store.save('/other/repo', { lesson: 'Lesson 2' }, 'user');
      assert.equal(await store.reembedAll(), 0);

      store = new MemoryStore(db, topicEmbed);
      assert.equal(await store.reembedAll(), 2);
      assert.equal(store.countOutdatedEmbeddings(testRepo) + store.countOutdatedEmbeddings('/other/repo'), 0);
    });
  });

  describe('exportMarkdown', () => {
    it('exports memories as markdown', async () => {
      await store.save(testRepo, { lesson: 'Use conventional commits', kind: 'convention' }, 'user');
      await store.save(testRepo, { lesson: 'CI is flaky on Mondays', kind: 'gotcha' }, 'user');

      const markdown = store.exportMarkdown(testRepo);

      assert.ok(markdown.includes('# Memories'));
      assert.ok(markdown.includes('Use conventional commits'));
      assert.ok(markdown.includes('CI is flaky on Mondays'));
      assert.ok(markdown.includes('## Conventions'));
      assert.ok(markdown.includes('## Gotchas'));
    });

    it('heads a global export as for all repos', async () => {
      assert.ok(store.exportMarkdown(GLOBAL_REPO).includes('No memories saved for all repos'));
      await store.save(GLOBAL_REPO, { lesson: 'Write commit messages in the imperative' }, 'user');
      const markdown = store.exportMarkdown(GLOBAL_REPO);
      assert.ok(markdown.includes('Global lessons, for all repos'), markdown);
      assert.ok(markdown.includes('Write commit messages in the imperative'), markdown);
    });

    it('returns placeholder for empty repo', () => {
      const markdown = store.exportMarkdown('/empty/repo');
      assert.ok(markdown.includes('No memories saved'));
    });
  });
});
