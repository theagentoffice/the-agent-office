import * as THREE from 'three';
import { box, rand } from './boxkit.js';
import { keepShading } from './shading.js';

/**
 * The burst a season throws over a worker who has just finished a ticket, in
 * place of the trophy lap, for the seasons whose bursts come down slowly:
 * leaves at Thanksgiving, snow at Christmas and confetti at the New Year.
 * (Halloween's sweets are thrown and drop like sweets, and are its own.)
 *
 * Each piece is thrown up and out, slows, and comes down no faster than
 * something that light falls, swaying as it goes. A burst over a worker
 * shrinks away before it reaches the floor, and a shower over the whole room
 * shrinks away piece by piece as it nears it, so nothing is left lying there.
 * The pieces are the room's cached boxes in the season's colours, so a burst
 * costs no material of its own, and none is thrown where motion is turned down.
 */

export interface Flurry {
  /** One piece, and the colours they come in. */
  size: readonly [number, number, number];
  colors: readonly string[];
  /** Pieces in a burst over a worker. */
  count: number;
  /** How fast a piece is thrown up, and out to either side. */
  up: readonly [number, number];
  across: number;
  /** How fast it falls once it has slowed, how far it sways as it does, and how fast it turns over. */
  fall: number;
  sway: number;
  spin: number;
}

export const LEAVES: Flurry = { size: [0.13, 0.016, 0.09], colors: ['#c8512a', '#e08a2e', '#d9a53a', '#9a3a1e', '#b86a2a'], count: 14, up: [1.8, 2.8], across: 1.5, fall: 0.6, sway: 0.7, spin: 4 };
export const SNOW: Flurry = { size: [0.08, 0.08, 0.08], colors: ['#ffffff', '#eef4ff', '#dce8fb'], count: 16, up: [1.6, 2.6], across: 1.3, fall: 0.45, sway: 0.35, spin: 1.5 };
export const CONFETTI: Flurry = { size: [0.1, 0.014, 0.06], colors: ['#ff4fb0', '#f2c230', '#3fd6ff', '#8f6cff', '#6adf8a', '#ffffff'], count: 18, up: [2.6, 3.6], across: 1.7, fall: 0.8, sway: 0.5, spin: 7 };

/** How long a burst over a worker stays in the air. */
const BURST_SECONDS = 2.4;
/** Bursts at once, as many as Halloween allows: a whole pod finishing together should not fill the room. */
export const BURST_MAX = 4;
/** Pieces in a shower over the whole room, each half as big again as a burst's so it reads across the room. */
const SHOWER_PIECES = 180;
const SHOWER_SIZE = 1.5;
/** Long enough for the highest piece of a shower to come all the way down. */
const SHOWER_SECONDS = 10;
/** How hard a piece is pulled down while it is still on its way up. */
const GRAVITY = 7;

interface Piece {
  mesh: THREE.Mesh;
  vx: number;
  vy: number;
  vz: number;
  phase: number;
}

interface Burst {
  group: THREE.Group;
  pieces: Piece[];
  age: number;
  until: number;
  /** Over the whole room, rather than over one worker. */
  shower: boolean;
}

export interface Flurries {
  pop: (x: number, y: number, z: number) => void;
  /** The same over the whole room at once, coming down from above the walls. */
  shower: () => void;
  /** Moves everything in the air on by `dt` seconds. */
  tick: (dt: number) => void;
}

/** A season's bursts, thrown into `parent`: the season's own group, so clearing the room takes them too. */
export function flurries(parent: THREE.Object3D, kind: Flurry, reduceMotion: boolean): Flurries {
  const bursts: Burst[] = [];

  const burst = (x: number, y: number, z: number, until: number, shower: boolean): Burst => {
    const group = new THREE.Group();
    group.position.set(x, y, z);
    parent.add(group);
    const b: Burst = { group, pieces: [], age: 0, until, shower };
    bursts.push(b);
    return b;
  };

  /** The k-th piece of a burst, at `at` in it and on its way at `v`. */
  const piece = (b: Burst, k: number, at: THREE.Vector3Tuple, [vx, vy, vz]: THREE.Vector3Tuple, size = 1): void => {
    const [w, h, d] = kind.size;
    const mesh = box(w * size, h * size, d * size, kind.colors[k % kind.colors.length] as string, ...at, b.group, { cast: false });
    mesh.rotation.set(rand(0, Math.PI), rand(0, Math.PI), 0);
    b.pieces.push({ mesh, vx, vy, vz, phase: rand(0, Math.PI * 2) });
  };

  const drop = (b: Burst): void => {
    parent.remove(b.group);
    bursts.splice(bursts.indexOf(b), 1);
  };

  return {
    pop: keepShading((x: number, y: number, z: number) => {
      if (reduceMotion) return;
      const over = bursts.filter((b) => !b.shower);
      if (over.length >= BURST_MAX) drop(over[0] as Burst);
      const b = burst(x, y, z, BURST_SECONDS, false);
      for (let k = 0; k < kind.count; k++) piece(b, k, [0, 0, 0], [rand(-kind.across, kind.across), rand(kind.up[0], kind.up[1]), rand(-kind.across, kind.across)]);
    }),
    shower: keepShading(() => {
      if (reduceMotion) return;
      const b = burst(0, 0, 0, SHOWER_SECONDS, true);
      // From the tops of the walls and above, so it falls into view rather than appearing in the air.
      for (let k = 0; k < SHOWER_PIECES; k++) piece(b, k, [rand(-9.3, 9.3), rand(5.2, 8), rand(-7.3, 11.3)], [0, -kind.fall, 0], SHOWER_SIZE);
    }),
    tick: (dt) => {
      const drag = Math.max(0, 1 - 2.5 * dt);
      for (const b of [...bursts]) {
        b.age += dt;
        if (b.age >= b.until) {
          drop(b);
          continue;
        }
        for (const p of b.pieces) {
          // Up as anything thrown goes up, and down no faster than it flutters.
          p.vy = Math.max(p.vy - GRAVITY * dt, -kind.fall);
          p.vx *= drag;
          p.vz *= drag;
          const m = p.mesh;
          m.position.x += (p.vx + Math.sin(b.age * 2.6 + p.phase) * kind.sway) * dt;
          m.position.y += p.vy * dt;
          m.position.z += (p.vz + Math.cos(b.age * 2.1 + p.phase) * kind.sway) * dt;
          m.rotation.x += kind.spin * dt;
          m.rotation.z += kind.spin * 0.6 * dt;
          if (b.shower) m.scale.setScalar(Math.min(1, Math.max(0.01, (m.position.y - 0.3) / 0.9)));
        }
        if (!b.shower) b.group.scale.setScalar(Math.max(0.01, 1 - Math.max(0, (b.age - b.until * 0.6) / (b.until * 0.4))));
      }
    },
  };
}
