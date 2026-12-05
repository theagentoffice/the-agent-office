import * as THREE from 'three';
import { box, floorSlab, geo, mat, onWall, pick, rand, sharedSurface, WINDOWS, type Walls } from './boxkit.js';
import { surface } from './shading.js';
import {
  armchair,
  banner,
  coatStand,
  CORNERS,
  hills,
  HUNG,
  LONG_CABINET,
  loungeArea,
  meetingArea,
  meetingTable,
  picture,
  plant,
  sea,
  sideboard,
  waitingArea,
  wallClock,
  whiteboard,
  type Art,
  type Upholstery,
} from './lounge.js';
import { bugScreen, pixelScreen } from './screens.js';
import type { Palette } from './skin.js';
import { ROOM_CENTER } from './view.js';

/**
 * Dundar Muffin's Scranton branch: the same room and layout as the office,
 * fitted out like a regional paper company in the mid-2000s. Off-white walls
 * and gray carpet under fluorescent light, blinds at the windows, maple desks
 * with gray steel panels pushed together in fours, flat black monitors back to
 * back, cases of paper and banker's boxes stacked everywhere, a copier where
 * the office has its server rack, a break corner with a vending machine, a
 * water cooler and a kitchenette, and a reception counter covered in sticky
 * notes.
 */

const MAPLE = '#d2b07a';
const MAPLE_DARK = '#b8915c';
const STEEL = '#8e9095';
const STONE = '#c4bdb0';
const CHARCOAL = '#34353a';
const BLACK = '#232428';
const PAPER = '#f6f4ee';
const INK = '#1d2230';
const PRINT = '#2f5fa8';
/** Sticky notes: pink, yellow, purple and green. */
const NOTES = ['#ff9ccf', '#ffe36e', '#c9a6ff', '#d8f27a'];

/** Round shapes, made once and shared by every rebuild of the room, as box geometry is. */
const ROUND = {
  bottle: new THREE.CylinderGeometry(0.13, 0.13, 0.4, 16),
  neck: new THREE.CylinderGeometry(0.05, 0.05, 0.1, 12),
  lampFoot: new THREE.CylinderGeometry(0.15, 0.17, 0.03, 16),
  lampPole: new THREE.CylinderGeometry(0.018, 0.018, 1.72, 8),
  lampBowl: new THREE.CylinderGeometry(0.2, 0.07, 0.12, 16),
  lampLight: new THREE.CylinderGeometry(0.16, 0.16, 0.01, 16),
};

/** See-through materials, made once and kept when a room is thrown away. */
const WATER = sharedSurface({ color: '#8cc6ee', transparent: true, opacity: 0.6 });
const GLASS = sharedSurface({ color: '#e8f2f6', transparent: true, opacity: 0.4, side: THREE.DoubleSide });
const JELLO = sharedSurface({ color: '#ffd23a', transparent: true, opacity: 0.6 });

/** Adds a mesh with shadows, for the round things boxes cannot make. */
function solid(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** A canvas texture painted now, and again once the web fonts have loaded. */
function signTexture(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d');
  const tex = new THREE.CanvasTexture(c);
  const draw = (): void => {
    if (!g) return;
    paint(g);
    tex.needsUpdate = true;
  };
  draw();
  void document.fonts?.ready.then(draw);
  return tex;
}

/** Warm gray carpet tiles, flecked, each laid a quarter turn from the next. */
export function scrantonFloor(scene: THREE.Object3D): void {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 320;
  const g = c.getContext('2d');
  if (g) {
    for (let i = 0; i < 40; i++) {
      for (let j = 0; j < 40; j++) {
        const v = (i + j) % 2 === 0 ? 2 : -2;
        g.fillStyle = `rgb(${112 + v},${108 + v},${104 + v})`;
        g.fillRect(i * 8, j * 8, 8, 8);
      }
    }
    for (let k = 0; k < 11250; k++) {
      const v = Math.floor(rand(-22, 22));
      g.fillStyle = `rgba(${110 + v},${103 + v},${104 + v},.7)`;
      g.fillRect(Math.floor(rand(0, 320)), Math.floor(rand(0, 320)), 1, 1);
    }
    g.fillStyle = 'rgba(40,36,34,.07)';
    for (let x = 8; x < 320; x += 8) g.fillRect(x, 0, 1, 320);
    for (let y = 8; y < 320; y += 8) g.fillRect(0, y, 320, 1);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  floorSlab(scene, tex, '#55524e');
}

/** One window, drawn as on `onWall`'s group: an aluminium frame on an overcast sky, its blinds most of the way down. */
function blindWindow(wall: THREE.Object3D, x: number): void {
  const cy = 2.5;
  // Sizes are along the wall, up it, and through it; `out` is how far into the room a part stands.
  const part = (wide: number, h: number, thick: number, color: string, out: number, y: number, glow = false): void =>
    void box(wide, h, thick, color, x, y, -10 + out, wall, { glow, cast: false });
  part(1.6, 2.3, 0.12, '#b9b6ad', 0.04, cy);
  part(1.35, 2.0, 0.06, '#dfe7ec', 0.1, cy, true);
  part(1.42, 0.1, 0.08, '#e4dfd2', 0.17, cy + 0.95);
  for (let k = 0; k < 11; k++) part(1.36, 0.08, 0.03, '#ece8dc', 0.15, cy + 0.83 - k * 0.11);
  part(1.38, 0.04, 0.05, '#d8d2c2', 0.15, cy - 0.35);
  part(1.7, 0.06, 0.3, '#d6d1c6', 0.15, cy - 1.18);
}

/**
 * The office's windows along the left wall, with blinds instead of its warm
 * glow and shafts of sun. The back wall's window makes way for the company sign.
 */
export function blindWindows(walls: Walls): void {
  const left = onWall(walls, 'left');
  for (const x of WINDOWS.left) blindWindow(left, x);
}

/**
 * Two filing cabinets with open shelving on top, where the office has
 * bookshelves: binders and reams of copy paper once the repos are found, bare
 * shelves until then.
 */
export function filingShelf(scene: THREE.Object3D, x: number, z: number, P: Palette, stocked = true): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  scene.add(g);
  for (const dx of [-0.475, 0.475]) {
    box(0.9, 1.36, 0.6, '#d6d2c6', dx, 0.68, 0, g);
    for (let k = 0; k < 4; k++) {
      const y = 0.2 + k * 0.32;
      box(0.82, 0.28, 0.02, '#e0dcd0', dx, y, 0.305, g, { cast: false });
      box(0.24, 0.035, 0.03, '#8e897e', dx, y + 0.06, 0.32, g, { cast: false });
      box(0.14, 0.05, 0.01, PAPER, dx, y - 0.04, 0.318, g, { cast: false });
    }
  }
  box(1.9, 1.84, 0.04, P.shelfFrame, 0, 2.28, -0.27, g);
  for (const sx of [-0.93, 0.93]) box(0.06, 1.84, 0.5, P.shelfFrame, sx, 2.28, -0.03, g);
  box(1.92, 0.06, 0.5, P.shelfFrame, 0, 3.2, -0.03, g);
  for (const y of [1.98, 2.6]) box(1.8, 0.05, 0.46, P.shelf, 0, y, -0.03, g);
  if (!stocked) return;
  // What stands on the cabinet tops and on each shelf.
  for (const base of [1.36, 2.005, 2.625]) {
    let bx = -0.86;
    while (bx < 0.8) {
      if (bx < 0.48 && Math.random() < 0.22) {
        // A ream box of copy paper, sometimes two stacked, with its printed band.
        const stack = Math.random() < 0.5 ? 1 : 2;
        for (let k = 0; k < stack; k++) {
          const y = base + 0.1 + k * 0.205;
          box(0.32, 0.2, 0.4, PAPER, bx + 0.16, y, -0.03, g, { cast: false });
          box(0.33, 0.05, 0.41, PRINT, bx + 0.16, y + 0.02, -0.03, g, { cast: false });
        }
        bx += 0.35;
        continue;
      }
      const w = rand(0.06, 0.09);
      const h = rand(0.38, 0.46);
      box(w, h, 0.36, pick(P.books), bx + w / 2, base + h / 2, -0.03, g, { cast: false });
      box(w * 0.6, 0.07, 0.01, PAPER, bx + w / 2, base + h * 0.72, 0.155, g, { cast: false });
      bx += w + 0.008;
    }
  }
}

/** A snack machine, lit inside, its glass front turned to the room. */
export function vendingMachine(scene: THREE.Object3D, x: number, z: number): void {
  const front = z + 0.4;
  box(0.96, 1.9, 0.8, '#30343c', x, 0.95, z, scene);
  box(0.9, 0.14, 0.02, '#e04a3a', x, 1.78, front + 0.01, scene, { glow: true, cast: false });
  // Behind the glass: a lit back and five rows of snacks on their rails.
  const wx = x - 0.12;
  box(0.62, 1.2, 0.02, '#e9eef2', wx, 1.1, front + 0.005, scene, { glow: true, cast: false });
  const snacks = ['#e23b3b', '#f2b632', '#3b6ea8', '#e8762b', '#3e9a5c', '#7a5cc4', '#c8553d'];
  for (let r = 0; r < 5; r++) {
    const y = 0.6 + r * 0.23;
    box(0.6, 0.015, 0.04, '#9aa0a8', wx, y - 0.02, front + 0.03, scene, { cast: false });
    for (let c = 0; c < 4; c++) box(0.12, 0.15, 0.02, pick(snacks), wx - 0.225 + c * 0.15, y + 0.07, front + 0.03, scene, { cast: false });
  }
  // The price display, the keypad, the coin slot, and the flap the snack drops behind.
  const px = x + 0.36;
  box(0.2, 1.2, 0.02, '#8a9099', px, 1.1, front + 0.005, scene, { cast: false });
  box(0.14, 0.06, 0.01, '#5dff8a', px, 1.5, front + 0.02, scene, { glow: true, cast: false });
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) box(0.035, 0.035, 0.01, '#d9dce0', px - 0.045 + c * 0.045, 1.36 - r * 0.05, front + 0.02, scene, { cast: false });
  }
  box(0.03, 0.08, 0.01, '#1e1e22', px, 1.08, front + 0.02, scene, { cast: false });
  box(0.62, 0.2, 0.02, '#15171c', wx, 0.3, front + 0.01, scene, { cast: false });
}

