import * as THREE from 'three';
import { box, floorSlab, mat, onEveryWall, onWall, pick, rand, type Walls } from './boxkit.js';
import { surface } from './shading.js';
import {
  beanBag,
  BESIDE_CABINETS,
  blocks,
  coatStand,
  CORNERS,
  facing,
  hills,
  HUNG,
  loungeArea,
  meetingArea,
  paintedTexture,
  picture,
  placed,
  plant,
  rightCabinets,
  waitingArea,
  wallShelf,
  whiteboard,
  type Art,
  type Upholstery,
} from './lounge.js';
import type { Palette } from './skin.js';

/**
 * The garage startup: the same room and layout as the office, fitted out the
 * way a company starts. Concrete and cinderblock, a roll-up door where the
 * office has windows, a pegboard of tools, string lights, metal shelving, and
 * a workbench with the coffee.
 */

/** Sealed concrete with expansion joints and one oil stain nobody has cleaned up. */
export function garageFloor(scene: THREE.Object3D): void {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 320;
  const g = c.getContext('2d');
  if (g) {
    g.fillStyle = '#6a6c6e';
    g.fillRect(0, 0, 320, 320);
    for (let i = 0; i < 3250; i++) {
      const v = Math.floor(rand(-14, 14));
      g.fillStyle = `rgba(${98 + v},${100 + v},${103 + v},.55)`;
      g.fillRect(Math.random() * 320, Math.random() * 320, 2, 2);
    }
    // Joints every 4 m of floor.
    g.fillStyle = 'rgba(40,38,34,.45)';
    for (let x = 64; x < 320; x += 64) g.fillRect(x, 0, 2, 320);
    for (let y = 64; y < 320; y += 64) g.fillRect(0, y, 320, 2);
    const stain = g.createRadialGradient(118, 150, 2, 118, 150, 26);
    stain.addColorStop(0, 'rgba(30,28,26,.55)');
    stain.addColorStop(1, 'rgba(30,28,26,0)');
    g.fillStyle = stain;
    g.fillRect(80, 110, 80, 80);
  }
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  floorSlab(scene, tex, '#5f5d58');
}

