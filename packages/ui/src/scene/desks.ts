import * as THREE from 'three';
import { box, mat, DARKWOOD, DOOR_Z, WOOD } from './boxkit.js';
import { PALETTES, type Palette, type Skin } from './skin.js';
import type { RoomStyle } from './style.js';
import { doorDesk, foldingChair } from './garage.js';
import { floatingScreen, paneMaterials, podChair } from './future.js';
import { bullpenDesk, flatMonitor, jelloStapler, keyboard, receptionDressing, stickyNote, taskChair } from './scranton.js';
import { consoleDesk, consoleScreen, controlPanel, receptionConsole, spineLight, swivelChair } from './imperial.js';
import { NEON, POD_NEON, gamingChair, neonDesk, podNeon, receptionNeon, rgbKeyboard, slimMonitor } from './cyberpunk.js';

/**
 * Sixteen desks in four pods, plus the walkable layout the workers use.
 *
 * Desk order is the server's `deskIndex`, so seat assignment is decided once
 * on the server and the scene just honours it.
 */

export interface Desk {
  x: number;
  z: number;
  /** Facing when seated. */
  rot: number;
  /** The corridor this desk feeds into, used by the router. */
  lane: number;
  screen: THREE.Mesh;
  screenOn: THREE.Material;
  screenOff: THREE.Material;
}

/** A desk lamp's glowing part, which goes dark with its light. Null for a pod with no lamp. */
export type LampShade = { mesh: THREE.Mesh; on: THREE.Material; off: THREE.Material } | null;

export interface Place {
  x: number;
  z: number;
  lane: number;
  face: number;
}

const PODS: [number, number][] = [
  [-4, -3.0],
  [3.2, -3.0],
  [-4, 3.3],
  [3.2, 3.3],
];

/** Where one desk's top sits, for anything that stands something on it. */
export interface DeskTop {
  x: number;
  z: number;
  /** Which side of the pod it is on: the sitter is at `z + side * 1.3`. */
  side: number;
  /** Which end of the pair it is: -1 towards the pod's centre line, +1 away from it. */
  outer: number;
}

/**
 * The sixteen desk tops in `deskIndex` order, laid out the same way
 * `buildDesks` lays them out, so a decoration can find a desk without
 * building a room. `desks.test.ts` holds the two in step.
 */
export const DESK_TOPS: readonly DeskTop[] = PODS.flatMap(([cx, cz]) =>
  [-1, 1].flatMap((side) => [-0.78, 0.78].map((dx) => ({ x: cx + dx, z: cz + side * 0.45, side, outer: Math.sign(dx) }))),
);

/**
 * Pam's counter, where anything left at reception stands: its centre and the
 * height of its top.
 */
export const RECEPTION_COUNTER = { x: -7.15, z: 5.2, top: 0.81 };
/** The counter's return, which comes forward on the door side: its centre, at the counter's height. */
export const RECEPTION_RETURN = { x: -8.2, z: 5.72 };

/** Anywhere a worker goes other than its own desk. */
export type Spot = 'rack' | 'board' | 'books' | 'coffee' | 'game' | 'trophy' | 'door' | 'vending' | 'sofa' | 'pinball';

const atBackWall = (x: number, z = -6.8, face = Math.PI): Place => ({ x, z, lane: -6.2, face });
const atLeftWall = (x: number, z: number): Place => ({ x, z, lane: 0.25, face: -Math.PI / 2 });
const atRightWall = (x: number, z: number): Place => ({ x, z, lane: 7.2, face: Math.PI / 2 });

/**
 * Where to stand at each spot, best first. Several workers can be at the rack
 * or the board at once, so each has room for a few side by side.
 */
export const SPOTS: Record<Spot, Place[]> = {
  // At the console, then either side of the rack, turned in towards it.
  rack: [atBackWall(-0.2, -6.5), atBackWall(-0.85, -6.55, Math.PI - 0.55), atBackWall(0.45, -6.55, Math.PI + 0.55)],
  board: [4.9, 4.2, 5.6, 6.3].map((x) => atBackWall(x)),
  // Reading with their back to the shelf: facing it, the book is hidden from the camera.
  // The two bookshelves; the gap between the first one and the window is the Idea corkboard.
  books: [-7.4, 1.6, -7.9, 2.1].map((x) => atBackWall(x, -6.7, 0)),
  coffee: [-0.07, 0.57].map((z) => atLeftWall(-8.5, z)),
  game: [-3.72, -3.08].map((z) => atLeftWall(-8.4, z)),
  trophy: [atBackWall(8.6, -6.75)],
  // On the front corridor (z 6.6), then along the wall to the door, so nobody walks through a desk.
  door: [{ x: -9.4, z: DOOR_Z, lane: 6.6, face: -Math.PI / 2 }],
  // Vending machine next to sofa, facing into room
  vending: [atRightWall(8.4, 4.5)],
  // Sofa along right wall - worker sits facing into room
  sofa: [atRightWall(8.4, 2.0), atRightWall(8.4, 2.6)],
  // At the flipper end of the pinball machine, which runs along the right wall from there to its backbox (room.ts), facing along it.
  pinball: [{ x: 9.5, z: 7.55, lane: 7.55, face: Math.PI }],
};