/** A case of copy paper: white, printed in blue round its rims, with the logo on its side. */
function paperCase(parent: THREE.Object3D, x: number, y: number, z: number, turn: number): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = turn;
  parent.add(g);
  box(0.46, 0.28, 0.34, '#f2f1ec', 0, 0.14, 0, g);
  for (const rim of [0.025, 0.255]) box(0.47, 0.035, 0.35, PRINT, 0, rim, 0, g, { cast: false });
  box(0.2, 0.08, 0.01, PRINT, -0.08, 0.14, 0.175, g, { cast: false });
}

/** A white banker's box with its lid on, a hand hole and a printed label at the front. */
function bankersBox(parent: THREE.Object3D, x: number, y: number, z: number, turn: number): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = turn;
  parent.add(g);
  box(0.42, 0.25, 0.32, '#f4f3ef', 0, 0.125, 0, g);
  box(0.44, 0.05, 0.34, '#e6e4dd', 0, 0.245, 0, g);
  box(0.1, 0.03, 0.01, '#2b2c30', 0, 0.245, 0.171, g, { cast: false });
  box(0.16, 0.07, 0.01, '#2b2c30', 0, 0.11, 0.161, g, { cast: false });
}

/** A blue recycling bin, with the arrows printed on the side that faces the room. */
function recycleBin(parent: THREE.Object3D, x: number, z: number): void {
  box(0.32, 0.44, 0.3, '#3f78b8', x, 0.22, z, parent);
  box(0.26, 0.01, 0.24, '#24507e', x, 0.445, z, parent, { cast: false });
  box(0.01, 0.12, 0.12, '#f4f6f8', x + 0.165, 0.25, z, parent, { cast: false });
}

/**
 * Cases of copy paper stacked all over the room, as a paper company's office
 * has them: under the sign, against the walls, at the ends of the desks,
 * beside reception, and a delivery still on its pallet. At the end of one row
 * of desks, banker's boxes with the recycling bins lined up beside them. All
 * of it where no one walks.
 */
