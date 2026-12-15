import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const HOME = process.env.AGENT_OFFICE_E2E_HOME!;
const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';

const api = (path: string, init: RequestInit = {}) =>
  fetch(`http://127.0.0.1:${process.env.AGENT_OFFICE_E2E_PORT}${path}`, {
    ...init,
    headers: { 'content-type': 'application/json', 'x-agent-office-token': readFileSync(join(HOME, 'session-token'), 'utf8').trim() },
  });

test.beforeAll(async () => {
  await api('/api/account', { method: 'POST', body: JSON.stringify({ userId: USER_ID }) });
});

async function signedIn(page: Page): Promise<void> {
  const user = { id: USER_ID, aud: 'authenticated', role: 'authenticated', email: 'qa@example.com', app_metadata: {}, user_metadata: {}, created_at: '2026-01-01T00:00:00Z' };
  const session = { access_token: 'qa-access', refresh_token: 'qa-refresh', token_type: 'bearer', expires_in: 86400, expires_at: 4102444800, user };
  await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEY, JSON.stringify(session)]);
  const rows: Record<string, unknown> = {
    profiles: { user_id: USER_ID, username: 'qa', username_set_at: '2026-01-01T00:00:00Z' },
    onboarding_referrals: { user_id: USER_ID, source: 'other', other_text: 'qa', answered_at: '2026-01-01T00:00:00Z' },
  };
  await page.route('**://*.supabase.co/**', (route) => {
    const url = new URL(route.request().url());
    if (url.pathname === '/auth/v1/user') return route.fulfill({ json: user });
    const table = url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : '';
    const row = rows[table];
    if (!row) return route.fulfill({ json: [] });
    const one = (route.request().headers().accept ?? '').includes('vnd.pgrst.object');
    return route.fulfill({ json: one ? row : [row] });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
}

/**
 * Waits until the office has finished starting up: two seconds without a long
 * task of half a second, as logged in `window.longTasks`. Gives back the time
 * then, so a test can time only what comes after.
 */
async function settled(page: Page): Promise<number> {
  await expect(async () => {
    const quiet = await page.evaluate(() => {
      const ends = (window as unknown as { longTasks: { start: number; duration: number }[] }).longTasks
        .filter((t) => t.duration >= 500)
        .map((t) => t.start + t.duration);
      return performance.now() - Math.max(0, ...ends) >= 2000;
    });
    expect(quiet).toBe(true);
  }).toPass({ timeout: 60_000 });
  return page.evaluate(() => performance.now());
}

test.describe('Workers panel', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
    await page.getByRole('button', { name: 'Workers', exact: true }).click();
  });

  test('opens from the toolbar, titled Workers, and lists Pam, the built-in receptionist, as the only worker', async ({ page }) => {
    const panel = page.locator('#workersPanel');
    await expect(panel).toBeVisible();
    await expect(panel.getByRole('heading', { name: 'Workers' })).toBeVisible();
    await expect(page.locator('#workersSub')).toHaveText('1 worker');
    await expect(page.locator('#workersList')).toContainText('Pam');
  });

  test('the Previous tab says "No previous workers" and "Completed and fired workers will appear here."', async ({ page }) => {
    await page.getByRole('tab', { name: 'Previous', exact: true }).click();
    await expect(page.getByRole('tab', { name: 'Previous', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(page.locator('#workersSub')).toHaveText('No previous workers');
    await expect(page.locator('#workersList .empty')).toHaveText('Completed and fired workers will appear here.');
  });

  test('the close button closes the panel and the toolbar button opens it again', async ({ page }) => {
    await page.getByRole('button', { name: 'Close workers' }).click();
    await expect(page.locator('#workersPanel')).toBeHidden();
    await page.getByRole('button', { name: 'Workers', exact: true }).click();
    await expect(page.locator('#workersPanel')).toBeVisible();
  });
});

test.describe('Settings over the side panels', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
  });

  for (const [name, button, panel] of [['Hire', 'Hire', '#ticketPanel'], ['Workers', 'Workers', '#workersPanel']] as const) {
    test(`${name} stays open under Settings, which is on top, and is there again when Settings closes`, async ({ page }) => {
      await page.getByRole('button', { name: button, exact: true }).click();
      await expect(page.locator(panel)).toBeVisible();

      await page.getByRole('button', { name: 'Settings' }).first().click();
      await expect(page.locator('#settingsPanel')).toBeVisible();
      await expect(page.locator(panel)).toBeVisible();
      const zIndex = (selector: string) => page.locator(selector).evaluate((node) => Number(getComputedStyle(node).zIndex) || 0);
      expect(await zIndex('#settingsPanel')).toBeGreaterThan(await zIndex(panel));
      await page.locator(panel).evaluate((node) => node.classList.add('on-top'));
      expect(await zIndex('#settingsPanel')).toBeGreaterThan(await zIndex(panel));

      await page.getByRole('button', { name: 'Close settings' }).click();
      await expect(page.locator('#settingsPanel')).toBeHidden();
      await expect(page.locator(panel)).toBeVisible();

      await page.getByRole('button', { name: 'Settings' }).first().click();
      await page.keyboard.press('Escape');
      await expect(page.locator('#settingsPanel')).toBeHidden();
      await expect(page.locator(panel)).toBeVisible();
    });
  }

  for (const [name, button, panel] of [['Hire', 'Hire', '#ticketPanel'], ['Workers', 'Workers', '#workersPanel']] as const) {
    test(`Tab from the Settings button never lands in ${name} beneath it, and ${name} takes focus again once Settings closes`, async ({ page }) => {
      await page.getByRole('button', { name: button, exact: true }).click();
      await page.getByRole('button', { name: 'Settings' }).first().click();
      await expect(page.locator(panel)).toHaveJSProperty('inert', true);
      await page.locator('#openSettings').focus();
      for (let i = 0; i < 6; i++) {
        await page.keyboard.press('Tab');
        expect(await page.evaluate((selector) => document.querySelector(selector)!.contains(document.activeElement), panel)).toBe(false);
      }
      await page.getByRole('button', { name: 'Close settings' }).click();
      await expect(page.locator(panel)).toHaveJSProperty('inert', false);
      await page.locator(`${panel} button:visible`).first().focus();
      expect(await page.evaluate((selector) => document.querySelector(selector)!.contains(document.activeElement), panel)).toBe(true);
    });
  }

  test('a Settings shortcut leaves Hire open, and the Memory tab leaves Workers open', async ({ page }) => {
    await page.getByRole('button', { name: 'Hire', exact: true }).click();
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('open-workspace-repos')));
    await expect(page.locator('#settingsPanel')).toBeVisible();
    await expect(page.locator('#ticketPanel')).toBeVisible();
    await page.getByRole('button', { name: 'Close settings' }).click();
    await page.getByRole('button', { name: 'Close hiring' }).click();

    await page.getByRole('button', { name: 'Workers', exact: true }).click();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('tab', { name: 'Memory', exact: true }).click();
    await expect(page.locator('#workersPanel')).toBeVisible();
  });

  test('Ideas and Messages still close when Settings opens', async ({ page }) => {
    for (const [open, panel] of [[() => page.keyboard.press('i'), '#ideasPanel'], [() => page.getByRole('button', { name: 'Messages', exact: true }).click(), '#messagesPanel']] as const) {
      // The shortcut is wired up as the office finishes starting, so try it until it answers.
      await expect(async () => {
        if (await page.locator(panel).isHidden()) await open();
        await expect(page.locator(panel)).toBeVisible({ timeout: 1000 });
      }).toPass();
      await page.getByRole('button', { name: 'Settings' }).first().click();
      await expect(page.locator('#settingsPanel')).toBeVisible();
      await expect(page.locator(panel)).toBeHidden();
      await page.getByRole('button', { name: 'Close settings' }).click();
    }
  });
});

