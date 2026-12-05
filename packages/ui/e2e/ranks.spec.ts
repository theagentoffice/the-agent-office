import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

const row = (position: number, extra: Record<string, unknown> = {}) => ({
  user_id: `u${position}`, username: `player${position}`, avatar_url: null, position, xp: 10_000 - position * 100, level: 20 - (position % 10),
  competitive_rank: null, population: 50, captured_at: '2026-11-10T12:00:00Z', is_me: false, ...extra,
});

async function signedIn(page: Page, board: unknown[]): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value!), [STORAGE_KEY, JSON.stringify(session)]);
  const rows: Record<string, unknown> = {
    profiles: { user_id: USER_ID, username: 'qa', username_set_at: '2026-01-01T00:00:00Z' },
    onboarding_referrals: { user_id: USER_ID, source: 'other', other_text: 'qa', answered_at: '2026-01-01T00:00:00Z' },
  };
  await page.route('**://*.supabase.co/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    if (url.pathname === '/rest/v1/rpc/get_leaderboard') return route.fulfill({ json: board });
    const table = url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : '';
    const one = rows[table];
    if (!one) return route.fulfill({ json: [] });
    return route.fulfill({ json: (route.request().headers().accept ?? '').includes('vnd.pgrst.object') ? one : [one] });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
}

// ranks.ts: levelLabel is "Lv N, or null for a player whose competitive rank stands in for their level".
test.describe('rank chip', () => {
  test('shows the competitive rank and no level number for a player who holds one', async ({ page }) => {
    await signedIn(page, [row(1, { is_me: true, competitive_rank: 'first' })]);
    const chip = page.locator('#rankChip');
    await expect(chip.locator('#sRank')).toHaveText('The Singularity');
    await expect(chip.locator('#sLevel')).toBeHidden();
    await expect(chip).toHaveAttribute('aria-label', 'The Singularity. Show progress, ranks and leaderboard');
  });

  test('shows "Lv N" with the level rank for a player without a competitive rank', async ({ page }) => {
    await signedIn(page, [row(1, { is_me: true })]);
    await expect(page.locator('#sLevel')).toHaveText(/^Lv \d+$/);
    await expect(page.locator('#rankChip')).toHaveAttribute('aria-label', /^Level \d+, /);
  });
});

// ranks.ts progressSubtitle: "level and rank progress, or just the xp total once a competitive rank applies".
test.describe('Ranks → Progress', () => {
  test('shows level and rank progress for a player without a competitive rank', async ({ page }) => {
    await signedIn(page, [row(1, { is_me: true })]);
    await page.locator('#rankChip').click();
    await page.getByRole('tab', { name: 'Progress' }).click();
    await expect(page.locator('#ranksSub')).toHaveText(/^Level \d+ · [\d,]+ \/ [\d,]+ xp to next level · [\d,]+ xp total/);
  });

  test('shows only the xp total, with no level, once a competitive rank applies', async ({ page }) => {
    await signedIn(page, [row(1, { is_me: true, competitive_rank: 'first' })]);
    await page.locator('#rankChip').click();
    await page.getByRole('tab', { name: 'Progress' }).click();
    await expect(page.locator('#ranksSub')).toHaveText(/^[\d,]+ xp total$/);
  });
});

test.describe('Ranks → Leaderboard', () => {
  test('lists the top 10 only, pins a player below them under "Your position", and hides the level of a competitive rank holder', async ({ page }) => {
    const board = [
      row(1, { competitive_rank: 'first' }),
      ...Array.from({ length: 11 }, (_, i) => row(i + 2)),
      row(40, { username: 'qa', is_me: true }),
    ];
    await signedIn(page, board);
    await page.locator('#rankChip').click();
    await page.getByRole('tab', { name: 'Leaderboard' }).click();
    const list = page.locator('#leaderboardList .leaderboard-row');
    await expect(list).toHaveCount(10);
    await expect(list.last().locator('.leaderboard-position')).toHaveText('#10');
    await expect(list.first()).toContainText('The Singularity');
    await expect(list.first().locator('.leaderboard-level')).toHaveCount(0);
    await expect(list.nth(1).locator('.leaderboard-level')).toHaveText(/^Lv \d+$/);
    const me = page.locator('#leaderboardMe');
    await expect(me.locator('.leaderboard-you-label')).toHaveText('Your position');
    await expect(me.locator('.leaderboard-position')).toHaveText('#40');
  });

  test('a player inside the top 10 gets no "Your position" row', async ({ page }) => {
    await signedIn(page, [...Array.from({ length: 10 }, (_, i) => row(i + 1, i === 9 ? { is_me: true } : {}))]);
    await page.locator('#rankChip').click();
    await page.getByRole('tab', { name: 'Leaderboard' }).click();
    await expect(page.locator('#leaderboardList .leaderboard-row')).toHaveCount(10);
    await expect(page.locator('#leaderboardMe .leaderboard-you-label')).toHaveCount(0);
  });
});
