/**
 * The service worker: keeps each tab's steps in chrome.storage.session (so a
 * reload or a new page doesn't lose them), records navigations and their
 * screenshots, runs Record with the debugger for complete network capture,
 * and seals and uploads a report.
 *
 * Chrome stops an idle service worker after about 30 seconds, so everything
 * that must last is in storage, never only in a variable here.
 */

import { appendStep, countStep, followTab, recordingFull, reportSteps, type Recording, type TabLog } from './lib/buffer.js';
import { BUG_REPORT_API, OFFICE_URL, SUPABASE_KEY } from './lib/config.js';
import { SIGN_IN_FIRST, type CreateResult, type OfficeState, type ToContent, type ToWorker, type WorkerState } from './lib/messages.js';
import { hostOf, openHow, siteOf, sitePattern } from './lib/navigation.js';
import { officeSignIn, tellOffice } from './lib/office.js';
import { addRecent, openingWords, RECENT_KEY, type RecentReport } from './lib/recent.js';
import { buildReport, sealToFit, uploadReport } from './lib/report.js';
import { newPassword, pageOrigin, scrubCall, type Item, type ReportCall, type Step } from '../../server/src/bug-report-format.js';

const session = chrome.storage.session;
const local = chrome.storage.local;

/* ---------- storage ---------- */

let queue: Promise<unknown> = Promise.resolve();
/** One read-change-write at a time, so two steps arriving together can't overwrite each other. */
function serial<T>(fn: () => Promise<T>): Promise<T> {
  const next = queue.then(fn, fn);
  queue = next.catch(() => {});
  return next;
}

async function read<T>(area: chrome.storage.StorageArea, key: string): Promise<T | undefined> {
  return (await area.get(key))[key] as T | undefined;
}

const sites = async (): Promise<string[]> => (await read<string[]>(local, 'sites')) ?? [];
const isOn = async (url: string | undefined): Promise<boolean> => {
  const site = url ? siteOf(url) : null;
  return !!site && (await sites()).includes(site);
};
const getRec = async (): Promise<Recording | null> => (await read<Recording>(session, 'rec')) ?? null;
const getItems = async (): Promise<Item[]> => (await read<Item[]>(session, 'items')) ?? [];
/** Tabs Record attached the debugger to; their calls come from it, not the page hooks. */
const getAttached = async (): Promise<number[]> => (await read<number[]>(session, 'attached')) ?? [];

interface TabNav {
  /** The tab has been on a site the extension is on for. */
  seen: boolean;
  /** The host it left for, until it comes back. */
  away?: string;
}
const getNav = async (tabId: number): Promise<TabNav> => (await read<TabNav>(session, `nav:${tabId}`)) ?? { seen: false };

/* ---------- steps ---------- */

function tell(tabId: number, message: ToContent): void {
  chrome.tabs.sendMessage(tabId, message).catch(() => {
    // No content script there (yet): it asks for the state when it starts.
  });
}

async function addStep(tabId: number, step: Step): Promise<void> {
  await serial(async () => {
    const rec = await getRec();
    const mine = rec?.tabs.includes(tabId) ? rec : null;
    const log = appendStep(await read<TabLog>(session, `log:${tabId}`), step, Date.now(), mine?.startedAt ?? null);
    await session.set({ [`log:${tabId}`]: log });
    if (!mine || mine.stoppedAt) return;
    const counted = countStep(mine, step);
    await session.set({ rec: counted });
    for (const t of counted.tabs) tell(t, { type: 'recording', steps: counted.steps });
    const full = recordingFull(counted, Date.now());
    if (full) void stopRecording(full);
  });
}

/** Adds what the page finished loading to the step that opened it: its title and a screenshot. */
async function finishOpen(tabId: number, url: string, patch: { title: string; shot?: string }): Promise<void> {
  await serial(async () => {
    const log = await read<TabLog>(session, `log:${tabId}`);
    if (!log) return;
    for (let i = log.steps.length - 1; i >= 0; i--) {
      const s = log.steps[i]!;
      if (s.kind !== 'open') continue;
      if (s.url === url) log.steps[i] = { ...s, title: patch.title, shot: patch.shot ?? s.shot };
      break;
    }
    await session.set({ [`log:${tabId}`]: log });
  });
}

