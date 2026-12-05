/**
 * The element picker, in a worker's app shown in the Preview tab or its own
 * window (main.ts sets it as the page's preload). While picking, it outlines
 * the element under the pointer; a click asks for a note, then numbers the
 * element and sends what it is, with a screenshot of it, to the office.
 */
const { ipcRenderer } = require('electron');

const STYLES = [
  'display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color',
  'font-family', 'font-size', 'font-weight', 'line-height', 'border', 'border-radius',
];
const MAX_HTML = 1500;
const MAX_TEXT = 200;
const PAD = 8;

let picking = false;
let next = 1;
/** Each pinned element by its number. */
const pins = new Map();
let host = null;
let layer = null;
let hover = null;
let noteBox = null;

function ui(el) {
  if (!host?.isConnected) build();
  const home = modalOf(el) ?? document.documentElement;
  if (host.parentNode !== home) home.appendChild(host);
  return layer;
}

function modalOf(el) {
  for (let at = el; at; at = at.parentElement || at.getRootNode().host) {
    if (at.tagName === 'DIALOG' && at.matches(':modal')) return at;
  }
  return null;
}

function build() {
  host = document.createElement('agent-office-picker');
  host.style.cssText = 'all: initial; position: fixed; inset: 0; pointer-events: none; z-index: 2147483647;';
  const shadow = host.attachShadow({ mode: 'closed' });
  shadow.innerHTML = `<style>
    .box { position: fixed; border: 2px solid #f2a93b; background: rgba(242, 169, 59, 0.12); border-radius: 3px; box-sizing: border-box; }
    .pin { border-color: #4f7fe0; background: rgba(79, 127, 224, 0.08); }
    .label { position: absolute; left: -2px; top: -22px; font: 600 11px/18px -apple-system, system-ui, sans-serif; color: #1b1d23; background: #f2a93b; padding: 0 6px; border-radius: 3px; white-space: nowrap; }
    .num { position: absolute; left: -12px; top: -12px; width: 22px; height: 22px; border-radius: 50%; background: #4f7fe0; color: #fff; font: 700 12px/22px -apple-system, system-ui, sans-serif; text-align: center; box-shadow: 0 1px 4px rgba(0, 0, 0, 0.35); }
    .note { position: fixed; width: 260px; pointer-events: auto; background: #23262e; color: #e8e6e1; border: 1px solid #3a3e48; border-radius: 8px; padding: 10px; box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4); font: 13px/1.4 -apple-system, system-ui, sans-serif; }
    .note textarea { box-sizing: border-box; width: 100%; min-height: 64px; resize: vertical; background: #1b1d23; color: inherit; border: 1px solid #3a3e48; border-radius: 6px; padding: 6px; font: inherit; }
    .note .row { display: flex; justify-content: flex-end; gap: 6px; margin-top: 8px; }
    .note button { font: 600 12px/1 -apple-system, system-ui, sans-serif; padding: 6px 10px; border-radius: 6px; border: 1px solid #3a3e48; background: #2c3039; color: inherit; cursor: pointer; }
    .note button.primary { background: #f2a93b; border-color: #f2a93b; color: #1b1d23; }
  </style><div class="layer"></div>`;
  layer = shadow.querySelector('.layer');
  for (const { box } of pins.values()) layer.appendChild(box);
}

const ours = (event) => !!host && event.composedPath().includes(host);

/** The element under the pointer, inside any open shadow root, where event.target would be its host. */
function under(event) {
  const target = event.composedPath()[0];
  return target instanceof Element ? target : null;
}

function place(box, el) {
  const r = el.getBoundingClientRect();
  Object.assign(box.style, { left: `${r.left}px`, top: `${r.top}px`, width: `${r.width}px`, height: `${r.height}px` });
}