const LANES_X = [-7.6, -0.6, 6.6];

export function buildDesks(
  scene: THREE.Object3D,
  skin: Skin,
  style?: RoomStyle,
): { desks: Desk[]; lamps: THREE.PointLight[]; shades: LampShade[]; hitTargets: THREE.Mesh[] } {
  const desks: Desk[] = [];
  const hitTargets: THREE.Mesh[] = [];
  const lamps: THREE.PointLight[] = [];
  const shades: LampShade[] = [];
  const P = style?.palette ?? PALETTES[skin];
  const future = skin === 'future';
  const garage = skin === 'garage';
  const scranton = skin === 'scranton';
  const imperial = skin === 'imperial';
  const cyber = skin === 'cyberpunk';
  // Future screens are see-through panes, so they get their own pair of materials.
  const panes = future ? paneMaterials(P.screenOn, P.screenOff) : null;

  for (const [cx, cz] of PODS) {
    for (const side of [-1, 1]) {
      for (const dx of [-0.78, 0.78]) {
        const dz = side * 0.45;
        const x = cx + dx;
        const z = cz + dz;

        const toCenter = -side;
        const mz = z + toCenter * 0.12;
        const seatZ = cz + side * 1.3;
        const rot = side < 0 ? 0 : Math.PI;
        const dir = { x: Math.sin(rot), z: Math.cos(rot) };
        let screen: THREE.Mesh;
        let top: THREE.Mesh;

        if (garage) {
          top = doorDesk(scene, x, z, side);
          // Mismatched secondhand monitors: a boxy one or a thin one, desk by desk.
          if (desks.length % 3 === 1) {
            box(0.04, 0.2, 0.04, '#2f3338', x, 0.86, mz, scene);
            box(0.66, 0.4, 0.04, '#2f3338', x, 1.12, mz + side * 0.02, scene);
            screen = box(0.6, 0.34, 0.01, P.screenOn, x, 1.12, mz + side * 0.045, scene, { glow: true, cast: false });
          } else {
            box(0.55, 0.45, 0.5, '#cfc8b4', x, 1.0, mz, scene);
            box(0.3, 0.06, 0.3, '#bdb6a0', x, 0.79, mz, scene);
            screen = box(0.42, 0.32, 0.02, P.screenOn, x, 1.02, mz + side * 0.26, scene, { glow: true, cast: false });
          }
          box(0.48, 0.03, 0.16, '#3e4248', x, 0.775, z + side * 0.25, scene);
          foldingChair(scene, x, seatZ, dir);
        } else if (panes) {
          top = box(1.5, 0.05, 0.82, '#f2f4f7', x, 0.725, z, scene);
          for (const lx of [-0.68, 0.68]) {
            for (const lz of [-0.34, 0.34]) box(0.04, 0.7, 0.04, '#2a2f3a', x + lx, 0.35, z + lz, scene);
          }
          box(1.4, 0.22, 0.03, '#a9c4d6', x, 0.86, cz + side * 0.02, scene, { cast: false });

          screen = floatingScreen(scene, x, mz, side, panes.on);
          box(0.5, 0.012, 0.15, '#e8eef5', x, 0.756, z + side * 0.25, scene);
          box(0.06, 0.015, 0.09, '#e8eef5', x + 0.34, 0.756, z + side * 0.25, scene);
          podChair(scene, x, seatZ, dir);
        } else if (scranton) {
          const outer = Math.sign(dx);
          top = bullpenDesk(scene, x, z, cz, side, outer);
          screen = flatMonitor(scene, x, mz, side, P.screenOn);
          keyboard(scene, x, z + side * 0.25);
          // One desk at the front, where the camera can see it, has had its stapler set in jello.
          if (desks.length === 14) jelloStapler(scene, x - outer * 0.48, z + side * 0.24);
          taskChair(scene, x, seatZ, dir);
        } else if (imperial) {
          // The screen stands against the spine, on the sitter's side of it, and looks up at them.
          top = consoleDesk(scene, x, z, cz, side, Math.sign(dx));
          screen = consoleScreen(scene, x, cz + side * 0.36, side, P.screenOn);
          controlPanel(scene, x, z + side * 0.22);
          swivelChair(scene, x, seatZ, dir);
        } else if (cyber) {
          // Lit in the neon of the pod's light: two pods magenta, two cyan.
          const glow = POD_NEON[lamps.length] as string;
          top = neonDesk(scene, x, z, cz, side, glow);
          screen = slimMonitor(scene, x, mz, side, P.screenOn, glow);
          rgbKeyboard(scene, x, z + side * 0.25, glow);
          gamingChair(scene, x, seatZ, dir, glow);
        } else {
          top = box(1.5, 0.08, 0.85, WOOD, x, 0.71, z, scene);
          box(0.06, 0.67, 0.8, DARKWOOD, x - 0.72, 0.335, z, scene);
          box(0.06, 0.67, 0.8, DARKWOOD, x + 0.72, 0.335, z, scene);
          box(1.4, 0.4, 0.05, DARKWOOD, x, 0.45, cz + side * 0.04, scene);

          box(0.55, 0.45, 0.5, '#d8cfb2', x, 1.0, mz, scene);
          box(0.3, 0.06, 0.3, '#c4bb9c', x, 0.78, mz, scene);
          screen = box(0.42, 0.32, 0.02, P.screenOn, x, 1.02, mz + side * 0.26, scene, {
            glow: true,
            cast: false,
          });
          box(0.48, 0.03, 0.16, '#e6dfc8', x, 0.765, z + side * 0.25, scene);

          officeChair(scene, x, seatZ, dir);
        }

        const lane = cz < 0 ? (side < 0 ? -6.2 : 0.25) : side < 0 ? 0.25 : 6.6;
        top.userData = { kind: 'desk', deskIndex: desks.length };
        hitTargets.push(top);
        desks.push({
          x,
          z: seatZ,
          rot,
          lane,
          screen,
          screenOn: panes?.on ?? mat(P.screenOn, true),
          screenOff: panes?.off ?? mat(P.screenOff),
        });
      }
    }

    // The garage and Scranton have no lamp on the desks; the light over each pod has no visible source.
    if (future) {
      box(0.2, 0.03, 0.2, '#2a2f3a', cx, 0.765, cz, scene);
      box(0.04, 0.5, 0.04, '#c9d1db', cx, 1.0, cz, scene);
      box(0.6, 0.05, 0.12, '#2a2f3a', cx, 1.27, cz, scene);
      const bar = box(0.56, 0.02, 0.1, '#e8f6ff', cx, 1.24, cz, scene, { glow: true, cast: false });
      shades.push({ mesh: bar, on: mat('#e8f6ff', true), off: mat('#6a7480') });
    } else if (imperial) {
      shades.push(spineLight(scene, cx, cz));
    } else if (cyber) {
      shades.push(podNeon(scene, cx, cz, POD_NEON[lamps.length] as string));
    } else if (!garage && !scranton) {
      box(0.24, 0.05, 0.24, '#3a2a20', cx, 0.77, cz, scene);
      box(0.05, 0.5, 0.05, '#3a2a20', cx, 1.0, cz, scene);
      const shade = box(0.42, 0.24, 0.42, '#ffcf4a', cx, 1.3, cz, scene, { glow: true });
      shades.push({ mesh: shade, on: mat('#ffcf4a', true), off: mat('#8a7440') });
    }
    const color = cyber ? (POD_NEON[lamps.length] as string) : future ? 0xbfe6ff : garage ? 0xffd08a : scranton ? 0xf4f6ff : imperial ? 0xdfe8ff : 0xffb54a;
    const pl = new THREE.PointLight(color, 0.7, 5.5, 2);
    pl.position.set(cx, 1.2, cz);
    scene.add(pl);
    lamps.push(pl);
    // A pod without a lamp to show still takes its place, so shades line up with lamps.
    if (shades.length < lamps.length) shades.push(null);
  }

  for (const d of desks) setScreen(d, false);
  return { desks, lamps, shades, hitTargets };
}