export function paperStacks(scene: THREE.Object3D): void {
  // Seeded, so rebuilding the room never reshuffles the stacks.
  let r = 7;
  const next = (): number => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647;
  };
  // Where each stack stands, how many cases across, how many high, and which way it is turned.
  const stacks: Array<[number, number, number, number, number]> = [
    [-2.3, -7.6, 2, 4, 0],
    [3.35, -7.5, 2, 3, 0],
    [-9.65, -1.6, 1, 2, Math.PI / 2],
    [-6.0, -2.7, 1, 3, 0.1],
    [1.25, -3.3, 1, 2, -0.1],
    [-5.65, 5.45, 2, 3, Math.PI / 2],
  ];
  for (const [x, z, across, high, turn] of stacks) {
    for (let level = 0; level < high; level++) {
      for (let k = 0; k < across; k++) {
        // The top of a stack is sometimes a case short.
        if (level > 0 && level === high - 1 && next() < 0.3) continue;
        const along = (k - (across - 1) / 2) * 0.48;
        const jx = (next() - 0.5) * 0.04;
        const jz = (next() - 0.5) * 0.04;
        paperCase(scene, x + along * Math.cos(turn) + jx, level * 0.285, z - along * Math.sin(turn) + jz, turn + (next() - 0.5) * 0.12);
      }
    }
  }

  // The pallet: three runners under five deck boards, then cases two across, three deep, three high.
  const px = 8.6;
  const pz = -1.0;
  for (const dz of [-0.45, 0, 0.45]) box(1.0, 0.07, 0.12, '#9a7448', px, 0.035, pz + dz, scene);
  for (let k = 0; k < 5; k++) box(0.16, 0.03, 1.04, '#c49a64', px - 0.4 + k * 0.2, 0.085, pz, scene);
  for (let level = 0; level < 3; level++) {
    for (const dx of [-0.24, 0.24]) {
      for (const dz of [-0.35, 0, 0.35]) {
        if (level === 2 && next() < 0.35) continue;
        paperCase(scene, px + dx, 0.1 + level * 0.285, pz + dz, (next() - 0.5) * 0.06);
      }
    }
  }

  for (let level = 0; level < 3; level++) {
    bankersBox(scene, 5.17 + (next() - 0.5) * 0.03, level * 0.27, 3.85, Math.PI / 2 + (next() - 0.5) * 0.08);
  }
  for (const z of [3.35, 3.0, 2.65]) recycleBin(scene, 5.17, z);
}

/** A black torchiere floor lamp, its bowl lit from inside. */
export function floorLamp(scene: THREE.Object3D, x: number, z: number): void {
  const black = mat('#1d1e22');
  solid(ROUND.lampFoot, black, scene).position.set(x, 0.015, z);
  solid(ROUND.lampPole, black, scene).position.set(x, 0.89, z);
  solid(ROUND.lampBowl, black, scene).position.set(x, 1.81, z);
  const light = new THREE.Mesh(ROUND.lampLight, mat('#e8d6a8', true));
  light.position.set(x, 1.872, z);
  scene.add(light);
}

/** The kitchenette: base cabinets, a coffee maker and its pot, a microwave, mugs, and cupboards over it on the wall. */
export function kitchenette(scene: THREE.Object3D): void {
  const x = -9.5;
  const z = 0.25;
  box(0.8, 0.88, 1.4, MAPLE, x, 0.44, z, scene);
  for (const dz of [-0.35, 0.35]) {
    box(0.01, 0.7, 0.64, MAPLE_DARK, x + 0.405, 0.46, z + dz, scene, { cast: false });
    box(0.03, 0.14, 0.03, '#d9d9d2', x + 0.42, 0.66, z + dz * 0.3, scene, { cast: false });
  }
  box(0.86, 0.05, 1.46, '#d9d4c6', x, 0.905, z, scene);
  box(0.36, 0.6, 1.4, MAPLE, -9.82, 2.05, z, scene);
  for (const dz of [-0.35, 0.35]) box(0.01, 0.52, 0.66, MAPLE_DARK, -9.635, 2.05, z + dz, scene, { cast: false });

  box(0.3, 0.4, 0.28, '#232428', x - 0.12, 1.13, z - 0.32, scene);
  box(0.2, 0.14, 0.2, '#5a3a20', x - 0.02, 1.0, z - 0.32, scene);
  box(0.03, 0.03, 0.03, '#ff4a3a', x + 0.04, 1.28, z - 0.45, scene, { glow: true });
  box(0.42, 0.26, 0.52, '#ecebe6', x - 0.12, 1.06, z + 0.36, scene);
  box(0.01, 0.17, 0.32, '#23262b', x + 0.095, 1.06, z + 0.3, scene, { cast: false });
  box(0.01, 0.17, 0.1, '#bdbab2', x + 0.095, 1.06, z + 0.55, scene, { cast: false });
  box(0.12, 0.13, 0.12, '#f3ece0', x + 0.24, 0.995, z + 0.02, scene);
  box(0.12, 0.13, 0.12, '#3b6ea8', x + 0.26, 0.995, z - 0.14, scene);
}

/** A water cooler with its blue bottle upside down on top, and a sleeve of paper cups. */
export function waterCooler(scene: THREE.Object3D, x: number, z: number): void {
  box(0.34, 0.96, 0.34, '#ecebe6', x, 0.48, z, scene);
  box(0.02, 0.24, 0.24, '#cfcbc2', x + 0.17, 0.84, z, scene, { cast: false });
  box(0.05, 0.04, 0.04, '#3a7fd8', x + 0.19, 0.9, z - 0.06, scene, { cast: false });
  box(0.05, 0.04, 0.04, '#d83a3a', x + 0.19, 0.9, z + 0.06, scene, { cast: false });
  box(0.08, 0.02, 0.22, '#9aa0a8', x + 0.2, 0.74, z, scene, { cast: false });
  box(0.07, 0.26, 0.07, PAPER, x + 0.08, 0.62, z + 0.2, scene, { cast: false });
  solid(ROUND.neck, WATER(), scene).position.set(x, 1.01, z);
  solid(ROUND.bottle, WATER(), scene).position.set(x, 1.26, z);
}

/**
 * Bug Blaster on a tube TV wheeled in on an AV cart, with a VCR and a games
 * console on the shelves under it, where the office has its arcade cabinet.
 */
export function tvCart(scene: THREE.Object3D): { hit: THREE.Mesh; draw: (t: number, playing: boolean) => void } {
  const x = -9.45;
  const z = -3.4;
  const steel = '#2f3238';
  for (const y of [0.16, 0.6, 1.04]) box(0.7, 0.04, 1.0, steel, x, y, z, scene);
  for (const dx of [-0.32, 0.32]) {
    for (const dz of [-0.47, 0.47]) {
      box(0.04, 0.98, 0.04, steel, x + dx, 0.57, z + dz, scene);
      box(0.07, 0.07, 0.07, '#151619', x + dx, 0.035, z + dz, scene, { cast: false });
    }
  }
  box(0.36, 0.08, 0.5, '#1e1f23', x - 0.04, 0.66, z - 0.1, scene);
  box(0.01, 0.025, 0.1, '#5dff8a', x + 0.145, 0.67, z, scene, { glow: true, cast: false });
  box(0.3, 0.09, 0.32, '#4a4e57', x - 0.05, 0.225, z + 0.22, scene);
  for (const dz of [-0.22, -0.02]) box(0.1, 0.03, 0.14, '#2a2c31', x + 0.15, 0.195, z + dz, scene, { cast: false });

  box(0.6, 0.6, 0.82, '#36373c', x - 0.04, 1.36, z, scene);
  box(0.02, 0.48, 0.68, '#111214', x + 0.265, 1.38, z, scene, { cast: false });
  const screen = bugScreen();
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.63, 0.42), new THREE.MeshBasicMaterial({ map: screen.tex }));
  glass.position.set(x + 0.28, 1.38, z);
  glass.rotation.y = Math.PI / 2;
  scene.add(glass);

  const hit = new THREE.Mesh(geo(0.8, 1.7, 1.1), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.set(x, 0.85, z);
  hit.userData.kind = 'arcade';
  scene.add(hit);

  return { hit, draw: screen.draw };
}

