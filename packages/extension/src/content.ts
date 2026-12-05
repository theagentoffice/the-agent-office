/**
 * The extension in a page of a site the tester turned it on for. Records what
 * the tester does (clicks, typing with password fields masked, keys) and what
 * the page hooks saw (calls, console errors) as steps for the service worker,
 * and shows the report panel: pins, boxes and page notes, each with a note,
 * Record, and the finished report's link and password.
 *
 * The picker is the desktop Preview's (packages/desktop/src/preview-preload.cjs),
 * extended with boxes, page notes and a note on each.
 */

import { describeItem, ITEM_NAMES, type Item, type PinnedElement, type Rect, type Step } from '../../server/src/bug-report-format.js';
import { boxItem, cropArea, needsNudge, noteItem, pinItem, rectBetween, STYLES, type Said, type Where } from './lib/items.js';
import { HOOK_SOURCE, SIGN_IN_FIRST, type CreateResult, type FromHooks, type OfficeState, type ToContent, type ToWorker, type WorkerState } from './lib/messages.js';
import { isSecretField, labelOf, stableSelector } from './lib/selectors.js';

const ask = <T>(message: ToWorker): Promise<T> => chrome.runtime.sendMessage(message) as Promise<T>;
const send = (step: Step) => void ask({ type: 'step', step }).catch(() => {});

/* ---------- the overlay ---------- */

const ICONS = {
  pin: '<path d="M12 21s-6-5.4-6-10a6 6 0 1 1 12 0c0 4.6-6 10-6 10z"/><circle cx="12" cy="11" r="2"/>',
  box: '<rect x="4" y="4" width="16" height="16" rx="2" stroke-dasharray="3 2"/>',
  note: '<path d="M6 3h9l3 3v15H6z"/><path d="M9 10h6M9 14h6"/>',
  record: '<circle cx="12" cy="12" r="6"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V5a2 2 0 0 1 2-2h8"/>',
};
const icon = (name: keyof typeof ICONS) =>
  `<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${ICONS[name]}</svg>`;

const CSS = `
  :host { all: initial; }
  * { box-sizing: border-box; font: 13px/1.4 -apple-system, system-ui, sans-serif; }
  .layer { position: fixed; inset: 0; pointer-events: none; z-index: 2147483647; }
  .hover { position: fixed; border: 2px solid #f2a93b; background: rgba(242, 169, 59, 0.12); border-radius: 3px; }
  .marker { position: fixed; border: 2px solid #4f7fe0; background: rgba(79, 127, 224, 0.08); border-radius: 3px; }
  .marker.note { border: none; background: none; }
  .num { position: absolute; left: -12px; top: -12px; width: 22px; height: 22px; border-radius: 50%; background: #4f7fe0; color: #fff; font-weight: 700; font-size: 12px; line-height: 22px; text-align: center; box-shadow: 0 1px 4px rgba(0,0,0,.35); }
  .drag { position: fixed; border: 2px dashed #f2a93b; background: rgba(242, 169, 59, 0.10); }
  .card { position: fixed; pointer-events: auto; background: #23262e; color: #e8e6e1; border: 1px solid #3a3e48; border-radius: 10px; box-shadow: 0 8px 24px rgba(0,0,0,.4); padding: 12px; }
  .panel { right: 16px; bottom: 16px; width: 300px; }
  .panel h2 { margin: 0 0 2px; font-weight: 700; font-size: 14px; }
  .panel .meta { color: #a9a59d; margin-bottom: 10px; }
  .tools { display: grid; grid-template-columns: repeat(3, 1fr); gap: 6px; margin-bottom: 8px; }
  button, a.button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-weight: 600; font-size: 12px; padding: 7px 10px; border-radius: 7px; border: 1px solid #3a3e48; background: #2c3039; color: inherit; cursor: pointer; text-decoration: none; }
  button:hover, a.button:hover { border-color: #5a5f6b; }
  button.primary { background: #f2a93b; border-color: #f2a93b; color: #1b1d23; }
  button.active { border-color: #f2a93b; color: #f2a93b; }
  button.icon { padding: 4px; background: none; border: none; color: #a9a59d; }
  .row { display: flex; gap: 6px; justify-content: flex-end; margin-top: 8px; }
  .head { display: flex; justify-content: space-between; align-items: flex-start; }
  .items { list-style: none; margin: 0 0 8px; padding: 0; max-height: 160px; overflow: auto; }
  .items li { display: flex; gap: 6px; align-items: flex-start; padding: 4px 0; border-top: 1px solid #30343d; color: #cfcbc3; }
  .items li span { flex: 1; }
  .form { width: 320px; }
  label { display: block; margin: 8px 0 3px; color: #a9a59d; font-size: 12px; }
  textarea, input[type=text], input[type=url] { width: 100%; background: #1b1d23; color: inherit; border: 1px solid #3a3e48; border-radius: 6px; padding: 6px; }
  textarea { min-height: 52px; resize: vertical; }
  .nudge { margin-top: 6px; color: #f2c46b; font-size: 12px; }
  .hint { color: #a9a59d; font-size: 12px; }
  .check { display: flex; gap: 6px; align-items: center; margin: 8px 0; color: #cfcbc3; }
  .check input { margin: 0; }
  .error { color: #ff8a80; margin-top: 6px; }
  .who { color: #a9a59d; font-size: 12px; margin-top: 8px; overflow-wrap: anywhere; }
  .signed-out { margin-top: 8px; color: #f2c46b; }
  .sent { margin-bottom: 8px; padding: 8px 10px; border: 1px solid #f2a93b; border-radius: 7px; background: rgba(242, 169, 59, 0.14); color: #f2a93b; font-weight: 700; }
  .badge { position: fixed; top: 12px; right: 12px; pointer-events: none; background: #23262e; color: #e8e6e1; border: 1px solid #3a3e48; border-radius: 999px; padding: 5px 12px; font-weight: 600; box-shadow: 0 4px 12px rgba(0,0,0,.3); display: flex; align-items: center; gap: 7px; }
  .dot { width: 9px; height: 9px; border-radius: 50%; background: #e25555; }
  .design { max-width: 100%; max-height: 80px; margin-top: 6px; border-radius: 4px; display: block; }
  [hidden] { display: none !important; }
`;

