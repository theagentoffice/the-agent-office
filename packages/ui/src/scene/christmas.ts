import * as THREE from 'three';
import { WINDOWS, box, geo, onEveryWall, onWall, type Walls } from './boxkit.js';
import { SNOW, flurries } from './bursts.js';
import { DESK_TOPS, RECEPTION_COUNTER } from './desks.js';
import { glowSurface } from './shading.js';
import { LIGHTING, type Skin } from './skin.js';
import { WALLS, type Wall } from './view.js';
import { seededPick } from '../state/look.js';
import { lineFor } from '../state/season.js';
import type { Costume } from './person.js';
import type { Light, SeasonDecor, SeasonRoom } from './seasons.js';

/**
 * Christmas, over a skin the way Halloween goes over one (halloween.ts): a
 * little tree on the end of Pam's counter, lit and with a star on top and
 * presents under it; an evergreen garland hung with bulbs along the tops of
 * the walls, with a stocking from every other hook; paper snowflakes and snow
 * on the windows; and a present on every other desk.
 *
 * What hangs on a wall goes in a group inside that wall, and the rest in one
 * group in the room. It is built from the room's cached boxes but for its
 * lights: the tree's bulbs and the garland's share three colours of their
 * own, which come up in turn, and the star is the fourth.
 */

const PINE = '#2f6b3a';
const PINE_DARK = '#25573a';
const TRUNK = '#6e3c1c';
const POT = '#b8262e';
const BULBS = ['#ff4a4a', '#ffd24a', '#4aa8ff'];
const STAR = '#ffe27a';
const RED = '#c8302a';
const GREEN = '#2e7d3a';
const WHITE = '#f4f1ea';
const GOLD = '#f2c230';
const SNOWY = '#f4f8ff';

/** Presents: the paper, and the ribbon round it. */
const PAPER: readonly [string, string][] = [
  [RED, GOLD],
  [GREEN, RED],
  [WHITE, RED],
  [GOLD, GREEN],
];

/** A desk top, in every skin, is a shade either side of this. */
const DESK_TOP_Y = 0.755;

/**
 * Where each skin's windows have their glass, in the left wall and the back
 * one (boxkit WINDOWS): the height of the bottom of the glass, where the snow
 * lies, or null where a skin has no window there. The future office's tall
 * panes have a bar across them that the snow lies on instead; the garage has
 * its door and its pegboard where the others have windows.
 */
const GLASS: Record<Skin, { left: number | null; back: number | null }> = {
  office: { left: 1.5, back: 1.6 },
  future: { left: 1.615, back: 1.615 },
  garage: { left: null, back: null },
  scranton: { left: 1.5, back: null },
  imperial: { left: 1.45, back: 1.45 },
  cyberpunk: { left: 1.25, back: 1.25 },
};

/** The costumes a worker can turn up in. Pam is always Santa. */
export const COSTUMES = ['santa', 'elf', 'antlers', 'sweater'] as const;

/** Which costume a worker wears, seeded from its id as Halloween's is, so it keeps the one all season. */
export function costumeFor(agentId: string, builtInPam: boolean): Costume {
  if (builtInPam) return 'santa';
  return seededPick(COSTUMES, agentId);
}

/**
 * How each room's light shifts for the season: cosy, a little warmer and
 * softer than the rest of the year, so the tree and the garland show. The
 * Imperial deck stays the cold white of a starship, only less so, and the
 * Cyberpunk loft its violet night.
 */
const FESTIVE: Record<Skin, Partial<Light>> = {
  office: { clear: 0x0e0b14, ambient: 0xffd2a8, ambientIntensity: 0.32, sky: 0xffe2c4, ground: 0x2c1c1a, sun: 0xffbe82, sunIntensity: 0.74 },
  future: { clear: 0x0a0c14, ambient: 0xfff0e0, ambientIntensity: 0.58, sky: 0xfff4ea, ground: 0x26283a, sun: 0xfff0dc, sunIntensity: 0.44 },
  garage: { clear: 0x101014, ambient: 0xffe0bc, ambientIntensity: 0.5, sky: 0xfff0dc, ground: 0x262220, sun: 0xffe4c0, sunIntensity: 0.54 },
  scranton: { clear: 0x121316, ambient: 0xfff0dc, ambientIntensity: 0.54, sky: 0xfff4e8, ground: 0x302e30, sun: 0xfff2e0, sunIntensity: 0.5 },
  imperial: { clear: 0x03040a, ambient: 0xe8e4f0, ambientIntensity: 0.5, sky: 0xf0ecf8, ground: 0x1c1f26, sun: 0xfff2ec, sunIntensity: 0.54 },
  cyberpunk: { clear: 0x07040f, ambient: 0xd0c0ff, ambientIntensity: 0.7, sky: 0xffa8d8, ground: 0x0e2230, sun: 0xa8c4ff, sunIntensity: 0.54 },
};

