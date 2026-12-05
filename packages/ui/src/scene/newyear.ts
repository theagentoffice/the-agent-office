import * as THREE from 'three';
import { box, geo, onEveryWall, onWall, type Walls } from './boxkit.js';
import { CONFETTI, flurries } from './bursts.js';
import { RECEPTION_COUNTER } from './desks.js';
import { paintedTexture } from './lounge.js';
import { glowSurface, surface } from './shading.js';
import { LIGHTING, type Skin } from './skin.js';
import { WALLS } from './view.js';
import { seededPick } from '../state/look.js';
import { lineFor } from '../state/season.js';
import type { Costume } from './person.js';
import type { Light, SeasonDecor, SeasonRoom } from './seasons.js';

/**
 * The New Year, over a skin the way Halloween goes over one (halloween.ts):
 * streamers along the tops of the walls with a bunch of balloons in every
 * corner, more balloons tied to Pam's counter, a HAPPY NEW YEAR banner over
 * the idea board with the year coming in, and a mirror ball turning over the
 * floor. On New Year's Eve and New Year's Day the first open of the day
 * brings confetti down over the whole room (cheer).
 *
 * What hangs on a wall goes in a group inside that wall, and the rest in one
 * group in the room. It is built from the room's cached boxes but for the
 * mirror ball's glints, two materials of its own that catch the light in turn.
 */

const GOLD = '#f2c230';
const MAGENTA = '#ff4fb0';
const CYAN = '#3fd6ff';
const VIOLET = '#8f6cff';
const SILVER = '#d9dde6';
const NAVY = '#1d1f4a';
const MIRROR = '#dde2ea';
const MIRROR_DARK = '#b4bcc8';
const GLINTS = ['#ffffff', '#fff2c0'];
const STRING = '#e8e4da';
const WIRE = '#2a2620';

/** The streamers' colours, two twisted together in each swag. */
const PAIRS: readonly [string, string][] = [
  [GOLD, MAGENTA],
  [CYAN, SILVER],
  [VIOLET, GOLD],
  [MAGENTA, CYAN],
];

/** Each balloon in a bunch: where it floats from the knot the bunch is tied with, and its colour. */
type Bunch = readonly (readonly [number, number, number, string])[];
const IN_A_CORNER: Bunch = [
  [-0.18, 0.42, 0.04, GOLD],
  [0.14, 0.58, 0, MAGENTA],
  [-0.02, 0.78, 0.06, CYAN],
];
const AT_RECEPTION: Bunch = [
  [-0.16, 0.95, 0.06, GOLD],
  [0.14, 1.12, -0.08, MAGENTA],
  [0, 1.3, 0.12, CYAN],
];

/** The costumes a worker can turn up in. Pam is always in the top hat. */
export const COSTUMES = ['tophat', 'partyhat', 'tiara'] as const;

/** Which costume a worker wears, seeded from its id as Halloween's is, so it keeps the one all season. */
export function costumeFor(agentId: string, builtInPam: boolean): Costume {
  if (builtInPam) return 'tophat';
  return seededPick(COSTUMES, agentId);
}

/** How each room's light shifts for the season: brighter all round, as for a party, the sun a shade of champagne. */
const SPARKLING: Record<Skin, Partial<Light>> = {
  office: { ambient: 0xffe8c8, ambientIntensity: 0.44, sky: 0xfff0dc, ground: 0x3a2c2a, sun: 0xffd8a0, sunIntensity: 1.02 },
  future: { ambient: 0xeef2ff, ambientIntensity: 0.76, sky: 0xf4f6ff, sun: 0xfffaf2, sunIntensity: 0.56 },
  garage: { ambient: 0xfff0dc, ambientIntensity: 0.62, sky: 0xfff8ee, sun: 0xfff6e6, sunIntensity: 0.66 },
  scranton: { ambient: 0xf8f8f2, ambientIntensity: 0.66, sky: 0xfafaf4, sun: 0xfcfcf6, sunIntensity: 0.6 },
  imperial: { ambient: 0xe8eeff, ambientIntensity: 0.62, sky: 0xf0f4ff, sun: 0xf8faff, sunIntensity: 0.66 },
  cyberpunk: { ambient: 0xd4c6ff, ambientIntensity: 0.86, sky: 0xffb0ec, sun: 0x9ac4ff, sunIntensity: 0.66 },
};

/** The light a room is lit by during the season, in place of its own. */
export function lighting(skin: Skin): Light {
  return { ...LIGHTING[skin], ...SPARKLING[skin] };
}