/* ---------- screenshots ---------- */

let lastShot = 0;
/** One capture at a time, so a page load's and a pin's never land in the same half second. */
let shooting: Promise<unknown> = Promise.resolve();

function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** The visible part of the tab, as a JPEG data URL at most `maxWidth` wide; null when the tab isn't showing. */
function shoot(tabId: number, maxWidth: number, quality = 0.6): Promise<string | null> {
  const next = shooting.then(() => shootNow(tabId, maxWidth, quality));
  shooting = next.catch(() => null);
  return next.catch(() => null);
}

async function shootNow(tabId: number, maxWidth: number, quality: number): Promise<string | null> {
  const tab = await chrome.tabs.get(tabId).catch(() => null);
  if (!tab?.active) return null;
  // Report ready is showing a link and its password, which no later report may picture.
  if (await read<boolean>(session, `quiet:${tabId}`)) return null;
  // Chrome allows two captures a second.
  const wait = lastShot + 550 - Date.now();
  if (wait > 0) await new Promise((r) => setTimeout(r, wait));
  lastShot = Date.now();
  // Without access to every site, Chrome captures only after a click on the toolbar button (activeTab).
  const full = await chrome.tabs.captureVisibleTab(tab.windowId, { format: 'jpeg', quality: 80 }).catch(() => null);
  if (!full) return null;
  const bitmap = await createImageBitmap(await (await fetch(full)).blob());
  const scale = Math.min(1, maxWidth / bitmap.width);
  const canvas = new OffscreenCanvas(Math.round(bitmap.width * scale), Math.round(bitmap.height * scale));
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality });
  return `data:image/jpeg;base64,${toBase64(new Uint8Array(await blob.arrayBuffer()))}`;
}

/* ---------- navigation ---------- */

chrome.webNavigation.onCreatedNavigationTarget.addListener((d) => {
  void serial(async () => {
    await session.set({ [`opener:${d.tabId}`]: d.sourceTabId });
    const rec = await getRec();
    if (!rec || rec.stoppedAt) return;
    const followed = followTab(rec, d.tabId, d.sourceTabId);
    if (followed === rec) return;
    await session.set({ rec: followed });
    void attach(d.tabId);
  });
});

chrome.webNavigation.onCommitted.addListener((d) => {
  if (d.frameId !== 0 || !/^https?:/.test(d.url)) return;
  void (async () => {
    // A new page has no Report ready panel on it.
    await session.remove(`quiet:${d.tabId}`);
    const nav = await getNav(d.tabId);
    if (!(await isOn(d.url))) {
      // Off to another site, like a Google sign-in: only its name, nothing from it.
      if (nav.seen && !nav.away) {
        await session.set({ [`nav:${d.tabId}`]: { ...nav, away: hostOf(d.url) } });
        await addStep(d.tabId, { kind: 'left', at: Date.now(), host: hostOf(d.url) });
      }
      return;
    }
    if (nav.away) await addStep(d.tabId, { kind: 'returned', at: Date.now(), host: nav.away });
    const opener = await read<number>(session, `opener:${d.tabId}`);
    const how = openHow(d.transitionType, d.transitionQualifiers, { tab: !nav.seen, fromOpener: opener !== undefined });
    await session.set({ [`nav:${d.tabId}`]: { seen: true } });
    await addStep(d.tabId, { kind: 'open', at: Date.now(), url: d.url, title: '', how });
  })();
});

// A single-page app moving between its own pages.
chrome.webNavigation.onHistoryStateUpdated.addListener((d) => {
  if (d.frameId !== 0) return;
  void (async () => {
    if (!(await isOn(d.url))) return;
    await addStep(d.tabId, { kind: 'open', at: Date.now(), url: d.url, title: '', how: 'link' });
    const tab = await chrome.tabs.get(d.tabId).catch(() => null);
    await finishOpen(d.tabId, d.url, { title: tab?.title ?? '', shot: (await shoot(d.tabId, 640)) ?? undefined });
  })();
});