/** The sales territory map: the state in pastel counties, framed on the left wall. */
export function territoryMap(scene: THREE.Object3D, z: number): void {
  box(0.05, 1.08, 1.58, '#2b2c30', -9.975, 2.75, z, scene, { cast: false });
  const cols = 9;
  const rows = 6;
  // The same fraction for the same cell every time, so a repaint never recolors the map.
  const hash = (i: number, j: number, k: number): number => {
    const s = Math.sin(i * 127.1 + j * 311.7 + k * 74.7) * 43758.5453;
    return s - Math.floor(s);
  };
  const corner = (i: number, j: number): [number, number] => {
    const inner = i > 0 && j > 0 && i < cols && j < rows;
    return [4 + i * 20 + (inner ? (hash(i, j, 0) - 0.5) * 12 : 0), 6 + j * 19 + (inner ? (hash(i, j, 1) - 0.5) * 10 : 0)];
  };
  const colors = ['#f6d36b', '#f4a3b5', '#a8d8a0', '#9cc4f0', '#f5b27a', '#c9a8e8', '#e8e27a'];
  const tex = signTexture(192, 128, (g) => {
    g.fillStyle = '#f4f1e8';
    g.fillRect(0, 0, 192, 128);
    // Straight on three sides, ragged along the river on the right, with a notch at the top left.
    const outline = (): void => {
      g.beginPath();
      g.moveTo(14, 26);
      g.lineTo(30, 26);
      g.lineTo(30, 14);
      g.lineTo(160, 14);
      g.lineTo(170, 30);
      g.lineTo(163, 48);
      g.lineTo(174, 66);
      g.lineTo(166, 86);
      g.lineTo(176, 100);
      g.lineTo(166, 114);
      g.lineTo(14, 114);
      g.closePath();
    };
    g.save();
    outline();
    g.clip();
    g.strokeStyle = 'rgba(40,40,50,.5)';
    g.lineWidth = 1;
    for (let i = 0; i < cols; i++) {
      for (let j = 0; j < rows; j++) {
        g.beginPath();
        for (const [k, [px, py]] of [corner(i, j), corner(i + 1, j), corner(i + 1, j + 1), corner(i, j + 1)].entries()) {
          if (k === 0) g.moveTo(px, py);
          else g.lineTo(px, py);
        }
        g.closePath();
        g.fillStyle = colors[Math.floor(hash(i, j, 2) * colors.length)] as string;
        g.fill();
        g.stroke();
      }
    }
    g.restore();
    outline();
    g.strokeStyle = '#2b2c30';
    g.lineWidth = 2;
    g.stroke();
  });
  const face = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 1.0), surface({ map: tex }));
  face.position.set(-9.945, 2.75, z);
  face.rotation.y = Math.PI / 2;
  scene.add(face);
}

/** A small framed watercolor of the office building, hung on the left wall by reception. */
export function watercolor(scene: THREE.Object3D, z: number): void {
  box(0.04, 0.58, 0.76, '#6b4a2a', -9.98, 2.65, z, scene, { cast: false });
  const trees: Array<[number, number, number]> = [
    [14, 40, 6],
    [84, 38, 7],
    [90, 45, 5],
    [22, 46, 4],
  ];
  const tex = signTexture(96, 72, (g) => {
    g.fillStyle = '#f7f3ea';
    g.fillRect(0, 0, 96, 72);
    const sky = g.createLinearGradient(0, 10, 0, 40);
    sky.addColorStop(0, '#a9c6e0');
    sky.addColorStop(1, '#eef1ee');
    g.fillStyle = sky;
    g.fillRect(10, 10, 76, 30);
    g.fillStyle = '#a3bb7e';
    g.fillRect(10, 40, 76, 12);
    g.fillStyle = '#c4c0b8';
    g.fillRect(10, 52, 76, 10);
    // The building: long and low, a band of dark windows, the entrance at one end.
    g.fillStyle = '#b8a48e';
    g.fillRect(20, 26, 58, 18);
    g.fillStyle = '#8f7a66';
    g.fillRect(19, 24, 60, 3);
    g.fillStyle = '#56606a';
    for (let k = 0; k < 7; k++) g.fillRect(23 + k * 7.6, 31, 4.5, 6);
    g.fillStyle = '#6a5446';
    g.fillRect(66, 33, 8, 11);
    g.fillStyle = '#6f9450';
    for (const [cx, cy, r] of trees) {
      g.beginPath();
      g.arc(cx, cy, r, 0, Math.PI * 2);
      g.fill();
    }
  });
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.68, 0.51), surface({ map: tex }));
  face.position.set(-9.955, 2.65, z);
  face.rotation.y = Math.PI / 2;
  scene.add(face);
}

/** The wall clock over the kitchenette, keeping the real time. Returns the step that moves its hands. */
export function kitchenClock(walls: Walls): (t: number) => void {
  return wallClock(onWall(walls, 'left'), ROOM_CENTER.z - 0.25, 3.3, '#2a2b30', '#f6f4ee', '#2a2b30');
}

/** A lit EXIT sign over the door. */
export function exitSign(scene: THREE.Object3D, z: number): void {
  box(0.1, 0.24, 0.56, '#f2efe6', -9.95, 3.0, z, scene, { cast: false });
  const tex = signTexture(64, 24, (g) => {
    g.fillStyle = '#f2efe6';
    g.fillRect(0, 0, 64, 24);
    g.fillStyle = '#e0302a';
    g.font = '700 18px Fredoka, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText('EXIT', 32, 13);
  });
  const face = new THREE.Mesh(new THREE.PlaneGeometry(0.5, 0.19), new THREE.MeshBasicMaterial({ map: tex }));
  face.position.set(-9.895, 3.0, z);
  face.rotation.y = Math.PI / 2;
  scene.add(face);
}

