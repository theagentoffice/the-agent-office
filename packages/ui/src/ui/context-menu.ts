/**
 * The office's right-click menu (ASK-308): Download and Show in Finder on a
 * file, picture or attachment, and Copy whenever text is selected. What is
 * right-clicked adds its items to the event with offerMenu, and one listener
 * for the page shows them all. With nothing to offer, the system's own menu
 * shows as before.
 */

export type MenuItem = { label: string; run: () => void | Promise<void> };

const offered = new WeakMap<Event, MenuItem[]>();

/** Adds items to the menu this right-click opens. */
export function offerMenu(e: MouseEvent, items: MenuItem[]): void {
  offered.set(e, [...(offered.get(e) ?? []), ...items]);
}

/** Copy first when text is selected, then what was offered. */
export function menuItems(items: MenuItem[], selected: string, copy: (text: string) => void): MenuItem[] {
  return selected.trim() ? [{ label: 'Copy', run: () => copy(selected) }, ...items] : items;
}

/** At the pointer, moved back in near the right and bottom edges so all of it shows. */
export function menuPlace(x: number, y: number, width: number, height: number, viewWidth: number, viewHeight: number): { left: number; top: number } {
  const margin = 4;
  return {
    left: Math.max(margin, Math.min(x, viewWidth - width - margin)),
    top: Math.max(margin, Math.min(y, viewHeight - height - margin)),
  };
}

/** Show in Finder, under the name each system gives its file browser. */
export function revealLabel(platform: string): string {
  if (/mac/i.test(platform)) return 'Show in Finder';
  if (/win/i.test(platform)) return 'Show in File Explorer';
  return 'Show in folder';
}

/**
 * Saves what `href` points at as `name`: the desktop app asks where in its Save
 * window, a browser puts it in Downloads, each streaming it to disk however
 * large. A HEAD first means a file that is gone says so, rather than the
 * office's error being saved as a file.
 */
export function downloadItem(href: string, name: string, fail: (message: string) => void): MenuItem {
  return {
    label: 'Download',
    run: async () => {
      try {
        if (!(await fetch(href, { method: 'HEAD' })).ok) {
          // The error itself, which HEAD leaves out: a few bytes of JSON.
          const answer = (await (await fetch(href)).json().catch(() => null)) as { error?: string } | null;
          throw new Error(answer?.error ?? `${name} could not be downloaded.`);
        }
        const a = document.createElement('a');
        a.href = href;
        a.download = name;
        a.click();
      } catch (err) {
        fail((err as Error).message);
      }
    },
  };
}

/** The item a key moves to, as in any menu: the arrows go round, Home and End to the ends; null for other keys. */
export function movedTo(key: string, at: number, count: number): number | null {
  if (key === 'ArrowDown') return (at + 1) % count;
  if (key === 'ArrowUp') return (at - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

let shown: HTMLElement | null = null;
/** What had focus before the menu took it, given back when the menu is left from the keyboard. */
let returnTo: HTMLElement | null = null;

function close(): void {
  shown?.remove();
  shown = null;
  returnTo = null;
  document.removeEventListener('pointerdown', outside, true);
  document.removeEventListener('keydown', keys, true);
  document.removeEventListener('scroll', closeNow, true);
  window.removeEventListener('resize', closeNow);
  window.removeEventListener('blur', closeNow);
}

const closeNow = (): void => close();

function outside(e: Event): void {
  if (!shown?.contains(e.target as Node)) close();
}

function keys(e: KeyboardEvent): void {
  if (!shown) return;
  const buttons = [...shown.querySelectorAll<HTMLButtonElement>('button')];
  if (e.key === 'Escape') {
    e.stopPropagation();
    e.preventDefault();
    const back = returnTo;
    close();
    back?.focus();
    return;
  }
  if (e.key === 'Tab') {
    close();
    return;
  }
  const to = movedTo(e.key, buttons.indexOf(document.activeElement as HTMLButtonElement), buttons.length);
  if (to === null) return;
  e.preventDefault();
  e.stopPropagation();
  buttons[to]?.focus();
}

function show(x: number, y: number, items: MenuItem[]): void {
  const before = document.activeElement;
  const menu = document.createElement('div');
  menu.className = 'move-menu-list context-menu';
  menu.setAttribute('role', 'menu');
  for (const item of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'move-menu-item';
    b.setAttribute('role', 'menuitem');
    b.textContent = item.label;
    b.addEventListener('click', () => {
      close();
      void item.run();
    });
    menu.appendChild(b);
  }
  document.body.appendChild(menu);
  const { left, top } = menuPlace(x, y, menu.offsetWidth, menu.offsetHeight, window.innerWidth, window.innerHeight);
  menu.style.left = `${left}px`;
  menu.style.top = `${top}px`;
  shown = menu;
  returnTo = before instanceof HTMLElement && before !== document.body ? before : null;
  menu.querySelector('button')?.focus();
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', keys, true);
  document.addEventListener('scroll', closeNow, true);
  window.addEventListener('resize', closeNow);
  window.addEventListener('blur', closeNow);
}

/** The selected text, looking inside the shadow roots the code views draw into. */
function selectedText(e: Event): string {
  for (const node of e.composedPath()) {
    const root = node as ShadowRoot & { getSelection?: () => Selection | null };
    if (node instanceof ShadowRoot && root.getSelection) {
      const text = root.getSelection()?.toString();
      if (text) return text;
    }
  }
  return document.getSelection()?.toString() ?? '';
}

function editable(e: Event): boolean {
  const target = e.composedPath()[0];
  return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || (target instanceof HTMLElement && target.isContentEditable);
}

export function mountContextMenu(): void {
  window.addEventListener('contextmenu', (e) => {
    close();
    // A text box keeps the system's menu, with its Paste.
    const items = menuItems(offered.get(e) ?? [], editable(e) ? '' : selectedText(e), (text) => void navigator.clipboard.writeText(text).catch(() => {}));
    if (!items.length) return;
    e.preventDefault();
    // From the keyboard there may be no pointer: under what has focus instead.
    const target = e.composedPath()[0];
    const at = !e.clientX && !e.clientY && target instanceof Element ? target.getBoundingClientRect() : null;
    show(at ? at.left : e.clientX, at ? at.bottom : e.clientY, items);
  });
}