let host: HTMLElement | null = null;
let layer: HTMLElement;

/** Closed, so the page can't read what the tester types; only a test build opens it (scripts/build.mjs). */
declare const __SHADOW_MODE__: ShadowRootMode | undefined;

function ui(): HTMLElement {
  if (host?.isConnected) return layer;
  host = document.createElement('agent-office-bug-report');
  const shadow = host.attachShadow({ mode: typeof __SHADOW_MODE__ === 'string' ? __SHADOW_MODE__ : 'closed' });
  shadow.innerHTML = `<style>${CSS}</style><div class="layer"></div>`;
  layer = shadow.querySelector('.layer')!;
  document.documentElement.appendChild(host);
  return layer;
}

const ours = (event: Event) => !!host && event.composedPath().includes(host);

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className = '', html = ''): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (html) node.innerHTML = html;
  return node;
}

/* ---------- recording steps ---------- */

const INTERACTIVE = 'a, button, input, select, textarea, label, summary, [role="button"], [role="link"], [role="menuitem"], [role="tab"], [role="checkbox"], [onclick]';
const lastValue = new WeakMap<Element, string>();

function fieldValue(field: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): string {
  if (field instanceof HTMLInputElement && (field.type === 'checkbox' || field.type === 'radio')) return field.checked ? 'checked' : 'unchecked';
  return field.value;
}

function recordField(field: Element | null): void {
  if (!(field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement || field instanceof HTMLSelectElement)) return;
  if (field instanceof HTMLInputElement && /^(submit|button|reset|image|file|hidden)$/.test(field.type)) return;
  const value = fieldValue(field);
  if (lastValue.get(field) === value) return;
  lastValue.set(field, value);
  const masked = isSecretField(field);
  const label = labelOf(field, 80, field.labels?.[0]?.textContent ?? null);
  send({ kind: 'type', at: Date.now(), url: location.href, selector: stableSelector(field), label, value: masked ? '' : value.slice(0, 200), masked });
}