/** The company sign, big on the back wall where the office has a window, over the copier. */
export function companySign(scene: THREE.Object3D): void {
  const x = -1.3;
  const y = 2.7;
  box(3.3, 1.3, 0.05, INK, x, y, -7.975, scene, { cast: false });
  const tex = signTexture(1024, 384, (g) => {
    g.fillStyle = '#f7f5ef';
    g.fillRect(0, 0, 1024, 384);
    g.fillStyle = INK;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    let size = 150;
    do {
      g.font = `700 ${size}px Fredoka, sans-serif`;
      size -= 4;
    } while (g.measureText('Dundar Muffin').width > 900 && size > 40);
    g.fillText('Dundar Muffin', 512, 164);
    g.fillRect(128, 262, 768, 6);
    g.font = '600 46px Fredoka, sans-serif';
    g.fillText('PAPER COMPANY, INC.', 512, 320);
  });
  const face = new THREE.Mesh(new THREE.PlaneGeometry(3.2, 1.2), surface({ map: tex }));
  face.position.set(x, y, -7.945);
  scene.add(face);
}

/**
 * The copier, where the office has its server rack: git and cloud work
 * happens here. While someone stands at it, a light sweeps under the lid, the
 * panel counts off the job, and pages slide out into the tray.
 */
export function copier(scene: THREE.Object3D, P: Palette): (t: number, busy: boolean) => void {
  const x = -0.2;
  const z = -7.5;
  const front = z + 0.35;
  // The paper drawers, the body, the glass, the lid, and the feeder on top with a page waiting.
  box(1.16, 0.04, 0.66, '#2f3136', x, 0.02, z, scene, { cast: false });
  box(1.2, 0.66, 0.7, P.rackTrim, x, 0.37, z, scene);
  for (const y of [0.26, 0.48]) box(1.16, 0.012, 0.01, P.rackPanel, x, y, front + 0.005, scene, { cast: false });
  for (const y of [0.2, 0.42, 0.64]) box(0.3, 0.035, 0.03, P.rackPanel, x, y, front + 0.015, scene, { cast: false });
  box(1.2, 0.32, 0.7, P.rackBody, x, 0.86, z, scene);
  box(1.22, 0.03, 0.72, '#3a3d44', x, 1.035, z, scene, { cast: false });
  box(1.12, 0.1, 0.64, P.rackBody, x, 1.1, z - 0.02, scene);
  box(0.7, 0.08, 0.4, P.rackBlank, x - 0.1, 1.19, z - 0.06, scene);
  box(0.5, 0.012, 0.32, PAPER, x - 0.12, 1.236, z - 0.06, scene, { cast: false });
  // The output tray on the side, with what has been copied so far.
  box(0.36, 0.02, 0.46, P.rackBlank, x - 0.78, 0.8, z, scene);
  box(0.28, 0.05, 0.34, PAPER, x - 0.78, 0.835, z, scene, { cast: false });

  const lcd = pixelScreen(48, 20);
  const panel = new THREE.Mesh(new THREE.PlaneGeometry(0.24, 0.1), new THREE.MeshBasicMaterial({ map: lcd.tex }));
  panel.position.set(x + 0.3, 0.9, front + 0.006);
  scene.add(panel);
  box(0.07, 0.05, 0.02, '#3ddc84', x + 0.5, 0.87, front + 0.01, scene, { glow: true, cast: false });
  box(0.03, 0.03, 0.02, '#5dff8a', x + 0.48, 0.95, front + 0.01, scene, { glow: true, cast: false });
  const lit = mat('#ffb340', true);
  const dark = mat('#4a3414');
  const busyLight = box(0.03, 0.03, 0.02, '#4a3414', x + 0.53, 0.95, front + 0.01, scene, { cast: false });

  // Under the lid, poking out at its front edge; hidden while the copier is idle.
  const scan = box(0.05, 0.012, 0.68, '#c8ffd8', x, 1.056, z, scene, { glow: true, cast: false });
  const sheet = box(0.28, 0.006, 0.34, '#ffffff', x - 0.6, 0.875, z, scene, { cast: false });
  scan.visible = false;
  sheet.visible = false;

  const drawPanel = (job: number | null): void => {
    const g = lcd.g;
    if (!g) return;
    g.fillStyle = P.term[0];
    g.fillRect(0, 0, 48, 20);
    g.fillStyle = P.term[1];
    if (job === null) {
      g.fillRect(4, 5, 7, 10);
      g.fillRect(15, 9, 20, 2);
    } else {
      g.fillRect(4, 4, 26, 2);
      g.fillRect(4, 11, Math.max(2, Math.round(40 * job)), 5);
    }
    lcd.tex.needsUpdate = true;
  };

  let shown = '';
  let blinking = false;
  return (t, busy) => {
    // A page about every second and a half, in a job that takes twelve.
    const page = (t / 1.5) % 1;
    const job = (t / 12) % 1;
    scan.visible = busy;
    sheet.visible = busy;
    if (busy) {
      scan.position.x = x - 0.05 + Math.sin(page * Math.PI * 2) * 0.45;
      sheet.position.x = x - 0.6 - 0.18 * page;
    }
    const blink = busy && Math.floor(t * 3) % 2 === 0;
    if (blink !== blinking) {
      blinking = blink;
      busyLight.material = blink ? lit : dark;
    }
    const key = busy ? String(Math.floor(job * 20)) : 'ready';
    if (key !== shown) {
      shown = key;
      drawPanel(busy ? job : null);
    }
  };
}

/**
 * A maple desk on a drawer pedestal with a gray steel panel at its inner end,
 * pushed up against the one facing it with a steel modesty panel between
 * them, and a phone and a stack of paper on top. `outer` is which end of the
 * pod the desk is at. Returns the top, which takes the clicks.
 */
export function bullpenDesk(scene: THREE.Object3D, x: number, z: number, cz: number, side: number, outer: number): THREE.Mesh {
  const top = box(1.5, 0.06, 0.85, MAPLE, x, 0.72, z, scene);
  box(0.44, 0.69, 0.78, MAPLE_DARK, x + outer * 0.5, 0.345, z, scene);
  for (const y of [0.26, 0.48]) box(0.4, 0.012, 0.01, '#8a6a40', x + outer * 0.5, y, z + side * 0.395, scene, { cast: false });
  box(0.05, 0.69, 0.78, STEEL, x - outer * 0.72, 0.345, z, scene);
  box(1.4, 0.4, 0.04, STEEL, x, 0.45, cz + side * 0.04, scene);
  box(0.22, 0.06, 0.2, BLACK, x + outer * 0.52, 0.78, z + side * 0.1, scene);
  box(0.07, 0.04, 0.2, '#1d1e22', x + outer * 0.6, 0.83, z + side * 0.1, scene, { cast: false });
  box(0.22, 0.04, 0.3, PAPER, x - outer * 0.5, 0.77, z - side * 0.06, scene, { cast: false });
  return top;
}