function describe(el) {
  let name = el.tagName.toLowerCase();
  if (el.id) return `${name}#${CSS.escape(el.id)}`;
  const classes = [...el.classList].slice(0, 2).map((c) => `.${CSS.escape(c)}`).join('');
  name += classes;
  const parent = el.parentElement;
  if (parent && [...parent.children].filter((c) => c.tagName === el.tagName).length > 1) {
    name += `:nth-of-type(${[...parent.children].filter((c) => c.tagName === el.tagName).indexOf(el) + 1})`;
  }
  return name;
}

/**
 * A selector for the element, from the nearest ancestor with an id, at most
 * five steps long. A step out of a shadow root to its host is written ">>>".
 */
function selectorOf(el) {
  let selector = '';
  let steps = 0;
  for (let at = el; at && at !== document.documentElement && steps < 5; steps++) {
    selector = selector ? `${describe(at)} ${selector.startsWith('>>>') ? '' : '> '}${selector}` : describe(at);
    if (at.id) break;
    const root = at.parentNode;
    if (root instanceof ShadowRoot) {
      selector = `>>> ${selector}`;
      at = root.host;
    } else at = at.parentElement;
  }
  return selector.replace(/^>>> /, '');
}

function infoOf(el, number, note) {
  const computed = getComputedStyle(el);
  const styles = {};
  for (const name of STYLES) styles[name] = computed.getPropertyValue(name);
  const html = el.outerHTML;
  const text = (el.innerText || el.textContent || '').replace(/\s+/g, ' ').trim();
  return {
    number,
    url: location.href,
    tag: el.tagName.toLowerCase(),
    selector: selectorOf(el),
    text: text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT)}…` : text,
    html: html.length > MAX_HTML ? `${html.slice(0, MAX_HTML)}…` : html,
    styles,
    note,
  };
}

const frame = () => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));

/** The element alone, without the outlines over it: base64 PNG, or null when it is off screen. */
async function shotOf(el) {
  const r = el.getBoundingClientRect();
  const x = Math.max(0, Math.floor(r.left - PAD));
  const y = Math.max(0, Math.floor(r.top - PAD));
  const width = Math.min(innerWidth, Math.ceil(r.right + PAD)) - x;
  const height = Math.min(innerHeight, Math.ceil(r.bottom + PAD)) - y;
  if (width <= 0 || height <= 0) return null;
  host.style.visibility = 'hidden';
  await frame();
  try {
    return await ipcRenderer.invoke('preview:capture', { x, y, width, height });
  } finally {
    host.style.visibility = '';
  }
}

function redraw() {
  if (!host) return;
  for (const { el, box } of pins.values()) {
    box.hidden = !el.isConnected;
    if (el.isConnected) place(box, el);
  }
  if (hover?.el.isConnected) place(hover.box, hover.el);
}

function clearHover() {
  hover?.box.remove();
  hover = null;
}

function closeNote() {
  noteBox?.remove();
  noteBox = null;
}

function setPicking(on) {
  picking = on;
  document.documentElement.style.cursor = on ? 'crosshair' : '';
  if (!on) {
    clearHover();
    closeNote();
  }
}

function askNote(el) {
  closeNote();
  const r = el.getBoundingClientRect();
  noteBox = document.createElement('div');
  noteBox.className = 'note';
  noteBox.innerHTML = '<textarea placeholder="What should change here?"></textarea><div class="row"><button type="button">Cancel</button><button type="button" class="primary">Pin</button></div>';
  ui(el).appendChild(noteBox);
  noteBox.style.left = `${Math.max(8, Math.min(r.left, innerWidth - 276))}px`;
  noteBox.style.top = `${r.bottom + 160 < innerHeight ? r.bottom + 8 : Math.max(8, r.top - 150)}px`;
  const field = noteBox.querySelector('textarea');
  const [cancel, pin] = noteBox.querySelectorAll('button');
  const done = () => void pinElement(el, field.value.trim());
  cancel.addEventListener('click', closeNote);
  pin.addEventListener('click', done);
  field.addEventListener('keydown', (event) => {
    event.stopPropagation();
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault();
      done();
    }
  });
  field.focus();
}

async function pinElement(el, note) {
  closeNote();
  clearHover();
  const number = next++;
  const box = document.createElement('div');
  box.className = 'box pin';
  box.innerHTML = `<span class="num">${number}</span>`;
  ui(el).appendChild(box);
  place(box, el);
  pins.set(number, { el, box });
  const shot = await shotOf(el);
  ipcRenderer.send('preview:event', { kind: 'pin', pin: { ...infoOf(el, number, note), shot } });
}

const swallow = (event) => {
  if (!picking || ours(event)) return;
  event.preventDefault();
  event.stopPropagation();
};

addEventListener('mousemove', (event) => {
  const target = under(event);
  if (!picking || noteBox || ours(event) || !target) return;
  if (hover?.el === target) return;
  clearHover();
  const box = document.createElement('div');
  box.className = 'box';
  box.innerHTML = `<span class="label"></span>`;
  box.firstChild.textContent = describe(target);
  ui(target).appendChild(box);
  hover = { el: target, box };
  place(box, target);
}, true);

// Off the page, as on the way to Send, so the page's screenshot has no outline but the pins'.
addEventListener('mouseout', (event) => {
  if (!event.relatedTarget) clearHover();
}, true);
addEventListener('blur', clearHover);

for (const type of ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'dblclick']) addEventListener(type, swallow, true);

addEventListener('click', (event) => {
  if (!picking || ours(event)) return;
  event.preventDefault();
  event.stopPropagation();
  const target = under(event);
  if (!noteBox && target) askNote(target);
}, true);

for (const type of ['focusin', 'focusout']) {
  addEventListener(type, (event) => {
    if (ours(event) || (host && event.relatedTarget === host)) event.stopImmediatePropagation();
  }, true);
}

addEventListener('keydown', (event) => {
  if (!picking || event.key !== 'Escape') return;
  event.preventDefault();
  event.stopImmediatePropagation();
  if (noteBox) return closeNote();
  setPicking(false);
  ipcRenderer.send('preview:event', { kind: 'picking', on: false });
}, true);

addEventListener('scroll', redraw, true);
addEventListener('resize', redraw);

/*
 * A worker reading and driving the page (issue #640). A snapshot numbers what
 * a person can see and use, and keeps each numbered element; main.ts asks
 * where one is, to click it with a real mouse event. A password field's value
 * is never read.
 */
const SNAPSHOT_TEXT = 4000;
const SNAPSHOT_MAX = 6000;
const NAME_CHARS = 80;
const LINE_CHARS = 200;
/** A page with at least this much text, four times what its snapshot lists, is said to be mostly unread. */
const BLIND_CHARS = 1000;
const ROLES = new Set(['button', 'link', 'checkbox', 'radio', 'tab', 'menuitem', 'menuitemcheckbox', 'menuitemradio', 'switch', 'option', 'textbox', 'searchbox', 'combobox', 'slider', 'spinbutton']);
const TYPED = new Set(['textbox', 'password', 'combobox', 'searchbox', 'spinbutton']);
/** Each numbered element of the last snapshot, with what it was. */
let refs = new Map();
let version = '';

/*
 * Frames (issue #745). This preload runs in every frame of the page, and each
 * frame below the top tells its parent who it is, so the parent's snapshot
 * marks where that frame's list goes; drive.ts reads each frame and joins them.
 */
const FRAME_ID = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
const FRAME_SAYS = 'agentOfficeFrame';
/** Each child frame's id, by its window. */
const frameIds = new WeakMap();
/** Each frame the last snapshot marked, by its id. */
let frameEls = new Map();
addEventListener('message', (event) => {
  let id;
  try {
    id = event.data?.[FRAME_SAYS];
  } catch {
    return;
  }
  if (typeof id !== 'string' || !event.source) return;
  frameIds.set(event.source, id);
  // Ours alone: the page's own listeners never hear it.
  event.stopImmediatePropagation();
}, true);
if (window !== top) parent.postMessage({ [FRAME_SAYS]: FRAME_ID }, '*');

const squash = (text, max) => {
  const flat = (text || '').replace(/\s+/g, ' ').trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
};

/** What a person would call it: button, textbox, password and so on; null for anything they can't use. */
function roleOf(el) {
  const given = (el.getAttribute('role') || '').trim().split(/\s+/)[0];
  if (ROLES.has(given)) return given === 'searchbox' ? 'textbox' : given;
  const tag = el.tagName;
  if (tag === 'A' && el.hasAttribute('href')) return 'link';
  if (tag === 'BUTTON' || tag === 'SUMMARY') return 'button';
  if (tag === 'SELECT') return 'select';
  if (tag === 'TEXTAREA') return 'textbox';
  if (tag === 'INPUT') {
    const type = (el.getAttribute('type') || 'text').toLowerCase();
    if (type === 'hidden') return null;
    if (type === 'password') return 'password';
    if (['button', 'submit', 'reset', 'image'].includes(type)) return 'button';
    if (type === 'checkbox' || type === 'radio') return type;
    if (type === 'range') return 'slider';
    if (type === 'file') return 'file';
    return 'textbox';
  }
  if (el.isContentEditable && !el.parentElement?.isContentEditable) return 'textbox';
  // A div or span the page made clickable itself, as frameworks do: the pointer says so.
  if (getComputedStyle(el).cursor === 'pointer' && (!el.parentElement || getComputedStyle(el.parentElement).cursor !== 'pointer')) return 'clickable';
  return null;
}

const slottedText = (el) => [...el.querySelectorAll('slot')].flatMap((slot) => slot.assignedNodes()).map((node) => node.innerText ?? node.textContent ?? '').join(' ');

/** Its label, as a screen reader would read it. Never a password field's value. */
function nameOf(el, role) {
  const by = el.getAttribute('aria-labelledby');
  const labelled = by ? by.split(/\s+/).map((id) => el.ownerDocument.getElementById(id)?.innerText ?? '').join(' ') : '';
  const label = el.labels?.length ? [...el.labels].map((l) => l.innerText).join(' ') : '';
  const own = ['textbox', 'password', 'select', 'slider', 'file', 'combobox', 'spinbutton'].includes(role) ? '' : el.innerText || el.textContent || slottedText(el);
  const button = el.tagName === 'INPUT' && role === 'button' ? el.value || el.getAttribute('alt') : '';
  const image = el.querySelector?.('img[alt]')?.getAttribute('alt');
  for (const name of [labelled, el.getAttribute('aria-label'), label, button, own, image, el.getAttribute('placeholder'), el.getAttribute('title'), el.getAttribute('name')]) {
    const clean = squash(name, NAME_CHARS);
    if (clean) return clean;
  }
  return '';
}

/** What it holds: a field's value, a box ticked. A password field's never. */
function stateOf(el, role) {
  const parts = [];
  if (role === 'textbox' || role === 'combobox' || role === 'spinbutton') {
    const value = el.isContentEditable ? el.innerText : el.value;
    if (typeof value === 'string' && value) parts.push(`value="${squash(value, NAME_CHARS)}"`);
  } else if (role === 'select') {
    const picked = el.selectedOptions?.[0]?.textContent;
    if (picked) parts.push(`value="${squash(picked, NAME_CHARS)}"`);
  } else if (role === 'checkbox' || role === 'radio' || role === 'switch') {
    if (el.checked || el.getAttribute('aria-checked') === 'true') parts.push('checked');
  }
  if (el.disabled || el.getAttribute('aria-disabled') === 'true') parts.push('disabled');
  return parts.length ? ` ${parts.join(' ')}` : '';
}

const hidden = (el) => el === host || el.getAttribute('aria-hidden') === 'true' || (getComputedStyle(el).display !== 'contents' && (el.checkVisibility ? !el.checkVisibility({ visibilityProperty: true }) : !el.getClientRects().length));
const hasSize = (el) => {
  const r = el.getBoundingClientRect();
  return r.width > 0 && r.height > 0;
};
const isBlock = (el) => !getComputedStyle(el).display.startsWith('inline');
const hostOf = (src) => {
  try {
    return new URL(src).host;
  } catch {
    return '';
  }
};
/**
 * Where a frame's page starts, inside its border and padding, and how much
 * bigger it is drawn than laid out, as a frame scaled by a CSS transform is:
 * a point in the frame's page is that many times as far from where it starts.
 */
function insideOf(el) {
  const r = el.getBoundingClientRect();
  const style = getComputedStyle(el);
  const sx = el.offsetWidth ? r.width / el.offsetWidth : 1;
  const sy = el.offsetHeight ? r.height / el.offsetHeight : 1;
  return { x: r.left + (el.clientLeft + parseFloat(style.paddingLeft)) * sx, y: r.top + (el.clientTop + parseFloat(style.paddingTop)) * sy, sx, sy };
}
/** A point in a frame's page as a point of the page around it, `at` being where the frame starts (insideOf), and back. */
const outOf = (at, x, y) => ({ x: at.x + x * at.sx, y: at.y + y * at.sy });
const into = (at, x, y) => ({ x: (x - at.x) / at.sx, y: (y - at.y) / at.sy });

/** A frame's page when this one can read it itself: one of its own site, as a page writes into a blank frame, which gets no preload. */
function readable(el) {
  try {
    return el.contentDocument;
  } catch {
    return null;
  }
}

/** A point of the page an element is on as a point of this one: the same for this page's own, through each frame it is in for one read through them. */
function onThisPage(el, x, y) {
  let point = { x, y };
  for (let view = el.ownerDocument.defaultView; view && view !== window && view.frameElement; view = view.parent) {
    point = outOf(insideOf(view.frameElement), point.x, point.y);
  }
  return point;
}

/**
 * The numbered list a worker reads, top to bottom, with headings and text
 * between. Each frame is a line, `frame "…"`, which drive.ts fills with that
 * frame's own list: `refs` says which lines are numbered, `frames` which are
 * frames, and whose. A frame's list has no address or title of its own.
 */
function snapshot() {
  refs = new Map();
  frameEls = new Map();
  version = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const lines = [];
  const refLines = [];
  const frames = [];
  let size = 0;
  let text = '';
  let dropped = 0;
  /** Before each line of a frame read here, as drive.ts indents a frame's list. */
  let indent = '';
  const add = (line, numbered) => {
    if (size + line.length > (numbered ? SNAPSHOT_MAX : SNAPSHOT_TEXT)) {
      if (numbered) dropped++;
      return false;
    }
    lines.push(indent + line);
    size += line.length + 1;
    return true;
  };
  const flush = () => {
    const line = squash(text, LINE_CHARS);
    text = '';
    if (line) add(line, false);
  };
  const walk = (node, quiet) => {
    if (node.nodeType === Node.TEXT_NODE) {
      if (!quiet) text += ` ${node.textContent}`;
      return;
    }
    if (node.nodeType !== Node.ELEMENT_NODE) return;
    const el = node;
    if (['SCRIPT', 'STYLE', 'NOSCRIPT', 'TEMPLATE', 'HEAD'].includes(el.tagName) || hidden(el)) return;
    const block = isBlock(el);
    if (block) flush();
    if (el.tagName === 'IFRAME' || el.tagName === 'FRAME') {
      if (!hasSize(el)) return;
      flush();
      const name = squash(el.getAttribute('title') || el.getAttribute('aria-label') || el.getAttribute('name') || hostOf(el.src), NAME_CHARS);
      const line = `frame${name ? ` "${name.replace(/"/g, "'")}"` : ''}`;
      const id = (el.contentWindow && frameIds.get(el.contentWindow)) || null;
      const inner = id ? null : readable(el);
      if (inner?.body) {
        if (!add(`${line}:`, true)) return;
        const outer = indent;
        indent += '  ';
        walk(inner.body, false);
        flush();
        indent = outer;
      } else if (add(line, true)) {
        frames.push({ id, at: lines.length - 1 });
        if (id) frameEls.set(id, el);
      }
      return;
    }
    const role = roleOf(el);
    if (role && hasSize(el)) {
      flush();
      const name = nameOf(el, role);
      const number = refs.size + 1;
      if (add(`[${number}] ${role}${name ? ` "${name.replace(/"/g, "'")}"` : ''}${stateOf(el, role)}`, true)) {
        refs.set(number, { el, role, name });
        refLines.push(lines.length - 1);
      }
      // A native control's insides are its name; a clickable area may hold controls of its own.
      if (role !== 'clickable') return;
      quiet = true;
    } else if (/^H[1-6]$/.test(el.tagName) && hasSize(el)) {
      flush();
      const heading = squash(el.innerText, LINE_CHARS);
      if (heading) add(`heading "${heading.replace(/"/g, "'")}"`, false);
      quiet = true;
    } else if (el.tagName === 'LABEL' && el.control) {
      // Its words are its field's name.
      quiet = true;
    }
    const slotted = el.tagName === 'SLOT' ? el.assignedNodes() : [];
    for (const child of el.shadowRoot ? el.shadowRoot.childNodes : slotted.length ? slotted : el.childNodes) walk(child, quiet);
    if (block) flush();
  };
  if (document.body) walk(document.body, false);
  flush();
  if (dropped) lines.push(`… and ${dropped} more elements, past what a snapshot holds.`);
  // Far more words on the page than in the list, though there was room: hidden from a screen reader, as behind a dialog.
  else if (size < SNAPSHOT_TEXT / 2 && squash(document.body?.innerText, Infinity).length > Math.max(BLIND_CHARS, size * 4)) {
    lines.push('(Much of the text on this page is not in this list: the page hides it from screen readers, as behind a dialog. Take a screenshot to see the page before you guess, and click by position when what you need has no number.)');
  }
  // A frame's list goes inside its parent's.
  const head = window === top ? [`Page: ${location.href}`, `Title: ${squash(document.title, LINE_CHARS)}`, ''] : [];
  const body = lines.length || window !== top ? lines : ['(nothing on the page yet)'];
  return {
    version,
    text: [...head, ...body].join('\n'),
    id: FRAME_ID,
    refs: refLines.map((at) => at + head.length),
    frames: frames.map((f) => ({ ...f, at: f.at + head.length })),
  };
}