/** Cinderblock faces over every wall, so the plain wall boxes read as block. */
export function cinderblock(walls: Walls): void {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const g = c.getContext('2d');
  if (g) {
    g.fillStyle = '#6c6f74';
    g.fillRect(0, 0, 256, 64);
    for (let row = 0; row < 4; row++) {
      const offset = row % 2 ? 16 : 0;
      for (let col = -1; col < 8; col++) {
        const v = Math.floor(rand(-6, 6));
        g.fillStyle = `rgb(${112 + v},${115 + v},${120 + v})`;
        g.fillRect(col * 32 + offset + 1, row * 16 + 1, 30, 14);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(10, 5);
  const block = surface({ map: tex });
  onEveryWall(walls, (wall) => {
    const face = new THREE.Mesh(new THREE.PlaneGeometry(20, 5), block);
    face.position.set(0, 2.5, -9.995);
    wall.add(face);
  });
}

/**
 * A roll-up door along the left wall where the office has its windows, shut,
 * with daylight leaking in under it and through its row of small panes.
 */
export function rollUpDoor(scene: THREE.Object3D): void {
  const z0 = -6.2;
  const z1 = 3.0;
  const len = z1 - z0;
  const mid = (z0 + z1) / 2;
  const top = 3.7;
  box(0.16, 0.22, len + 0.4, '#3e4248', -9.92, top + 0.11, mid, scene, { cast: false });
  for (const z of [z0 - 0.12, z1 + 0.12]) box(0.16, top, 0.14, '#3e4248', -9.92, top / 2, z, scene, { cast: false });
  const slats = 12;
  for (let k = 0; k < slats; k++) {
    const h = top / slats;
    const y = h / 2 + k * h;
    box(0.06, h - 0.03, len, k % 2 ? '#b9bcc0' : '#c4c7cb', -9.93, y, mid, scene, { cast: false });
    if (k === 8) {
      for (let p = 0; p < 6; p++) {
        box(0.02, h * 0.6, 0.9, '#ffe2a8', -9.9, y, z0 + 0.9 + p * 1.5, scene, { glow: true, cast: false });
      }
    }
  }
  box(0.05, 0.05, len - 0.4, '#3e4248', -9.88, 1.0, mid, scene, { cast: false });
  box(0.04, 0.025, len, '#ffd890', -9.88, 0.012, mid, scene, { glow: true, cast: false });

  const patch = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, len),
    new THREE.MeshBasicMaterial({
      color: 0xffcf80,
      transparent: true,
      opacity: 0.06,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  );
  patch.rotation.x = -Math.PI / 2;
  patch.position.set(-9.35, 0.01, mid);
  scene.add(patch);
}

/**
 * A pegboard of tools, drawn as on `onWall`'s group, under a hand-painted
 * board saying `sign`. The first hangs in the back wall where the office has
 * its window.
 */
export function pegboard(wall: THREE.Object3D, x: number, sign: string): void {
  const z = -9.96;
  box(1.9, 1.5, 0.05, '#c79a62', x, 2.35, z, wall, { cast: false });
  for (let i = 0; i < 9; i++) {
    for (let j = 0; j < 7; j++) {
      box(0.03, 0.03, 0.01, '#8a6436', x - 0.84 + i * 0.21, 1.73 + j * 0.2, z + 0.03, wall, { cast: false });
    }
  }
  const tool = (w: number, h: number, color: string, dx: number, y: number): void =>
    void box(w, h, 0.05, color, x + dx, y, z + 0.06, wall, { cast: false });
  // A hammer, a wrench, a saw, screwdrivers and a coil of cable.
  tool(0.05, 0.42, '#7a4a28', -0.7, 2.4);
  tool(0.2, 0.08, '#55595f', -0.7, 2.6);
  tool(0.05, 0.46, '#9aa0a8', -0.42, 2.38);
  tool(0.13, 0.08, '#9aa0a8', -0.42, 2.6);
  tool(0.5, 0.18, '#c4c7cb', 0.0, 2.6);
  tool(0.14, 0.12, '#2f6bd8', 0.31, 2.62);
  for (const [dx, color] of [[0.5, '#e23b3b'], [0.6, '#f2b632'], [0.7, '#2f8f5a']] as const) {
    tool(0.04, 0.14, color, dx, 2.55);
    tool(0.015, 0.16, '#c4c7cb', dx, 2.4);
  }
  tool(0.36, 0.36, '#e8762b', -0.15, 2.0);
  tool(0.2, 0.2, '#c79a62', -0.15, 2.0);

  const c = document.createElement('canvas');
  c.width = 128;
  c.height = 32;
  const g = c.getContext('2d');
  const painted = new THREE.CanvasTexture(c);
  const draw = (): void => {
    if (!g) return;
    g.fillStyle = '#efe6d2';
    g.fillRect(0, 0, 128, 32);
    g.fillStyle = '#c8553d';
    g.font = '700 22px Fredoka, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillText(sign, 64, 17);
    painted.needsUpdate = true;
  };
  draw();
  void document.fonts?.ready.then(draw);
  const board = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 0.38), surface({ map: painted }));
  board.position.set(x, 3.4, z + 0.03);
  wall.add(board);
}

/** Warm bulbs on a wire along the tops of the walls. */
export function stringLights(walls: Walls): void {
  const colors = ['#ffd27a', '#ffb35a', '#fff1c4', '#ff9d6b'];
  onEveryWall(walls, (wall) => {
    box(19.6, 0.015, 0.015, '#2a2620', 0, 4.55, -9.85, wall, { cast: false });
    for (let x = -9.4; x <= 9.6; x += 0.7) {
      const sag = 0.06 * Math.sin(((x + 9.4) / 0.7) * Math.PI);
      box(0.07, 0.1, 0.07, pick(colors), x, 4.47 - Math.abs(sag), -9.84, wall, { glow: true, cast: false });
    }
  });
}

/** Steel shelving with bins and boxes, where the office has bookshelves. */
export function utilityShelf(scene: THREE.Object3D, x: number, z: number, P: Palette, stocked = true): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  scene.add(g);
  for (const px of [-0.88, 0.88]) {
    for (const pz of [-0.24, 0.24]) box(0.05, 3.2, 0.05, P.shelfFrame, px, 1.6, pz, g);
  }
  for (let s = 0; s < 4; s++) {
    const y = 0.15 + s * 0.85;
    box(1.82, 0.05, 0.54, P.shelf, 0, y, 0, g);
    if (!stocked) continue;
    let bx = -0.82;
    while (bx < 0.7) {
      const w = rand(0.32, 0.55);
      if (bx + w > 0.84) break;
      const h = rand(0.28, 0.5);
      const color = pick(P.books);
      box(w - 0.03, h, 0.44, color, bx + w / 2, y + 0.025 + h / 2, 0, g, { cast: false });
      // A label on the front of every other one.
      if (Math.random() < 0.5) box(0.14, 0.07, 0.01, '#f4f1e8', bx + w / 2, y + 0.025 + h * 0.6, 0.225, g, { cast: false });
      bx += w;
    }
  }
}

