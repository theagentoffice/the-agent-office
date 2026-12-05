import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { LeaderboardRow } from './auth.js';
import { defaultAvatar, type AvatarDocument } from './avatar.js';
import { leaderboardAvatar, leaderboardLeaders, leaderboardRankName, levelLabel, pinnedLeaderboardRow, progressSubtitle } from './ranks.js';

const row = (position: number, isMe = false, competitive_rank: LeaderboardRow['competitive_rank'] = null): LeaderboardRow => ({
  user_id: String(position), username: `agent_${position}`, avatar_url: null, position, xp: 1000 - position,
  level: 3, competitive_rank, population: 100, captured_at: '2026-10-09T18:00:00.000Z', is_me: isMe,
});

describe('leaderboard presentation', () => {
  it('pins the signed-in player only when they are outside the visible leaders', () => {
    assert.equal(pinnedLeaderboardRow([row(1), row(10, true)]), null);
    assert.equal(pinnedLeaderboardRow([row(1), row(12, true)])?.position, 12);
  });

  it('shows the top 10 only', () => {
    const rows = [...Array.from({ length: 11 }, (_, i) => row(i + 1)), row(40, true)];
    assert.deepEqual(leaderboardLeaders(rows).map((r) => r.position), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  });

  it('uses a competitive name when awarded and the level rank otherwise', () => {
    assert.equal(leaderboardRankName(row(1, false, 'first')), 'The Singularity');
    assert.equal(leaderboardRankName(row(80)), 'Junior Dev');
  });

  it('drops the level number once a competitive rank applies', () => {
    assert.equal(levelLabel(15, 'first'), null);
    assert.equal(levelLabel(15, null), 'Lv 15');
  });

  it('shows only the xp total in the Progress subtitle for a competitive rank holder', () => {
    const game = { xp: 12_345, level: 15, xpIntoLevel: 345, xpPerLevel: 1000 };
    assert.equal(progressSubtitle(game, 'first'), '12,345 xp total');
    const plain = progressSubtitle(game, null);
    assert.match(plain, /^Level 15 · 345 \/ 1,000 xp to next level · 12,345 xp total · /);
  });

  it('shows the default bot for a player without a picture, and when theirs fails to load', () => {
    let failed: (() => void) | undefined;
    const img = { src: '', addEventListener: (_: string, fn: () => void) => { failed = fn; } } as unknown as HTMLImageElement;
    const doc: AvatarDocument = { createElement: () => img };
    assert.equal(leaderboardAvatar(row(4), doc).src, defaultAvatar('agent_4'));
    const url = 'https://hxqmsyucmccdohamoapl.supabase.co/storage/v1/object/public/avatars/missing.webp?v=1';
    assert.equal(leaderboardAvatar({ ...row(5, true), avatar_url: url }, doc).src, url);
    failed?.();
    assert.equal(img.src, defaultAvatar('agent_5'));
  });
});