addEventListener('click', (event) => {
  if (ours(event) || mode) return;
  const target = event.composedPath()[0];
  if (!(target instanceof Element)) return;
  const hit = target.closest(INTERACTIVE) ?? target;
  // A checkbox or radio is recorded by its change.
  if (hit instanceof HTMLInputElement && /^(checkbox|radio)$/.test(hit.type)) return;
  send({ kind: 'click', at: Date.now(), url: location.href, selector: stableSelector(hit), label: labelOf(hit) });
}, true);

addEventListener('change', (event) => {
  if (!ours(event)) recordField(event.composedPath()[0] as Element);
}, true);

addEventListener('keydown', (event) => {
  if (ours(event) || mode) return;
  if (event.key !== 'Enter' && event.key !== 'Escape' && event.key !== 'Tab') return;
  const target = event.composedPath()[0];
  if (!(target instanceof Element)) return;
  // Enter submits before the field's change fires, so its value goes first.
  recordField(target);
  send({ kind: 'key', at: Date.now(), url: location.href, selector: stableSelector(target), key: event.key });
}, true);

addEventListener('message', (event: MessageEvent<FromHooks>) => {
  if (event.source !== window || event.data?.source !== HOOK_SOURCE) return;
  const data = event.data;
  if (data.kind === 'call') send({ kind: 'call', at: Date.now(), url: location.href, call: data.call });
  else if (data.kind === 'console') send({ kind: 'console', at: Date.now(), url: location.href, level: data.level, text: data.text });
});

/* ---------- state ---------- */

let state: WorkerState = { enabled: false, recording: null, steps: 0, items: [], signedInHint: false };
let mode: 'pin' | 'box' | null = null;
let panel: HTMLElement | null = null;
/** The panel shows a finished report's link, which no redraw may replace. */
let showingResult = false;
/** Who reports are filed as, from the office on this computer; undefined until it answers. */
let office: OfficeState | undefined;
let badge: HTMLElement | null = null;
let hover: { el: Element; box: HTMLElement } | null = null;
let form: HTMLElement | null = null;
const markers: HTMLElement[] = [];

async function refresh(): Promise<void> {
  state = (await ask<WorkerState | null>({ type: 'state' }).catch(() => null)) ?? state;
  drawBadge();
  drawMarkers();
  if (panel) drawPanel();
}

/* ---------- markers ---------- */

/** Where an item's area is now, from where it was when it was left and how far the page has scrolled since. */
function nowAt(item: Extract<Item, { rect: Rect }>): Rect {
  return { ...item.rect, x: item.rect.x + item.page.scroll.x - scrollX, y: item.rect.y + item.page.scroll.y - scrollY };
}

function marker(number: number, rect: Rect | null): HTMLElement {
  const m = el('div', rect ? 'marker' : 'marker note', `<span class="num">${number}</span>`);
  const r = rect ?? { x: 24, y: 24, width: 0, height: 0 };
  Object.assign(m.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
  ui().appendChild(m);
  return m;
}

function drawMarkers(extra?: { number: number; rect: Rect | null }): void {
  for (const m of markers.splice(0)) m.remove();
  for (const item of state.items) {
    if (item.url !== location.href || item.kind === 'note') continue;
    markers.push(marker(item.number, nowAt(item)));
  }
  if (extra) markers.push(marker(extra.number, extra.rect));
}

addEventListener('scroll', () => drawMarkers(), true);
addEventListener('resize', () => drawMarkers());

/* ---------- badge ---------- */

function drawBadge(): void {
  if (!state.recording) {
    badge?.remove();
    badge = null;
    return;
  }
  if (!badge) {
    badge = el('div', 'badge');
    ui().appendChild(badge);
  }
  const n = state.recording.steps;
  badge.innerHTML = `<span class="dot"></span><span>Recording · ${n} ${n === 1 ? 'step' : 'steps'}</span>`;
}

/* ---------- screenshots ---------- */

const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = src;
  });
}

function draw(img: HTMLImageElement, area: Rect, maxWidth: number, quality: number): string {
  const scale = Math.min(1, maxWidth / area.width);
  const canvas = el('canvas');
  canvas.width = Math.round(area.width * scale);
  canvas.height = Math.round(area.height * scale);
  canvas.getContext('2d')!.drawImage(img, area.x, area.y, area.width, area.height, 0, 0, canvas.width, canvas.height);
  return canvas.toDataURL('image/jpeg', quality);
}