/** A workbench with a vise, a drip coffee maker and mugs, where the office has its coffee table. */
export function workbench(scene: THREE.Object3D): void {
  const x = -9.5;
  const z = 0.25;
  box(0.86, 0.08, 1.5, '#a87a4a', x, 0.95, z, scene);
  for (const dz of [-0.66, 0.66]) {
    for (const dx of [-0.36, 0.36]) box(0.05, 0.91, 0.05, '#55595f', x + dx, 0.455, z + dz, scene);
  }
  box(0.78, 0.04, 1.4, '#55595f', x, 0.25, z, scene);
  box(0.5, 0.3, 0.4, '#3b6ea8', x - 0.05, 0.42, z - 0.35, scene);
  box(0.16, 0.12, 0.22, '#3e4248', x + 0.3, 1.05, z - 0.55, scene);
  box(0.06, 0.06, 0.3, '#9aa0a8', x + 0.38, 1.08, z - 0.55, scene, { cast: false });
  // The coffee maker, its pot, and two mugs.
  box(0.3, 0.42, 0.3, '#1e1e22', x - 0.15, 1.2, z + 0.15, scene);
  box(0.2, 0.16, 0.2, '#5a3a20', x - 0.05, 1.07, z + 0.15, scene);
  box(0.03, 0.03, 0.03, '#ff4a3a', x + 0.01, 1.36, z + 0.03, scene, { glow: true });
  box(0.13, 0.15, 0.13, '#f3ece0', x + 0.1, 1.06, z + 0.5, scene);
  box(0.13, 0.15, 0.13, '#e8762b', x - 0.15, 1.06, z + 0.62, scene);
}

/** A sawhorse under a top `d` deep, its legs splayed across it. */
function sawhorse(scene: THREE.Object3D, x: number, z: number, d: number): void {
  box(0.08, 0.06, d - 0.04, '#b8834a', x, 0.67, z, scene);
  for (const s of [-1, 1]) {
    const leg = box(0.05, 0.72, 0.05, '#b8834a', x, 0.33, z + s * (d / 2 - 0.11), scene);
    leg.rotation.x = -s * 0.18;
  }
}

/** A slab door on two sawhorses: the garage desk. Returns the top, which takes the clicks. */
export function doorDesk(scene: THREE.Object3D, x: number, z: number, side: number): THREE.Mesh {
  const top = box(1.5, 0.06, 0.82, '#d9c49a', x, 0.73, z, scene);
  box(0.06, 0.008, 0.06, '#b89a4a', x + 0.62, 0.764, z + side * 0.3, scene, { cast: false });
  for (const dx of [-0.58, 0.58]) sawhorse(scene, x + dx, z, 0.82);
  return top;
}

/** A folding chair facing the desk. */
export function foldingChair(scene: THREE.Object3D, x: number, z: number, dir: { x: number; z: number }): void {
  const color = '#4a5058';
  box(0.46, 0.04, 0.44, '#2f3338', x, 0.46, z, scene);
  for (const dx of [-0.2, 0.2]) {
    for (const dz of [-0.18, 0.18]) box(0.03, 0.46, 0.03, color, x + dx, 0.23, z + dz, scene);
  }
  box(0.46, 0.3, 0.04, '#2f3338', x - dir.x * 0.22, 0.8, z - dir.z * 0.22, scene);
  for (const dx of [-0.2, 0.2]) box(0.03, 0.42, 0.03, color, x + dx - dir.x * 0.22, 0.65, z - dir.z * 0.22, scene);
}

/* ---------- clutter: what makes it a garage and not an office ---------- */

/** Round shapes, made once and shared by every rebuild of the room, as box geometry is. */
const ROUND = {
  tyre: new THREE.TorusGeometry(0.27, 0.11, 8, 18),
  wheel: new THREE.TorusGeometry(0.33, 0.035, 6, 24),
  can: new THREE.CylinderGeometry(0.12, 0.12, 0.2, 14),
  label: new THREE.CylinderGeometry(0.123, 0.123, 0.1, 14),
  coil: new THREE.TorusGeometry(0.24, 0.035, 6, 20),
  reelEnd: new THREE.CylinderGeometry(0.46, 0.46, 0.05, 20),
  reelCore: new THREE.CylinderGeometry(0.2, 0.2, 0.34, 14),
};

