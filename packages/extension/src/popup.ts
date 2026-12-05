/**
 * The toolbar popup: who reports are filed as, turn the extension on or off
 * for this site, open the report panel in the page, start or stop Record, and
 * Recent reports, on every page.
 */

import { SIGN_IN_FIRST, type OfficeState, type ToWorker, type WorkerState } from './lib/messages.js';
import { siteOf, sitePattern } from './lib/navigation.js';
import { liveRecent, RECENT_KEY, RECENT_SHOWN, type RecentReport } from './lib/recent.js';

const ask = <T>(message: ToWorker): Promise<T> => chrome.runtime.sendMessage(message) as Promise<T>;
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function button(label: string, onClick: (b: HTMLButtonElement) => void): HTMLButtonElement {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'small';
  b.textContent = label;
  b.addEventListener('click', () => onClick(b));
  return b;
}

const copy = (text: string) => (b: HTMLButtonElement) => {
  const label = b.textContent;
  void navigator.clipboard.writeText(text).then(() => {
    b.textContent = 'Copied';
    setTimeout(() => (b.textContent = label), 1500);
  });
};

function recentItem(r: RecentReport): HTMLLIElement {
  const li = document.createElement('li');
  const where = document.createElement('div');
  where.className = 'where';
  const site = document.createElement('span');
  site.textContent = r.site ? new URL(r.site).host : 'A web page';
  const when = document.createElement('span');
  when.textContent = new Date(r.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
  where.append(site, when);
  const words = document.createElement('div');
  words.className = 'words';
  words.textContent = r.words || 'No note';
  const actions = document.createElement('div');
  actions.className = 'actions';
  actions.append(
    button('Copy link', copy(r.link)),
    button('Copy password', copy(r.password)),
    button('Open', () => void chrome.tabs.create({ url: r.link })),
  );
  li.append(where, words, actions);
  return li;
}

/** Who reports are filed as, or that the office must be open and signed in first (issue #699). */
async function drawWho(): Promise<void> {
  const office = await ask<OfficeState>({ type: 'office' }).catch(() => null);
  const who = $('who');
  who.textContent = office ? `Reporting as ${office.email ?? 'your Agent Office account'}` : SIGN_IN_FIRST;
  who.classList.toggle('signed-out', !office);
  who.hidden = false;
}

/** The newest reports that still open, then Show all; nothing when there are none. */
async function drawRecent(): Promise<void> {
  const saved = (await chrome.storage.local.get(RECENT_KEY))[RECENT_KEY] as RecentReport[] | undefined;
  const list = liveRecent(saved, Date.now());
  // Expired ones go for good, not only from view.
  if (saved && list.length !== saved.length) void chrome.storage.local.set({ [RECENT_KEY]: list });
  $('recent').hidden = !list.length;
  const ul = $('recent-list');
  ul.replaceChildren(...list.slice(0, RECENT_SHOWN).map(recentItem));
  const all = $<HTMLButtonElement>('recent-all');
  all.hidden = list.length <= RECENT_SHOWN;
  all.addEventListener('click', () => {
    ul.replaceChildren(...list.map(recentItem));
    all.hidden = true;
  }, { once: true });
}

async function main(): Promise<void> {
  void drawRecent();
  void drawWho();
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  const site = tab?.url ? siteOf(tab.url) : null;
  const toggle = $<HTMLInputElement>('enabled');
  const report = $<HTMLButtonElement>('report');
  const record = $<HTMLButtonElement>('record');
  $('site').textContent = site ? new URL(site).hostname : 'This page';
  if (!tab?.id || !site) {
    $('off').textContent = 'The reporter works on web pages (http and https).';
    toggle.disabled = true;
    return;
  }
  const tabId = tab.id;
  const state = await ask<WorkerState | null>({ type: 'state', tabId, url: tab.url });
  const on = !!state?.enabled && (await chrome.permissions.contains({ origins: [sitePattern(site)] }));
  toggle.checked = on;
  $('controls').hidden = !on;
  $('off').hidden = on;
  $('steps').textContent = state ? `${state.steps} ${state.steps === 1 ? 'step' : 'steps'} kept` : '';
  record.textContent = state?.recording ? 'Stop recording' : 'Record';

  toggle.addEventListener('change', async () => {
    if (toggle.checked) {
      // Asked here, in the click, as Chrome requires; only this site, never all of them.
      const granted = await chrome.permissions.request({ origins: [sitePattern(site)] });
      if (!granted) {
        toggle.checked = false;
        return;
      }
      await ask({ type: 'site', origin: site, on: true });
      // A fresh load, so the page hooks are in place before the page's own scripts.
      await chrome.tabs.reload(tabId);
    } else {
      await ask({ type: 'site', origin: site, on: false });
      await chrome.permissions.remove({ origins: [sitePattern(site)] });
    }
    window.close();
  });
  report.addEventListener('click', async () => {
    await ask({ type: 'open-panel', tabId });
    window.close();
  });
  record.addEventListener('click', async () => {
    await ask({ type: 'record', on: !state?.recording, tabId });
    await ask({ type: 'open-panel', tabId });
    window.close();
  });
}

void main();
