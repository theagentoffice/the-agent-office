/**
 * replay_steps (issues #607 and #687): the steps of an issue report, replayed
 * in a headless Chrome against a worker's Preview (or an address the user
 * approved), stopping at each pin, box and note on the page it was left on
 * for a screenshot.
 *
 * It doesn't judge a note by its wording: notes ask for fixes, copy and design
 * changes alike, so the worker decides what each one means and checks it. What
 * the replay can tell by itself is whether it got to each note, and whether
 * the calls that failed for the tester fail again.
 *
 * The plan is made once from the report and both run here and written out as
 * a Playwright test, which the worker finishes with its own checks and keeps
 * as the change's regression test.
 */

import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { describeItem, failedCalls, ITEM_NAMES, pagePath, type Item, type Report, type Step } from './bug-report-format.js';

export type ReplayAction =
  | { kind: 'goto'; path: string; why: string }
  | { kind: 'reload' }
  /** A page the last action should have led to; opened directly if it didn't. */
  | { kind: 'arrive'; path: string }
  | { kind: 'new_tab'; path: string }
  | { kind: 'click'; selector: string; label: string }
  | { kind: 'fill'; selector: string; label: string; value: string }
  | { kind: 'check_box'; selector: string; label: string; on: boolean }
  | { kind: 'press'; selector: string; key: string }
  | { kind: 'note'; stop: NoteStop };

/** Where the replay stops for a pin, box or page note: the page it was left on, and a pin's element. */
export interface NoteStop {
  number: number;
  kind: Item['kind'];
  path: string;
  /** A pin's element, which must be on the page; null for a box or a page note. */
  selector: string | null;
  said: string;
}

export interface ReplayPlan {
  actions: ReplayAction[];
  /** Steps a replay can't take, said so in the result. */
  skipped: string[];
  needsSignIn: boolean;
}

export const noteStop = (item: Item): NoteStop => ({
  number: item.number,
  kind: item.kind,
  path: pagePath(item.url),
  selector: item.kind === 'pin' ? item.element.selector : null,
  said: describeItem(item),
});

/** The report's steps as actions, up to the item `untilNote` (all of them when not given). */
export function replayPlan(report: Report, untilNote?: number): ReplayPlan {
  const plan: ReplayPlan = { actions: [], skipped: [], needsSignIn: report.signedIn };
  const items = [...report.items].sort((a, b) => a.at - b.at).filter((i) => untilNote === undefined || i.number <= untilNote);
  const last = untilNote === undefined ? Infinity : (items.find((i) => i.number === untilNote)?.at ?? Infinity);
  const entries: Array<{ at: number; step?: Step; item?: Item }> = [
    ...report.steps.filter((s) => s.at <= last).map((step) => ({ at: step.at, step })),
    ...items.map((item) => ({ at: item.at, item })),
  ].sort((a, b) => a.at - b.at);

  let started = false;
  for (const { step, item } of entries) {
    if (item) {
      if (!started) {
        plan.actions.push({ kind: 'goto', path: pagePath(item.url), why: 'where the note was left' });
        started = true;
      }
      plan.actions.push({ kind: 'note', stop: noteStop(item) });
      continue;
    }
    if (!step) continue;
    switch (step.kind) {
      case 'open': {
        const path = pagePath(step.url);
        if (!started || step.how === 'typed' || step.how === 'start' || step.how === 'back_forward') plan.actions.push({ kind: 'goto', path, why: started ? 'the tester went there' : 'where the steps start' });
        else if (step.how === 'reload') plan.actions.push({ kind: 'reload' });
        else if (step.how === 'new_tab') plan.actions.push({ kind: 'new_tab', path });
        else plan.actions.push({ kind: 'arrive', path });
        started = true;
        break;
      }
      case 'click':
        if (!started) break;
        plan.actions.push({ kind: 'click', selector: step.selector, label: step.label });
        break;
      case 'type':
        if (step.masked) {
          plan.needsSignIn = true;
          plan.skipped.push(`Typing a password into ${step.label || step.selector}: passwords are never recorded.`);
        } else if (step.value === 'checked' || step.value === 'unchecked') {
          plan.actions.push({ kind: 'check_box', selector: step.selector, label: step.label, on: step.value === 'checked' });
        } else plan.actions.push({ kind: 'fill', selector: step.selector, label: step.label, value: step.value });
        break;
      case 'key':
        plan.actions.push({ kind: 'press', selector: step.selector, key: step.key });
        break;
      case 'left':
        plan.needsSignIn = true;
        plan.skipped.push(`The tester left for ${step.host}, probably to sign in; nothing from there was recorded.`);
        break;
      default:
        // Calls and console messages are what the steps caused, not steps to take.
        break;
    }
  }
  return plan;
}