/** Adds a mesh with shadows, for the round things boxes cannot make. */
function solid(geometry: THREE.BufferGeometry, color: string, parent: THREE.Object3D): THREE.Mesh {
  const m = new THREE.Mesh(geometry, mat(color));
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** A thin box from one point to another in a group's y-z plane: a tube of a bike frame. */
function strut(parent: THREE.Object3D, color: string, a: [number, number], b: [number, number], x = 0, t = 0.045): void {
  const dy = b[0] - a[0];
  const dz = b[1] - a[1];
  const m = box(t, Math.hypot(dy, dz), t, color, x, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, parent);
  m.rotation.x = Math.atan2(dz, dy);
}

/** A shovel, a rake and a push broom, leaning into the corner. */
export function gardenTools(scene: THREE.Object3D, x: number, z: number): void {
  const lean = (dx: number, tilt: number, head: (g: THREE.Group) => void): void => {
    const g = new THREE.Group();
    g.position.set(x + dx, 0, z);
    g.rotation.x = tilt;
    scene.add(g);
    box(0.045, 1.55, 0.045, '#b8834a', 0, 0.95, 0, g);
    head(g);
  };
  lean(-0.25, -0.16, (g) => {
    box(0.24, 0.3, 0.03, '#7a8088', 0, 0.12, 0.02, g);
    box(0.16, 0.04, 0.04, '#2f3338', 0, 1.74, 0, g);
  });
  lean(0.1, -0.12, (g) => {
    box(0.4, 0.04, 0.05, '#55595f', 0, 0.2, 0, g);
    for (let k = 0; k < 8; k++) box(0.02, 0.1, 0.02, '#55595f', -0.18 + k * 0.05, 0.13, 0.03, g, { cast: false });
  });
  lean(0.45, -0.1, (g) => {
    box(0.5, 0.08, 0.1, '#c8553d', 0, 0.2, 0, g);
    box(0.48, 0.12, 0.08, '#2f3338', 0, 0.1, 0, g);
  });
}

/** Three old tyres stacked, and a red gas can against them. */
export function tyresAndGas(scene: THREE.Object3D, x: number, z: number): void {
  const tyre = ROUND.tyre;
  for (let k = 0; k < 3; k++) {
    const t = solid(tyre, '#1e1e20', scene);
    t.rotation.x = Math.PI / 2;
    t.rotation.z = k * 0.4;
    t.position.set(x + (k === 2 ? 0.04 : 0), 0.11 + k * 0.22, z);
  }
  const gx = x + 0.55;
  const gz = z - 0.35;
  box(0.32, 0.36, 0.18, '#d12f2f', gx, 0.18, gz, scene);
  box(0.2, 0.05, 0.05, '#2f3338', gx - 0.02, 0.4, gz, scene, { cast: false });
  box(0.05, 0.12, 0.05, '#e0c040', gx + 0.12, 0.42, gz, scene, { cast: false });
}

/** A red rolling tool chest: drawers, chrome pulls, and a toolbox left on top. */
export function toolChest(scene: THREE.Object3D, x: number, z: number): void {
  box(0.95, 0.9, 0.5, '#c8323a', x, 0.53, z, scene);
  box(0.97, 0.05, 0.52, '#2f3338', x, 1.0, z, scene);
  for (let k = 0; k < 5; k++) {
    const y = 0.2 + k * 0.17;
    box(0.88, 0.012, 0.01, '#7a1c22', x, y + 0.075, z + 0.255, scene, { cast: false });
    box(0.5, 0.025, 0.02, '#c9cdd3', x, y, z + 0.26, scene, { cast: false });
  }
  for (const dx of [-0.4, 0.4]) {
    for (const dz of [-0.18, 0.18]) box(0.08, 0.08, 0.08, '#1e1e22', x + dx, 0.04, z + dz, scene);
  }
  box(0.5, 0.18, 0.24, '#e8762b', x - 0.15, 1.12, z, scene);
  box(0.3, 0.04, 0.04, '#2f3338', x - 0.15, 1.25, z, scene, { cast: false });
}

/** A bike on its kickstand, side-on along the room's depth. */
export function bicycle(scene: THREE.Object3D, x: number, z: number): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  g.rotation.z = 0.07;
  scene.add(g);
  const frame = '#2f6bd8';
  const wheel = ROUND.wheel;
  const rear: [number, number] = [0.36, -0.5];
  const front: [number, number] = [0.36, 0.52];
  for (const [y, wz] of [rear, front]) {
    const w = solid(wheel, '#1e1e20', g);
    w.rotation.y = Math.PI / 2;
    w.position.set(0, y, wz);
    box(0.03, 0.6, 0.01, '#9aa0a8', 0, y, wz, g, { cast: false });
    box(0.03, 0.01, 0.6, '#9aa0a8', 0, y, wz, g, { cast: false });
  }
  const pedals: [number, number] = [0.36, -0.08];
  const seat: [number, number] = [0.95, -0.25];
  const head: [number, number] = [0.92, 0.32];
  strut(g, frame, pedals, seat);
  strut(g, frame, seat, head);
  strut(g, frame, pedals, head);
  strut(g, frame, pedals, rear, 0.05, 0.03);
  strut(g, frame, seat, rear, 0.05, 0.03);
  strut(g, '#9aa0a8', head, front, 0, 0.04);
  strut(g, '#9aa0a8', head, [1.08, 0.28], 0, 0.04);
  box(0.46, 0.035, 0.035, '#1e1e22', 0, 1.09, 0.28, g, { cast: false });
  box(0.12, 0.05, 0.24, '#1e1e22', 0, 1.0, -0.27, g);
  box(0.1, 0.1, 0.1, '#55595f', 0, 0.36, -0.08, g, { cast: false });
  strut(g, '#55595f', [0.36, -0.12], [0.02, -0.22], 0.12, 0.025);
}