/** A numbered element of the last snapshot, still as it was, or why not. */
function refOf(command) {
  if (command.version !== version) return { changed: true };
  const ref = refs.get(command.ref);
  if (!ref) return { missing: true };
  const { el, role, name } = ref;
  if (!el.isConnected || hidden(el) || roleOf(el) !== role || nameOf(el, role) !== name) return { changed: true };
  return ref;
}

/** Where a numbered element is now, scrolled into view, or that the page has changed since. */
const isPassword = (el) => el.tagName === 'INPUT' && el.type === 'password';

function boxOf(command) {
  const ref = refOf(command);
  if (!ref.el) return ref;
  const { el, role, name } = ref;
  el.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' });
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return { changed: true };
  return { ...onThisPage(el, r.left + r.width / 2, r.top + r.height / 2), name: name || role, editable: TYPED.has(role) || el.isContentEditable, ...(isPassword(el) ? { password: true } : {}) };
}

/**
 * Gives a field the keyboard once it is clicked, as the browser may leave the
 * keys with the page around a frame, and says whether it has it.
 */
function focusOf(command) {
  const ref = refOf(command);
  if (!ref.el) return ref;
  ref.el.focus({ preventScroll: true });
  const active = ref.el.getRootNode().activeElement;
  const focused = !!active && (active === ref.el || ref.el.contains(active));
  return { focused, ...(focused && isPassword(ref.el) ? { password: true } : {}) };
}