/** The light a room is lit by during the season, in place of its own. */
export function lighting(skin: Skin): Light {
  return { ...LIGHTING[skin], ...FESTIVE[skin] };
}

/** What the desk lamps burn at in season, turned down a little so the lights show. */
export const LAMPS = 0.85;

export function buildChristmas(parent: THREE.Object3D, walls: Walls, { skin = 'office', reduceMotion = false }: Partial<SeasonRoom> = {}): SeasonDecor {
  const group = new THREE.Group();
  group.name = 'christmas';
  parent.add(group);
  const hung = Object.fromEntries(
    WALLS.map((w) => {
      const g = new THREE.Group();
      g.name = 'christmas';
      walls[w].add(g);
      return [w, g];
    }),
  ) as Walls;

  const bulbs = BULBS.map((c) => glowSurface(c, 0.9));
  const star = glowSurface(STAR, 1);

  // The tree on the end of Pam's counter, where the view first looks in at it, with a present either side of its pot.
  const { x, z, top } = RECEPTION_COUNTER;
  const topper = tree(group, x + 1.03, top, z, bulbs, star);
  present(group, x + 1.03, top, z - 0.24, 0.16, PAPER[0] as [string, string]);
  present(group, x + 1.03, top, z + 0.24, 0.14, PAPER[1] as [string, string]);
  DESK_TOPS.forEach((desk, i) => {
    if (i % 2) return;
    present(group, desk.x - desk.outer * 0.52, DESK_TOP_Y, desk.z + desk.side * 0.3, 0.17, PAPER[(i / 2) % PAPER.length] as [string, string]);
  });

  garland(hung, bulbs);
  windows(hung, GLASS[skin]);
  const snow = flurries(group, SNOW, reduceMotion);

  return {
    tick: (t, dt) => {
      bulbs.forEach((m, i) => {
        const k = 0.5 + 0.5 * Math.sin(t * 2.2 - (i * Math.PI * 2) / 3);
        m.emissiveIntensity = 0.3 + 0.8 * k * k;
      });
      star.emissiveIntensity = 0.9 + Math.sin(t * 3.1) * 0.15;
      snow.tick(dt);
    },
    pop: snow.pop,
    face: (azimuth) => {
      topper.rotation.y = Math.PI / 4 + azimuth;
    },
  };
}

/** A box lit by one of the season's own materials rather than the shared palette. */
function lit(w: number, h: number, d: number, material: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D): THREE.Mesh {
  const mesh = new THREE.Mesh(geo(w, h, d), material);
  mesh.position.set(x, y, z);
  parent.add(mesh);
  return mesh;
}

/**
 * A little tree in a pot, in four tiers, each two boxes crossed so it reads
 * round from every corner. Its bulbs are on the faces of each tier and in the
 * notches between them, and the star on top is two squares, one turned,
 * which the view turns to face it. Returns the star.
 */
function tree(at: THREE.Object3D, x: number, y: number, z: number, bulbs: THREE.Material[], star: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  at.add(g);
  box(0.2, 0.14, 0.2, POT, 0, 0.07, 0, g);
  box(0.06, 0.1, 0.06, TRUNK, 0, 0.18, 0, g);
  let k = 0;
  const tiers = [
    [0.44, 0.22, 0.32],
    [0.34, 0.2, 0.5],
    [0.24, 0.18, 0.66],
    [0.13, 0.14, 0.79],
  ] as const;
  tiers.forEach(([w, h, cy], tier) => {
    box(w, h, w * 0.72, PINE, 0, cy, 0, g);
    box(w * 0.72, h, w, PINE_DARK, 0, cy, 0, g);
    const face = w / 2 + 0.012;
    const notch = w * 0.36 + 0.012;
    const spots: [number, number][] = [[face, 0], [0, face], [-face, 0], [0, -face]];
    if (tier < 3) spots.push([notch, notch], [-notch, notch], [-notch, -notch], [notch, -notch]);
    for (const [bx, bz] of spots) {
      lit(0.045, 0.045, 0.045, bulbs[k % bulbs.length] as THREE.Material, bx, cy + (k % 2 ? 0.04 : -0.04), bz, g);
      k++;
    }
  });
  const top = new THREE.Group();
  top.position.y = 0.93;
  top.rotation.y = Math.PI / 4;
  g.add(top);
  lit(0.11, 0.11, 0.03, star, 0, 0, 0, top);
  const turned = lit(0.11, 0.11, 0.03, star, 0, 0, 0, top);
  turned.rotation.z = Math.PI / 4;
  return top;
}

