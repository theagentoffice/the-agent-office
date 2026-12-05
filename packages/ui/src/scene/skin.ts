import { DARKWOOD, TRIM, WALL, WOOD } from './boxkit.js';
import type { RenderStyle } from './shading.js';

import type { Room, RoomChoice } from '../state/store.js';

export type Skin = Room;

/** Where the main light shines from. */
type At = [number, number, number];

/** Daylight through the left wall's windows, which casts the long shadows across the floor. */
const WINDOW_SUN: At = [-16, 13, 3];

/**
 * The light each skin is lit by: in the office, warm daylight through the
 * windows; in the future office, soft ceiling panels; in the garage, whose
 * door is shut, shop lights; in Scranton, flat fluorescent tubes; on the
 * Imperial deck, cold white light from above, with space all round; in the
 * Cyberpunk loft, the city's blue glow through the windows at night, under a
 * violet dark that the neon does the rest of. Overhead light keeps shadows
 * under things rather than across the floor.
 */
export const LIGHTING: Record<
  Skin,
  { clear: number; ambient: number; ambientIntensity: number; sky: number; ground: number; sun: number; sunIntensity: number; sunAt: At }
> = {
  office: { clear: 0x15111c, ambient: 0xffd9a8, ambientIntensity: 0.38, sky: 0xffe6c0, ground: 0x3a2a20, sun: 0xffc27a, sunIntensity: 0.95, sunAt: WINDOW_SUN },
  future: { clear: 0x0b0f17, ambient: 0xe6efff, ambientIntensity: 0.68, sky: 0xeaf2ff, ground: 0x2a3040, sun: 0xf4f8ff, sunIntensity: 0.5, sunAt: [1.5, 22, 2] },
  garage: { clear: 0x121214, ambient: 0xffe8c8, ambientIntensity: 0.55, sky: 0xfff4e4, ground: 0x2a2826, sun: 0xfff0d8, sunIntensity: 0.6, sunAt: [1, 22, 1.5] },
  scranton: { clear: 0x141518, ambient: 0xf2f5ec, ambientIntensity: 0.6, sky: 0xf5f7f0, ground: 0x34363a, sun: 0xf8f9f0, sunIntensity: 0.55, sunAt: [1, 22, 2] },
  imperial: { clear: 0x03040a, ambient: 0xdfe7f5, ambientIntensity: 0.55, sky: 0xe8eefa, ground: 0x1c1f26, sun: 0xf2f6ff, sunIntensity: 0.6, sunAt: [1, 22, 2] },
  cyberpunk: { clear: 0x07040f, ambient: 0xc4b6ff, ambientIntensity: 0.78, sky: 0xffa0e6, ground: 0x0c2233, sun: 0x8ab4ff, sunIntensity: 0.6, sunAt: WINDOW_SUN },
};

/**
 * The Manga room's light: plain white, on a white page, so all of it
 * comes out as paper but the very darkest things (see manga.ts).
 */
export const MONO_LIGHTING: (typeof LIGHTING)[Skin] = {
  clear: 0xffffff, ambient: 0xffffff, ambientIntensity: 0.55, sky: 0xffffff, ground: 0xbdbdbd, sun: 0xffffff, sunIntensity: 1.25, sunAt: WINDOW_SUN,
};

/**
 * How a room is drawn: the style its surfaces are made in, and the pass that
 * finishes them. Manga is drawn its own way whatever style the others are
 * picked in: storybook's flat steps of light, inked over by manga.ts.
 */
export function drawnAs(choice: RoomChoice, picked: RenderStyle | null, base: Skin): { style: RenderStyle; finish: RenderStyle | 'manga' } {
  if (choice === 'mono') return { style: 'storybook', finish: 'manga' };
  const style = picked ?? RENDER[base];
  return { style, finish: style };
}

/** How each skin's surfaces are drawn. Every built-in room is voxel; a generated office takes its base's. */
export const RENDER: Record<Skin, RenderStyle> = {
  office: 'voxel',
  future: 'voxel',
  garage: 'voxel',
  scranton: 'voxel',
  imperial: 'voxel',
  cyberpunk: 'voxel',
};