/**
 * The page as it is, with every item's numbered marker on it and nothing else
 * of ours, and the crop of `rect` without its marker.
 */
async function capture(number: number, rect: Rect | null): Promise<{ page: Where['page']; crop: string | null }> {
  const viewport = { width: innerWidth, height: innerHeight };
  const scroll = { x: scrollX, y: scrollY };
  const hidden = [panel, form, hover?.box, badge].filter((n): n is HTMLElement => !!n);
  for (const n of hidden) n.hidden = true;
  let crop: string | null = null;
  try {
    if (rect) {
      for (const m of markers) m.hidden = true;
      await frame();
      const plain = await ask<string | null>({ type: 'capture' });
      const img = plain ? await loadImage(plain) : null;
      const area = img ? cropArea(rect, viewport, img.naturalWidth) : null;
      crop = img && area ? draw(img, area, 800, 0.85) : null;
    }
    drawMarkers({ number, rect });
    await frame();
    const full = await ask<string | null>({ type: 'capture' });
    const img = full ? await loadImage(full) : null;
    const shot = img ? draw(img, { x: 0, y: 0, width: img.naturalWidth, height: img.naturalHeight }, 1280, 0.7) : null;
    return { page: { shot, viewport, scroll }, crop };
  } finally {
    for (const n of hidden) n.hidden = false;
    drawMarkers();
  }
}

/* ---------- picking ---------- */

function setMode(next: typeof mode): void {
  mode = next;
  document.documentElement.style.cursor = next ? 'crosshair' : '';
  if (!next) {
    hover?.box.remove();
    hover = null;
  }
  if (panel) drawPanel();
}

const nextNumber = () => Math.max(0, ...state.items.map((i) => i.number)) + 1;

/**
 * A pinned element's text and HTML from a copy with every password and
 * secret-named field emptied, a textarea's text included. Its typed value
 * never shows in HTML, but a value="..." or a textarea's contents would.
 */
function withoutSecrets(target: Element): { text: string; html: string } {
  const copy = target.cloneNode(true) as Element;
  const secrets = [copy, ...copy.querySelectorAll('input, textarea, select')].filter((f) => /^(input|textarea|select)$/i.test(f.tagName) && isSecretField(f));
  for (const field of secrets) {
    field.removeAttribute('value');
    if (field.tagName.toLowerCase() === 'textarea') field.textContent = '•••';
  }
  // The live element's own text, unless a secret field is part of it: then the emptied copy's.
  const text = secrets.length ? (copy.textContent ?? '') : ((target as HTMLElement).innerText ?? target.textContent ?? '');
  return { text, html: copy.outerHTML };
}

function elementOf(target: Element): { element: PinnedElement; rect: Rect } {
  const computed = getComputedStyle(target);
  const styles: Record<string, string> = {};
  for (const name of STYLES) styles[name] = computed.getPropertyValue(name);
  const r = target.getBoundingClientRect();
  return {
    element: {
      selector: stableSelector(target),
      tag: target.tagName.toLowerCase(),
      ...withoutSecrets(target),
      styles,
    },
    rect: { x: r.left, y: r.top, width: r.width, height: r.height },
  };
}

const swallow = (event: Event) => {
  if (!mode || ours(event)) return;
  event.preventDefault();
  event.stopPropagation();
};
for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick', 'click']) addEventListener(type, swallow, true);

addEventListener('mousemove', (event) => {
  if (mode !== 'pin' || form || ours(event)) return;
  const target = event.composedPath()[0];
  if (!(target instanceof Element) || hover?.el === target) return;
  hover?.box.remove();
  const box = el('div', 'hover');
  const r = target.getBoundingClientRect();
  Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
  ui().appendChild(box);
  hover = { el: target, box };
}, true);

addEventListener('click', (event) => {
  if (mode !== 'pin' || form || ours(event)) return;
  const target = event.composedPath()[0];
  if (target instanceof Element) openForm({ kind: 'pin', target });
}, true);

let dragFrom: { x: number; y: number } | null = null;
let dragBox: HTMLElement | null = null;

