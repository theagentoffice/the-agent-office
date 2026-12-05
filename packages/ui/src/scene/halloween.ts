import * as THREE from 'three';
import { box, geo, onEveryWall, rand, type Walls } from './boxkit.js';
import { DESK_TOPS, RECEPTION_COUNTER } from './desks.js';
import { glowSurface, keepShading, type Surface } from './shading.js';
import { LIGHTING, type Skin } from './skin.js';
import { WALLS } from './view.js';
import { seededPick } from '../state/look.js';
import { lineFor } from '../state/season.js';
import type { Costume } from './person.js';

/**
 * The Halloween layer: what goes on over a skin rather than in place of one.
 *
 * Everything it builds lives in one group inside the room, apart from what
 * hangs on a wall, which goes in a group inside that wall so it hides with it.
 * Either way the room being rebuilt takes the whole season away with it and
 * nothing is left behind on the 1st of November. It touches no skin's own
 * furniture.
 *
 * It is built from the same cached boxes the rest of the office is, with two
 * exceptions: the candle inside a pumpkin and the bulbs on the string are its
 * own materials, because they have to flicker without every other glowing box
 * in the room flickering with them. Three candles and two strands between
 * every decoration keeps that to five.
 */

const GOURD = '#e8762b';
const GOURD_DARK = '#c45e1c';
const STEM = '#4f7a2a';
const FLAME = '#ffb43a';
const ORANGE = '#ff8a1e';
const PURPLE = '#9a4fd0';
const WIRE = '#2a2620';
const BAT = '#1b1b22';
const BOWL = '#3a2d4a';
const BOWL_RIM = '#51406b';
const SWEETS = ['#ff8a1e', '#ffe36e', '#e8445a', '#6adf8a', '#9a4fd0'];

/** A desk top, in every skin, is a shade either side of this. */
const DESK_TOP_Y = 0.755;

/** The costumes a worker can turn up in. Pam is always the witch. */
export const COSTUMES = ['ghost', 'witch', 'pumpkin', 'vampire'] as const;

/**
 * Which costume a worker wears. Seeded from the id the same way its face is,
 * so a worker keeps one costume for the whole season and the office looks
 * varied rather than four of a kind.
 *
 * From its own slice of the hash (seededPick): the shirt is drawn from the
 * bottom bits and eight shirts over four costumes would have made every blue
 * shirt a ghost.
 */
export function costumeFor(agentId: string, builtInPam: boolean): Costume {
  if (builtInPam) return 'witch';
  return seededPick(COSTUMES, agentId);
}

type Light = (typeof LIGHTING)[Skin];

/**
 * How each room's light shifts for the season: warmer and darker than it is
 * the rest of the year, but tuned per skin — the future office and the
 * Imperial deck go violet rather than orange, because warm daylight has never
 * been what lights them, and the Cyberpunk loft's city glow turns orange
 * under a deeper violet.
 */
const HAUNTED: Record<Skin, Partial<Light>> = {
  office: { clear: 0x100a14, ambient: 0xffa05a, ambientIntensity: 0.26, sky: 0xffc488, ground: 0x2a1830, sun: 0xff8f3a, sunIntensity: 0.6 },
  future: { clear: 0x080812, ambient: 0xd9c0ff, ambientIntensity: 0.5, sky: 0xe2d2ff, ground: 0x241c3a, sun: 0xffc89a, sunIntensity: 0.42 },
  garage: { clear: 0x0f0b10, ambient: 0xffc28a, ambientIntensity: 0.42, sky: 0xffd9a8, ground: 0x241c22, sun: 0xffb070, sunIntensity: 0.48 },
  scranton: { clear: 0x100e12, ambient: 0xffd9b0, ambientIntensity: 0.44, sky: 0xffe4c0, ground: 0x2a262c, sun: 0xffd0a0, sunIntensity: 0.42 },
  imperial: { clear: 0x02030a, ambient: 0xcdbcf0, ambientIntensity: 0.42, sky: 0xd8cbf8, ground: 0x181626, sun: 0xe0d4ff, sunIntensity: 0.46 },
  cyberpunk: { clear: 0x05030a, ambient: 0xc8a0ff, ambientIntensity: 0.4, sky: 0xff9ad0, ground: 0x1a1030, sun: 0xff9a5a, sunIntensity: 0.42 },
};

/** The light a room is lit by during the season, in place of its own. */
export function hauntedLighting(skin: Skin): Light {
  return { ...LIGHTING[skin], ...HAUNTED[skin] };
}

/**
 * What the desk lamps burn at in season. They are what lights the floor, so
 * turning the sun down alone leaves the room as bright as it ever was.
 */
export const HAUNTED_LAMPS = 0.78;