/** A few cans of paint, one with a drip down its side. */
export function paintCans(scene: THREE.Object3D, x: number, z: number): void {
  const can = ROUND.can;
  const at: Array<[number, number, number, string]> = [
    [0, 0.1, 0, '#c8553d'],
    [0.05, 0.1, 0.27, '#3b6ea8'],
    [0.02, 0.3, 0.13, '#efe6d2'],
  ];
  for (const [dx, y, dz, label] of at) {
    solid(can, '#9aa0a8', scene).position.set(x + dx, y, z + dz);
    const band = solid(ROUND.label, label, scene);
    band.position.set(x + dx, y, z + dz);
  }
  box(0.02, 0.08, 0.02, '#c8553d', x + 0.12, 0.13, z, scene, { cast: false });
}

/** A green garden hose coiled on a wall hook. */
export function hose(scene: THREE.Object3D, x: number, z: number): void {
  box(0.1, 0.06, 0.06, '#2f3338', x, 2.15, z, scene, { cast: false });
  const coil = ROUND.coil;
  for (let k = 0; k < 3; k++) {
    const t = solid(coil, k === 1 ? '#3a8a3a' : '#2f7a33', scene);
    t.rotation.y = Math.PI / 2;
    t.position.set(x + 0.03 + k * 0.035, 1.9 - k * 0.02, z + (k - 1) * 0.03);
  }
}

/* ---------- the front of the room ---------- */

/** The couch by reception, picked up off the kerb, and the lounge's. */
const OLD_COUCH: Upholstery = { frame: '#6b4f3a', seat: '#86664a', leg: '#2f3338' };
const GREEN_COUCH: Upholstery = { frame: '#4f6b3a', seat: '#5f7b48', leg: '#2f3338' };
/** Bean bags: their colour and the shade where they have been sat in. */
const ORANGE_BAG: [color: string, shade: string] = ['#e8762b', '#c45e1c'];
const BLUE_BAG: [color: string, shade: string] = ['#3b6ea8', '#2f5a8a'];
/** What the garage drinks. */
const CANS = ['#e23b3b', '#3b6ea8', '#f2b632', '#3e9a5c'];

/** A wooden cable reel on its end, for a table. */
function cableReel(scene: THREE.Object3D, x: number, z: number): void {
  solid(ROUND.reelEnd, '#b8834a', scene).position.set(x, 0.025, z);
  solid(ROUND.reelCore, '#8a6436', scene).position.set(x, 0.22, z);
  solid(ROUND.reelEnd, '#c8945a', scene).position.set(x, 0.415, z);
  box(0.07, 0.12, 0.07, CANS[0] as string, x + 0.15, 0.5, z - 0.1, scene);
}

/** Two pallets stacked for a coffee table. */
function palletTable(scene: THREE.Object3D, x: number, z: number): void {
  for (const y of [0, 0.2]) {
    for (const dz of [-0.32, 0, 0.32]) box(1.2, 0.08, 0.1, '#9a7448', x, y + 0.04, z + dz, scene);
    for (let k = 0; k < 6; k++) box(0.15, 0.03, 0.8, '#c49a64', x - 0.5 + k * 0.2, y + 0.095, z, scene);
  }
  CANS.slice(1).forEach((color, k) => box(0.07, 0.12, 0.07, color, x - 0.3 + k * 0.22, 0.37, z + (k % 2 ? 0.12 : -0.1), scene));
}