chrome.webNavigation.onCompleted.addListener((d) => {
  if (d.frameId !== 0) return;
  void (async () => {
    if (!(await isOn(d.url))) return;
    const tab = await chrome.tabs.get(d.tabId).catch(() => null);
    await finishOpen(d.tabId, d.url, { title: tab?.title ?? '', shot: (await shoot(d.tabId, 640)) ?? undefined });
  })();
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void serial(async () => {
    const rec = await getRec();
    // A recorded tab's steps stay for the report; any other tab's go with it.
    if (rec?.tabs.includes(tabId)) return;
    await session.remove([`log:${tabId}`, `nav:${tabId}`, `opener:${tabId}`, `quiet:${tabId}`]);
  });
});

/* ---------- Record: the debugger's network capture ---------- */

interface Pending {
  method: string;
  url: string;
  postData: string | null;
  hasPostData: boolean;
  started: number;
  status: number | null;
  mime: string;
}

const MAX_BODY = 20_000;
const cut = (text: string): string => (text.length > MAX_BODY ? `${text.slice(0, MAX_BODY)}…` : text);
const pending = new Map<string, Pending>();

async function attach(tabId: number): Promise<void> {
  try {
    await chrome.debugger.attach({ tabId }, '1.3');
    await chrome.debugger.sendCommand({ tabId }, 'Network.enable');
    await serial(async () => session.set({ attached: [...new Set([...(await getAttached()), tabId])] }));
  } catch {
    // DevTools or another extension holds the tab: the page hooks still see fetch and XHR.
  }
}

async function detachAll(): Promise<void> {
  for (const tabId of await getAttached()) await chrome.debugger.detach({ tabId }).catch(() => {});
  await session.remove('attached');
}

chrome.debugger.onDetach.addListener((source) => {
  // The tester closed the yellow banner: carry on with the page hooks.
  void serial(async () => session.set({ attached: (await getAttached()).filter((t) => t !== source.tabId) }));
});

/**
 * Network.* as packages/desktop/src/network.ts reads them: fetch and XHR only,
 * from pages on a site the extension is on for, both bodies, never headers.
 */
chrome.debugger.onEvent.addListener((source, method, raw) => {
  const tabId = source.tabId;
  if (tabId === undefined) return;
  const params = raw as Record<string, any>;
  const key = `${tabId}:${params.requestId}`;
  if (method === 'Network.requestWillBeSent') {
    if (params.type !== 'Fetch' && params.type !== 'XHR') return;
    const documentUrl: string = params.documentURL ?? '';
    void isOn(documentUrl).then((on) => {
      if (!on) return;
      pending.set(key, {
        method: params.request.method,
        url: params.request.url,
        postData: params.request.postData ?? null,
        hasPostData: !!params.request.hasPostData,
        started: params.timestamp,
        status: null,
        mime: '',
      });
    });
  } else if (method === 'Network.responseReceived') {
    const call = pending.get(key);
    if (!call) return;
    call.status = params.response.status;
    call.mime = params.response.mimeType ?? '';
  } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
    const call = pending.get(key);
    if (!call) return;
    pending.delete(key);
    const error = method === 'Network.loadingFailed' ? (params.canceled ? 'canceled' : params.errorText || 'failed') : null;
    void (async () => {
      const target = { tabId };
      let requestBody = call.postData;
      if (!requestBody && call.hasPostData) {
        requestBody = await chrome.debugger.sendCommand(target, 'Network.getRequestPostData', { requestId: params.requestId }).then((r) => (r as { postData: string }).postData, () => null);
      }
      const body = error ? null : ((await chrome.debugger.sendCommand(target, 'Network.getResponseBody', { requestId: params.requestId }).catch(() => null)) as { body: string; base64Encoded: boolean } | null);
      const size = body ? (body.base64Encoded ? Math.floor((body.body.length * 3) / 4) : body.body.length) : 0;
      const tab = await chrome.tabs.get(tabId).catch(() => null);
      const recorded: ReportCall = {
        method: call.method,
        url: call.url,
        status: call.status,
        error,
        mime: call.mime,
        ms: Math.max(0, Math.round((params.timestamp - call.started) * 1000)),
        requestBody: requestBody === null ? null : cut(requestBody),
        responseBody: body && !body.base64Encoded ? cut(body.body) : null,
        responseSize: size,
        binary: !!body?.base64Encoded,
      };
      await addStep(tabId, { kind: 'call', at: Date.now(), url: tab?.url ?? call.url, call: scrubCall(recorded) });
    })();
  }
});