export interface Haunting {
  /** The flicker, the twinkle, the bats, and any sweets still in the air. */
  tick: (t: number, dt: number) => void;
  /** A burst of sweets over a worker who has just finished a ticket. */
  pop: (x: number, y: number, z: number) => void;
  /** Turns the carved faces to a camera that has moved round the room to `azimuth`. */
  face: (azimuth: number) => void;
}

interface Bat {
  group: THREE.Group;
  wingL: THREE.Object3D;
  wingR: THREE.Object3D;
  x: number;
  y: number;
  z: number;
  radius: number;
  phase: number;
}

interface Sweet {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
}

interface Pop {
  group: THREE.Group;
  sweets: Sweet[];
  age: number;
}

/** How long a burst of sweets stays in the air. */
const POP_SECONDS = 1.7;
/** Bursts at once. A whole pod finishing together should not fill the room. */
export const POP_MAX = 4;
/** Sweets in one burst. Few enough to stay cheap, big enough to read across the room. */
export const POP_SWEETS = 14;

export function buildHalloween(parent: THREE.Object3D, walls: Walls, reduceMotion = false): Haunting {
  const group = new THREE.Group();
  group.name = 'halloween';
  parent.add(group);
  const hung = Object.fromEntries(
    WALLS.map((w) => {
      const g = new THREE.Group();
      g.name = 'halloween';
      walls[w].add(g);
      return [w, g];
    }),
  ) as Walls;

  const candles = [0, 1, 2].map(() => glowMaterial(FLAME));
  const strands = [ORANGE, PURPLE].map(glowMaterial);

  // A lantern on every other desk, turned to face the camera.
  const lanterns: THREE.Group[] = [];
  DESK_TOPS.forEach((desk, i) => {
    if (i % 2) return;
    lanterns.push(lantern(group, desk.x - desk.outer * 0.52, DESK_TOP_Y, desk.z + desk.side * 0.3, 1, candles[(i / 2) % candles.length] as THREE.Material));
  });
  // Reception: a lantern on the end of the counter, and the bowl everyone comes
  // for on the front edge, where Pam's monitor is not standing in front of it.
  lanterns.push(lantern(group, RECEPTION_COUNTER.x + 1.0, RECEPTION_COUNTER.top, RECEPTION_COUNTER.z, 1.1, candles[0] as THREE.Material));
  candyBowl(group, RECEPTION_COUNTER.x + 0.15, RECEPTION_COUNTER.top, RECEPTION_COUNTER.z + 0.22);

  webs(hung);
  strung(hung, strands);
  const bats = reduceMotion ? [] : flight(group);

  const pops: Pop[] = [];

  return {
    tick: (t, dt) => {
      // Two frequencies: a slow guttering, and a fast one that catches now and then.
      candles.forEach((m, i) => {
        m.emissiveIntensity = 0.78 + Math.sin(t * (6 + i * 2.3) + i) * 0.16 + Math.sin(t * 23 + i * 2) * 0.06;
      });
      strands.forEach((m, i) => {
        m.emissiveIntensity = 0.68 + Math.sin(t * 1.5 + i * Math.PI) * 0.28;
      });
      for (const bat of bats) {
        bat.group.position.set(bat.x + Math.cos(t * 0.5 + bat.phase) * bat.radius, bat.y + Math.sin(t * 1.1 + bat.phase) * 0.12, bat.z + Math.sin(t * 0.5 + bat.phase) * bat.radius);
        bat.group.rotation.y = -t * 0.5 - bat.phase;
        const flap = 0.3 + Math.abs(Math.sin(t * 7 + bat.phase)) * 0.8;
        bat.wingL.rotation.z = flap;
        bat.wingR.rotation.z = -flap;
      }
      for (let i = pops.length - 1; i >= 0; i--) {
        const pop = pops[i] as Pop;
        pop.age += dt;
        if (pop.age >= POP_SECONDS) {
          group.remove(pop.group);
          pops.splice(i, 1);
          continue;
        }
        for (const sweet of pop.sweets) {
          sweet.vy -= 7 * dt;
          sweet.mesh.position.x += sweet.vx * dt;
          sweet.mesh.position.y += sweet.vy * dt;
          sweet.mesh.position.z += sweet.vz * dt;
          sweet.mesh.rotation.x += dt * 6;
          sweet.mesh.rotation.z += dt * 4;
        }
        // Gone before they land, so no sweet is left lying on the floor.
        const fade = Math.max(0.01, 1 - Math.max(0, (pop.age - POP_SECONDS * 0.6) / (POP_SECONDS * 0.4)));
        pop.group.scale.setScalar(fade);
      }
    },
    pop: keepShading((x: number, y: number, z: number) => {
      if (reduceMotion) return;
      if (pops.length >= POP_MAX) {
        const oldest = pops.shift();
        if (oldest) group.remove(oldest.group);
      }
      const burst = new THREE.Group();
      burst.position.set(x, y, z);
      group.add(burst);
      const sweets: Sweet[] = [];
      for (let i = 0; i < POP_SWEETS; i++) {
        const mesh = box(0.12, 0.12, 0.12, SWEETS[i % SWEETS.length] as string, 0, 0, 0, burst, { cast: false });
        sweets.push({ mesh, vx: rand(-1.9, 1.9), vy: rand(2.6, 4), vz: rand(-1.9, 1.9) });
      }
      pops.push({ group: burst, sweets, age: 0 });
    }),
    face: (azimuth) => {
      for (const g of lanterns) g.rotation.y = Math.PI / 4 + azimuth;
    },
  };
}