/** Two slab doors end to end on sawhorses, `w` by `d`: the garage's meeting table, with pizza and cans on it. */
function trestleTable(scene: THREE.Object3D, x: number, z: number, w: number, d: number): void {
  for (const s of [-1, 1]) box(w / 2 - 0.01, 0.06, d, '#d9c49a', x + (s * w) / 4, 0.73, z, scene);
  for (const dx of [-w / 2 + 0.3, 0, w / 2 - 0.3]) sawhorse(scene, x + dx, z, d);
  pizzaBoxes(scene, x + 0.9, 0.76, z, 1);
  CANS.forEach((color, k) => box(0.07, 0.12, 0.07, color, x - 1.6 + k * 1.0, 0.82, z + (k % 2 ? 0.3 : -0.3), scene));
}

/** `n` pizza boxes stacked, the top one a little askew. */
function pizzaBoxes(parent: THREE.Object3D, x: number, y: number, z: number, n: number): void {
  for (let k = 0; k < n; k++) {
    const top = k === n - 1;
    const lid = box(0.42, 0.05, 0.42, '#c8a46a', x, y + 0.025 + k * 0.052, z, parent);
    if (!top) continue;
    lid.rotation.y = 0.2;
    box(0.12, 0.006, 0.12, '#c8302a', x, y + 0.052 * k + 0.053, z, parent, { cast: false }).rotation.y = 0.2;
  }
}

/** A 3D printer standing on something at `y`: an open frame over its bed, a part half printed, and a spool on the side. */
function printer3d(parent: THREE.Object3D, x: number, y: number, z: number): void {
  box(0.5, 0.06, 0.46, '#2f3338', x, y + 0.03, z, parent);
  for (const dx of [-0.22, 0.22]) box(0.04, 0.5, 0.04, '#2f3338', x + dx, y + 0.31, z - 0.18, parent);
  box(0.48, 0.04, 0.04, '#2f3338', x, y + 0.54, z - 0.18, parent);
  box(0.1, 0.08, 0.1, '#55595f', x + 0.05, y + 0.42, z - 0.12, parent);
  box(0.36, 0.02, 0.32, '#3a3d44', x, y + 0.07, z, parent, { cast: false });
  box(0.12, 0.1, 0.12, '#e8762b', x + 0.04, y + 0.13, z + 0.02, parent);
  box(0.06, 0.2, 0.2, '#3b6ea8', x + 0.3, y + 0.26, z - 0.1, parent);
}

/** A red mini fridge for the drinks, facing `rot`, with stickers on its door and cans on top. */
function miniFridge(parent: THREE.Object3D, x: number, z: number, rot: number): void {
  const g = placed(parent, x, z, rot);
  box(0.5, 0.84, 0.5, '#c8323a', 0, 0.46, 0, g);
  for (const dx of [-0.2, 0.2]) box(0.06, 0.04, 0.4, '#1e1e22', dx, 0.02, 0, g, { cast: false });
  box(0.46, 0.015, 0.01, '#7a1c22', 0, 0.66, 0.255, g, { cast: false });
  box(0.03, 0.3, 0.03, '#c9cdd3', 0.18, 0.44, 0.27, g, { cast: false });
  box(0.12, 0.08, 0.01, '#f2b632', -0.1, 0.32, 0.256, g, { cast: false });
  box(0.08, 0.08, 0.01, '#3b6ea8', -0.12, 0.76, 0.256, g, { cast: false });
  CANS.slice(0, 2).forEach((color, k) => box(0.07, 0.12, 0.07, color, -0.12 + k * 0.14, 0.94, (k - 0.5) * 0.1, g));
}

/** A small window high in the wall, drawn as on `onWall`'s group: a steel frame round frosted glass with daylight behind it. */
function highWindow(wall: THREE.Object3D, x: number): void {
  box(1.5, 0.8, 0.1, '#3e4248', x, 3.6, -9.95, wall, { cast: false });
  box(1.36, 0.66, 0.04, '#f4e6c4', x, 3.6, -9.88, wall, { glow: true, cast: false });
  box(0.04, 0.66, 0.05, '#3e4248', x, 3.6, -9.86, wall, { cast: false });
  box(1.56, 0.06, 0.2, '#3e4248', x, 3.17, -9.9, wall, { cast: false });
}