/** A flat black monitor on a stand, facing the sitter. Returns the screen. */
export function flatMonitor(scene: THREE.Object3D, x: number, mz: number, side: number, color: string, lift = 0): THREE.Mesh {
  box(0.26, 0.02, 0.2, '#1d1e22', x, 0.76 + lift, mz, scene);
  box(0.05, 0.24, 0.04, '#2a2b30', x, 0.88 + lift, mz - side * 0.03, scene);
  box(0.62, 0.42, 0.05, BLACK, x, 1.14 + lift, mz, scene);
  return box(0.56, 0.35, 0.01, color, x, 1.145 + lift, mz + side * 0.03, scene, { glow: true, cast: false });
}

/** A black keyboard in front of the monitor. */
export function keyboard(scene: THREE.Object3D, x: number, z: number, lift = 0): void {
  box(0.46, 0.025, 0.15, '#2b2c30', x, 0.762 + lift, z, scene);
}

/** A sticky note, flat against something that faces +z, set a little crooked. */
export function stickyNote(scene: THREE.Object3D, x: number, y: number, z: number, color: string, tilt: number): void {
  const note = box(0.075, 0.075, 0.004, color, x, y, z, scene, { cast: false });
  note.rotation.z = tilt;
}

/** A black task chair on a star base, facing the desk. */
export function taskChair(scene: THREE.Object3D, x: number, z: number, dir: { x: number; z: number }): void {
  box(0.5, 0.08, 0.48, '#2a2b30', x, 0.44, z, scene);
  box(0.06, 0.34, 0.06, '#5b5f66', x, 0.23, z, scene);
  box(0.56, 0.04, 0.08, '#1d1e22', x, 0.05, z, scene);
  box(0.08, 0.04, 0.56, '#1d1e22', x, 0.05, z, scene);
  box(0.48, 0.66, 0.08, '#2a2b30', x - dir.x * 0.25, 0.86, z - dir.z * 0.25, scene);
}

/** A stapler set in a mould of yellow jello, left on one desk. */
export function jelloStapler(scene: THREE.Object3D, x: number, z: number): void {
  box(0.18, 0.05, 0.06, '#2b2c30', x, 0.8, z, scene, { cast: false });
  const mould = new THREE.Mesh(geo(0.26, 0.14, 0.16), JELLO());
  mould.position.set(x, 0.82, z);
  scene.add(mould);
}

/**
 * Reception dressed as on the set, around the counter at (x, z) and its
 * return at (rx, rz): a raised top along the front for visitors to lean on,
 * its inside stuck all over with notes, a jar of candy up on it, and on the
 * desk a mug, a cup of pens, a box of tissues and a lamp. Returns the raised
 * top's meshes, which take clicks for whoever sits there.
 */
export function receptionDressing(scene: THREE.Object3D, x: number, z: number, rx: number, rz: number): THREE.Mesh[] {
  const panel = box(2.3, 1.12, 0.08, CHARCOAL, x, 0.56, z - 0.43, scene);
  const ledge = box(2.4, 0.05, 0.3, STONE, x, 1.145, z - 0.5, scene);
  for (let k = 0; k < 14; k++) {
    const nx = x - 1.05 + k * 0.155;
    // The monitor stands in front of the middle of the panel.
    if (Math.abs(nx - x) < 0.36) continue;
    stickyNote(scene, nx, 0.88 + ((k * 7) % 4) * 0.055, z - 0.386, NOTES[k % NOTES.length] as string, ((k % 3) - 1) * 0.14);
  }

  // To the right of the chair, where the sitter's head never hides it from the camera.
  const jx = x + 0.55;
  const jz = z - 0.5;
  const candy = ['#e23b3b', '#f2b632', '#3e9a5c', '#3b6ea8', '#e8762b', '#b8476e'];
  for (let k = 0; k < 12; k++) {
    const cx = jx - 0.05 + (k % 3) * 0.05;
    const cz = jz - 0.04 + (Math.floor(k / 3) % 2) * 0.08;
    box(0.04, 0.04, 0.04, candy[k % candy.length] as string, cx, 1.19 + Math.floor(k / 6) * 0.045, cz, scene, { cast: false });
  }
  const jar = new THREE.Mesh(geo(0.17, 0.16, 0.17), GLASS());
  jar.position.set(jx, 1.25, jz);
  scene.add(jar);
  box(0.18, 0.02, 0.18, '#e9e9e4', jx, 1.34, jz, scene, { cast: false });

  box(0.08, 0.1, 0.08, '#f2a9bb', x - 0.62, 0.86, z + 0.1, scene);
  box(0.08, 0.11, 0.08, '#2b2c30', x - 0.44, 0.865, z - 0.14, scene);
  for (const [dx, color] of [[-0.02, '#e23b3b'], [0.015, '#3b6ea8'], [0, '#f2b632']] as const) {
    box(0.012, 0.12, 0.012, color, x - 0.44 + dx, 0.95, z - 0.14 + dx, scene, { cast: false });
  }
  box(0.12, 0.11, 0.22, '#bfe3cf', x + 1.0, 0.865, z - 0.12, scene);
  box(0.05, 0.04, 0.06, '#ffffff', x + 1.0, 0.94, z - 0.12, scene, { cast: false });

  // A black desk lamp at the back of the return, its head reaching out over the desk.
  const lx = rx - 0.12;
  const lz = rz + 0.38;
  box(0.18, 0.025, 0.18, '#1d1e22', lx, 0.8225, lz, scene);
  box(0.025, 0.42, 0.025, '#1d1e22', lx, 1.04, lz, scene);
  box(0.3, 0.025, 0.025, '#1d1e22', lx + 0.14, 1.24, lz, scene);
  box(0.14, 0.1, 0.16, '#1d1e22', lx + 0.3, 1.2, lz, scene);
  return [panel, ledge];
}

/* ---------- the front of the room ---------- */

/** The waiting couch, in gray tweed. */
const TWEED: Upholstery = { frame: '#4a4f5a', seat: '#5d6372', leg: BLACK };
/** The break couch, in brown plaid. */
const PLAID: Upholstery = { frame: '#6e5a44', seat: '#8a7356', leg: '#3a3631' };