test.describe('Offices (Settings → Perks)', () => {
  test.beforeEach(async ({ page }) => {
    await signedIn(page);
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('tab', { name: 'Perks', exact: true }).click();
  });

  test('with no offices made, Your offices holds only Create office', async ({ page }) => {
    const own = page.getByRole('radiogroup', { name: 'User generated offices' });
    await expect(page.getByText('Your offices', { exact: true })).toBeVisible();
    await expect(own.locator('.room-pick')).toHaveCount(1);
    await expect(own.getByRole('button', { name: 'Create office' })).toBeVisible();
  });

  test('Create office opens "Create an office", an empty description asks "Describe the office you want first.", and Cancel closes it and makes nothing', async ({ page }) => {
    await page.getByRole('button', { name: 'Create office' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create an office' });
    await expect(dialog).toBeVisible();
    await dialog.getByRole('button', { name: 'Suggest details' }).click();
    await expect(dialog.getByText('Describe the office you want first.')).toBeVisible();
    await dialog.getByRole('button', { name: 'Cancel' }).click();
    await expect(dialog).toBeHidden();
    const offices = (await (await api('/api/offices')).json()) as { offices: unknown[]; generations: unknown[] };
    expect(offices).toEqual({ offices: [], generations: [] });
  });

  test('Escape closes the Create an office dialog', async ({ page }) => {
    await page.getByRole('button', { name: 'Create office' }).click();
    const dialog = page.getByRole('dialog', { name: 'Create an office' });
    await expect(dialog).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(dialog).toBeHidden();
  });
});

// Settings → Perks → Limited time: "One switch covers every season, so only the season on now is listed with it, and the next one to come."
// Windows: Halloween Oct 10 – Oct 31, Thanksgiving Nov 8 – Nov 28, Christmas Dec 1 – Dec 26, New Year Dec 27 – Jan 2.
test.describe('Seasons (Settings → Perks)', () => {
  const openPerks = async (page: Page, today: string) => {
    await page.clock.setFixedTime(new Date(`${today}T12:00:00`));
    await signedIn(page);
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('tab', { name: 'Perks', exact: true }).click();
    await expect(page.getByText('Limited time', { exact: true })).toBeVisible();
    return page.locator('#perksCard .perk-row').filter({ has: page.locator('.perk-limited') });
  };
  const SEASONS = [
    ['2026-10-15', 'Halloween', 'Thanksgiving', 'Starts Nov 8'],
    ['2026-11-10', 'Thanksgiving', 'Christmas', 'Starts Dec 1'],
    ['2026-12-05', 'Christmas', 'New Year', 'Starts Dec 27'],
    ['2026-12-30', 'New Year', 'Halloween', 'Starts Oct 10'],
  ] as const;

  for (const [today, now, next, starts] of SEASONS) {
    test(`on ${today} ${now} is listed "On now" with the switch, and ${next} is listed "${starts}" with no switch`, async ({ page }) => {
      const rows = await openPerks(page, today);
      await expect(rows).toHaveCount(2);
      await expect(rows.nth(0).locator('.perk-name')).toHaveText(now);
      await expect(rows.nth(0).locator('.perk-limited')).toHaveText('On now');
      await expect(rows.nth(0).getByRole('checkbox', { name: 'Seasonal decorations' })).toBeChecked();
      await expect(rows.nth(0).locator('.perk-desc')).toContainText('The switch covers every season.');
      await expect(rows.nth(1).locator('.perk-name')).toHaveText(next);
      await expect(rows.nth(1).locator('.perk-limited')).toHaveText(starts);
      await expect(rows.nth(1).getByRole('checkbox')).toHaveCount(0);
    });
  }

  for (const today of ['2026-11-08', '2026-11-28']) {
    test(`on ${today} Thanksgiving is on now (Nov 8 – Nov 28)`, async ({ page }) => {
      const rows = await openPerks(page, today);
      await expect(rows.filter({ hasText: 'Thanksgiving' }).locator('.perk-limited')).toHaveText('On now');
    });
  }

  test('on Nov 7 Thanksgiving is not on yet and starts Nov 8', async ({ page }) => {
    const rows = await openPerks(page, '2026-11-07');
    await expect(rows.filter({ hasText: 'Thanksgiving' }).locator('.perk-limited')).toHaveText('Starts Nov 8');
  });

  test('on Nov 29 Thanksgiving is over, so no season is on and only Christmas, starting Dec 1, is listed', async ({ page }) => {
    const rows = await openPerks(page, '2026-11-29');
    await expect(rows).toHaveCount(1);
    await expect(rows.locator('.perk-name')).toHaveText('Christmas');
    await expect(rows.locator('.perk-limited')).toHaveText('Starts Dec 1');
  });

  test('on a slow machine Limited time still shows, and the page keeps answering while the room pictures draw', async ({ page }) => {
    test.setTimeout(120_000);
    await page.clock.setFixedTime(new Date('2026-12-30T12:00:00'));
    await page.addInitScript(() => {
      const tasks: { start: number; duration: number }[] = [];
      Object.assign(window, { longTasks: tasks });
      new PerformanceObserver((list) => list.getEntries().forEach((t) => tasks.push({ start: t.startTime, duration: t.duration }))).observe({ type: 'longtask' });
    });
    await signedIn(page);
    const cdp = await page.context().newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    // Timed from when the office has started up, since its own first frames hold up a busy machine whatever Settings draws.
    const opened = await settled(page);
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('tab', { name: 'Perks', exact: true }).click();
    await expect(page.getByText('Limited time', { exact: true })).toBeVisible();
    await expect(page.locator('#perksCard .perk-limited').first()).toHaveText('On now');

    // Every room style has its picture, or has none to show, and no moment of drawing them held the page up for a second.
    await expect(async () => {
      const drawn = await page.evaluate(() =>
        [...document.querySelectorAll('#officeStyleCard .room-picks:not(.office-picks) .room-pick')].every(
          (pick) => pick.classList.contains('no-pic') || pick.querySelector('img')?.getAttribute('src'),
        ),
      );
      expect(drawn).toBe(true);
    }).toPass({ timeout: 90_000 });
    const longest = await page.evaluate(
      (from) => Math.max(0, ...(window as unknown as { longTasks: { start: number; duration: number }[] }).longTasks.filter((t) => t.start >= from).map((t) => t.duration)),
      opened,
    );
    expect(longest).toBeLessThan(1000);
  });

  test('the one Seasonal decorations switch turns every season off and stays off after a reload', async ({ page }) => {
    const rows = await openPerks(page, '2026-11-10');
    await rows.nth(0).locator('.perk-slider').click();
    await expect(rows.nth(0).getByRole('checkbox', { name: 'Seasonal decorations' })).not.toBeChecked();
    await page.reload();
    await page.getByRole('button', { name: 'Settings' }).first().click();
    await page.getByRole('tab', { name: 'Perks', exact: true }).click();
    const box = page.getByRole('checkbox', { name: 'Seasonal decorations' });
    await expect(box).not.toBeChecked();
    await page.locator('#perksCard .perk-row', { hasText: 'Thanksgiving' }).locator('.perk-slider').click();
    await expect(box).toBeChecked();
  });
});