/**
 * A place in a frame the last snapshot marked, x and y in the frame's own
 * page (its top left unless given), as a place of this page, once this page
 * has scrolled it on screen, as a frame far down the page may not be.
 */
function frameOf(command) {
  const el = frameEls.get(command.frame);
  if (!el?.isConnected || !el.contentWindow || frameIds.get(el.contentWindow) !== command.frame) return { changed: true };
  const given = typeof command.x === 'number' && typeof command.y === 'number';
  const [x, y] = given ? [command.x, command.y] : [0, 0];
  if (given) {
    const here = outOf(insideOf(el), x, y);
    reveal(el, here.x, here.y);
  }
  return outOf(insideOf(el), x, y);
}

/** Scrolls each area around `el` that scrolls, the page last, until a point of this page, x and y, is in view in each. */
function reveal(el, x, y) {
  const page = pageScroller();
  const areas = [];
  for (let at = el.parentElement || el.getRootNode().host; at && at !== document.documentElement; at = at.parentElement || at.getRootNode().host) {
    if (at !== document.body && canScroll(at)) areas.push(at);
  }
  for (const area of [...areas, page]) {
    const r = area === page ? { left: 0, top: 0, right: innerWidth, bottom: innerHeight } : area.getBoundingClientRect();
    const dx = x < r.left || x >= r.right ? x - (r.left + r.right) / 2 : 0;
    const dy = y < r.top || y >= r.bottom ? y - (r.top + r.bottom) / 2 : 0;
    if (!dx && !dy) continue;
    const [left, top] = [area.scrollLeft, area.scrollTop];
    area.scrollTo({ left: left + dx, top: top + dy, behavior: 'instant' });
    x -= area.scrollLeft - left;
    y -= area.scrollTop - top;
  }
}