/** A neon sign, drawn as on `onWall`'s group: `text` in glowing tube on a clear backing held off the wall. */
function neonSign(wall: THREE.Object3D, x: number, y: number, w: number, h: number, text: string, color: string): void {
  const tube = paintedTexture(w, h, 100, (g, pw, ph) => {
    g.clearRect(0, 0, pw, ph);
    g.font = `700 ${Math.round(ph * 0.62)}px Fredoka, sans-serif`;
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.shadowColor = color;
    g.shadowBlur = ph * 0.2;
    g.strokeStyle = color;
    g.lineWidth = Math.max(2, ph * 0.08);
    g.strokeText(text, pw / 2, ph * 0.54);
    g.shadowBlur = 0;
    g.strokeStyle = '#fff4fb';
    g.lineWidth = Math.max(1, ph * 0.025);
    g.strokeText(text, pw / 2, ph * 0.54);
  });
  const glow = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tube, transparent: true, depthWrite: false }));
  glow.position.set(x, y, -9.9);
  wall.add(glow);
  for (const sx of [-1, 1]) {
    for (const sy of [-1, 1]) box(0.03, 0.03, 0.08, '#9aa0a8', x + sx * (w / 2 - 0.08), y + sy * (h / 2 - 0.06), -9.96, wall, { cast: false });
  }
}

