/**
 * The rank badges' drawings, as plain data, so the app (ranks.ts) and the
 * remote control (packages/remote/src/ui/RankBadge.tsx) draw the same ones.
 *
 * packages/remote/src/lib/rank-art.ts is a byte-identical copy (the phone app
 * cannot import the app's sources); ranks.test.ts in the remote keeps them
 * together. So this file imports nothing.
 */

export const INK = '#2a1c12';
const CREAM = '#fbf3e6';
const AMBER = '#f2a93b';
const GOLD = '#f2c14e';
const RED = '#c8553d';
const BLUE = '#4f7fe0';
const GREEN = '#3e9a5c';
const PURPLE = '#7a4fd0';
const BROWN = '#8a5a3b';
const GREY = '#b9b2a6';
/** A tile colour for every four badges. */
export const TILES = ['#cfe8d5', '#cfdcf7', '#e3d6f7', '#ffe3b3', '#ffd36b'];

export type BadgeShape = ['rect' | 'circle' | 'path', Record<string, string | number>];

/** Each badge's drawing on its 40 by 40 tile, in rank order: the level ranks, then the competitive ones. */
export const BADGE_ART: ReadonlyArray<readonly BadgeShape[]> = [
  [
    ['rect', { x: 13, y: 14, width: 14, height: 18, rx: 2, fill: CREAM }],
    ['rect', { x: 13, y: 20, width: 14, height: 6, fill: AMBER }],
    ['path', { d: 'M23 14V8l5-2', fill: 'none' }],
  ],
  [
    ['path', { d: 'M26 18h2a4 4 0 0 1 0 8h-2', fill: 'none' }],
    ['rect', { x: 11, y: 14, width: 15, height: 17, rx: 3, fill: CREAM }],
    ['rect', { x: 11, y: 14, width: 15, height: 5, fill: BROWN }],
    ['path', { d: 'M15 11q2-2 0-4M21 11q2-2 0-4', fill: 'none' }],
  ],
  [
    ['circle', { cx: 20, cy: 19, r: 9, fill: GOLD }],
    ['path', { d: 'M28 18l5 2-5 2z', fill: AMBER }],
    ['circle', { cx: 23, cy: 17, r: 1.5, fill: INK }],
    ['path', { d: 'M10 25l3 3 3-3 4 3 4-3 3 3 3-3v5a3 3 0 0 1-3 3H13a3 3 0 0 1-3-3z', fill: CREAM }],
  ],
  [
    ['path', { d: 'M13 25Q12 11 20 13Q28 11 27 25z', fill: BROWN }],
    ['rect', { x: 13, y: 21, width: 14, height: 3, fill: RED }],
    ['path', { d: 'M5 24q15 9 30 0q-5 6-15 6t-15-6z', fill: BROWN }],
  ],
  [
    ['rect', { x: 18, y: 7, width: 4, height: 4, fill: GREY }],
    ['circle', { cx: 20, cy: 22, r: 11, fill: CREAM }],
    ['path', { d: 'M20 22v-7M20 22h5', fill: 'none' }],
    ['circle', { cx: 20, cy: 22, r: 1.5, fill: RED }],
  ],
  [
    ['path', { d: 'M14 30V10M14 25q12-2 12-13', fill: 'none' }],
    ['circle', { cx: 14, cy: 10, r: 3.5, fill: BLUE }],
    ['circle', { cx: 26, cy: 11, r: 3.5, fill: RED }],
    ['circle', { cx: 14, cy: 30, r: 3.5, fill: GREEN }],
  ],
  [
    ['path', { d: 'M9 25q11 14 22 0q-11 5-22 0z', fill: GREY }],
    ['circle', { cx: 14, cy: 18, r: 5, fill: CREAM }],
    ['circle', { cx: 26, cy: 18, r: 5, fill: CREAM }],
    ['path', { d: 'M19 18h2M9 18H6M31 18h3', fill: 'none' }],
  ],
  [
    ['path', { d: 'M15 24l-4 6h5M25 24l4 6h-5', fill: RED }],
    ['path', { d: 'M17 30l3 6 3-6z', fill: AMBER }],
    ['path', { d: 'M20 5q8 8 5 25H15q-3-17 5-25z', fill: CREAM }],
    ['circle', { cx: 20, cy: 16, r: 3, fill: BLUE }],
  ],
  [
    ['circle', { cx: 20, cy: 20, r: 12, fill: CREAM }],
    ['path', { d: 'M20 9l4 11h-8z', fill: RED }],
    ['path', { d: 'M20 31l4-11h-8z', fill: GREY }],
    ['circle', { cx: 20, cy: 20, r: 1.5, fill: INK }],
  ],
  [
    ['path', { d: 'M7 15L20 7l13 8z', fill: CREAM }],
    ['rect', { x: 10, y: 16, width: 4, height: 12, fill: CREAM }],
    ['rect', { x: 18, y: 16, width: 4, height: 12, fill: CREAM }],
    ['rect', { x: 26, y: 16, width: 4, height: 12, fill: CREAM }],
    ['rect', { x: 7, y: 28, width: 26, height: 4, fill: GREY }],
  ],
  [
    ['path', { d: 'M20 5l9 24H11z', fill: PURPLE }],
    ['path', { d: 'M18 15l1.5 3h3l-2.5 2 1 3-3-2-3 2 1-3-2.5-2h3z', fill: GOLD, 'stroke-width': 1 }],
    ['path', { d: 'M6 29q14-5 28 0q-14 5-28 0z', fill: PURPLE }],
  ],
  [
    ['rect', { x: 10, y: 9, width: 20, height: 25, rx: 3, fill: BROWN }],
    ['rect', { x: 13, y: 12, width: 14, height: 19, fill: CREAM }],
    ['rect', { x: 16, y: 7, width: 8, height: 5, rx: 1, fill: GREY }],
    ['path', { d: 'M15 18l2 2 3-4M15 25l2 2 3-4M22 18h3M22 25h3', fill: 'none', 'stroke-width': 1.5 }],
  ],
  [
    ['circle', { cx: 20, cy: 21, r: 12, fill: GOLD }],
    ['path', { d: 'M9 16h22', fill: 'none' }],
    ['rect', { x: 10, y: 16, width: 9, height: 6, rx: 2, fill: INK }],
    ['rect', { x: 21, y: 16, width: 9, height: 6, rx: 2, fill: INK }],
    ['path', { d: 'M15 27q5 4 10 0', fill: 'none' }],
  ],
  [
    ['path', { d: 'M20 7l13 7-13 7-13-7z', fill: '#d9a46a' }],
    ['path', { d: 'M7 14l13 7v13L7 27z', fill: '#b8834f' }],
    ['path', { d: 'M33 14l-13 7v13l13-7z', fill: BROWN }],
    ['path', { d: 'M13.5 10.5l13 7v5', fill: 'none', stroke: CREAM, 'stroke-width': 2.5 }],
  ],
  [
    ['path', { d: 'M15 11V7M20 11V7M25 11V7M15 33v-4M20 33v-4M25 33v-4M11 15H7M11 20H7M11 25H7M33 15h-4M33 20h-4M33 25h-4', fill: 'none' }],
    ['rect', { x: 11, y: 11, width: 18, height: 18, rx: 2, fill: GREEN }],
    ['rect', { x: 16, y: 16, width: 8, height: 8, fill: GOLD }],
  ],
  [
    ['path', { d: 'M16 15v-4h8v4', fill: 'none' }],
    ['rect', { x: 7, y: 15, width: 26, height: 17, rx: 3, fill: BROWN }],
    ['path', { d: 'M7 22h26', fill: 'none' }],
    ['rect', { x: 18, y: 20, width: 4, height: 5, fill: GOLD }],
  ],
  [
    ['rect', { x: 13, y: 7, width: 14, height: 20, rx: 1, fill: '#3b2a4a' }],
    ['rect', { x: 13, y: 21, width: 14, height: 4, fill: RED }],
    ['path', { d: 'M5 28q15-5 30 0q-15 5-30 0z', fill: '#3b2a4a' }],
  ],
  [
    ['path', { d: 'M7 30V13l7 7 6-11 6 11 7-7v17z', fill: AMBER }],
    ['circle', { cx: 13, cy: 26, r: 2, fill: RED }],
    ['circle', { cx: 20, cy: 25, r: 2.5, fill: BLUE }],
    ['circle', { cx: 27, cy: 26, r: 2, fill: GREEN }],
  ],
  [
    ['path', { d: 'M20 12V7', fill: 'none' }],
    ['circle', { cx: 20, cy: 6, r: 2.5, fill: RED }],
    ['rect', { x: 9, y: 12, width: 22, height: 19, rx: 4, fill: GREY }],
    ['circle', { cx: 15, cy: 20, r: 3, fill: '#7fe3f0' }],
    ['circle', { cx: 25, cy: 20, r: 3, fill: '#7fe3f0' }],
    ['path', { d: 'M14 26h12M17 26v2M20 26v2M23 26v2', fill: 'none', 'stroke-width': 1.5 }],
  ],
];