/* ---------- the Playwright test ---------- */

const js = (s: string) => JSON.stringify(s);

/** The plan as a Playwright test, for the worker to finish with its checks and keep as the regression test. */
export function replayScript(plan: ReplayPlan, baseUrl: string, title: string): string {
  const lines = [
    "import { test, expect } from '@playwright/test';",
    '',
    `const BASE = process.env.BASE_URL ?? ${js(baseUrl.replace(/\/$/, ''))};`,
    '',
    `test(${js(title)}, async ({ page, context }) => {`,
  ];
  for (const a of plan.actions) {
    switch (a.kind) {
      case 'goto':
        lines.push(`  await page.goto(BASE + ${js(a.path)});`);
        break;
      case 'reload':
        lines.push('  await page.reload();');
        break;
      case 'arrive':
        // Not asserted: where the broken app went may be the bug.
        lines.push(`  await page.waitForLoadState(); // the tester was taken to ${a.path}`);
        break;
      case 'new_tab':
        lines.push(`  page = context.pages().at(-1) ?? page; // opened by the last step: ${a.path}`);
        break;
      case 'click':
        lines.push(`  await page.locator(${js(a.selector)}).first().click(); // ${a.label || 'click'}`);
        break;
      case 'fill':
        lines.push(`  await page.locator(${js(a.selector)}).first().fill(${js(a.value)});`);
        break;
      case 'check_box':
        lines.push(`  await page.locator(${js(a.selector)}).first().setChecked(${a.on});`);
        break;
      case 'press':
        lines.push(`  await page.locator(${js(a.selector)}).first().press(${js(a.key)});`);
        break;
      case 'note': {
        const s = a.stop;
        // A note is the tester's text: on one comment line, so it can't become code.
        lines.push(`  // ${s.said.replace(/[\r\n\p{Zl}\p{Zp}]+/gu, ' ')}`);
        if (s.selector) lines.push(`  await expect(page.locator(${js(s.selector)}).first()).toBeVisible();`);
        lines.push(`  // Check what ${ITEM_NAMES[s.kind].toLowerCase()} ${s.number} asks for here.`);
        break;
      }
    }
  }
  lines.push('});', '');
  // `page` is reassigned for a new tab.
  return lines.join('\n').replace('async ({ page, context }) => {', 'async ({ page: first, context }) => {\n  let page = first;');
}

/* ---------- running it ---------- */

export interface NoteResult {
  number: number;
  kind: Item['kind'];
  said: string;
  /** Whether the replay got to the page the note was left on, with a pin's element on it. */
  reached: boolean;
  reasons: string[];
  screenshot: string | null;
}

export interface ReplayResult {
  baseUrl: string;
  notes: NoteResult[];
  /** Steps that couldn't be taken: an element not found, a page that didn't open. */
  problems: string[];
  skipped: string[];
  needsSignIn: boolean;
  /** The report's failing calls, and whether the replay saw them fail again. */
  calls: Array<{ call: string; again: boolean }>;
  script: string;
}

/** The smallest piece of Playwright a replay uses, so tests can pass a fake. */
export interface ReplayPage {
  goto(url: string): Promise<unknown>;
  reload(): Promise<unknown>;
  url(): string;
  waitForURL(test: (url: URL) => boolean, opts: { timeout: number }): Promise<unknown>;
  waitForLoadState(state: 'load'): Promise<unknown>;
  locator(selector: string): { first(): ReplayLocator };
  screenshot(opts: { path: string; fullPage: boolean }): Promise<unknown>;
  on(event: 'response', fn: (res: { url(): string; status(): number; request(): { method(): string; resourceType(): string } }) => void): unknown;
}

export interface ReplayLocator {
  click(opts: { timeout: number }): Promise<unknown>;
  fill(value: string, opts: { timeout: number }): Promise<unknown>;
  setChecked(on: boolean, opts: { timeout: number }): Promise<unknown>;
  press(key: string, opts: { timeout: number }): Promise<unknown>;
  innerText(opts: { timeout: number }): Promise<string>;
}

