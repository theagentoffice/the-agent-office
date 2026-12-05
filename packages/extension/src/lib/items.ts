/**
 * Pins, boxes and page notes as a report stores them. The picker in the page
 * (content.ts) measures and screenshots; these put it together.
 */

import type { Item, PageShot, PinnedElement, Rect } from '../../../server/src/bug-report-format.js';

/** The computed styles a pin keeps, as the desktop Preview's picker does. */
export const STYLES = [
  'display', 'position', 'width', 'height', 'margin', 'padding', 'color', 'background-color',
  'font-family', 'font-size', 'font-weight', 'line-height', 'border', 'border-radius',
];
export const MAX_HTML = 1500;
export const MAX_TEXT = 200;
/** Room around a crop, so the element's edge shows. */
export const PAD = 8;

const clip = (text: string, max: number): string => (text.length > max ? `${text.slice(0, max)}…` : text);

export interface Said {
  note: string;
  figma?: string;
  design?: string;
}

export interface Where {
  number: number;
  at: number;
  url: string;
  title: string;
  page: PageShot;
}

function base(where: Where, said: Said) {
  const figma = said.figma?.trim();
  return {
    ...where,
    note: said.note.trim(),
    ...(figma && /^https:\/\/([\w-]+\.)?figma\.com\//.test(figma) ? { figma } : {}),
    ...(said.design ? { design: said.design } : {}),
  };
}

export function pinItem(where: Where, said: Said, element: PinnedElement, rect: Rect, crop: string | null): Item {
  return {
    kind: 'pin',
    ...base(where, said),
    element: { ...element, text: clip(element.text.replace(/\s+/g, ' ').trim(), MAX_TEXT), html: clip(element.html, MAX_HTML) },
    rect,
    crop,
  };
}

export function boxItem(where: Where, said: Said, rect: Rect, crop: string | null): Item {
  return { kind: 'box', ...base(where, said), rect, crop };
}

export function noteItem(where: Where, said: Said): Item {
  return { kind: 'note', ...base(where, said) };
}

/** A box drawn from one corner to the other, whichever way it was dragged. */
export function rectBetween(a: { x: number; y: number }, b: { x: number; y: number }): Rect {
  return { x: Math.min(a.x, b.x), y: Math.min(a.y, b.y), width: Math.abs(a.x - b.x), height: Math.abs(a.y - b.y) };
}

/**
 * The part of a screenshot `imageWidth` pixels wide that shows `rect` of a
 * viewport `viewportWidth` CSS pixels wide, padded and kept inside the image.
 * Null when it is off screen.
 */
export function cropArea(rect: Rect, viewport: { width: number; height: number }, imageWidth: number): Rect | null {
  const scale = imageWidth / viewport.width;
  const x = Math.max(0, rect.x - PAD);
  const y = Math.max(0, rect.y - PAD);
  const right = Math.min(viewport.width, rect.x + rect.width + PAD);
  const bottom = Math.min(viewport.height, rect.y + rect.height + PAD);
  if (right <= x || bottom <= y) return null;
  return { x: Math.round(x * scale), y: Math.round(y * scale), width: Math.round((right - x) * scale), height: Math.round((bottom - y) * scale) };
}

/** The note is what the worker works from, so an empty one is asked about once. */
export const needsNudge = (said: Said, nudged: boolean): boolean => !said.note.trim() && !nudged;