/**
 * The frame with a preload of its own at a point of the page, and the point
 * in that frame's own page, or null when the point is on this page itself, or
 * on a frame of its site read through it.
 */
function frameAt(command) {
  let [doc, x, y] = [document, command.x, command.y];
  for (;;) {
    let el = doc.elementFromPoint(x, y);
    while (el?.shadowRoot) {
      const inner = el.shadowRoot.elementFromPoint(x, y);
      if (!inner || inner === el) break;
      el = inner;
    }
    if (el?.tagName !== 'IFRAME' && el?.tagName !== 'FRAME') return null;
    const id = (el.contentWindow && frameIds.get(el.contentWindow)) || null;
    const point = into(insideOf(el), x, y);
    const inner = id ? null : readable(el);
    if (!inner) return { id, ...point };
    [doc, x, y] = [inner, point.x, point.y];
  }
}

const canScroll = (el) => el.scrollHeight > el.clientHeight + 1 && /auto|scroll|overlay/.test(getComputedStyle(el).overflowY);
const pageScroller = () => document.scrollingElement || document.documentElement;

/**
 * What a scroll moves: the nearest area around `el` that scrolls, or the
 * page. A page that doesn't scroll itself, as an app with a scrolling pane
 * doesn't, moves its biggest scrolling area on screen.
 */