async function startRecording(tabId: number): Promise<void> {
  const rec: Recording = { startedAt: Date.now(), tabs: [tabId], bytes: 0, steps: 0 };
  await serial(async () => session.set({ rec }));
  await attach(tabId);
  await chrome.action.setBadgeText({ text: 'REC' });
  await chrome.action.setBadgeBackgroundColor({ color: '#d64545' });
  tell(tabId, { type: 'recording', steps: 0 });
}

async function stopRecording(why?: string): Promise<void> {
  const rec = await getRec();
  if (!rec || rec.stoppedAt) return;
  await serial(async () => session.set({ rec: { ...rec, stoppedAt: Date.now() } }));
  await detachAll();
  await chrome.action.setBadgeText({ text: '' });
  for (const t of rec.tabs) tell(t, { type: 'recording', steps: null, stopped: why });
}

/** Back to the buffer: the recording and the pins and notes are gone. */
async function clearReport(): Promise<void> {
  const rec = await getRec();
  if (rec && !rec.stoppedAt) await stopRecording();
  await serial(async () => session.remove(['rec', 'items']));
  for (const t of rec?.tabs ?? []) tell(t, { type: 'recording', steps: null });
}

/* ---------- sites ---------- */

async function syncScripts(): Promise<void> {
  const on = await sites();
  await chrome.scripting.unregisterContentScripts().catch(() => {});
  if (!on.length) return;
  const matches = on.map(sitePattern);
  await chrome.scripting.registerContentScripts([
    { id: 'hooks', matches, js: ['page-hooks.js'], runAt: 'document_start', world: 'MAIN' },
    { id: 'content', matches, js: ['content.js'], runAt: 'document_start' },
  ]);
}

chrome.runtime.onInstalled.addListener(() => void syncScripts());
chrome.runtime.onStartup.addListener(() => void syncScripts());
// Recent reports' links and passwords are in local storage: only the extension's own pages and this worker read it, never a content script in a site's page.
void Promise.resolve(chrome.storage.local.setAccessLevel?.({ accessLevel: 'TRUSTED_CONTEXTS' })).catch(() => {});

/* ---------- messages ---------- */

async function logsFor(tabIds: number[]): Promise<Map<number, TabLog>> {
  const logs = new Map<number, TabLog>();
  for (const t of tabIds) {
    const log = await read<TabLog>(session, `log:${t}`);
    if (log) logs.set(t, log);
  }
  return logs;
}

async function stateFor(tabId: number, url: string | undefined): Promise<WorkerState> {
  const rec = await getRec();
  const steps = reportSteps(await logsFor(rec ? rec.tabs : [tabId]), tabId, rec, Date.now());
  return {
    enabled: await isOn(url),
    recording: rec && !rec.stoppedAt ? { steps: rec.steps } : null,
    steps: steps.length,
    items: await getItems(),
    signedInHint: steps.some((s) => s.kind === 'left' || s.kind === 'returned' || (s.kind === 'type' && s.masked)),
  };
}