/** A material of the overlay's own, so what it lights can flicker on its own. */
function glowMaterial(color: string): Surface {
  return glowSurface(color, 0.9);
}

/** A box lit by one of the overlay's own materials rather than the shared palette. */
function lit(w: number, h: number, d: number, material: THREE.Material, x: number, y: number, z: number, parent: THREE.Object3D): THREE.Mesh {
  const mesh = new THREE.Mesh(geo(w, h, d), material);
  mesh.position.set(x, y, z);
  mesh.castShadow = false;
  mesh.receiveShadow = true;
  parent.add(mesh);
  return mesh;
}

/**
 * A jack-o'-lantern standing on `y`, carved on the side the camera looks in
 * from so the face is never turned away.
 */
function lantern(at: THREE.Object3D, x: number, y: number, z: number, s: number, candle: THREE.Material): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.scale.setScalar(s);
  g.rotation.y = Math.PI / 4;
  at.add(g);
  box(0.26, 0.22, 0.26, GOURD, 0, 0.11, 0, g);
  box(0.3, 0.17, 0.2, GOURD_DARK, 0, 0.11, 0, g, { cast: false });
  box(0.2, 0.17, 0.3, GOURD_DARK, 0, 0.11, 0, g, { cast: false });
  box(0.045, 0.06, 0.045, STEM, 0, 0.24, 0, g);
  // Cut big: at the zoom the office is normally watched at, a smaller face
  // reads as a smudge rather than a lantern.
  for (const side of [-1, 1]) {
    const eye = lit(0.075, 0.075, 0.012, candle, side * 0.06, 0.15, 0.133, g);
    eye.rotation.z = Math.PI / 4;
  }
  lit(0.17, 0.05, 0.012, candle, 0, 0.065, 0.133, g);
  return g;
}

/** The bowl at reception, filled to the brim and nobody counting. */
function candyBowl(at: THREE.Object3D, x: number, y: number, z: number): void {
  box(0.34, 0.1, 0.34, BOWL, x, y + 0.05, z, at);
  box(0.38, 0.035, 0.38, BOWL_RIM, x, y + 0.105, z, at, { cast: false });
  let k = 0;
  for (const dx of [-0.09, 0, 0.09]) {
    for (const dz of [-0.08, 0.08]) {
      box(0.07, 0.055, 0.07, SWEETS[k++ % SWEETS.length] as string, x + dx, y + 0.13, z + dz, at, { cast: false });
    }
  }
}

/**
 * Cobwebs: in the ceiling corners, where half of each one is inside the wall
 * and reads as a web spun into the corner, and two hung down the back wall by
 * the shelves. Each goes with the wall it is spun into, and the one across the
 * shelf with the back wall, as the shelf does. One drawn texture between them all.
 */
function webs(walls: Walls): void {
  const texture = webTexture();
  if (!texture) return;
  const material = new THREE.MeshBasicMaterial({ map: texture, transparent: true, opacity: 0.42, depthWrite: false, side: THREE.DoubleSide });

  const flat = (at: THREE.Object3D, x: number, y: number, z: number, size: number, spin: number): void => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
    mesh.position.set(x, y, z);
    mesh.rotation.set(-Math.PI / 2, 0, spin);
    at.add(mesh);
  };
  const hung = (at: THREE.Object3D, x: number, y: number, z: number, size: number, spin: number): void => {
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(size, size), material);
    mesh.position.set(x, y, z);
    mesh.rotation.z = spin;
    at.add(mesh);
  };

  flat(walls.back, -9.5, 4.55, -7.5, 2.4, 0);
  flat(walls.back, 8.9, 4.55, -7.5, 2.0, 0.4);
  flat(walls.left, -9.5, 4.55, 3.2, 1.8, 0.8);
  flat(walls.back, 2.2, 4.55, -7.7, 1.6, 1.2);
  flat(walls.front, 9.5, 4.55, 11.5, 2.2, 0.6);
  flat(walls.right, 9.5, 4.55, 0.8, 1.7, 1.4);
  // Down the back wall, and across the front of the first bookshelf.
  hung(walls.back, -9.1, 3.7, -7.95, 2.0, 0.3);
  hung(walls.back, -7.4, 2.9, -7.25, 1.3, 1.1);
}