/** What the desk lamps burn at in season: their own, for a bright room. */
export const LAMPS = 1;

/** The year the banner wishes everyone: next year's through December, and this one's once it has come. */
export function bannerYear(date: Date): number {
  return date.getMonth() === 11 ? date.getFullYear() + 1 : date.getFullYear();
}

/** Whether a day (as dayKey has it) is New Year's Eve or New Year's Day: the two the confetti comes down on. */
export function bigDay(day: string): boolean {
  return day.endsWith('-12-31') || day.endsWith('-01-01');
}

interface Balloon {
  group: THREE.Group;
  y: number;
  phase: number;
}

export function buildNewYear(parent: THREE.Object3D, walls: Walls, { reduceMotion = false, date = new Date() }: Partial<SeasonRoom> = {}): SeasonDecor {
  const group = new THREE.Group();
  group.name = 'newyear';
  parent.add(group);
  const hung = Object.fromEntries(
    WALLS.map((w) => {
      const g = new THREE.Group();
      g.name = 'newyear';
      walls[w].add(g);
      return [w, g];
    }),
  ) as Walls;

  const glints = GLINTS.map((c) => glowSurface(c, 0.6));
  streamers(hung);
  banner(hung, bannerYear(date));
  // A bunch in each corner, at the right-hand end of every wall, and one tied to the end of Pam's counter, where the view first looks in at it.
  const { x, z, top } = RECEPTION_COUNTER;
  const floating = [
    ...WALLS.flatMap((w) => balloons(onWall(hung, w), 8.9, 3.8, -9.72, IN_A_CORNER)),
    ...balloons(group, x + 1.03, top + 0.06, z, AT_RECEPTION),
  ];
  box(0.08, 0.06, 0.08, GOLD, x + 1.03, top + 0.03, z, group);
  const ball = mirrorBall(group, glints);
  const confetti = flurries(group, CONFETTI, reduceMotion);

  return {
    tick: (t, dt) => {
      ball.rotation.y = t * 0.5;
      glints.forEach((m, i) => {
        m.emissiveIntensity = 0.25 + 1.1 * Math.max(0, Math.sin(t * 3.3 + i * 2.4)) ** 6;
      });
      for (const b of floating) b.group.position.y = b.y + Math.sin(t * 1.3 + b.phase) * 0.03;
      confetti.tick(dt);
    },
    pop: confetti.pop,
    cheer: (day) => {
      if (bigDay(day)) confetti.shower();
    },
  };
}

/**
 * Crêpe-paper streamers along the tops of the walls, in swags from hooks
 * under the trim every 2.4 m, two colours twisted together in each, and a
 * pair of tails hanging from every hook.
 */
function streamers(walls: Walls): void {
  const sag = (x: number): number => 4.84 - 0.32 * Math.sin((((x + 9.6) / 2.4) % 1) * Math.PI);
  let k = 0;
  onEveryWall(walls, (at) => {
    for (let x = -9.4; x <= 9.45; x += 0.4) {
      const [a, b] = PAIRS[Math.floor((x + 9.6) / 2.4) % PAIRS.length] as [string, string];
      const piece = box(0.42, 0.07, 0.02, k++ % 2 ? a : b, x, sag(x), -9.84, at, { cast: false });
      piece.rotation.z = Math.atan2(sag(x + 0.05) - sag(x - 0.05), 0.1);
    }
    for (let x = -7.2; x <= 7.3; x += 2.4) {
      for (const [dx, len, color] of [[-0.04, 0.6, GOLD], [0.05, 0.45, MAGENTA]] as const) {
        const tail = box(0.05, len, 0.01, color, x + dx, 4.84 - len / 2, -9.83, at, { cast: false });
        tail.rotation.z = dx * 1.5;
      }
    }
  });
}

/** HAPPY NEW YEAR and the year coming in, on a banner hung over the idea board, clear of every skin's window. */
function banner(walls: Walls, year: number): void {
  const at = onWall(walls, 'back');
  const [x, y, w, h] = [-4.6, 3.95, 3, 0.9];
  box(w + 0.08, h + 0.08, 0.03, GOLD, x, y, -9.96, at, { cast: false });
  const art = paintedTexture(w, h, 100, (g, pw, ph) => {
    g.fillStyle = NAVY;
    g.fillRect(0, 0, pw, ph);
    g.fillStyle = GOLD;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.font = `700 ${Math.round(ph * 0.3)}px Fredoka, sans-serif`;
    g.fillText('HAPPY NEW YEAR', pw / 2, ph * 0.3);
    g.font = `700 ${Math.round(ph * 0.46)}px Fredoka, sans-serif`;
    g.fillText(String(year), pw / 2, ph * 0.7);
  });
  const face = new THREE.Mesh(new THREE.PlaneGeometry(w, h), surface({ map: art, emissive: 0x202020 }));
  face.position.set(x, y, -9.94);
  face.userData.ownGeometry = true;
  at.add(face);
}