/** The conference table: maple on steel, a speakerphone in the middle, and a legal pad and pen at some of the places. */
function conferenceTable(scene: THREE.Object3D, x: number, z: number, w: number, d: number): void {
  meetingTable(scene, x, z, w, d, MAPLE, STEEL);
  box(0.34, 0.05, 0.3, '#3a3b40', x, 0.8, z, scene);
  for (const dx of [-0.08, 0, 0.08]) box(0.05, 0.012, 0.05, '#5b5f66', x + dx, 0.83, z + 0.08, scene, { cast: false });
  for (const [dx, side] of [[-1.5, -1], [0.5, -1], [-0.5, 1], [1.5, 1]] as const) {
    const pz = z + side * (d / 2 - 0.22);
    box(0.22, 0.012, 0.3, '#f2e27a', x + dx, 0.781, pz, scene, { cast: false });
    box(0.012, 0.012, 0.2, INK, x + dx + 0.16, 0.787, pz, scene, { cast: false });
  }
}

/** A fan of magazines on the waiting table. */
function magazines(scene: THREE.Object3D, x: number, z: number): void {
  ['#c8553d', '#3b6ea8', '#f2b632'].forEach((color, k) => {
    const cover = box(0.22, 0.01, 0.3, color, x + (k - 1) * 0.05, 0.456 + k * 0.011, z + (k - 1) * 0.12, scene, { cast: false });
    cover.rotation.y = (k - 1) * 0.3;
  });
}

/** A pink box of donuts open on the break table, half of them gone. */
function donuts(scene: THREE.Object3D, x: number, z: number): void {
  box(0.56, 0.08, 0.42, '#f2a9bb', x, 0.49, z, scene);
  box(0.52, 0.01, 0.38, '#f7f1e6', x, 0.535, z, scene, { cast: false });
  box(0.56, 0.42, 0.02, '#f2a9bb', x, 0.74, z - 0.22, scene);
  const icing = ['#7a4a28', '#f2a9bb', '#f6f4ee', '#e8a23a'];
  icing.forEach((color, k) => box(0.12, 0.05, 0.12, color, x - 0.17 + (k % 3) * 0.17, 0.56, z - 0.08 + Math.floor(k / 3) * 0.16, scene, { cast: false }));
}

/** Lateral files against the right wall, with letter trays and a row of binders on top. */
function lateralFiles(scene: THREE.Object3D): void {
  const { x, z, rot, len } = LONG_CABINET;
  const files = sideboard(scene, x, z, rot, len, '#d6d2c6', STONE);
  for (let k = 0; k < 3; k++) {
    box(0.34, 0.06, 0.26, '#2b2c30', -0.6, 0.905 + k * 0.08, 0, files);
    box(0.28, 0.02, 0.22, PAPER, -0.6, 0.94 + k * 0.08, 0, files, { cast: false });
  }
  ['#3b6ea8', '#c8553d', '#2b2c30', '#3e9a5c', '#f2b632'].forEach((color, k) => box(0.08, 0.3, 0.26, color, 0.3 + k * 0.09, 1.02, 0, files));
}

/** A motivational poster: rowers on a sunset lake, and the word under it in capitals. */
const teamwork: Art = (g, w, h) => {
  g.fillStyle = '#111215';
  g.fillRect(0, 0, w, h);
  const px = w * 0.1;
  const py = h * 0.08;
  const pw = w * 0.8;
  const ph = h * 0.56;
  const sky = g.createLinearGradient(0, py, 0, py + ph);
  sky.addColorStop(0, '#e8915a');
  sky.addColorStop(0.55, '#f6d8a0');
  sky.addColorStop(0.551, '#4f6f8f');
  sky.addColorStop(1, '#2a4560');
  g.fillStyle = sky;
  g.fillRect(px, py, pw, ph);
  g.fillStyle = '#16171a';
  g.fillRect(px + pw * 0.18, py + ph * 0.6, pw * 0.64, Math.max(2, ph * 0.035));
  for (let k = 0; k < 4; k++) {
    const rx = px + pw * (0.27 + k * 0.14);
    g.fillRect(rx, py + ph * 0.5, pw * 0.035, ph * 0.1);
    g.fillRect(rx - pw * 0.05, py + ph * 0.66, pw * 0.12, Math.max(1, ph * 0.012));
  }
  g.fillStyle = '#f2efe6';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `700 ${Math.round(h * 0.085)}px Fredoka, sans-serif`;
  g.fillText('TEAMWORK', w / 2, h * 0.75);
  g.fillStyle = '#8a8a86';
  const line = Math.max(1, Math.round(h / 90));
  g.fillRect(w * 0.18, h * 0.85, w * 0.64, line);
  g.fillRect(w * 0.26, h * 0.89, w * 0.48, line);
};

/** A cork board with notices and sticky notes pinned up on it, a little crooked. */
const corkboard: Art = (g, w, h) => {
  g.fillStyle = '#b4835a';
  g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(80,50,30,.25)';
  for (let k = 0; k < 160; k++) {
    const s = Math.sin(k * 12.9898) * 43758.5453;
    const t = Math.sin(k * 78.233) * 12345.6789;
    g.fillRect((s - Math.floor(s)) * w, (t - Math.floor(t)) * h, 2, 2);
  }
  // Where each sheet is, its size as fractions of the board, its colour and its tilt.
  const sheets: Array<[number, number, number, number, string, number]> = [
    [0.06, 0.1, 0.26, 0.5, PAPER, -0.05],
    [0.38, 0.08, 0.22, 0.32, '#ffe36e', 0.06],
    [0.68, 0.12, 0.26, 0.44, PAPER, 0.03],
    [0.1, 0.66, 0.2, 0.26, '#ff9ccf', 0.08],
    [0.38, 0.5, 0.26, 0.42, '#f4e6c8', -0.04],
    [0.72, 0.64, 0.2, 0.28, '#c9a6ff', -0.07],
  ];
  for (const [x, y, sw, sh, color, tilt] of sheets) {
    const W = sw * w;
    const H = sh * h;
    g.save();
    g.translate(x * w + W / 2, y * h + H / 2);
    g.rotate(tilt);
    g.fillStyle = color;
    g.fillRect(-W / 2, -H / 2, W, H);
    g.fillStyle = 'rgba(40,40,50,.45)';
    for (let r = 0; r < 4; r++) g.fillRect(-W / 2 + W * 0.12, -H / 2 + H * (0.22 + r * 0.17), W * (r % 2 ? 0.6 : 0.76), Math.max(1, H / 30));
    g.fillStyle = '#d8322a';
    g.beginPath();
    g.arc(0, -H / 2 + H * 0.07, Math.max(1.5, w / 80), 0, Math.PI * 2);
    g.fill();
    g.restore();
  }
};