/** A dartboard on its backing board, with three darts in it. */
const dartboard: Art = (g, w, h) => {
  g.fillStyle = '#2b2c30';
  g.fillRect(0, 0, w, h);
  const cx = w / 2;
  const cy = h / 2;
  const r = Math.min(w, h) * 0.44;
  g.fillStyle = '#1e1e20';
  g.beginPath();
  g.arc(cx, cy, r, 0, Math.PI * 2);
  g.fill();
  for (let k = 0; k < 20; k++) {
    const a0 = (k / 20) * Math.PI * 2 - Math.PI / 20;
    const a1 = a0 + Math.PI / 10;
    const dark = k % 2 === 0;
    const band = (r0: number, r1: number, color: string): void => {
      g.fillStyle = color;
      g.beginPath();
      g.arc(cx, cy, r1, a0, a1);
      g.arc(cx, cy, r0, a1, a0, true);
      g.closePath();
      g.fill();
    };
    band(0, r * 0.84, dark ? '#1e1e20' : '#efe2c0');
    band(r * 0.76, r * 0.84, dark ? '#c8302a' : '#2f8f5a');
    band(r * 0.44, r * 0.51, dark ? '#c8302a' : '#2f8f5a');
  }
  g.fillStyle = '#2f8f5a';
  g.beginPath();
  g.arc(cx, cy, r * 0.1, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#c8302a';
  g.beginPath();
  g.arc(cx, cy, r * 0.045, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#f2b632';
  for (const [dx, dy] of [[0.2, -0.3], [-0.35, 0.1], [0.05, 0.42]] as const) g.fillRect(cx + dx * r, cy + dy * r - 1, r * 0.3, Math.max(2, r / 14));
};

/** A poster of a rocket lifting off, and the word under it. */
const liftoff: Art = (g, w, h) => {
  g.fillStyle = '#1d2a44';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#f6f4ee';
  for (let k = 0; k < 24; k++) {
    const s = Math.sin(k * 91.7) * 9871.3;
    const t = Math.sin(k * 37.3) * 5413.7;
    g.fillRect((s - Math.floor(s)) * w, (t - Math.floor(t)) * h * 0.7, 1, 1);
  }
  const cx = w / 2;
  const bw = w * 0.18;
  const nose = h * 0.12;
  const tail = h * 0.6;
  const tri = (points: Array<[number, number]>, color: string): void => {
    g.fillStyle = color;
    g.beginPath();
    points.forEach(([px, py], k) => (k ? g.lineTo(px, py) : g.moveTo(px, py)));
    g.closePath();
    g.fill();
  };
  tri([[cx - bw * 0.6, tail], [cx, tail + h * 0.2], [cx + bw * 0.6, tail]], '#ffb340');
  tri([[cx - bw * 0.3, tail], [cx, tail + h * 0.12], [cx + bw * 0.3, tail]], '#fff1a8');
  g.fillStyle = '#e8e4da';
  g.fillRect(cx - bw / 2, nose + bw, bw, tail - nose - bw);
  tri([[cx - bw / 2, nose + bw], [cx, nose], [cx + bw / 2, nose + bw]], '#e0302a');
  tri([[cx - bw / 2, tail - bw], [cx - bw, tail], [cx - bw / 2, tail]], '#e0302a');
  tri([[cx + bw / 2, tail - bw], [cx + bw, tail], [cx + bw / 2, tail]], '#e0302a');
  g.fillStyle = '#5ab0e8';
  g.beginPath();
  g.arc(cx, nose + bw * 1.9, bw * 0.24, 0, Math.PI * 2);
  g.fill();
  g.fillStyle = '#f2b632';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.font = `700 ${Math.round(h * 0.1)}px Fredoka, sans-serif`;
  g.fillText('LAUNCH', cx, h * 0.89);
};

/** The bike hung on two hooks, along the wall as on `onWall`'s group, its bottom at `y`. */
function hungBicycle(wall: THREE.Object3D, x: number, y: number): void {
  const holder = new THREE.Group();
  holder.position.set(x, y, -9.72);
  holder.rotation.y = Math.PI / 2;
  wall.add(holder);
  bicycle(holder, 0, 0);
  for (const dx of [-0.5, 0.52]) box(0.04, 0.12, 0.3, '#2f3338', x + dx, y + 0.75, -9.85, wall, { cast: false });
}

/**
 * The garage's front: an old couch by reception round a cable reel, a
 * meeting table of doors on sawhorses with pizza on it, and bean bags round
 * a pallet table in the corner. Pegboard, high windows, a dartboard and a
 * neon sign on the right wall; posters, the roadmap and a bike on the front.
 */
export function garageFront(scene: THREE.Object3D, walls: Walls, P: Palette): void {
  waitingArea(scene, {
    rug: ['#5a3a2a', '#7a5238'],
    sofa: OLD_COUCH,
    table: (x, z) => cableReel(scene, x, z),
    seat: (x, z, rot) => foldingChair(scene, x, z, facing(rot)),
  });
  meetingArea(scene, (x, z, w, d) => trestleTable(scene, x, z, w, d), foldingChair);
  loungeArea(scene, {
    rug: ['#3a4a5a', '#56677a'],
    sofa: GREEN_COUCH,
    table: (x, z) => palletTable(scene, x, z),
    seat: (x, z, rot) => beanBag(scene, x, z, rot, ...(rot > 0 ? ORANGE_BAG : BLUE_BAG)),
  });
  const { long, short } = rightCabinets(scene, '#55595f', '#a87a4a');
  pizzaBoxes(long, -0.55, 0.87, 0, 3);
  box(0.5, 0.18, 0.24, '#e8762b', 0.45, 0.96, 0, long);
  box(0.3, 0.04, 0.04, '#2f3338', 0.45, 1.09, 0, long, { cast: false });
  printer3d(short, 0.15, 0.87, 0);
  miniFridge(scene, BESIDE_CABINETS.x, BESIDE_CABINETS.z, BESIDE_CABINETS.rot);

  coatStand(walls.left, CORNERS.left.x, CORNERS.left.z, '#55595f', '#c8553d');
  plant(walls.front, CORNERS.front.x, CORNERS.front.z, 0.9, P);
  plant(walls.right, CORNERS.right.x, CORNERS.right.z, 0.8, P);

  const right = onWall(walls, 'right');
  const [overCabinet, ...windows] = HUNG.right.windows;
  pegboard(right, overCabinet, 'MOVE FAST');
  for (const x of windows) highWindow(right, x);
  picture(right, HUNG.right.overPerks, 2.9, 0.8, 0.8, '#3a2a1e', dartboard, 80);
  const [neon, shelf] = HUNG.right.overLounge;
  neonSign(right, neon, 3.0, 1.6, 0.5, 'DEPLOY', '#ff4fb8');
  wallShelf(right, shelf, 2.2, 1.6, '#a87a4a', ['#e8762b', '#3b6ea8', '#c8553d', '#f2b632', '#2f8f5a', '#9aa0a8']);

  const front = onWall(walls, 'front');
  const posters = [liftoff, blocks, hills];
  HUNG.front.overLounge.forEach((x, k) => picture(front, x, 2.4, 0.7, 0.95, '#2b2c30', posters[k] as Art, k ? 20 : 80));
  for (const x of HUNG.front.windows) highWindow(front, x);
  picture(front, HUNG.front.overTable, 2.3, 2.8, 1.4, '#55595f', whiteboard('#2b2c30', ['#ffe36e', '#ff9ccf', '#8fd3ff']), 40);
  hungBicycle(front, HUNG.front.overWaiting, 1.5);
}