// Pointer events: swallowing pointerdown stops the page's mousedown and mouseup from ever firing.
addEventListener('pointerdown', (event) => {
  if (mode !== 'box' || form || ours(event)) return;
  dragFrom = { x: event.clientX, y: event.clientY };
  dragBox = el('div', 'drag');
  ui().appendChild(dragBox);
}, true);

addEventListener('pointermove', (event) => {
  if (!dragFrom || !dragBox) return;
  const r = rectBetween(dragFrom, { x: event.clientX, y: event.clientY });
  Object.assign(dragBox.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.width}px`, height: `${r.height}px` });
}, true);

addEventListener('pointerup', (event) => {
  if (!dragFrom || !dragBox) return;
  const rect = rectBetween(dragFrom, { x: event.clientX, y: event.clientY });
  dragFrom = null;
  if (rect.width < 8 || rect.height < 8) {
    dragBox.remove();
    dragBox = null;
    return;
  }
  openForm({ kind: 'box', rect });
}, true);

addEventListener('keydown', (event) => {
  if (event.key !== 'Escape' || ours(event)) return;
  if (form) closeForm();
  else if (mode) setMode(null);
}, true);

/* ---------- the item form ---------- */

type Target = { kind: 'pin'; target: Element } | { kind: 'box'; rect: Rect } | { kind: 'note' };

function closeForm(): void {
  form?.remove();
  form = null;
  dragBox?.remove();
  dragBox = null;
}

function readImage(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = reject;
    reader.readAsDataURL(file);
  });
}

/** A pasted or picked design image, made small enough to travel in the report. */
async function designImage(file: File): Promise<string> {
  const img = await loadImage(await readImage(file));
  return draw(img, { x: 0, y: 0, width: img.naturalWidth, height: img.naturalHeight }, 1000, 0.8);
}

function openForm(what: Target): void {
  closeForm();
  const title = what.kind === 'note' ? 'Page note' : what.kind === 'pin' ? 'Pin this element' : 'Box this area';
  form = el('div', 'card form', `
    <div class="head"><h2 style="margin:0;font-weight:700">${title}</h2></div>
    <label for="ao-note">Note</label>
    <textarea id="ao-note" placeholder="What's wrong, or what should change?" style="min-height:72px"></textarea>
    <label for="ao-figma">Design (optional)</label>
    <input id="ao-figma" type="url" placeholder="Figma link, or paste a screenshot">
    <img class="design" hidden alt="Design">
    <div class="nudge" hidden>Add a note: it's what the worker works from. Save again to leave it out.</div>
    <div class="row"><button type="button" data-act="cancel">Cancel</button><button type="button" class="primary" data-act="save">Save</button></div>`);
  const anchor: Rect | null = what.kind === 'pin' ? what.target.getBoundingClientRect() : what.kind === 'box' ? what.rect : null;
  const left = anchor ? Math.max(8, Math.min(anchor.x, innerWidth - 336)) : innerWidth / 2 - 160;
  const bottom = anchor ? anchor.y + anchor.height : 120;
  Object.assign(form.style, { left: `${left}px`, top: `${bottom + 340 < innerHeight ? bottom + 8 : Math.max(8, innerHeight - 360)}px` });
  ui().appendChild(form);
  const q = <T extends Element>(s: string) => form!.querySelector<T>(s)!;
  const note = q<HTMLTextAreaElement>('#ao-note');
  const figma = q<HTMLInputElement>('#ao-figma');
  const preview = q<HTMLImageElement>('img.design');
  let design: string | undefined;
  let nudged = false;
  form.addEventListener('paste', (event) => {
    const file = [...(event.clipboardData?.files ?? [])].find((f) => f.type.startsWith('image/'));
    if (!file) return;
    event.preventDefault();
    void designImage(file).then((src) => {
      design = src;
      preview.src = src;
      preview.hidden = false;
    });
  });
  // The page must not see the tester's typing in our form.
  for (const type of ['keydown', 'keyup', 'keypress', 'input', 'change']) form.addEventListener(type, (e) => e.stopPropagation());
  q<HTMLButtonElement>('[data-act=cancel]').addEventListener('click', closeForm);
  q<HTMLButtonElement>('[data-act=save]').addEventListener('click', () => {
    const said: Said = { note: note.value, figma: figma.value, design };
    if (needsNudge(said, nudged)) {
      nudged = true;
      q<HTMLElement>('.nudge').hidden = false;
      note.focus();
      return;
    }
    void save(what, said);
  });
  note.focus();
}

async function save(what: Target, said: Said): Promise<void> {
  const number = nextNumber();
  const measured = what.kind === 'pin' ? elementOf(what.target) : null;
  const rect = measured?.rect ?? (what.kind === 'box' ? what.rect : null);
  closeForm();
  setMode(null);
  const shot = await capture(number, rect);
  const where: Where = { number, at: Date.now(), url: location.href, title: document.title, page: shot.page };
  const item = measured
    ? pinItem(where, said, measured.element, measured.rect, shot.crop)
    : what.kind === 'box'
      ? boxItem(where, said, what.rect, shot.crop)
      : noteItem(where, said);
  await ask({ type: 'item', item });
  await refresh();
}

/* ---------- the panel ---------- */

function openPanel(): void {
  if (!panel) {
    panel = el('div', 'card panel');
    ui().appendChild(panel);
    void checkOffice();
  }
  drawPanel();
}

/** Asks who reports are filed as, each time the panel opens or Check again is pressed. */
async function checkOffice(): Promise<void> {
  office = await ask<OfficeState>({ type: 'office' }).catch(() => null);
  if (panel) drawPanel();
}

function closePanel(): void {
  setMode(null);
  closeForm();
  panel?.remove();
  panel = null;
  if (showingResult) void ask({ type: 'quiet', on: false }).catch(() => {});
  showingResult = false;
}

function drawPanel(): void {
  if (!panel || showingResult) return;
  const rec = state.recording;
  const n = state.steps;
  panel.innerHTML = `
    <div class="head"><h2>Report an issue</h2><button type="button" class="icon" data-act="close" aria-label="Close">${icon('close')}</button></div>
    <div class="meta">${n} ${n === 1 ? 'step' : 'steps'} ${rec ? 'recorded so far' : 'from the last 5 minutes'}</div>
    <div class="tools">
      <button type="button" data-act="pin" class="${mode === 'pin' ? 'active' : ''}">${icon('pin')}Pin</button>
      <button type="button" data-act="box" class="${mode === 'box' ? 'active' : ''}">${icon('box')}Box</button>
      <button type="button" data-act="note">${icon('note')}Note</button>
    </div>
    <div class="hint" ${mode ? '' : 'hidden'}>${mode === 'pin' ? 'Click the element that is wrong.' : 'Drag a box around the area.'} Esc to stop.</div>
    <ul class="items"></ul>
    <label class="check"><input type="checkbox" data-act="signed-in"> I was signed in to this site</label>
    <div class="who" ${office?.email ? '' : 'hidden'}></div>
    <div class="signed-out" ${office === null ? '' : 'hidden'}>${SIGN_IN_FIRST}</div>
    <div class="row">
      <button type="button" data-act="record">${rec ? `${icon('stop')}Stop` : `${icon('record')}Record`}</button>
      ${office === null ? '<button type="button" data-act="check">Check again</button>' : '<button type="button" class="primary" data-act="create">Create report</button>'}
    </div>
    <div class="error" hidden></div>`;
  // The email as text, never as HTML.
  panel.querySelector('.who')!.textContent = office?.email ? `Reporting as ${office.email}` : '';
  const list = panel.querySelector('.items')!;
  for (const item of state.items) {
    const li = el('li');
    const text = el('span');
    text.textContent = describeItem(item);
    const remove = el('button', 'icon', icon('close'));
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${ITEM_NAMES[item.kind].toLowerCase()} ${item.number}`);
    remove.addEventListener('click', () => void ask({ type: 'remove-item', number: item.number }).then(refresh));
    li.append(text, remove);
    list.appendChild(li);
  }
  const signedIn = panel.querySelector<HTMLInputElement>('[data-act=signed-in]')!;
  signedIn.checked = state.signedInHint || looksSignedIn();
  const on = (act: string, fn: () => void) => panel!.querySelector(`[data-act=${act}]`)!.addEventListener('click', fn);
  on('close', closePanel);
  on('pin', () => setMode(mode === 'pin' ? null : 'pin'));
  on('box', () => setMode(mode === 'box' ? null : 'box'));
  on('note', () => openForm({ kind: 'note' }));
  on('record', () => void ask({ type: 'record', on: !rec }).then(refresh));
  if (office === null) on('check', () => void checkOffice());
  else on('create', () => void create(signedIn.checked));
}