async function create(tabId: number, signedIn: boolean): Promise<CreateResult> {
  const rec = await getRec();
  if (rec && !rec.stoppedAt) await stopRecording();
  const finished = await getRec();
  const steps = reportSteps(await logsFor(finished ? finished.tabs : [tabId]), tabId, finished, Date.now());
  const report = buildReport({ steps, items: await getItems(), mode: finished ? 'record' : 'buffer', signedIn, userAgent: navigator.userAgent, now: Date.now() });
  // Made here and never changed: the tester can only copy it.
  const password = newPassword();
  // Asked for each upload and never kept: uploads are for signed-in office users only.
  const office = await officeSignIn(OFFICE_URL);
  if (!office) return { ok: false, error: SIGN_IN_FIRST, signedOut: true };
  try {
    const sealed = await sealToFit(report, password);
    const uploaded = await uploadReport(BUG_REPORT_API, SUPABASE_KEY, office.accessToken, sealed);
    await clearReport();
    await remember({ link: uploaded.link, password, site: pageOrigin(sealed.report) ?? '', at: Date.now(), words: openingWords(sealed.report.items[0]?.note ?? ''), expiresAt: uploaded.expiresAt });
    // For Pam to offer a ticket; the report is made whether or not the office takes it.
    const sentToPam = await tellOffice(OFFICE_URL, { link: uploaded.link, password });
    return { ok: true, link: uploaded.link, password, expiresAt: uploaded.expiresAt, sentToPam };
  } catch (err) {
    return { ok: false, error: (err as Error).message };
  }
}

/** Keeps a new report's link and password for the popup's Recent reports, in this Chrome profile only. */
async function remember(report: RecentReport): Promise<void> {
  await serial(async () => local.set({ [RECENT_KEY]: addRecent(await read<RecentReport[]>(local, RECENT_KEY), report, Date.now()) }));
}

async function handle(message: ToWorker, sender: chrome.runtime.MessageSender): Promise<unknown> {
  const tabId = sender.tab?.id;
  switch (message.type) {
    case 'step': {
      if (tabId === undefined || !(await isOn(sender.tab?.url))) return null;
      // A recorded tab's calls come from the debugger, which also sees the bodies the page never read.
      if (message.step.kind === 'call' && (await getAttached()).includes(tabId)) return null;
      let step = message.step;
      // Cut here too: the page itself can post what the hooks would have cut.
      if (step.kind === 'call') step = { ...step, call: scrubCall({ ...step.call, requestBody: step.call.requestBody && cut(step.call.requestBody), responseBody: step.call.responseBody && cut(step.call.responseBody) }) };
      if (step.kind === 'console') step = { ...step, text: step.text.slice(0, 2_000) };
      if (step.kind === 'console' && step.level === 'error') step = { ...step, shot: (await shoot(tabId, 640)) ?? undefined };
      await addStep(tabId, step);
      return null;
    }
    case 'capture':
      return tabId === undefined ? null : shoot(tabId, 1600, 0.75);
    case 'item':
      return serial(async () => {
        const items = await getItems();
        const taken = items.some((i) => i.number === message.item.number);
        const item: Item = taken ? { ...message.item, number: Math.max(0, ...items.map((i) => i.number)) + 1 } : message.item;
        await session.set({ items: [...items, item] });
        return item.number;
      });
    case 'remove-item':
      return serial(async () => session.set({ items: (await getItems()).filter((i) => i.number !== message.number) }));
    case 'state': {
      // The popup names the tab; a content script is in it.
      const target = message.tabId ?? tabId;
      return target === undefined ? null : stateFor(target, message.url ?? sender.tab?.url);
    }
    case 'record': {
      const target = message.tabId ?? tabId;
      if (!message.on) await stopRecording();
      else if (target !== undefined) await startRecording(target);
      return null;
    }
    case 'create':
      return tabId === undefined ? { ok: false, error: 'No tab.' } : create(tabId, message.signedIn);
    case 'discard':
      await clearReport();
      return null;
    case 'office': {
      // Only who reports are filed as leaves the worker; the token never does.
      const office = await officeSignIn(OFFICE_URL);
      return (office ? { email: office.email } : null) satisfies OfficeState;
    }
    case 'site': {
      const on = await sites();
      const next = message.on ? [...new Set([...on, message.origin])] : on.filter((s) => s !== message.origin);
      await local.set({ sites: next });
      await syncScripts();
      return null;
    }
    case 'open-panel':
      tell(message.tabId, { type: 'panel', open: true });
      return null;
    case 'quiet':
      if (tabId !== undefined) await session.set({ [`quiet:${tabId}`]: message.on });
      return null;
  }
}

chrome.runtime.onMessage.addListener((message: ToWorker, sender, reply) => {
  handle(message, sender).then(reply, (err) => reply({ ok: false, error: (err as Error).message }));
  return true;
});