export interface ReplayBrowser {
  newPage(): Promise<ReplayPage>;
  /** The newest page, after a step opened a tab. */
  latestPage(timeoutMs: number): Promise<ReplayPage | null>;
  close(): Promise<void>;
}

const STEP_MS = 10_000;

/** A headless Chrome from Playwright: the Mac's own Chrome when there is one, else Playwright's. */
export async function launchChrome(): Promise<ReplayBrowser> {
  const { chromium } = await import('playwright');
  const browser = await chromium.launch({ channel: 'chrome', headless: true }).catch(() => chromium.launch({ headless: true }));
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  // Each tab once: a second new tab is the one the step opened, not one already replayed in.
  const handedOut = new Set<unknown>();
  return {
    newPage: async () => {
      const page = await context.newPage();
      handedOut.add(page);
      return page as unknown as ReplayPage;
    },
    latestPage: async (timeoutMs) => {
      const fresh = context.pages().find((p) => !handedOut.has(p)) ?? (await context.waitForEvent('page', { timeout: timeoutMs }).catch(() => null));
      if (fresh) handedOut.add(fresh);
      return fresh as unknown as ReplayPage | null;
    },
    close: () => browser.close(),
  };
}

export async function runReplay(plan: ReplayPlan, baseUrl: string, report: Report, opts: { outDir: string; title: string; launch?: () => Promise<ReplayBrowser> }): Promise<ReplayResult> {
  mkdirSync(opts.outDir, { recursive: true });
  const base = baseUrl.replace(/\/$/, '');
  const result: ReplayResult = { baseUrl: base, notes: [], problems: [], skipped: plan.skipped, needsSignIn: plan.needsSignIn, calls: [], script: replayScript(plan, base, opts.title) };
  const seenFailing = new Set<string>();
  const browser = await (opts.launch ?? launchChrome)();
  const watch = (p: ReplayPage) =>
    p.on('response', (res) => {
      const type = res.request().resourceType();
      if ((type === 'fetch' || type === 'xhr') && res.status() >= 400) seenFailing.add(`${res.request().method()} ${pagePath(res.url()).split('?')[0]}`);
    });
  try {
    let page = await browser.newPage();
    watch(page);
    let broken = false;
    /** Pages the steps should have led to while the replay stayed put: a note left there was never reached. */
    const missed = new Set<string>();
    for (const a of plan.actions) {
      if (a.kind === 'note') {
        result.notes.push(await stopAt(page, a.stop, broken, missed, join(opts.outDir, `${ITEM_NAMES[a.stop.kind].toLowerCase().replace(' ', '-')}-${a.stop.number}.png`)));
        continue;
      }
      if (broken) continue;
      try {
        switch (a.kind) {
          case 'goto':
            await page.goto(base + a.path);
            break;
          case 'reload':
            await page.reload();
            break;
          case 'arrive': {
            const from = pagePath(page.url());
            // The whole address, query too: /cart?error=1 after a click on /cart is the step, and /cart is already there.
            const arrived = await page.waitForURL((u) => `${u.pathname}${u.search}` === a.path, { timeout: 5_000 }).then(() => true, () => false);
            if (arrived) break;
            const now = pagePath(page.url());
            // Somewhere else is the app's answer, often the fix's, and the checks run there; not moving at all means the page was never reached.
            if (now === from) missed.add(a.path.split('?')[0]!);
            result.problems.push(`For the tester the steps led to ${a.path}; here they ${now === from ? `stayed on ${now}` : `led to ${now}`}.`);
            break;
          }
          case 'new_tab': {
            const opened = await browser.latestPage(5_000);
            if (opened) {
              page = opened;
              watch(page);
              await page.waitForLoadState('load');
            } else {
              result.problems.push(`The steps should have opened ${a.path} in a new tab; opened it in the same one.`);
              await page.goto(base + a.path);
            }
            break;
          }
          case 'click':
            await page.locator(a.selector).first().click({ timeout: STEP_MS });
            break;
          case 'fill':
            await page.locator(a.selector).first().fill(a.value, { timeout: STEP_MS });
            break;
          case 'check_box':
            await page.locator(a.selector).first().setChecked(a.on, { timeout: STEP_MS });
            break;
          case 'press':
            await page.locator(a.selector).first().press(a.key, { timeout: STEP_MS });
            break;
        }
      } catch (err) {
        broken = true;
        const what = 'selector' in a ? `${a.kind} ${a.selector}` : `${a.kind} ${'path' in a ? a.path : ''}`;
        result.problems.push(`Could not ${what.trim()}: ${(err as Error).message.split('\n')[0]}`);
        const shot = join(opts.outDir, 'stopped.png');
        await page.screenshot({ path: shot, fullPage: false }).catch(() => {});
        result.problems.push(`Screenshot where it stopped: ${shot}`);
      }
    }
  } finally {
    await browser.close().catch(() => {});
  }
  for (const s of failedCalls(report)) {
    const call = `${s.call.method} ${pagePath(s.call.url).split('?')[0]}`;
    result.calls.push({ call: `${call} → ${s.call.status ?? s.call.error}`, again: seenFailing.has(call) });
  }
  return result;
}

