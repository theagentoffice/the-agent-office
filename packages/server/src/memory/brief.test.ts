import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert';
import BetterSqlite3 from 'better-sqlite3';
import { migrate } from '../db/schema.js';
import { GLOBAL_REPO } from '../protocol.js';
import { extractFilePaths, LESSONS_WIN, memoryBriefFor, recallMemories } from './brief.js';
import { EMBEDDING_DIM } from './embedder.js';
import { MemoryStore } from './store.js';

/** A stand-in embedder: one direction per topic, so only text on the same topic is close. */
const TOPICS = [/sign.?in|google/i, /video|render/i, /price|cents/i];
async function topicEmbed(text: string): Promise<Float32Array> {
  const vec = new Float32Array(EMBEDDING_DIM);
  const topic = TOPICS.findIndex((t) => t.test(text));
  vec[topic === -1 ? TOPICS.length : topic] = 1;
  return vec;
}

describe('memoryBriefFor', () => {
  let db: BetterSqlite3.Database;
  let store: MemoryStore;
  const repo = '/path/to/test-repo';

  const signIn = 'Desktop Google sign-in sends Supabase back to agent-office://auth/callback';
  const video = 'A worker rendering video must not let a frame depend on the frames before it';
  const price = 'Money in src/price.js is always integer cents';

  beforeEach(async () => {
    db = new BetterSqlite3(':memory:');
    migrate(db);
    store = new MemoryStore(db, topicEmbed);
    await store.save(repo, { lesson: signIn, kind: 'gotcha', files: ['packages/ui/src/ui/auth.ts'] }, 'worker');
    await store.save(repo, { lesson: video, kind: 'convention' }, 'worker');
    await store.save(repo, { lesson: price, kind: 'convention', files: ['src/price.js'] }, 'worker');
  });

  afterEach(() => {
    db.close();
  });

  const brief = (summary: string, description?: string) =>
    memoryBriefFor(store, repo, summary, description, extractFilePaths(description ?? ''));

  it('gives an unrelated short request no lessons, even when it shares a word with them', async () => {
    const { brief: text, memoryIds } = await brief('do all memories get passed into each worker when hired?');
    assert.equal(text, '');
    assert.deepEqual(memoryIds, []);
  });

  it('tells the worker to follow a lesson over the instructions above, only when there are lessons', async () => {
    const { brief: text } = await brief('I got this error after signing in from google');
    assert.ok(text.startsWith(`## Lessons from this repo\n\n${LESSONS_WIN}\n\n`), text);
    const { brief: none } = await brief('do all memories get passed into each worker when hired?');
    assert.ok(!none.includes(LESSONS_WIN));
  });

  it("gives a ticket naming a file that file's lesson", async () => {
    const { brief: text } = await brief('Format prices', 'Add a formatPrice function to `src/price.js`.');
    assert.ok(text.includes(price), text);
    assert.ok(!text.includes(video), text);
  });

  it('gives a ticket that is clearly on topic its lesson', async () => {
    const { brief: text } = await brief('I got this error after signing in from google');
    assert.ok(text.startsWith('## Lessons from this repo'), text);
    assert.ok(text.includes(signIn), text);
    assert.ok(!text.includes(video), text);
  });

  it('gives a ticket the global lessons on its topic, but not another repo\'s', async () => {
    const global = 'Google sign-in tickets need a screenshot of the signed-in office';
    const other = 'Google sign-in in the other repo uses a popup';
    await store.save(GLOBAL_REPO, { lesson: global, kind: 'convention' }, 'user');
    await store.save('/other/repo', { lesson: other, kind: 'convention' }, 'user');

    const { brief: text } = await brief('I got this error after signing in from google');
    assert.ok(text.includes(global), text);
    assert.ok(text.includes(signIn), text);
    assert.ok(!text.includes(other), text);
  });

  it('labels a global lesson as for all repos when Pam recalls across repos', async () => {
    await store.save(GLOBAL_REPO, { lesson: 'Every worker renders video at 30 fps', kind: 'convention' }, 'user');
    const { formatted } = await recallMemories(store, null, 'video');
    assert.ok(formatted.includes('- [all repos] **Convention:** Every worker renders video at 30 fps'), formatted);
  });

  it('still lets recall find a lesson by a shared keyword', async () => {
    const { memories } = await recallMemories(store, repo, 'worker');
    assert.ok(memories.some((m) => m.memory.lesson === video));
  });
});
