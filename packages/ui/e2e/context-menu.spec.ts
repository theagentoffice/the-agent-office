import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';

const USER_ID = '3f2b8c1e-5d4a-4b7e-8c9d-1a2b3c4d5e6f';
const STORAGE_KEY = 'sb-hxqmsyucmccdohamoapl-auth-token';
const PDF = { path: '/notes/PAM/docs/report.pdf', rel: 'docs/report.pdf', status: 'binary', contents: '', bytes: 5 };
/** A one-pixel PNG. */
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==', 'base64');

type Snapshot = { agents: Record<string, unknown>[]; messages: Record<string, unknown>[] };

/** Pam's chat names `docs/report.pdf`, and `also` when given, and holds a picture; what Download and Show in Finder asked for is kept. */
async function pamWithFiles(page: Page, also?: string): Promise<{ revealed: string[] }> {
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
    const one = rows[url.pathname.startsWith('/rest/v1/') ? url.pathname.slice('/rest/v1/'.length) : ''];
    if (!one) return route.fulfill({ json: [] });
    return route.fulfill({ json: (route.request().headers().accept ?? '').includes('vnd.pgrst.object') ? one : [one] });
  });
  const givePam = (snapshot: Snapshot) => {
    const pam = snapshot.agents.find((a) => a.builtInPam);
    if (pam && !snapshot.messages.some((m) => m.id === 900001)) {
      snapshot.messages.push({
        id: 900001, agentId: pam.id, conversationId: 1, role: 'agent', text: 'The report is `docs/report.pdf`, and here is the picture.', createdAt: '2026-11-18T00:00:00.000Z',
        attachments: [{ name: 'shot.png', mimeType: 'image/png', size: PNG.length, file: 'shot.png' }],
      });
      if (also) snapshot.messages.push({ id: 900002, agentId: pam.id, conversationId: 1, role: 'agent', text: `I saved it at \`${also}\`.`, createdAt: '2026-11-18T00:00:01.000Z' });
    }
    return snapshot;
  };
  await page.route('**/api/state', async (route) => {
    const res = await route.fetch();
    await route.fulfill({ response: res, json: givePam((await res.json()) as Snapshot) });
  });
  await page.routeWebSocket('**/ws', (ws) => {
    const server = ws.connectToServer();
    ws.onMessage((message) => server.send(message));
    server.onMessage((message) => {
      const event = JSON.parse(String(message)) as { type: string; snapshot?: Snapshot };
      if (event.type === 'snapshot' && event.snapshot) givePam(event.snapshot);
      ws.send(JSON.stringify(event));
    });
  });
  const revealed: string[] = [];
  await page.route(/\/api\/agents\/[^/]+\/files$/, (route) => route.fulfill({ json: { paths: ['docs/report.pdf'], truncated: false } }));
  await page.route(/\/api\/agents\/[^/]+\/file\?/, (route) => route.fulfill({ json: PDF }));
  await page.route(/\/api\/agents\/[^/]+\/file\/open$/, (route) => route.fulfill({ json: { ok: true } }));
  await page.route(/\/api\/agents\/[^/]+\/file\/reveal$/, async (route) => {
    revealed.push((route.request().postDataJSON() as { path: string }).path);
    await route.fulfill({ json: { ok: true } });
  });
  await page.route(/\/api\/agents\/[^/]+\/uploads\/shot\.png$/, (route) => route.fulfill({ body: PNG, contentType: 'image/png' }));
  await page.route(/\/api\/agents\/[^/]+\/uploads\/shot\.png\/reveal$/, async (route) => {
    revealed.push('upload:shot.png');
    await route.fulfill({ json: { ok: true } });
  });
  await page.goto('/');
  await expect(page.locator('#signIn')).toBeHidden();
  // A download skips the page's routes, so the office sends a real file from Pam's folder.
  const { agents } = (await (await page.request.get('/api/state')).json()) as { agents: { builtInPam?: boolean; worktreePath: string }[] };
  const folder = agents.find((a) => a.builtInPam)!.worktreePath;
  mkdirSync(join(folder, 'docs'), { recursive: true });
  writeFileSync(join(folder, 'docs', 'report.pdf'), '%PDF\0');
  await page.getByRole('button', { name: 'Workers', exact: true }).click();
  await page.locator('#workersList .worker-row', { hasText: 'Pam' }).click();
  return { revealed };
}