/** A wall calendar: this month's photo over its grid of days, two of them ringed. */
const calendar: Art = (g, w, h) => {
  g.fillStyle = '#f7f5ef';
  g.fillRect(0, 0, w, h);
  g.save();
  g.beginPath();
  g.rect(w * 0.06, h * 0.05, w * 0.88, h * 0.4);
  g.clip();
  g.translate(w * 0.06, h * 0.05);
  hills(g, w * 0.88, h * 0.4);
  g.restore();
  g.fillStyle = '#c8302a';
  g.fillRect(w * 0.06, h * 0.48, w * 0.88, h * 0.06);
  const cw = (w * 0.88) / 7;
  const ch = (h * 0.38) / 5;
  g.fillStyle = 'rgba(40,40,50,.55)';
  for (let r = 0; r < 5; r++) {
    for (let c = 0; c < 7; c++) g.fillRect(w * 0.06 + c * cw + 1, h * 0.57 + r * ch + 1, Math.max(1, cw * 0.3), Math.max(1, ch * 0.22));
  }
  g.strokeStyle = '#d8322a';
  g.lineWidth = Math.max(1, w / 60);
  for (const [r, c] of [[1, 4], [3, 2]] as const) g.strokeRect(w * 0.06 + c * cw + 0.5, h * 0.57 + r * ch + 0.5, cw - 1, ch - 1);
};

/** A party banner, lettered by hand in bright marker. */
const birthday: Art = (g, w, h) => {
  g.fillStyle = '#f7f3e6';
  g.fillRect(0, 0, w, h);
  const ink = ['#e0302a', '#2f5fa8', '#3e9a5c', '#e8762b', '#9a4fc4'];
  g.font = `700 ${Math.round(h * 0.6)}px Fredoka, sans-serif`;
  g.textAlign = 'left';
  g.textBaseline = 'middle';
  const letters = [...'IT IS YOUR BIRTHDAY.'];
  const widths = letters.map((letter) => g.measureText(letter).width);
  const total = widths.reduce((a, b) => a + b, 0);
  const squeeze = Math.min(1, (w * 0.92) / total);
  g.save();
  g.translate((w - total * squeeze) / 2, h * 0.54);
  g.scale(squeeze, 1);
  let at = 0;
  letters.forEach((letter, k) => {
    g.fillStyle = ink[k % ink.length] as string;
    g.fillText(letter, at, (k % 2 ? -1 : 1) * h * 0.03);
    at += widths[k] as number;
  });
  g.restore();
};

/** Employee of the month: a portrait in a suit and tie, over a brass plate with the name on it. */
const employeeOfMonth: Art = (g, w, h) => {
  g.fillStyle = '#efe6cf';
  g.fillRect(0, 0, w, h);
  g.fillStyle = INK;
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `700 ${Math.round(h * 0.075)}px Fredoka, sans-serif`;
  g.fillText('EMPLOYEE', w / 2, h * 0.09);
  g.fillText('OF THE MONTH', w / 2, h * 0.17);
  const px = w * 0.18;
  const py = h * 0.24;
  const pw = w * 0.64;
  const ph = h * 0.52;
  g.fillStyle = '#7f9cc0';
  g.fillRect(px, py, pw, ph);
  g.save();
  g.beginPath();
  g.rect(px, py, pw, ph);
  g.clip();
  g.fillStyle = '#2b2f3a';
  g.beginPath();
  g.ellipse(w / 2, py + ph, pw * 0.42, ph * 0.36, 0, Math.PI, 0);
  g.fill();
  g.restore();
  g.fillStyle = '#f6f4ee';
  g.beginPath();
  g.moveTo(w / 2 - pw * 0.09, py + ph * 0.66);
  g.lineTo(w / 2 + pw * 0.09, py + ph * 0.66);
  g.lineTo(w / 2, py + ph * 0.92);
  g.closePath();
  g.fill();
  g.fillStyle = '#c8302a';
  g.fillRect(w / 2 - pw * 0.025, py + ph * 0.68, pw * 0.05, ph * 0.22);
  g.fillStyle = '#e8c4a0';
  g.beginPath();
  g.arc(w / 2, py + ph * 0.44, pw * 0.17, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#3a2a1e';
  g.beginPath();
  g.arc(w / 2, py + ph * 0.38, pw * 0.17, Math.PI, 0);
  g.fill();
  g.fillStyle = '#c9a227';
  g.fillRect(w * 0.2, h * 0.82, w * 0.6, h * 0.1);
  g.fillStyle = '#5a4510';
  g.fillRect(w * 0.28, h * 0.865, w * 0.44, Math.max(1, h / 80));
};

/**
 * Scranton's front: a couch by reception with magazines out, the conference
 * table, and a break couch with a box of donuts going under a birthday
 * banner. Blinds on the front and right walls, between notices, a whiteboard,
 * a motivational poster and the employee of the month.
 */
export function scrantonFront(scene: THREE.Object3D, walls: Walls, P: Palette): void {
  waitingArea(scene, { sofa: TWEED, table: [MAPLE, MAPLE_DARK], seat: (x, z, rot) => armchair(scene, x, z, rot, TWEED) });
  magazines(scene, -8.1, 9.9);
  meetingArea(scene, (x, z, w, d) => conferenceTable(scene, x, z, w, d), taskChair);
  loungeArea(scene, { sofa: PLAID, table: [MAPLE, MAPLE_DARK], seat: (x, z, rot) => armchair(scene, x, z, rot, PLAID) });
  donuts(scene, 7.0, 9.95);
  lateralFiles(scene);

  coatStand(walls.left, CORNERS.left.x, CORNERS.left.z, '#2b2c30', '#b8a07a');
  plant(walls.front, CORNERS.front.x, CORNERS.front.z, 0.9, P);
  plant(walls.right, CORNERS.right.x, CORNERS.right.z, 0.8, P);

  const right = onWall(walls, 'right');
  for (const x of HUNG.right.windows) blindWindow(right, x);
  picture(right, HUNG.right.overPerks, 3.0, 1.0, 1.3, '#1d1e22', teamwork, 100);
  const [board, month] = HUNG.right.overLounge;
  picture(right, board, 2.5, 1.5, 1.0, '#8a6a40', corkboard, 60);
  picture(right, month, 2.6, 0.7, 0.9, '#e6e2d6', calendar, 80);

  const front = onWall(walls, 'front');
  const [first, middle, last] = HUNG.front.overLounge;
  banner(front, middle, 3.9, 2.9, 0.42, '#c9a227', birthday, 100);
  picture(front, first, 2.3, 0.7, 0.85, '#6b4a2a', hills);
  picture(front, last, 2.3, 0.7, 0.85, '#6b4a2a', sea);
  for (const x of HUNG.front.windows) blindWindow(front, x);
  picture(front, HUNG.front.overTable, 2.3, 2.8, 1.4, '#c9cbcf', whiteboard(PRINT, NOTES), 40);
  picture(front, HUNG.front.overWaiting, 2.5, 1.0, 1.3, '#b8915c', employeeOfMonth, 100);
}
