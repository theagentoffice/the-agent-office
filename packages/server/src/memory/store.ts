/**
 * Memory store: SQLite + FTS5 for keyword search + vector similarity for semantic search.
 *
 * Hybrid search merges keyword matches (exact file/function names) with semantic
 * matches (lessons phrased differently), boosted by file relevance.
 */

import type { Database } from 'better-sqlite3';
import { GLOBAL_REPO, type Memory, type MemoryInput, type MemoryKind, type MemoryMatch, type MemorySource, type MemoryUseHow } from '../protocol.js';
import { embed as embedText, EMBEDDING_DIM, EMBEDDING_MODEL } from './embedder.js';

interface MemoryRow {
  id: number;
  repo: string;
  lesson: string;
  kind: string;
  source: string;
  worker_id: string | null;
  worker_name: string | null;
  ticket_key: string | null;
  reviewer: string | null;
  thread_url: string | null;
  files: string;
  created_at: string;
  updated_at: string;
  last_used_at: string | null;
  use_count: number;
  embedding_model: string | null;
  embedding: Buffer | null;
  stale: number;
  unseen_by_user: number;
}

function toMemory(row: MemoryRow): Memory {
  let files: string[] = [];
  try {
    const parsed = JSON.parse(row.files);
    if (Array.isArray(parsed)) files = parsed.filter((f): f is string => typeof f === 'string');
  } catch {
    // Malformed JSON shouldn't break the UI
  }
  return {
    id: row.id,
    repo: row.repo,
    lesson: row.lesson,
    kind: row.kind as MemoryKind,
    source: row.source as MemorySource,
    workerId: row.worker_id,
    workerName: row.worker_name,
    ticketKey: row.ticket_key,
    reviewer: row.reviewer,
    threadUrl: row.thread_url,
    files,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    lastUsedAt: row.last_used_at,
    useCount: row.use_count,
    embeddingModel: row.embedding_model,
    stale: row.stale === 1,
    unseenByUser: row.unseen_by_user === 1,
  };
}

/** Words too common to say anything about which lesson a query wants. */
const FTS_STOPWORDS = new Set([
  'and', 'the', 'for', 'with', 'that', 'this', 'from', 'into', 'are', 'was', 'not', 'but', 'you', 'your',
  'can', 'should', 'when', 'what', 'how', 'its', 'has', 'have', 'add', 'like', 'use', 'make',
]);

/**
 * Turns free text (a ticket title, a file path, an error) into an FTS5 query
 * that matches a lesson sharing any of its words. Raw text is not safe to
 * pass: punctuation such as `(`, `.` or `"` is query syntax, and bare words
 * must all match. When embeddings are unavailable this is the only search.
 */
export function ftsQuery(text: string): string {
  const words = new Set(
    (text.toLowerCase().match(/[\p{L}\p{N}_]+/gu) ?? []).filter((w) => w.length >= 3 && !FTS_STOPWORDS.has(w)),
  );
  return [...words].map((w) => `"${w}"`).join(' OR ');
}

/** Days without use before a memory is flagged as stale. */
const STALE_DAYS = 90;

export class MemoryStore {
  /** @param embed Turns text into a vector; tests pass their own so results don't depend on the model. */
  constructor(private db: Database, private embed: (text: string) => Promise<Float32Array> = embedText) {}

  /** Embeddings still being made for saved lessons; search waits for them. */
  private pending = new Set<Promise<void>>();

  /**
   * Embed a lesson in the background, so saving doesn't wait for the model to
   * load. The vector is written only if the lesson still has this text.
   */
  private embedLater(id: number, lesson: string): void {
    const job = (async () => {
      try {
        const vec = await this.embed(lesson);
        this.db.prepare(`
          UPDATE memories SET embedding = ?, embedding_model = ? WHERE id = ? AND lesson = ?
        `).run(Buffer.from(vec.buffer), EMBEDDING_MODEL, id, lesson);
      } catch {
        // Embedding can fail if model fails to load; the lesson stays without it
      }
    })().finally(() => this.pending.delete(job));
    this.pending.add(job);
  }

  /** Wait for the embeddings still being made. */
  private async settled(): Promise<void> {
    await Promise.all(this.pending);
  }

  /* ---------- CRUD ---------- */