/** A guess for the checkbox: the page offers to sign out. */
function looksSignedIn(): boolean {
  return [...document.querySelectorAll('a, button')].some((n) => /\b(sign|log) ?out\b/i.test(n.textContent ?? '') || /logout|signout|sign_out/i.test(n.getAttribute('href') ?? ''));
}

async function create(signedIn: boolean): Promise<void> {
  if (!panel) return;
  const button = panel.querySelector<HTMLButtonElement>('[data-act=create]')!;
  button.disabled = true;
  button.textContent = 'Encrypting and uploading…';
  const result = await ask<CreateResult>({ type: 'create', signedIn });
  if (!result.ok && result.signedOut) {
    office = null;
    drawPanel();
    return;
  }
  if (!result.ok) {
    button.disabled = false;
    button.textContent = 'Create report';
    const error = panel.querySelector<HTMLElement>('.error')!;
    error.textContent = result.error;
    error.hidden = false;
    return;
  }
  state = { ...state, items: [], recording: null };
  drawMarkers();
  drawBadge();
  showResult(result);
}

function showResult(result: Extract<CreateResult, { ok: true }>): void {
  if (!panel) return;
  showingResult = true;
  void ask({ type: 'quiet', on: true }).catch(() => {});
  panel.innerHTML = `
    <div class="head"><h2>Report ready</h2><button type="button" class="icon" data-act="close" aria-label="Close">${icon('close')}</button></div>
    ${result.sentToPam ? '<div class="sent">Report sent to Pam.</div>' : ''}
    <div class="meta">${result.sentToPam
      ? 'Ask her in The Agent Office to open an issue from it. The link and the password below together open it, for 30 days, and both stay under Recent reports in the toolbar menu.'
      : 'The link and the password together open it, for 30 days. Paste the link into a ticket or a worker\'s chat in The Agent Office, and give the password separately. Both stay under Recent reports in the toolbar menu.'}</div>
    <label for="ao-link">Link</label>
    <input id="ao-link" type="text" readonly>
    <div class="row"><a class="button" data-act="open" target="_blank" rel="noopener">Open</a><button type="button" data-act="copy-link">${icon('copy')}Copy link</button></div>
    <label for="ao-password">Password</label>
    <input id="ao-password" type="text" readonly spellcheck="false" autocomplete="off">
    <div class="row"><button type="button" data-act="copy-password">${icon('copy')}Copy password</button><button type="button" class="primary" data-act="done">Done</button></div>`;
  panel.querySelector<HTMLInputElement>('#ao-link')!.value = result.link;
  panel.querySelector<HTMLInputElement>('#ao-password')!.value = result.password;
  panel.querySelector<HTMLAnchorElement>('[data-act=open]')!.href = result.link;
  const copy = (act: string, text: string) => {
    const b = panel!.querySelector<HTMLButtonElement>(`[data-act=${act}]`)!;
    const label = b.innerHTML;
    b.addEventListener('click', () => {
      void navigator.clipboard.writeText(text).then(() => {
        b.textContent = 'Copied';
        setTimeout(() => (b.innerHTML = label), 1500);
      });
    });
  };
  copy('copy-link', result.link);
  copy('copy-password', result.password);
  panel.querySelector('[data-act=close]')!.addEventListener('click', closePanel);
  panel.querySelector('[data-act=done]')!.addEventListener('click', () => {
    closePanel();
    void refresh();
  });
}

/* ---------- from the service worker ---------- */

chrome.runtime.onMessage.addListener((message: ToContent) => {
  if (message.type === 'panel') {
    if (message.open) void refresh().then(openPanel);
    else closePanel();
  } else if (message.type === 'recording') {
    state = { ...state, recording: message.steps === null ? null : { steps: message.steps } };
    drawBadge();
    if (panel) void refresh();
  }
});

// After a reload or on the next page: carry on where the tester was.
void refresh().then(() => {
  if (state.items.length || state.recording) openPanel();
});