const pdfLink = (page: Page) => page.locator('#agentBody .file-link', { hasText: 'docs/report.pdf' }).last();
/** The words of Pam's message, starting "The report is". */
const pamWords = (page: Page) => page.locator('#agentBody .msg', { hasText: 'here is the picture' }).last().locator(':scope > div').first();
const picture = (page: Page) => page.locator('#agentBody .msg-image').last();
const menu = (page: Page) => page.locator('.context-menu');
const labels = (page: Page) => menu(page).getByRole('menuitem').allTextContents();

test.describe('The right-click menu', () => {
  test('on a file in the chat, downloads it and shows it in Finder', async ({ page }) => {
    const { revealed } = await pamWithFiles(page);
    await pdfLink(page).click({ button: 'right' });
    expect(await labels(page)).toEqual(['Download', 'Show in Finder']);
    const download = page.waitForEvent('download');
    await menu(page).getByRole('menuitem', { name: 'Download' }).click();
    expect((await download).suggestedFilename()).toBe('report.pdf');
    await expect(menu(page)).toHaveCount(0);

    await pdfLink(page).click({ button: 'right' });
    await menu(page).getByRole('menuitem', { name: 'Show in Finder' }).click();
    await expect.poll(() => revealed).toEqual(['docs/report.pdf']);
  });

  test('says so when the file to download is gone, and saves nothing', async ({ page }) => {
    await pamWithFiles(page);
    await page.route(/\/api\/agents\/[^/]+\/file\/download\?/, (route) => route.fulfill({ status: 404, json: { error: 'docs/report.pdf is not there.' } }));
    const downloads: unknown[] = [];
    page.on('download', (d) => downloads.push(d));
    await pdfLink(page).click({ button: 'right' });
    await menu(page).getByRole('menuitem', { name: 'Download' }).click();
    await expect(page.locator('#toasts').getByText('docs/report.pdf is not there.')).toBeVisible();
    expect(downloads).toEqual([]);
  });

  test('on a full path out of the worker\'s folder, downloads it and shows it in Finder', async ({ page }) => {
    const summary = join(mkdtempSync(join(tmpdir(), 'agent-office-elsewhere-')), 'summary.txt');
    writeFileSync(summary, 'summary');
    const { revealed } = await pamWithFiles(page, summary);
    const link = page.locator('#agentBody .file-link', { hasText: summary }).last();
    await link.click({ button: 'right' });
    const download = page.waitForEvent('download');
    await menu(page).getByRole('menuitem', { name: 'Download' }).click();
    expect((await download).suggestedFilename()).toBe('summary.txt');
    await link.click({ button: 'right' });
    await menu(page).getByRole('menuitem', { name: 'Show in Finder' }).click();
    await expect.poll(() => revealed).toEqual([summary]);
  });

  test('says so in a notice when Show in Finder fails', async ({ page }) => {
    await pamWithFiles(page);
    await page.route(/\/api\/agents\/[^/]+\/file\/reveal$/, (route) => route.fulfill({ status: 404, json: { error: 'docs/report.pdf is not there.' } }));
    await pdfLink(page).click({ button: 'right' });
    await menu(page).getByRole('menuitem', { name: 'Show in Finder' }).click();
    await expect(page.locator('#toasts').getByText('docs/report.pdf is not there.')).toBeVisible();
  });

  test('on a picture in the chat, downloads it under its own name and shows it in Finder', async ({ page }) => {
    const { revealed } = await pamWithFiles(page);
    await picture(page).click({ button: 'right' });
    expect(await labels(page)).toEqual(['Download', 'Show in Finder']);
    const download = page.waitForEvent('download');
    await menu(page).getByRole('menuitem', { name: 'Download' }).click();
    expect((await download).suggestedFilename()).toBe('shot.png');

    await picture(page).click({ button: 'right' });
    await menu(page).getByRole('menuitem', { name: 'Show in Finder' }).click();
    await expect.poll(() => revealed).toEqual(['upload:shot.png']);
  });

  test('on a file in the Files view, shows it in Finder', async ({ page }) => {
    const { revealed } = await pamWithFiles(page);
    await page.locator('#viewFiles').click();
    const row = page.locator('#diffTree [data-item-path="docs/report.pdf"]');
    if (!(await row.isVisible())) await page.locator('#diffTree [data-item-path="docs/"], #diffTree [data-item-path="docs"]').first().click();
    await row.click({ button: 'right' });
    expect(await labels(page)).toEqual(['Download', 'Show in Finder']);
    await menu(page).getByRole('menuitem', { name: 'Show in Finder' }).click();
    await expect.poll(() => revealed).toEqual(['docs/report.pdf']);
  });

  test('on selected text, copies it', async ({ page, context }) => {
    await context.grantPermissions(['clipboard-read', 'clipboard-write']);
    await pamWithFiles(page);
    const words = pamWords(page);
    await words.selectText();
    const selected = await page.evaluate(() => document.getSelection()?.toString() ?? '');
    expect(selected).toContain('here is the picture');
    await words.click({ button: 'right', position: { x: 10, y: 8 } });
    expect(await labels(page)).toEqual(['Copy']);
    await menu(page).getByRole('menuitem', { name: 'Copy' }).click();
    await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(selected);
  });

  test('closes on Escape and on a click elsewhere, and leaves plain text to the system', async ({ page }) => {
    await pamWithFiles(page);
    await pdfLink(page).click({ button: 'right' });
    await expect(menu(page)).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);

    await pdfLink(page).click({ button: 'right' });
    await pamWords(page).click({ position: { x: 10, y: 8 } });
    await expect(menu(page)).toHaveCount(0);

    await page.evaluate(() => document.getSelection()?.removeAllRanges());
    await pamWords(page).click({ button: 'right', position: { x: 10, y: 8 } });
    await expect(menu(page)).toHaveCount(0);
  });

  test('works from the keyboard: opened on a focused file, arrows move, Enter picks, Escape gives focus back', async ({ page }) => {
    const { revealed } = await pamWithFiles(page);
    // What the browser sends for Shift+F10 or the menu key, which headless Chromium doesn't: a right-click with no pointer, on what has focus.
    const menuKey = () => page.evaluate(() => document.activeElement?.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, composed: true })));
    await pdfLink(page).focus();
    await menuKey();
    await expect(menu(page).getByRole('menuitem', { name: 'Download' })).toBeFocused();
    const link = (await pdfLink(page).boundingBox())!;
    const box = (await menu(page).boundingBox())!;
    expect(Math.abs(box.y - (link.y + link.height))).toBeLessThan(2);
    await page.keyboard.press('ArrowDown');
    await expect(menu(page).getByRole('menuitem', { name: 'Show in Finder' })).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(menu(page).getByRole('menuitem', { name: 'Download' })).toBeFocused();
    await page.keyboard.press('Escape');
    await expect(menu(page)).toHaveCount(0);
    await expect(pdfLink(page)).toBeFocused();

    await menuKey();
    await page.keyboard.press('End');
    await page.keyboard.press('Enter');
    await expect.poll(() => revealed).toEqual(['docs/report.pdf']);
  });

  test('stays on screen when opened by the bottom right corner', async ({ page }) => {
    await pamWithFiles(page);
    const viewport = page.viewportSize()!;
    await pdfLink(page).evaluate((link, { x, y }) => {
      link.dispatchEvent(new MouseEvent('contextmenu', { clientX: x, clientY: y, button: 2, bubbles: true, cancelable: true }));
    }, { x: viewport.width - 2, y: viewport.height - 2 });
    const box = (await menu(page).boundingBox())!;
    expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
    expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
  });
});