  /**
   * Save a new memory. Called by workers via `remember` or by users via UI.
   * Generates embedding asynchronously.
   */
  async save(
    repo: string,
    input: MemoryInput,
    source: MemorySource,
    context?: {
      workerId?: string;
      workerName?: string;
      ticketKey?: string;
    },
  ): Promise<Memory> {
    const now = new Date().toISOString();
    const files = JSON.stringify(input.files ?? []);

    const info = this.db.prepare(`
      INSERT INTO memories (
        repo, lesson, kind, source, worker_id, worker_name, ticket_key,
        reviewer, thread_url, files, created_at, updated_at, unseen_by_user
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      repo,
      input.lesson,
      input.kind ?? 'convention',
      source,
      context?.workerId ?? null,
      context?.workerName ?? null,
      context?.ticketKey ?? null,
      input.reviewer ?? null,
      input.threadUrl ?? null,
      files,
      now,
      now,
      // Only the user's own lessons start out seen: workers write the rest, review lessons included.
      source === 'user' ? 0 : 1,
    );

    const id = Number(info.lastInsertRowid);
    this.embedLater(id, input.lesson);
    return this.get(id)!;
  }

  /** Update an existing memory's lesson and re-embed. */
  async update(id: number, input: MemoryInput): Promise<Memory | null> {
    const existing = this.get(id);
    if (!existing) return null;

    const now = new Date().toISOString();
    const files = JSON.stringify(input.files ?? existing.files);

    // The old embedding no longer matches the lesson, so clear it until the new one is made.
    this.db.prepare(`
      UPDATE memories SET
        lesson = ?, kind = ?, files = ?, updated_at = ?,
        embedding_model = NULL, embedding = NULL
      WHERE id = ?
    `).run(
      input.lesson,
      input.kind ?? existing.kind,
      files,
      now,
      id,
    );

    this.embedLater(id, input.lesson);
    return this.get(id);
  }

  get(id: number): Memory | null {
    const row = this.db.prepare('SELECT * FROM memories WHERE id = ?').get(id);
    return row ? toMemory(row as MemoryRow) : null;
  }

  delete(id: number): void {
    this.db.prepare('DELETE FROM memories WHERE id = ?').run(id);
  }

  /** List all memories for a repo, newest first. */
  listForRepo(repo: string): Memory[] {
    return (this.db
      .prepare('SELECT * FROM memories WHERE repo = ? ORDER BY updated_at DESC')
      .all(repo) as MemoryRow[])
      .map(toMemory);
  }

  /** Count memories for a repo. */
  countForRepo(repo: string): number {
    return (this.db
      .prepare('SELECT COUNT(*) as n FROM memories WHERE repo = ?')
      .get(repo) as { n: number }).n;
  }

  /** Mark a memory as seen by the user. */
  markSeen(id: number): void {
    this.db.prepare('UPDATE memories SET unseen_by_user = 0 WHERE id = ?').run(id);
  }

  /** Mark several memories as seen by the user, in batches under SQLite's variable limit. */
  markSeenMany(ids: number[]): void {
    const batch = 500;
    this.db.transaction(() => {
      for (let i = 0; i < ids.length; i += batch) {
        const chunk = ids.slice(i, i + batch);
        const marks = chunk.map(() => '?').join(', ');
        this.db.prepare(`UPDATE memories SET unseen_by_user = 0 WHERE id IN (${marks})`).run(...chunk);
      }
    })();
  }

  /**
   * Mark memories as used (for usage tracking), and note that this worker read
   * them and how, once per lesson and way with its latest read, for the button by its name.
   */
  recordUsage(ids: number[], workerId: string, ticketKey: string, how: MemoryUseHow): void {
    if (ids.length === 0) return;
    const now = new Date().toISOString();
    const stmt = this.db.prepare(`
      UPDATE memories SET use_count = use_count + 1, last_used_at = ?, stale = 0
      WHERE id = ?
    `);
    // A worker the office no longer has, or a lesson deleted meanwhile, is left out.
    // Read again the same way, a lesson keeps one row and moves up to its latest read.
    const use = this.db.prepare(`
      INSERT INTO memory_uses (memory_id, worker_id, how, used_at)
      SELECT ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM agents WHERE id = ?) AND EXISTS (SELECT 1 FROM memories WHERE id = ?)
      ON CONFLICT (memory_id, worker_id, how) DO UPDATE SET used_at = excluded.used_at
    `);
    this.db.transaction(() => {
      for (const id of ids) {
        stmt.run(now, id);
        use.run(id, workerId, how, now, workerId, id);
      }
    })();
  }

  /** Flag memories that haven't been used in STALE_DAYS. */
  flagStale(): number {
    const cutoff = new Date(Date.now() - STALE_DAYS * 24 * 60 * 60 * 1000).toISOString();
    const { changes } = this.db.prepare(`
      UPDATE memories SET stale = 1
      WHERE stale = 0 AND (last_used_at IS NULL OR last_used_at < ?)
        AND created_at < ?
    `).run(cutoff, cutoff);
    return changes;
  }

  /* ---------- Search ---------- */

  /**
   * Hybrid search: FTS5 keyword search + vector similarity, merged and ranked.
   *
   * @param repo The repo to search in, or null for every repo. A repo's
   *   search also takes in the global lessons unless `withGlobal` is false.
   * @param query The search query (ticket title/description or free text)
   * @param limit Max results to return
   * @param boostFiles Files to boost (paths the ticket likely touches)
   * @param minSimilarity Keep only memories at least this close in meaning, or
   *   tagged with one of boostFiles. Without it a shared keyword is enough.
   * @param withGlobal Whether a repo's search takes in the global lessons
   */
  async search(
    repo: string | null,
    query: string,
    limit = 15,
    boostFiles: string[] = [],
    minSimilarity?: number,
    withGlobal = true,
  ): Promise<MemoryMatch[]> {
    await this.settled();
    // A null repo already takes in every repo's lessons, the global ones too.
    const also = repo !== null && withGlobal ? GLOBAL_REPO : null;
    // Get all memories for this repo, and the global ones
    const all = (repo === null
      ? this.db.prepare('SELECT * FROM memories').all()
      : this.db.prepare('SELECT * FROM memories WHERE repo IN (?, ?)').all(repo, also)) as MemoryRow[];

    if (all.length === 0) return [];

    // FTS5 keyword search
    const ftsMatches = new Map<number, number>();
    const match = ftsQuery(query);
    // A query of only short or common words has nothing to match on.
    if (match) {
      try {
        // The index holds every repo's lessons, so filter before the limit or
        // other repos' matches can crowd this one's out.
        const ftsRows = this.db.prepare(`
          SELECT memories_fts.rowid AS rowid, bm25(memories_fts) as score
          FROM memories_fts
          JOIN memories ON memories.id = memories_fts.rowid
          WHERE memories_fts MATCH ? AND (? IS NULL OR memories.repo IN (?, ?))
          ORDER BY score
          LIMIT 50
        `).all(match, repo, repo, also) as Array<{ rowid: number; score: number }>;

        for (const row of ftsRows) {
          // BM25 returns negative scores (more negative = better match)
          // Normalize to 0-1 range
          ftsMatches.set(row.rowid, Math.min(1, -row.score / 10));
        }
      } catch {
        // The FTS index can fail to read; skip keyword matching
      }
    }

    // Vector similarity search
    const vectorMatches = new Map<number, number>();
    try {
      const queryVec = await this.embed(query);
      for (const row of all) {
        if (!row.embedding) continue;
        const memVec = new Float32Array(row.embedding.buffer, row.embedding.byteOffset, EMBEDDING_DIM);
        const sim = cosineSimilarity(queryVec, memVec);
        if (sim > 0.3) { // Minimum threshold
          vectorMatches.set(row.id, sim);
        }
      }
    } catch {
      // Embedding can fail; fall back to keyword-only
    }

    // File boost: memories mentioning relevant files get a boost
    const fileBoost = new Map<number, number>();
    if (boostFiles.length > 0) {
      const boostSet = new Set(boostFiles.map((f) => f.toLowerCase()));
      for (const row of all) {
        const files = safeJsonArray(row.files);
        const matchCount = files.filter((f) => boostSet.has(f.toLowerCase())).length;
        if (matchCount > 0) {
          fileBoost.set(row.id, Math.min(0.3, matchCount * 0.1));
        }
      }
    }

    // Merge scores
    const scores = new Map<number, number>();
    const allIds = new Set([...ftsMatches.keys(), ...vectorMatches.keys(), ...fileBoost.keys()]);

    for (const id of allIds) {
      if (minSimilarity !== undefined && (vectorMatches.get(id) ?? 0) < minSimilarity && !fileBoost.has(id)) continue;
      const fts = ftsMatches.get(id) ?? 0;
      const vec = vectorMatches.get(id) ?? 0;
      const boost = fileBoost.get(id) ?? 0;

      // Weighted combination: vector similarity is primary, FTS adds precision
      const score = vec * 0.6 + fts * 0.3 + boost + 0.1;
      scores.set(id, score);
    }

    // Sort by score and return top results
    const sorted = [...scores.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, limit);

    const rowsById = new Map(all.map((r) => [r.id, r]));
    return sorted
      .map(([id, score]) => {
        const row = rowsById.get(id);
        if (!row) return null;
        return { memory: toMemory(row), score };
      })
      .filter((m): m is MemoryMatch => m !== null);
  }

  /**
   * Find memories related to a given lesson, for deduplication.
   * A worker should update an existing memory rather than create a near-duplicate.
   * A global lesson that already says it counts too.
   */
  async findRelated(repo: string, lesson: string, threshold = 0.8): Promise<Memory[]> {
    const matches = await this.search(repo, lesson, 5);
    return matches
      .filter((m) => m.score >= threshold)
      .map((m) => m.memory);
  }

  /* ---------- Re-embedding ---------- */

  /**
   * Re-embed memories that use an old model.
   * Run in the background when the model changes.
   */
  async reembed(repo: string, batchSize = 50): Promise<number> {
    await this.settled();
    const outdated = this.db.prepare(`
      SELECT id, lesson FROM memories
      WHERE repo = ? AND (embedding_model IS NULL OR embedding_model != ?)
      LIMIT ?
    `).all(repo, EMBEDDING_MODEL, batchSize) as Array<{ id: number; lesson: string }>;

    if (outdated.length === 0) return 0;

    const update = this.db.prepare(`
      UPDATE memories SET embedding = ?, embedding_model = ? WHERE id = ?
    `);

    let count = 0;
    for (const row of outdated) {
      try {
        const vec = await this.embed(row.lesson);
        update.run(Buffer.from(vec.buffer), EMBEDDING_MODEL, row.id);
        count++;
      } catch {
        // Skip failures
      }
    }

    return count;
  }

  /**
   * Re-embed every repo's outdated memories, a batch at a time, until none are
   * left or a batch makes no progress (the model can't load). Run in the
   * background at startup.
   */
  async reembedAll(batchSize = 50): Promise<number> {
    const repos = (this.db.prepare(`
      SELECT DISTINCT repo FROM memories WHERE embedding_model IS NULL OR embedding_model != ?
    `).all(EMBEDDING_MODEL) as Array<{ repo: string }>).map((r) => r.repo);

    let total = 0;
    for (const repo of repos) {
      for (;;) {
        const count = await this.reembed(repo, batchSize);
        total += count;
        if (count === 0 || this.countOutdatedEmbeddings(repo) === 0) break;
      }
    }
    return total;
  }

  /** Count memories needing re-embedding. */
  countOutdatedEmbeddings(repo: string): number {
    return (this.db.prepare(`
      SELECT COUNT(*) as n FROM memories
      WHERE repo = ? AND (embedding_model IS NULL OR embedding_model != ?)
    `).get(repo, EMBEDDING_MODEL) as { n: number }).n;
  }

  /* ---------- Export ---------- */

  /** Export all memories for a repo as Markdown. */
  exportMarkdown(repo: string): string {
    const memories = this.listForRepo(repo);
    const global = repo === GLOBAL_REPO;
    if (memories.length === 0) return `# Memories\n\nNo memories saved for ${global ? 'all repos' : 'this repo'} yet.`;

    const lines = ['# Memories', '', global ? 'Global lessons, for all repos' : `Exported from ${repo}`, ''];

    const byKind = new Map<MemoryKind, Memory[]>();
    for (const m of memories) {
      const list = byKind.get(m.kind) ?? [];
      list.push(m);
      byKind.set(m.kind, list);
    }

    const kindLabels: Record<MemoryKind, string> = {
      convention: 'Conventions',
      gotcha: 'Gotchas',
      correction: 'Corrections',
      review: 'From Reviews',
      approval: 'Approval Patterns',
    };

    for (const [kind, label] of Object.entries(kindLabels)) {
      const list = byKind.get(kind as MemoryKind);
      if (!list?.length) continue;

      lines.push(`## ${label}`, '');
      for (const m of list) {
        lines.push(`- ${m.lesson}`);
        if (m.files.length > 0) {
          lines.push(`  - Files: ${m.files.join(', ')}`);
        }
        if (m.source === 'review' && m.reviewer) {
          lines.push(`  - From ${m.reviewer}'s review${m.threadUrl ? `: ${m.threadUrl}` : ''}`);
        }
      }
      lines.push('');
    }

    return lines.join('\n');
  }
}

/* ---------- Helpers ---------- */

function cosineSimilarity(a: Float32Array, b: Float32Array): number {
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i]! * b[i]!;
    normA += a[i]! * a[i]!;
    normB += b[i]! * b[i]!;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom === 0 ? 0 : dot / denom;
}

function safeJsonArray(text: string): string[] {
  try {
    const parsed = JSON.parse(text);
    return Array.isArray(parsed) ? parsed.filter((x): x is string => typeof x === 'string') : [];
  } catch {
    return [];
  }
}
