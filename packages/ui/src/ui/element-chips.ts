/**
 * Elements pinned in the Preview tab, each with a note, to ask the worker
 * about. Like the diff chips they wait in the chat box, one set per worker,
 * and go out before the typed message: each a fenced `html` block, its
 * screenshot attached as element-<n>.png and the page's as page.png.
 */

import type { AttachmentUpload } from '@shared';

/** What the picker in the previewed page reports for an element (packages/desktop/src/preview-preload.cjs). */
export interface PickedElement {
  /** The number on its marker in the page. */
  number: number;
  url: string;
  tag: string;
  selector: string;
  text: string;
  /** Its outerHTML, cut short when long. */
  html: string;
  styles: Record<string, string>;
  note: string;
  /** Base64 PNG of the element, or null when it was off screen. */
  shot: string | null;
}

export interface ElementPin extends PickedElement {
  id: number;
}

/** What the chip says in the chat box. */
export function pinLabel(pin: Pick<ElementPin, 'number' | 'selector'>): string {
  // The last step, after " > " or a shadow root's " >>> ".
  const last = pin.selector.split(/ >(?:>>)? /).pop() ?? pin.selector;
  return `${pin.number} · ${last}`;
}

const fenced = (text: string, lang: string): string => {
  // A fence longer than any run of backticks inside, so the block cannot end early.
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  return `${fence}${lang}\n${text}\n${fence}`;
};

const shotName = (pin: Pick<ElementPin, 'number'>): string => `element-${pin.number}.png`;

/** The pins as they go in the message: what they are, then each one's note, text, styles and HTML. */
export function serializePins(pins: readonly ElementPin[], withPage: boolean): string {
  const shots = pins.some((p) => p.shot);
  const about = [
    'I pinned these elements in the preview of your app.',
    shots ? 'Each one’s screenshot is attached as element-<number>.png.' : '',
    withPage ? 'page.png is the whole page with the pins numbered.' : '',
  ].filter(Boolean).join(' ');
  const blocks = pins.map((pin) => {
    const styles = Object.entries(pin.styles).filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('; ');
    return [
      `Pin ${pin.number}: \`${pin.selector}\` on ${pin.url}${pin.shot ? ` (${shotName(pin)})` : ''}`,
      pin.note ? `Note: ${pin.note}` : '',
      pin.text ? `Text: "${pin.text}"` : '',
      styles ? `Styles: ${styles}` : '',
      fenced(pin.html, 'html'),
    ].filter(Boolean).join('\n');
  });
  return [about, ...blocks].join('\n\n');
}

/** The message to send: the pins, then whatever else there is. */
export function withPins(pins: readonly ElementPin[], text: string, withPage: boolean): string {
  if (!pins.length) return text;
  const pinned = serializePins(pins, withPage);
  return text ? `${pinned}\n\n${text}` : pinned;
}

/** The screenshots to attach: each element's, then the page's. */
export function pinUploads(pins: readonly ElementPin[], page: string | null): AttachmentUpload[] {
  const uploads = pins.flatMap((pin) => (pin.shot ? [{ name: shotName(pin), mimeType: 'image/png', data: pin.shot }] : []));
  return page ? [...uploads, { name: 'page.png', mimeType: 'image/png', data: page }] : uploads;
}

/**
 * What waits in the chat box for each worker, kept in memory so it is still
 * there after switching away and back: pinned elements, and network calls.
 */
export class WorkerChips<T extends { id: number }> {
  private byAgent = new Map<string, T[]>();
  protected nextId = 1;
  private listeners = new Set<(agentId: string) => void>();

  get(agentId: string): readonly T[] {
    return this.byAgent.get(agentId) ?? [];
  }

  remove(agentId: string, id: number): void {
    this.drop(agentId, [id]);
  }

  /** Takes away the chips with these ids, as once they have been sent. */
  drop(agentId: string, ids: readonly number[]): void {
    if (!ids.length) return;
    const gone = new Set(ids);
    this.put(agentId, this.get(agentId).filter((c) => !gone.has(c.id)));
  }

  /** Takes the chips as another window has them (issue #697), ids and all; the next new one's id comes after theirs. */
  set(agentId: string, chips: readonly T[]): void {
    this.nextId = Math.max(this.nextId, ...chips.map((c) => c.id + 1));
    this.put(agentId, [...chips]);
  }

  onChange(fn: (agentId: string) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  protected put(agentId: string, chips: T[]): void {
    this.byAgent.set(agentId, chips);
    for (const fn of this.listeners) fn(agentId);
  }
}

/** The pins waiting for each worker. */
export class ElementPins extends WorkerChips<ElementPin> {
  /** The number the next pin in the page gets. */
  nextNumber(agentId: string): number {
    return Math.max(0, ...this.get(agentId).map((p) => p.number)) + 1;
  }

  add(agentId: string, picked: PickedElement): void {
    this.put(agentId, [...this.get(agentId).filter((p) => p.number !== picked.number), { ...picked, id: this.nextId++ }]);
  }
}

export const elementPins = new ElementPins();