/** The replay at a note: its screenshot, and whether this is the page it was left on, with a pin's element there. */
async function stopAt(page: ReplayPage, s: NoteStop, broken: boolean, missed: Set<string>, path: string): Promise<NoteResult> {
  const out: NoteResult = { number: s.number, kind: s.kind, said: s.said, reached: false, reasons: [], screenshot: null };
  if (broken) {
    out.reasons.push('The replay stopped before reaching it.');
    return out;
  }
  out.screenshot = await page.screenshot({ path, fullPage: false }).then(() => path, () => null);
  const here = pagePath(page.url()).split('?')[0]!;
  const left = s.path.split('?')[0]!;
  if (here !== left) {
    if (missed.has(left)) {
      out.reasons.push(`The steps never got to ${s.path}, where it was left: the page stayed on ${pagePath(page.url())}.`);
      return out;
    }
    // Somewhere else is the app's answer, often a fix's, so the note is looked at there.
    out.reasons.push(`The page is ${pagePath(page.url())}, not ${s.path} where it was left.`);
  }
  if (s.selector) {
    try {
      await page.locator(s.selector).first().innerText({ timeout: 5_000 });
    } catch {
      out.reasons.push(`The element ${s.selector} is not on the page.`);
      return out;
    }
  }
  out.reached = true;
  return out;
}

/** The result as the worker reads it. */
export function formatReplay(r: ReplayResult): string {
  const reached = r.notes.filter((n) => n.reached).length;
  const got = !r.notes.length
    ? 'The report has no pins or notes, so look at the calls below.'
    : reached === r.notes.length
      ? `It got to ${r.notes.length === 1 ? 'the note' : `all ${r.notes.length} notes`}.`
      : `It got to ${reached} of ${r.notes.length} notes.`;
  const lines = [`Replayed against ${r.baseUrl}. ${got}`, ''];
  for (const n of r.notes) {
    lines.push(`${n.reached ? 'REACHED' : 'NOT REACHED'}  ${n.said}`);
    for (const why of n.reasons) lines.push(`      ${why}`);
    if (n.screenshot) lines.push(`      Screenshot: ${n.screenshot}`);
  }
  if (r.notes.length) {
    lines.push('', 'The replay does not judge the notes. Decide what each one asks for, check it on the page and in its screenshot, and add that check to the test below. A note whose screenshots you need: read_bug_report with note.');
  }
  if (r.calls.length) {
    lines.push('', 'Calls that failed for the tester:');
    for (const c of r.calls) lines.push(`- ${c.call}: ${c.again ? 'failed again in the replay' : 'did not fail in the replay'}`);
  }
  if (r.problems.length) lines.push('', 'Problems:', ...r.problems.map((p) => `- ${p}`));
  if (r.skipped.length) lines.push('', 'Not replayed:', ...r.skipped.map((s) => `- ${s}`));
  if (r.needsSignIn) lines.push('', 'The tester was signed in. If the replay stopped at a sign-in, ask the user for a test account or to sign in once in the Preview; never guess credentials.');
  lines.push('', 'Share the screenshots with share_screenshot. The same steps as a Playwright test, to finish with your checks and keep as the regression test:', '```ts', r.script.trimEnd(), '```');
  return lines.join('\n');
}

/**
 * What a replay shows by itself, from the calls that failed for the tester:
 * true when one failed again (the bug reproduces), false when none did, and
 * null when the report has no failing calls, so only the worker can tell.
 */
export const reproduced = (r: ReplayResult): boolean | null => (r.calls.length ? r.calls.some((c) => c.again) : null);
/** Whether a result shows the fix: none of the tester's failing calls failed again, and the replay got to every note. */
export const fixPassed = (r: ReplayResult): boolean =>
  reproduced(r) === false && r.notes.every((n) => n.reached) && !r.problems.some((p) => p.startsWith('Could not'));
