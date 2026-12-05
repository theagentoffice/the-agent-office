import * as THREE from 'three';
import { box, geo, onEveryWall, type Walls } from './boxkit.js';
import { LEAVES, flurries } from './bursts.js';
import { DESK_TOPS, RECEPTION_COUNTER, RECEPTION_RETURN } from './desks.js';
import { glowSurface } from './shading.js';
import { LIGHTING, type Skin } from './skin.js';
import { WALLS } from './view.js';
import { seededPick } from '../state/look.js';
import { lineFor } from '../state/season.js';
import type { Costume } from './person.js';
import type { Light, SeasonDecor, SeasonRoom } from './seasons.js';

/**
 * Thanksgiving, over a skin the way Halloween goes over one (halloween.ts): a
 * garland of autumn leaves along the tops of the walls, a cornucopia, gourds
 * and a pie at reception, and a candle on every other desk.
 *
 * What hangs on a wall goes in a group inside that wall, so it hides with it,
 * and the rest in one group in the room, so the room being rebuilt takes the
 * season with it. It is built from the room's cached boxes but for the candle
 * flames, which are its own materials so they can flicker on their own:
 * three between all the candles.
 */

const LEAF = ['#c8512a', '#e08a2e', '#d9a53a', '#9a3a1e', '#b86a2a'];
const WICKER = '#b07a3a';
const WICKER_DARK = '#8a5a28';
const GOURD = '#e8762b';
const SQUASH = '#e8d9b0';
const STRIPED = '#5f8a3a';
const STEM = '#4f7a2a';
const APPLE = '#c8302a';
const GRAPE = '#6a3a8a';
const CORN = '#f2c230';
const TIN = '#a8adb4';
const CRUST = '#d9a05b';
const FILLING = '#b8622a';
const CREAM = '#f6f0e2';
const WAX = '#f3e6c8';
const SAUCER = '#8a5a32';
const FLAME = '#ffb43a';

/** A desk top, in every skin, is a shade either side of this. */
const DESK_TOP_Y = 0.755;

/** The costumes a worker can turn up in. Pam is always the pilgrim. */
export const COSTUMES = ['pilgrim', 'scarf', 'turkey'] as const;

/** Which costume a worker wears, seeded from its id as Halloween's is, so it keeps the one all season. */
export function costumeFor(agentId: string, builtInPam: boolean): Costume {
  if (builtInPam) return 'pilgrim';
  return seededPick(COSTUMES, agentId);
}

/**
 * How each room's light shifts for the season: towards a low autumn sun,
 * warm amber in every skin, a little softer than the rest of the year so the
 * candles show.
 */
const HARVEST: Record<Skin, Partial<Light>> = {
  office: { clear: 0x170e08, ambient: 0xffc890, ambientIntensity: 0.36, sky: 0xffd8a8, ground: 0x3a2414, sun: 0xffa652, sunIntensity: 0.86 },
  future: { clear: 0x0e0c10, ambient: 0xffe4c4, ambientIntensity: 0.62, sky: 0xfff0dc, ground: 0x2e2824, sun: 0xffe2b8, sunIntensity: 0.46 },
  garage: { clear: 0x130f0c, ambient: 0xffd8a8, ambientIntensity: 0.52, sky: 0xffe8cc, ground: 0x2c241c, sun: 0xffdca8, sunIntensity: 0.56 },
  scranton: { clear: 0x14120f, ambient: 0xffe6c8, ambientIntensity: 0.56, sky: 0xfff0dc, ground: 0x36302a, sun: 0xffe8c8, sunIntensity: 0.5 },
  imperial: { clear: 0x05040a, ambient: 0xf2dcc0, ambientIntensity: 0.5, sky: 0xf8e8d4, ground: 0x221e1c, sun: 0xffe6c8, sunIntensity: 0.56 },
  cyberpunk: { clear: 0x0a0508, ambient: 0xe8b8d8, ambientIntensity: 0.72, sky: 0xffb070, ground: 0x1c1420, sun: 0xffb070, sunIntensity: 0.56 },
};

/** The light a room is lit by during the season, in place of its own. */
export function lighting(skin: Skin): Light {
  return { ...LIGHTING[skin], ...HARVEST[skin] };
}

/** What the desk lamps burn at in season, turned down a touch so the candles show. */
export const LAMPS = 0.9;

export function buildThanksgiving(parent: THREE.Object3D, walls: Walls, { reduceMotion = false }: Partial<SeasonRoom> = {}): SeasonDecor {
  const group = new THREE.Group();
  group.name = 'thanksgiving';
  parent.add(group);
  const hung = Object.fromEntries(
    WALLS.map((w) => {
      const g = new THREE.Group();
      g.name = 'thanksgiving';
      walls[w].add(g);
      return [w, g];
    }),
  ) as Walls;

  const flames = [0, 1, 2].map(() => glowSurface(FLAME, 0.9));
  DESK_TOPS.forEach((desk, i) => {
    if (i % 2) return;
    candle(group, desk.x - desk.outer * 0.52, DESK_TOP_Y, desk.z + desk.side * 0.3, flames[(i / 2) % flames.length] as THREE.Material);
  });
  // The horn of plenty on the end of Pam's counter, where the view first looks in at it, and the pie and the gourds on its return.
  const { x, z, top } = RECEPTION_COUNTER;
  const wing = RECEPTION_RETURN;
  cornucopia(group, x + 1.03, top, z);
  pie(group, wing.x, top, wing.z - 0.22);
  gourd(group, wing.x - 0.1, top, wing.z + 0.23, GOURD, 1);
  gourd(group, wing.x + 0.1, top, wing.z + 0.4, SQUASH, 0.8);
  gourd(group, wing.x - 0.12, top, wing.z + 0.46, STRIPED, 0.7);

  garland(hung);
  const leaves = flurries(group, LEAVES, reduceMotion);

  return {
    tick: (t, dt) => {
      // A slow gutter and a quick catch, as Halloween's candles have.
      flames.forEach((m, i) => {
        m.emissiveIntensity = 0.8 + Math.sin(t * (5 + i * 1.9) + i) * 0.14 + Math.sin(t * 19 + i * 2) * 0.05;
      });
      leaves.tick(dt);
    },
    pop: leaves.pop,
  };
}