export interface Palette {
  wall: string;
  trim: string;
  skirt: string;
  shelfFrame: string;
  shelf: string;
  books: string[];
  pot: string;
  potRim: string;
  stem: string;
  leaves: string[];
  doorFrame: string;
  doorLight: string;
  doorLeaf: string;
  doorHandle: string;
  rackBody: string;
  rackTrim: string;
  rackPanel: string;
  rackBlank: string;
  leds: [string, string][];
  term: [string, string];
  trophyFrame: string;
  trophyShelf: string;
  screenOn: string;
  screenOff: string;
}

export const PALETTES: Record<Skin, Palette> = {
  office: {
    wall: WALL,
    trim: TRIM,
    skirt: DARKWOOD,
    shelfFrame: DARKWOOD,
    shelf: WOOD,
    books: ['#7b2d26', '#2f5d50', '#c9a227', '#3b4f7a', '#8a4f7d', '#d07a3a', '#5b7a3a', '#a33b3b'],
    pot: '#b5582c',
    potRim: '#9a4622',
    stem: '#5a3a20',
    leaves: ['#4f7a2a', '#6a9a33', '#3e6624', '#7fae3d'],
    doorFrame: DARKWOOD,
    doorLight: '#ffd486',
    doorLeaf: '#7d4a26',
    doorHandle: '#e0c040',
    rackBody: '#1f2230',
    rackTrim: '#2c3042',
    rackPanel: '#3a3f52',
    rackBlank: '#5b6275',
    leds: [
      ['#5dff8a', '#1f4a2c'],
      ['#ffb340', '#4a3414'],
      ['#5ab8ff', '#1c3a52'],
    ],
    term: ['#06140c', '#3ddc84'],
    trophyFrame: DARKWOOD,
    trophyShelf: WOOD,
    screenOn: '#3ddc84',
    screenOff: '#2a3a30',
  },
  future: {
    wall: '#d6dce4',
    trim: '#eef2f6',
    skirt: '#252a34',
    shelfFrame: '#eef2f6',
    shelf: '#d3dae3',
    books: ['#2f3a4a', '#5b6b80', '#c9d1db', '#3fb8d8', '#e0607e', '#f4f6f8', '#3a4a5c', '#9aa8b8'],
    pot: '#eef2f6',
    potRim: '#b8c2ce',
    stem: '#3a4a2a',
    leaves: ['#2f6b3a', '#3f8a4a', '#4fa35a', '#2a5a32'],
    doorFrame: '#252a34',
    doorLight: '#5ee7ff',
    doorLeaf: '#8fb3c9',
    doorHandle: '#eef2f6',
    rackBody: '#12151c',
    rackTrim: '#1e2430',
    rackPanel: '#262d3a',
    rackBlank: '#353e4e',
    leds: [
      ['#5ee7ff', '#173540'],
      ['#b18cff', '#2c2244'],
      ['#6dffb0', '#173a2a'],
    ],
    term: ['#06101a', '#5ee7ff'],
    trophyFrame: '#eef2f6',
    trophyShelf: '#bfe3f5',
    screenOn: '#5ee7ff',
    screenOff: '#1a2230',
  },
  garage: {
    wall: '#6c6f74',
    trim: '#3e4248',
    skirt: '#2f3338',
    shelfFrame: '#5f666f',
    shelf: '#8a919b',
    books: ['#c8a46a', '#b8945a', '#d9b98a', '#e8762b', '#3b6ea8', '#c8553d', '#5a7a3a', '#2f3338'],
    pot: '#e8762b',
    potRim: '#c45e1c',
    stem: '#5a3a20',
    leaves: ['#4f7a2a', '#6a9a33', '#3e6624', '#7fae3d'],
    doorFrame: '#3e4248',
    doorLight: '#ffd486',
    doorLeaf: '#6a7078',
    doorHandle: '#c9cdd3',
    rackBody: '#1f2230',
    rackTrim: '#2c3042',
    rackPanel: '#3a3f52',
    rackBlank: '#5b6275',
    leds: [
      ['#5dff8a', '#1f4a2c'],
      ['#ffb340', '#4a3414'],
      ['#5ab8ff', '#1c3a52'],
    ],
    term: ['#140c04', '#ffb340'],
    trophyFrame: '#5f666f',
    trophyShelf: '#8a919b',
    screenOn: '#ffb340',
    screenOff: '#2e2820',
  },
  // The rack colors dress the copier that stands in its place, and the books are binders.
  scranton: {
    wall: '#e6e1d5',
    trim: '#f3f0e8',
    skirt: '#5c5955',
    shelfFrame: '#c9a56f',
    shelf: '#d4b47e',
    books: ['#f4f2ec', '#ebe8df', '#f4f2ec', '#e2dfd6', '#2b2c30', '#f4f2ec', '#3b6ea8', '#ebe8df'],
    pot: '#3a3631',
    potRim: '#2b2824',
    stem: '#6b5236',
    leaves: ['#3f6b35', '#4f7d3c', '#5d8a45', '#365c2e'],
    doorFrame: '#3a3b3f',
    doorLight: '#f2efe4',
    doorLeaf: '#c49a62',
    doorHandle: '#c9cbcf',
    rackBody: '#ebebe7',
    rackTrim: '#d3d3ce',
    rackPanel: '#9a9a96',
    rackBlank: '#c9c9c4',
    leds: [
      ['#5dff8a', '#1f4a2c'],
      ['#ffb340', '#4a3414'],
    ],
    term: ['#a8c890', '#1e2a1a'],
    trophyFrame: '#b8915c',
    trophyShelf: '#d4b47e',
    screenOn: '#b9d3f2',
    screenOff: '#1e2024',
  },
  // The books are data tapes in black archive racks, and the rack is the deck's computer bank. No plants aboard.
  imperial: {
    wall: '#8c929a',
    trim: '#1b1d22',
    skirt: '#2a2d33',
    shelfFrame: '#1d1f24',
    shelf: '#2c2f36',
    books: ['#2a2d33', '#33373e', '#3d424a', '#24272c', '#4a4f57', '#2f3238'],
    pot: '#2a2d33',
    potRim: '#1d1f24',
    stem: '#3a3e45',
    leaves: ['#4a4f57'],
    doorFrame: '#3a3e45',
    doorLight: '#eef4ff',
    doorLeaf: '#7d838c',
    doorHandle: '#c9cdd2',
    rackBody: '#15171b',
    rackTrim: '#2c2f36',
    rackPanel: '#23262c',
    rackBlank: '#3a3e45',
    leds: [
      ['#ff4a3a', '#4a1814'],
      ['#4fe08a', '#16402a'],
      ['#4fa3ff', '#16304a'],
    ],
    term: ['#03110c', '#4fe0b0'],
    trophyFrame: '#1d1f24',
    trophyShelf: '#2c2f36',
    screenOn: '#45d8b0',
    screenOff: '#14231e',
  },
  // The books are data cartridges with lit labels, the plants are bonsai under a grow light, and the door's light is neon.
  cyberpunk: {
    wall: '#2a2540',
    trim: '#0f0d18',
    skirt: '#0b0a12',
    shelfFrame: '#1d1a28',
    shelf: '#2c2840',
    books: ['#25222f', '#2e2a3a', '#373245', '#292636', '#403a55', '#332f3f'],
    pot: '#15131e',
    potRim: '#ff2bd6',
    stem: '#3a2e2a',
    leaves: ['#1f9e7a', '#27c08f', '#178063', '#3ad6a4'],
    doorFrame: '#191724',
    doorLight: '#ff2bd6',
    doorLeaf: '#2a2638',
    doorHandle: '#00e5ff',
    rackBody: '#0d0c14',
    rackTrim: '#1f1c2b',
    rackPanel: '#1a1825',
    rackBlank: '#2b2839',
    leds: [
      ['#ff2bd6', '#3a0f33'],
      ['#00e5ff', '#0b3540'],
      ['#c6ff3d', '#2c3a12'],
    ],
    term: ['#05040c', '#00e5ff'],
    trophyFrame: '#1d1a28',
    trophyShelf: '#2c2840',
    screenOn: '#00d9ff',
    screenOff: '#121826',
  },
};

/**
 * The Manga room's palette: the office's, with pale walls in place of
 * its deep indigo, which goes all but black in grey.
 */
export const MONO_PALETTE: Palette = { ...PALETTES.office, wall: '#d8d8d8', trim: '#efefef', skirt: '#8f8f8f' };