/** The office's desk chair, facing `dir`. */
export function officeChair(scene: THREE.Object3D, x: number, z: number, dir: { x: number; z: number }): void {
  box(0.5, 0.08, 0.5, '#3a3d4a', x, 0.44, z, scene);
  box(0.08, 0.4, 0.08, '#2a2c36', x, 0.22, z, scene);
  box(0.5, 0.06, 0.5, '#2a2c36', x, 0.04, z, scene);
  box(0.5, 0.55, 0.08, '#3a3d4a', x - dir.x * 0.25, 0.78, z - dir.z * 0.25, scene);
}

/** The same chair the other desks use, in whichever room style is showing. */
function receptionChair(scene: THREE.Object3D, skin: Skin, x: number, z: number, rot: number): void {
  const dir = { x: Math.sin(rot), z: Math.cos(rot) };
  if (skin === 'garage') {
    foldingChair(scene, x, z, dir);
    return;
  }
  if (skin === 'future') {
    podChair(scene, x, z, dir);
    return;
  }
  if (skin === 'scranton') {
    taskChair(scene, x, z, dir);
    return;
  }
  if (skin === 'imperial') {
    swivelChair(scene, x, z, dir);
    return;
  }
  if (skin === 'cyberpunk') {
    gamingChair(scene, x, z, dir, NEON.cyan);
    return;
  }
  officeChair(scene, x, z, dir);
}