/**
 * The web, drawn once: spokes out from the middle and four strands between
 * them, fading towards the rim so the edge of the plane never shows.
 */
function webTexture(): THREE.CanvasTexture | null {
  let canvas: HTMLCanvasElement;
  let ctx: CanvasRenderingContext2D | null;
  try {
    canvas = document.createElement('canvas');
    ctx = canvas.getContext('2d');
  } catch {
    return null;
  }
  if (!ctx) return null;
  const size = 128;
  canvas.width = size;
  canvas.height = size;
  const mid = size / 2;
  const spokes = 10;
  ctx.strokeStyle = '#e8e9ee';
  ctx.lineWidth = 1.2;
  for (let i = 0; i < spokes; i++) {
    const a = (i / spokes) * Math.PI * 2;
    ctx.globalAlpha = 0.9;
    ctx.beginPath();
    ctx.moveTo(mid, mid);
    ctx.lineTo(mid + Math.cos(a) * mid, mid + Math.sin(a) * mid);
    ctx.stroke();
  }
  for (let ring = 1; ring <= 5; ring++) {
    const r = (ring / 5) * mid * 0.95;
    ctx.globalAlpha = 0.75 - ring * 0.11;
    ctx.beginPath();
    for (let i = 0; i <= spokes; i++) {
      const a = (i / spokes) * Math.PI * 2;
      const sag = r * 0.88;
      const x = mid + Math.cos(a) * r;
      const y = mid + Math.sin(a) * r;
      if (i === 0) ctx.moveTo(x, y);
      else {
        const mida = ((i - 0.5) / spokes) * Math.PI * 2;
        ctx.quadraticCurveTo(mid + Math.cos(mida) * sag, mid + Math.sin(mida) * sag, x, y);
      }
    }
    ctx.stroke();
  }
  const texture = new THREE.CanvasTexture(canvas);
  texture.needsUpdate = true;
  return texture;
}

/**
 * Orange and purple bulbs along the tops of the walls, hung below the
 * garage's own string so the two never sit in the same place.
 */
function strung(walls: Walls, strands: THREE.Material[]): void {
  const y = 4.22;
  let k = 0;
  onEveryWall(walls, (at) => {
    box(19.6, 0.015, 0.015, WIRE, 0, y + 0.08, -9.85, at, { cast: false });
    for (let x = -9.4; x <= 9.6; x += 0.7) {
      const sag = 0.05 * Math.sin(((x + 9.4) / 0.7) * Math.PI);
      lit(0.07, 0.1, 0.07, strands[k++ % strands.length] as THREE.Material, x, y - Math.abs(sag), -9.84, at);
    }
  });
}

/** Three bats, circling under the ceiling well above anyone's head. */
function flight(at: THREE.Object3D): Bat[] {
  return ([
    [-4.2, 4.1, -4.6, 0.9, 0],
    [2.6, 4.35, -5.8, 0.7, 2.1],
    [6.2, 4.15, -1.4, 1.1, 4.2],
  ] as const).map(([x, y, z, radius, phase]) => {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    at.add(group);
    box(0.13, 0.1, 0.17, BAT, 0, 0, 0, group, { cast: false });
    for (const side of [-1, 1]) {
      box(0.04, 0.05, 0.04, BAT, side * 0.04, 0.07, 0.04, group, { cast: false });
    }
    const wing = (side: number): THREE.Object3D => {
      const pivot = new THREE.Group();
      pivot.position.set(side * 0.06, 0.01, 0);
      group.add(pivot);
      box(0.22, 0.02, 0.13, BAT, side * 0.12, 0, -0.01, pivot, { cast: false });
      return pivot;
    };
    return { group, wingL: wing(-1), wingR: wing(1), x, y, z, radius, phase };
  });
}

/* ---------- Pam's greeting ---------- */

/** What Pam says on the first open of the day while the season is on. */
export const GREETINGS = [
  'Happy Halloween! Mind the cobwebs — I’ve stopped fighting them.',
  'Morning! There’s candy at reception. Help yourself, it’s only mildly cursed.',
  'Boo. Sorry. The pumpkins are lit and the coffee’s on.',
  'Happy Halloween! If someone looks like a ghost, that’s the costume, not the runner.',
  'Welcome back! The bats are new. They came with the string lights.',
];

/** One line a day, the same one all day, a different one tomorrow. */
export function greetingFor(day: string): string {
  return lineFor(GREETINGS, day);
}