/** A pillar candle on a saucer, its flame one of the season's own. */
function candle(at: THREE.Object3D, x: number, y: number, z: number, flame: THREE.Material): void {
  box(0.16, 0.025, 0.16, SAUCER, x, y + 0.0125, z, at);
  box(0.08, 0.17, 0.08, WAX, x, y + 0.11, z, at);
  box(0.012, 0.025, 0.012, '#2a2620', x, y + 0.205, z, at, { cast: false });
  const tip = new THREE.Mesh(geo(0.04, 0.07, 0.04), flame);
  tip.position.set(x, y + 0.245, z);
  at.add(tip);
}

/** The horn of plenty, its mouth to the room and spilling over, its tail curled up behind. */
function cornucopia(at: THREE.Object3D, x: number, y: number, z: number): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  at.add(g);
  box(0.22, 0.2, 0.2, WICKER, 0, 0.1, 0.12, g);
  box(0.17, 0.15, 0.16, WICKER_DARK, 0, 0.085, -0.04, g);
  box(0.12, 0.11, 0.12, WICKER, 0, 0.08, -0.17, g);
  box(0.08, 0.09, 0.08, WICKER_DARK, 0, 0.11, -0.26, g);
  box(0.05, 0.09, 0.05, WICKER, 0, 0.18, -0.3, g, { cast: false });
  box(0.12, 0.1, 0.12, GOURD, 0.02, 0.05, 0.27, g);
  box(0.03, 0.04, 0.03, STEM, 0.02, 0.12, 0.27, g, { cast: false });
  box(0.08, 0.08, 0.08, APPLE, -0.07, 0.04, 0.3, g);
  for (const [dx, dy, dz] of [[0.07, 0.03, 0.2], [0.08, 0.06, 0.24], [0.06, 0.08, 0.21]] as const) {
    box(0.045, 0.045, 0.045, GRAPE, dx, 0.13 + dy, dz, g, { cast: false });
  }
  const corn = box(0.05, 0.05, 0.17, CORN, -0.05, 0.16, 0.17, g, { cast: false });
  corn.rotation.x = 0.35;
}

/** A pumpkin pie in its tin, with cream on top and nobody counting slices. */
function pie(at: THREE.Object3D, x: number, y: number, z: number): void {
  box(0.32, 0.05, 0.32, TIN, x, y + 0.025, z, at);
  box(0.3, 0.035, 0.3, CRUST, x, y + 0.06, z, at, { cast: false });
  box(0.24, 0.012, 0.24, FILLING, x, y + 0.08, z, at, { cast: false });
  box(0.06, 0.04, 0.06, CREAM, x, y + 0.1, z, at, { cast: false });
}

/** A little gourd with a stem, `s` the size of the biggest. */
function gourd(at: THREE.Object3D, x: number, y: number, z: number, color: string, s: number): void {
  box(0.16 * s, 0.12 * s, 0.16 * s, color, x, y + 0.06 * s, z, at);
  box(0.03, 0.05, 0.03, STEM, x, y + 0.12 * s + 0.02, z, at, { cast: false });
}

/**
 * Autumn leaves strung along the tops of the walls in swags, from hooks under
 * the trim every 2.4 m, each leaf a little turned against the one before.
 */
function garland(walls: Walls): void {
  let k = 0;
  onEveryWall(walls, (at) => {
    for (let x = -9.45; x <= 9.5; x += 0.3) {
      const u = (x + 9.6) / 2.4;
      const leaf = box(0.24, 0.15, 0.03, LEAF[k % LEAF.length] as string, x, 4.84 - 0.3 * Math.sin((u % 1) * Math.PI), -9.82, at, { cast: false });
      leaf.rotation.z = (((k * 7) % 5) - 2) * 0.35;
      k++;
    }
  });
}

/* ---------- Pam's greeting ---------- */

/** What Pam says on the first open of the day while the season is on. */
export const GREETINGS = [
  'Happy Thanksgiving! There’s pie at reception. Nobody’s counting slices.',
  'Morning! I’m thankful for green builds, and for whoever made the pie.',
  'Happy Thanksgiving! The candles are lit and the leaves are staying up.',
  'Welcome back! Grab some pie before the reviewers find it.',
  'Morning! The cornucopia’s full. So’s the backlog, but one thing at a time.',
];

/** One line a day, the same one all day, a different one tomorrow. */
export function greetingFor(day: string): string {
  return lineFor(GREETINGS, day);
}