/**
 * Pam's reception station by the front door, outside the sixteen hire desks.
 * An L: a counter facing the room, and a return on the door side, with her
 * chair in the crook.
 */
export function buildReception(scene: THREE.Object3D, skin: Skin, agentId: string, style?: RoomStyle): { desk: Desk; hitTargets: THREE.Mesh[] } {
  const future = skin === 'future';
  const garage = skin === 'garage';
  const scranton = skin === 'scranton';
  const imperial = skin === 'imperial';
  const cyber = skin === 'cyberpunk';
  const wood = future ? '#e9eef4' : garage ? '#8a6548' : scranton ? '#c4bdb0' : imperial ? '#25282e' : cyber ? '#2c2840' : WOOD;
  const trim = future ? '#91a9ba' : garage ? '#40444a' : scranton ? '#c8a573' : imperial ? '#5d636b' : cyber ? '#1d1a28' : DARKWOOD;
  // The counter runs left-right. The return comes forward on the door side.
  const counterX = RECEPTION_COUNTER.x;
  const counterZ = RECEPTION_COUNTER.z;
  const counter = box(2.3, 0.1, 0.7, wood, counterX, 0.76, counterZ, scene);
  box(2.2, 0.68, 0.1, trim, counterX, 0.38, counterZ - 0.28, scene);
  box(0.1, 0.68, 0.6, trim, counterX + 1.1, 0.38, counterZ, scene);
  const { x: returnX, z: returnZ } = RECEPTION_RETURN;
  const wing = box(0.7, 0.1, 1.15, wood, returnX, 0.76, returnZ, scene);
  box(0.1, 0.68, 1.05, trim, returnX - 0.28, 0.38, returnZ, scene);
  box(0.6, 0.68, 0.1, trim, returnX, 0.38, returnZ + 0.52, scene);
  // A desk phone with a dark handset makes this read as reception. Scranton's is dark gray, with a little
  // display; the Imperial deck has a comms unit instead, among the switches on its console top, and the
  // Cyberpunk loft a phone with a lit screen, among the neon along the counter.
  if (imperial) receptionConsole(scene, counterX, counterZ, returnX, returnZ);
  else if (cyber) receptionNeon(scene, counterX, counterZ, returnX, returnZ);
  else {
    box(0.42, 0.09, 0.3, scranton ? '#55585e' : '#e6ddca', counterX + 0.7, 0.86, counterZ, scene);
    box(0.46, 0.07, 0.1, scranton ? '#1d1e22' : '#34323b', counterX + 0.7, 0.94, counterZ, scene);
    if (scranton) box(0.14, 0.008, 0.07, '#b9c7b0', counterX + 0.66, 0.909, counterZ + 0.1, scene, { cast: false });
  }
  const seatX = -7.15;
  const seatZ = 6.0;
  const rot = Math.PI;
  receptionChair(scene, skin, seatX, seatZ, rot);
  // The counter is a little higher than a hire desk, so the computer sits up on it.
  const computer = receptionComputer(scene, skin, style?.palette ?? PALETTES[skin], seatX, counterZ, 0.06);
  const front = scranton ? receptionDressing(scene, counterX, counterZ, returnX, returnZ) : [];
  const hitTargets = [counter, wing, ...front];
  for (const m of hitTargets) m.userData = { agentId };
  const desk: Desk = {
    x: seatX,
    z: seatZ,
    rot,
    lane: 6.6,
    screen: computer.screen,
    screenOn: computer.screenOn,
    screenOff: computer.screenOff,
  };
  setScreen(desk, false);
  return { desk, hitTargets };
}