function scrollerOf(el) {
  for (let at = el; at && at !== document.documentElement; at = at.parentElement || at.getRootNode().host) {
    if (at !== document.body && canScroll(at)) return at;
  }
  const page = pageScroller();
  if (el || page.scrollHeight > innerHeight + 1) return page;
  let biggest = null;
  let most = 0;
  for (const area of document.querySelectorAll('*')) {
    if (!canScroll(area) || hidden(area)) continue;
    const r = area.getBoundingClientRect();
    const seen = Math.max(0, Math.min(r.right, innerWidth) - Math.max(r.left, 0)) * Math.max(0, Math.min(r.bottom, innerHeight) - Math.max(r.top, 0));
    if (seen > most) [biggest, most] = [area, seen];
  }
  return biggest || page;
}

/** Scrolls up or down by most of a screen, or to the top or bottom, and says whether anything moved. */
function scrollBy(command) {
  let el = null;
  if (command.ref !== undefined) {
    const ref = refOf(command);
    if (!ref.el) return ref;
    el = ref.el;
  }
  const area = scrollerOf(el);
  const screen = (area === pageScroller() ? innerHeight : area.clientHeight) * 0.85;
  const before = area.scrollTop;
  const to = { up: before - screen, down: before + screen, top: 0, bottom: area.scrollHeight }[command.to];
  if (to === undefined) return null;
  area.scrollTo({ top: to, behavior: 'instant' });
  return { moved: Math.abs(area.scrollTop - before) >= 1 };
}

