import type * as THREE from 'three';
import type { Walls } from './boxkit.js';
import type { Costume } from './person.js';
import type { PetKind } from './pets.js';
import type { LIGHTING, Skin } from './skin.js';
import { greetOnce, type SeasonId } from '../state/season.js';
import { HAUNTED_LAMPS, buildHalloween, costumeFor as halloweenCostume, greetingFor as halloweenGreeting, hauntedLighting } from './halloween.js';
import * as thanksgiving from './thanksgiving.js';
import * as christmas from './christmas.js';
import * as newyear from './newyear.js';

/**
 * What each season puts on over the room, as the office uses it: the
 * decorations it builds, the light it lights them by, what everyone wears,
 * and Pam's line for the day. Each season is a module of its own
 * (halloween.ts, thanksgiving.ts, christmas.ts, newyear.ts), and this is the
 * one place the office looks them up, by the id of the season on now
 * (state/season.ts).
 */

/** The light a room is lit by. */
export type Light = (typeof LIGHTING)[Skin];

/** What a season is put up over. */
export interface SeasonRoom {
  /** The skin it dresses, for what has to fit round the room's own fixtures. */
  skin: Skin;
  reduceMotion: boolean;
  /** The day it goes up, for what shows the date. */
  date: Date;
}

/** A season's decorations, once they are up. */
export interface SeasonDecor {
  /** Whatever flickers or moves, and any burst still in the air: `t` the scene's time, `dt` the time since the last frame. */
  tick: (t: number, dt: number) => void;
  /** The season's burst over a worker who has just finished a ticket. */
  pop: (x: number, y: number, z: number) => void;
  /** Turns whatever has to face the camera to a view that has moved round the room to `azimuth`. */
  face?: (azimuth: number) => void;
  /** The season's big moment over the whole room on the day it is for (`day` as dayKey has it), and nothing on any other. */
  cheer?: (day: string) => void;
}

export interface SeasonLayer {
  /**
   * Builds the decorations: what hangs on a wall in a group inside that wall,
   * so it hides with it, and everything else in one group inside `parent`, so
   * clearing the room takes the season with it.
   */
  build: (parent: THREE.Object3D, walls: Walls, room: SeasonRoom) => SeasonDecor;
  /** The light a skin is lit by in season, in place of its own. */
  lighting: (skin: Skin) => Light;
  /** What the desk lamps burn at in season, as a share of their own. */
  lamps: number;
  /** What a worker wears, the same all season. */
  costumeFor: (agentId: string, builtInPam: boolean) => Costume;
  /** Pam's line for the first open of the day, and null every time after that. */
  takeGreeting: (day: string) => string | null;
  /** The office pet all season, in place of Byte. */
  pet: PetKind;
}

export const SEASON_LAYERS: Record<SeasonId, SeasonLayer> = {
  halloween: {
    build: (parent, walls, room) => buildHalloween(parent, walls, room.reduceMotion),
    lighting: hauntedLighting,
    lamps: HAUNTED_LAMPS,
    costumeFor: halloweenCostume,
    takeGreeting: (day) => greetOnce('halloween', halloweenGreeting(day), day),
    pet: 'byte',
  },
  thanksgiving: {
    build: thanksgiving.buildThanksgiving,
    lighting: thanksgiving.lighting,
    lamps: thanksgiving.LAMPS,
    costumeFor: thanksgiving.costumeFor,
    takeGreeting: (day) => greetOnce('thanksgiving', thanksgiving.greetingFor(day), day),
    pet: 'turkey',
  },
  christmas: {
    build: christmas.buildChristmas,
    lighting: christmas.lighting,
    lamps: christmas.LAMPS,
    costumeFor: christmas.costumeFor,
    takeGreeting: (day) => greetOnce('christmas', christmas.greetingFor(day), day),
    pet: 'reindeer',
  },
  newyear: {
    build: newyear.buildNewYear,
    lighting: newyear.lighting,
    lamps: newyear.LAMPS,
    costumeFor: newyear.costumeFor,
    takeGreeting: (day) => greetOnce('newyear', newyear.greetingFor(day), day),
    pet: 'owl',
  },
};

/** The office pet in `season`, or Byte out of season. */
export function petFor(season: SeasonId | null): PetKind {
  return season ? SEASON_LAYERS[season].pet : 'byte';
}