/** A present `s` across, wrapped and tied with a ribbon and a bow. */
function present(at: THREE.Object3D, x: number, y: number, z: number, s: number, [paper, ribbon]: [string, string]): void {
  const h = s * 0.8;
  box(s, h, s * 0.9, paper, x, y + h / 2, z, at);
  box(s + 0.004, h + 0.004, 0.035, ribbon, x, y + h / 2, z, at, { cast: false });
  box(0.035, h + 0.004, s * 0.9 + 0.004, ribbon, x, y + h / 2, z, at, { cast: false });
  box(0.08, 0.04, 0.05, ribbon, x, y + h + 0.02, z, at, { cast: false });
}

/**
 * An evergreen garland along the tops of the walls, in swags from hooks
 * under the trim every 2.4 m, hung with bulbs, and a stocking from every
 * other hook.
 */
function garland(walls: Walls, bulbs: THREE.Material[]): void {
  const sag = (x: number): number => 4.84 - 0.3 * Math.sin((((x + 9.6) / 2.4) % 1) * Math.PI);
  let k = 0;
  onEveryWall(walls, (at) => {
    for (let x = -9.35; x <= 9.4; x += 0.5) {
      const piece = box(0.56, 0.14, 0.12, k++ % 2 ? PINE : PINE_DARK, x, sag(x), -9.85, at, { cast: false });
      piece.rotation.z = Math.atan2(sag(x + 0.05) - sag(x - 0.05), 0.1);
    }
    for (let x = -9.1; x <= 9.2; x += 1) lit(0.06, 0.09, 0.06, bulbs[k++ % bulbs.length] as THREE.Material, x, sag(x) - 0.1, -9.78, at);
    [-7.2, -2.4, 2.4, 7.2].forEach((x, i) => stocking(at, x, 4.8, i % 2 ? GREEN : RED));
  });
}

/** A stocking hung from a hook at `y`, its white cuff at the top and its toe to the right. */
function stocking(at: THREE.Object3D, x: number, y: number, color: string): void {
  box(0.17, 0.08, 0.07, WHITE, x, y - 0.04, -9.76, at, { cast: false });
  box(0.12, 0.26, 0.06, color, x, y - 0.2, -9.765, at, { cast: false });
  box(0.18, 0.09, 0.06, color, x + 0.04, y - 0.36, -9.765, at, { cast: false });
}

/** Snow along the bottom of the glass of every window the skin has, and three paper snowflakes stuck to it above. */
function windows(walls: Walls, glass: { left: number | null; back: number | null }): void {
  const panes: [Wall, number, number][] = [];
  if (glass.left !== null) for (const x of WINDOWS.left) panes.push(['left', x, glass.left]);
  if (glass.back !== null) panes.push(['back', WINDOWS.back, glass.back]);
  for (const [wall, x, bottom] of panes) {
    const at = onWall(walls, wall);
    for (const [dx, h] of [[-0.52, 0.12], [-0.26, 0.07], [0, 0.1], [0.26, 0.06], [0.52, 0.13]] as const) {
      box(0.28, h, 0.05, SNOWY, x + dx, bottom + h / 2, -9.83, at, { cast: false });
    }
    for (const [dx, dy, s] of [[-0.36, 1.4, 1], [0.34, 1.0, 0.8], [-0.06, 0.62, 0.9]] as const) snowflake(at, x + dx, bottom + dy, s);
  }
}

/** A paper snowflake on the glass: three bars crossed, and a diamond in the middle. */
function snowflake(at: THREE.Object3D, x: number, y: number, s: number): void {
  for (let k = 0; k < 3; k++) {
    const bar = box(0.28 * s, 0.03, 0.01, SNOWY, x, y, -9.81, at, { cast: false });
    bar.rotation.z = (k * Math.PI) / 3;
  }
  const middle = box(0.08 * s, 0.08 * s, 0.012, SNOWY, x, y, -9.81, at, { cast: false });
  middle.rotation.z = Math.PI / 4;
}

/* ---------- Pam's greeting ---------- */

/** What Pam says on the first open of the day while the season is on. */
export const GREETINGS = [
  'Merry Christmas! The tree’s at reception, presents and all.',
  'Morning! The tree’s up, the lights are on and the stockings are hung.',
  'Ho ho ho! There are presents on the desks. They’re mostly mugs.',
  'Merry Christmas! It’s snowing out. Well, on the windows, at least.',
  'Welcome back! Santa checked the backlog twice. Still no shortcuts.',
];

/** One line a day, the same one all day, a different one tomorrow. */
export function greetingFor(day: string): string {
  return lineFor(GREETINGS, day);
}