const PAGE_COMMANDS = {
  snapshot,
  box: boxOf,
  focus: focusOf,
  has: (command) => !!document.body && document.body.innerText.includes(command.text),
  frame: frameOf,
  at: frameAt,
  size: () => ({ width: innerWidth, height: innerHeight }),
  id: () => FRAME_ID,
  scroll: scrollBy,
};

ipcRenderer.on('preview:command', (_event, command) => {
  const answer = PAGE_COMMANDS[command?.kind];
  if (answer && typeof command.id === 'number') {
    let result;
    try {
      result = answer(command);
    } catch {
      result = null;
    }
    ipcRenderer.send('preview:reply', command.id, result);
  } else if (command?.kind === 'pick') {
    next = Math.max(next, command.next);
    setPicking(!!command.on);
  } else if (command?.kind === 'keep') {
    // The pins still waiting in the chat box: the rest were removed or sent.
    const keep = new Set(command.numbers);
    for (const [number, { box }] of pins) {
      if (keep.has(number)) continue;
      box.remove();
      pins.delete(number);
    }
    next = Math.max(1, ...command.numbers.map((n) => n + 1));
  }
});

if (window === top) addEventListener('DOMContentLoaded', () => ipcRenderer.send('preview:event', { kind: 'ready' }));

const USER_TYPES = new Set(['text', 'email', 'tel', '']);
const MIN_PASSWORD_CHARS = 4;
const SENDS = 'button, input[type=submit], input[type=button], input[type=image], [role=button]';