/** A bunch of balloons tied at (x, y, z), each on a string from its knot down to the tie. Returns them, for the bob. */
function balloons(at: THREE.Object3D, x: number, y: number, z: number, bunch: Bunch): Balloon[] {
  return bunch.map(([dx, dy, dz, color], k) => {
    const g = new THREE.Group();
    g.position.set(x + dx, y + dy, z + dz);
    at.add(g);
    box(0.28, 0.32, 0.22, color, 0, 0, 0, g, { cast: false });
    box(0.22, 0.3, 0.28, color, 0, 0, 0, g, { cast: false });
    box(0.05, 0.05, 0.05, color, 0, -0.18, 0, g, { cast: false });
    const knot = new THREE.Vector3(0, -0.2, 0);
    const tie = new THREE.Vector3(-dx, -dy, -dz);
    const string = box(0.01, knot.distanceTo(tie), 0.01, STRING, 0, 0, 0, g, { cast: false });
    string.position.addVectors(knot, tie).multiplyScalar(0.5);
    string.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), knot.clone().sub(tie).normalize());
    return { group: g, y: y + dy, phase: k * 1.7 };
  });
}

/**
 * Where the mirror ball hangs: low on a long wire over the front pods, where
 * the view first looks in at it across the open floor between the desks
 * rather than in front of one, so it reads as hanging in the air.
 */
const BALL = { x: 3.6, y: 3.5, z: 4.3 };

/** A mirror ball on its wire, three slabs crossed and one more turned between them for its round, dotted with glints. */
function mirrorBall(at: THREE.Object3D, glints: THREE.Material[]): THREE.Group {
  const g = new THREE.Group();
  g.position.set(BALL.x, BALL.y, BALL.z);
  at.add(g);
  box(0.015, 1.6, 0.015, WIRE, 0, 1.1, 0, g, { cast: false });
  box(0.09, 0.07, 0.09, WIRE, 0, 0.33, 0, g, { cast: false });
  box(0.6, 0.5, 0.5, MIRROR, 0, 0, 0, g, { cast: false });
  box(0.5, 0.6, 0.5, MIRROR_DARK, 0, 0, 0, g, { cast: false });
  box(0.5, 0.5, 0.6, MIRROR, 0, 0, 0, g, { cast: false });
  box(0.56, 0.46, 0.56, MIRROR_DARK, 0, 0, 0, g, { cast: false }).rotation.y = Math.PI / 4;
  const facets = [
    [0.31, 0.1, 0.1],
    [0.31, -0.12, -0.08],
    [-0.31, 0.05, -0.1],
    [-0.31, -0.1, 0.12],
    [0.1, 0.12, 0.31],
    [-0.12, -0.06, 0.31],
    [0.08, 0.1, -0.31],
    [-0.1, -0.12, -0.31],
    [0.08, 0.31, 0.06],
    [-0.06, -0.31, -0.05],
  ] as const;
  facets.forEach(([fx, fy, fz], k) => {
    const glint = new THREE.Mesh(geo(0.07, 0.07, 0.07), glints[k % glints.length]);
    glint.position.set(fx, fy, fz);
    g.add(glint);
  });
  return g;
}

/* ---------- Pam's greeting ---------- */

/** What Pam says on the first open of the day while the season is on. */
export const GREETINGS = [
  'Happy New Year! Same office, fresh backlog.',
  'Morning! The streamers are up. New year, same coffee.',
  'Welcome back! The balloons are up and the backlog’s down. Mostly.',
  'Happy New Year! Resolution: smaller PRs. Let’s see how long it lasts.',
  'Morning! The mirror ball’s up. Try not to stare at it.',
];

/** Pam's line on New Year's Eve and on New Year's Day, in place of the rest. */
export const EVE = 'It’s New Year’s Eve! Last PRs of the year. Let’s make them count.';
export const NEW_YEARS_DAY = 'Happy New Year! Here’s to a year of green builds.';

/** One line a day, the same one all day, a different one tomorrow, and her own on the big night and the morning after. */
export function greetingFor(day: string): string {
  if (day.endsWith('-12-31')) return EVE;
  if (day.endsWith('-01-01')) return NEW_YEARS_DAY;
  return lineFor(GREETINGS, day);
}