/** A monitor and keyboard in the room's style, facing the sitter (+z). */
function receptionComputer(
  scene: THREE.Object3D,
  skin: Skin,
  P: Palette,
  x: number,
  z: number,
  lift: number,
): { screen: THREE.Mesh; screenOn: THREE.Material; screenOff: THREE.Material } {
  const side = 1;
  const mz = z - 0.08;
  if (skin === 'future') {
    const panes = paneMaterials(P.screenOn, P.screenOff);
    const screen = floatingScreen(scene, x, mz, side, panes.on, lift);
    box(0.5, 0.012, 0.15, '#e8eef5', x, 0.756 + lift, z + 0.18, scene);
    box(0.06, 0.015, 0.09, '#e8eef5', x + 0.34, 0.756 + lift, z + 0.18, scene);
    return { screen, screenOn: panes.on, screenOff: panes.off };
  }
  if (skin === 'scranton') {
    const screen = flatMonitor(scene, x, mz, side, P.screenOn, lift);
    keyboard(scene, x, z + 0.2, lift);
    stickyNote(scene, x - 0.27, 1.32 + lift, mz + 0.038, '#ffe36e', 0.1);
    stickyNote(scene, x + 0.28, 1.0 + lift, mz + 0.038, '#ff9ccf', -0.15);
    return { screen, screenOn: mat(P.screenOn, true), screenOff: mat(P.screenOff) };
  }
  if (skin === 'imperial') {
    const screen = consoleScreen(scene, x, mz, side, P.screenOn, lift);
    controlPanel(scene, x, z + 0.2, lift);
    return { screen, screenOn: mat(P.screenOn, true), screenOff: mat(P.screenOff) };
  }
  if (skin === 'cyberpunk') {
    const screen = slimMonitor(scene, x, mz, side, P.screenOn, NEON.magenta, lift);
    rgbKeyboard(scene, x, z + 0.2, NEON.cyan, lift);
    return { screen, screenOn: mat(P.screenOn, true), screenOff: mat(P.screenOff) };
  }
  const garage = skin === 'garage';
  const body = garage ? '#cfc8b4' : '#d8cfb2';
  const stand = garage ? '#bdb6a0' : '#c4bb9c';
  const keys = garage ? '#3e4248' : '#e6dfc8';
  box(0.55, 0.45, 0.5, body, x, 1.0 + lift, mz, scene);
  box(0.3, 0.06, 0.3, stand, x, (garage ? 0.79 : 0.78) + lift, mz, scene);
  const screen = box(0.42, 0.32, 0.02, P.screenOn, x, 1.02 + lift, mz + side * 0.26, scene, { glow: true, cast: false });
  box(0.48, 0.03, 0.16, keys, x, (garage ? 0.775 : 0.765) + lift, z + 0.2, scene);
  return { screen, screenOn: mat(P.screenOn, true), screenOff: mat(P.screenOff) };
}

export function setScreen(desk: Desk, on: boolean): void {
  desk.screen.material = on ? desk.screenOn : desk.screenOff;
}

export function seatPlace(desk: Desk): Place {
  return { x: desk.x, z: desk.z, lane: desk.lane, face: desk.rot };
}

/**
 * Where someone stands at a sitter's desk, looking at the same screen: slot
 * 0, a reviewer's, just behind one shoulder; then a helper's behind the other
 * shoulder, and a row further back behind each, so four never overlap.
 */
const BESIDE: ReadonlyArray<{ side: number; back: number }> = [
  { side: 0.45, back: 0.55 },
  { side: -0.45, back: 0.55 },
  { side: 0.45, back: 1.2 },
  { side: -0.45, back: 1.2 },
];

export function besidePlace(desk: Desk, slot = 0): Place {
  const { side, back } = BESIDE[Math.min(Math.max(slot, 0), BESIDE.length - 1)]!;
  return {
    x: desk.x + side - Math.sin(desk.rot) * back,
    z: desk.z - Math.cos(desk.rot) * back,
    lane: desk.lane,
    face: desk.rot,
  };
}

/**
 * Manhattan route between two places along the three corridors, so workers
 * walk around the pods instead of straight through the furniture. Another
 * walker (the office cat) crosses between its lanes by its own `columns`.
 */
export function route(a: Place, b: Place, columns: readonly number[] = LANES_X): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  const P = (x: number, z: number): THREE.Vector2 => new THREE.Vector2(x, z);
  pts.push(P(a.x, a.lane));
  if (a.lane !== b.lane) {
    let best = columns[0] as number;
    let bs = 1e9;
    for (const lx of columns) {
      const s = Math.abs(a.x - lx) + Math.abs(b.x - lx);
      if (s < bs) {
        bs = s;
        best = lx;
      }
    }
    pts.push(P(best, a.lane), P(best, b.lane));
  }
  pts.push(P(b.x, b.lane), P(b.x, b.z));
  return pts;
}