function loginFields(root) {
  const passwords = [...root.querySelectorAll('input[type=password]')].filter((el) => !hidden(el) && hasSize(el));
  if (passwords.length !== 1) return null;
  const password = passwords[0];
  const scope = password.form ?? root;
  if (scope.querySelector('input[type=password][autocomplete~="new-password" i]')) return null;
  const users = [...scope.querySelectorAll('input')].filter((el) =>
    USER_TYPES.has((el.getAttribute('type') || '').toLowerCase()) && !hidden(el) && hasSize(el) && el.compareDocumentPosition(password) & Node.DOCUMENT_POSITION_FOLLOWING);
  return { password, user: users.at(-1) ?? null };
}

function offerLogin(fields) {
  const username = fields.user?.value ?? '';
  const password = fields.password.value;
  if (password.length < MIN_PASSWORD_CHARS) return;
  ipcRenderer.send('preview:event', { kind: 'login', username, password });
}

addEventListener('submit', (event) => {
  if (window !== top || !(event.target instanceof HTMLFormElement)) return;
  const fields = loginFields(event.target);
  if (fields) offerLogin(fields);
}, true);

function formlessLogin() {
  const fields = loginFields(document);
  return fields && !fields.password.form ? fields : null;
}

const submitsForm = (button) => !!button.form && (button instanceof HTMLButtonElement || button instanceof HTMLInputElement) && (button.type === 'submit' || button.type === 'image');

addEventListener('click', (event) => {
  if (window !== top || picking) return;
  const button = under(event)?.closest(SENDS);
  if (!button || submitsForm(button)) return;
  const form = button.closest('form');
  const fields = loginFields(form ?? document);
  if (fields && fields.password.form === form) offerLogin(fields);
}, true);

addEventListener('keydown', (event) => {
  if (window !== top || picking || event.key !== 'Enter') return;
  const fields = formlessLogin();
  const field = under(event);
  if (fields && (field === fields.password || field === fields.user)) offerLogin(fields);
}, true);
