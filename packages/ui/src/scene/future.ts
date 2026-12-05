import * as THREE from 'three';
import { box, geo, keep, mat, onWall, pick, rand, WINDOWS, type Walls } from './boxkit.js';
import { surface } from './shading.js';
import {
  armchair,
  BESIDE_CABINETS,
  blocks,
  CORNERS,
  dashboard,
  facing,
  HUNG,
  loungeArea,
  meetingArea,
  picture,
  placed,
  plant,
  printer,
  rightCabinets,
  sea,
  waitingArea,
  wallClock,
  wallScreen,
  wallShelf,
  type Art,
  type Upholstery,
} from './lounge.js';
import { pixelScreen } from './screens.js';
import type { Palette } from './skin.js';

/**
 * The future office's own fittings: the ticket board as a hologram, monitors
 * as floating panes, pod chairs, a robot arm that makes the coffee, and tall
 * windows onto a city at dusk.
 */

const CYAN = '#5ee7ff';

const ROUND = {
  puck: new THREE.CylinderGeometry(0.09, 0.11, 0.03, 16),
  emitter: new THREE.CylinderGeometry(0.3, 0.36, 0.08, 20),
  base: new THREE.CylinderGeometry(0.24, 0.26, 0.04, 18),
  column: new THREE.CylinderGeometry(0.04, 0.04, 0.4, 10),
  joint: new THREE.SphereGeometry(0.07, 12, 10),
  armBase: new THREE.CylinderGeometry(0.1, 0.12, 0.1, 16),
  cup: new THREE.CylinderGeometry(0.045, 0.035, 0.09, 12),
};

/** The hologram's panel and the beam that throws it, shared by every rebuild of the room. */
const HOLOGRAM = (() => {
  const top = 2.6 - 1.12 - 0.09;
  const shape = new THREE.Shape();
  shape.moveTo(-0.25, 0);
  shape.lineTo(0.25, 0);
  shape.lineTo(2.0, top);
  shape.lineTo(-2.0, top);
  shape.closePath();
  return { panel: new THREE.PlaneGeometry(4.0, 2.25), beam: new THREE.ShapeGeometry(shape) };
})();

/** Adds a round mesh with shadows. */
function solid(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** Light that adds to what is behind it: the stuff holograms are made of. */
function glowMaterial(opacity: number, map?: THREE.Texture): THREE.MeshBasicMaterial {
  return new THREE.MeshBasicMaterial({
    color: 0xffffff,
    ...(map ? { map } : { color: 0x5ee7ff }),
    transparent: true,
    opacity,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

/**
 * The ticket board as a hologram: a see-through panel floating off the wall,
 * thrown up by a projector on the floor. It holds still, since it is read.
 */
export function hologramBoard(scene: THREE.Object3D): {
  mesh: THREE.Mesh;
  redraw: (counts: { todo: number; doing: number; done: number }) => void;
} {
  const x = 4.9;
  const z = -7.62;
  const y = 2.6;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 300;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  // Tinted glass with bright lines rather than pure added light, which vanishes against the pale walls.
  const panelMat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, opacity: 0.92, depthWrite: false, side: THREE.DoubleSide });
  const mesh = new THREE.Mesh(HOLOGRAM.panel, panelMat);
  mesh.position.set(x, y, z);
  mesh.userData.kind = 'board';
  scene.add(mesh);

  // The projector, and a beam from it up to the panel's bottom edge.
  solid(ROUND.emitter, mat('#15171c'), scene).position.set(x, 0.04, z + 0.05);
  box(0.5, 0.012, 0.5, CYAN, x, 0.085, z + 0.05, scene, { glow: true, cast: false });
  const beamMat = glowMaterial(0.22);
  const beam = new THREE.Mesh(HOLOGRAM.beam, beamMat);
  beam.position.set(x, 0.09, z);
  scene.add(beam);

  const redraw = (counts: { todo: number; doing: number; done: number }): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, 512, 300);
    g.fillStyle = 'rgba(6,30,46,.78)';
    g.fillRect(0, 0, 512, 300);
    g.strokeStyle = 'rgba(94,231,255,.9)';
    g.lineWidth = 3;
    g.strokeRect(4, 4, 504, 292);
    g.fillStyle = '#c8f6ff';
    g.font = '700 30px Fredoka, sans-serif';
    g.fillText('Ticket board', 20, 42);
    const cols: Array<[string, number, string]> = [
      ['To do', counts.todo, 'rgba(255,207,90,.85)'],
      ['Doing', counts.doing, 'rgba(94,231,255,.85)'],
      ['Done', counts.done, 'rgba(109,255,176,.85)'],
    ];
    cols.forEach(([label, n, color], i) => {
      const cx0 = 20 + i * 164;
      g.fillStyle = '#9eeaff';
      g.font = '700 20px "Atkinson Hyperlegible", sans-serif';
      g.fillText(`${label}  ${n}`, cx0, 82);
      g.fillStyle = 'rgba(94,231,255,.5)';
      g.fillRect(cx0, 92, 150, 2);
      for (let k = 0; k < Math.min(n, 8); k++) {
        const cx = cx0 + (k % 2) * 76;
        const cy = 106 + Math.floor(k / 2) * 46;
        g.strokeStyle = color;
        g.lineWidth = 2;
        g.strokeRect(cx + 1, cy + 1, 66, 36);
        g.fillStyle = color.replace('.85', '.25');
        g.fillRect(cx, cy, 68, 38);
        g.fillStyle = color;
        g.fillRect(cx + 8, cy + 10, 44, 3);
        g.fillRect(cx + 8, cy + 20, 30, 3);
      }
    });
    // Scanlines, so it reads as projected light rather than a screen.
    g.fillStyle = 'rgba(94,231,255,.07)';
    for (let sy = 0; sy < 300; sy += 4) g.fillRect(0, sy, 512, 1);
    tex.needsUpdate = true;
  };

  return { mesh, redraw };
}

/** Materials for a floating screen, lit and dark. Made per room, shared by every desk in it. */
export function paneMaterials(on: string, off: string): { on: THREE.Material; off: THREE.Material } {
  return {
    on: surface({ color: on, emissive: on, emissiveIntensity: 0.9, transparent: true, opacity: 0.72, side: THREE.DoubleSide }),
    off: surface({ color: off, transparent: true, opacity: 0.45, side: THREE.DoubleSide }),
  };
}

/**
 * A monitor with no monitor: a thin pane of light floating over a projector
 * puck. Returns the pane, whose material the desk switches on and off.
 */
export function floatingScreen(scene: THREE.Object3D, x: number, mz: number, side: number, material: THREE.Material, lift = 0): THREE.Mesh {
  solid(ROUND.puck, mat('#15171c'), scene).position.set(x, 0.765 + lift, mz);
  box(0.12, 0.006, 0.12, CYAN, x, 0.782 + lift, mz, scene, { glow: true, cast: false });
  const pane = new THREE.Mesh(geo(0.76, 0.44, 0.008), material);
  pane.position.set(x, 1.13 + lift, mz + side * 0.03);
  pane.rotation.x = side * 0.08;
  scene.add(pane);
  // A bright top edge, so the pane has a shape even when it is dark.
  box(0.76, 0.012, 0.012, CYAN, x, 1.35 + lift, mz + side * 0.012, scene, { glow: true, cast: false });
  return pane;
}

/** A pod chair: a curved shell on one round foot, with a light along its rim. */
export function podChair(scene: THREE.Object3D, x: number, z: number, dir: { x: number; z: number }): void {
  solid(ROUND.base, mat('#2a2f3a'), scene).position.set(x, 0.02, z);
  solid(ROUND.column, mat('#c9d1db'), scene).position.set(x, 0.24, z);
  box(0.54, 0.08, 0.52, '#eef2f6', x, 0.47, z, scene);
  box(0.5, 0.03, 0.46, '#2f3a4a', x, 0.52, z, scene, { cast: false });
  const bx = x - dir.x * 0.25;
  const bz = z - dir.z * 0.25;
  box(0.56, 0.66, 0.07, '#eef2f6', bx, 0.82, bz, scene);
  // Wings round the sides, turned in, so the back reads as a shell.
  const across = { x: dir.z, z: -dir.x };
  for (const s of [-1, 1]) {
    const wing = box(0.07, 0.5, 0.26, '#eef2f6', x + across.x * s * 0.28 - dir.x * 0.12, 0.74, z + across.z * s * 0.28 - dir.z * 0.12, scene);
    wing.rotation.y = Math.atan2(dir.x, dir.z);
  }
  box(0.5, 0.025, 0.04, CYAN, bx + dir.x * 0.04, 1.15, bz + dir.z * 0.04, scene, { glow: true, cast: false });
}

/**
 * The coffee counter with a robot arm on it. It sways a little while waiting,
 * and while someone stands at the counter it reaches for a cup, carries it to
 * the machine and back.
 */
export function robotBarista(scene: THREE.Object3D): (t: number, busy: boolean) => void {
  const x = -9.5;
  const z = 0.25;
  box(0.8, 0.95, 1.4, '#eef2f6', x, 0.475, z, scene);
  box(0.86, 0.04, 1.46, '#15171c', x, 0.97, z, scene);
  box(0.02, 0.02, 1.3, CYAN, x + 0.41, 0.9, z, scene, { glow: true, cast: false });
  // The machine, at the back end of the counter.
  box(0.4, 0.5, 0.36, '#c9d1db', x - 0.1, 1.24, z - 0.45, scene);
  box(0.03, 0.3, 0.26, '#15171c', x + 0.115, 1.27, z - 0.45, scene, { cast: false });
  box(0.12, 0.04, 0.12, '#9aa8b8', x + 0.16, 1.03, z - 0.45, scene, { cast: false });
  box(0.03, 0.05, 0.05, CYAN, x + 0.13, 1.44, z - 0.45, scene, { glow: true, cast: false });
  // Cups waiting at the front end.
  for (const [dz, color] of [[0.5, '#f4f6f8'], [0.6, '#2f3a4a']] as const) {
    solid(ROUND.cup, mat(color), scene).position.set(x - 0.2, 1.035, z + dz);
  }

  // The arm: a turning base, a shoulder, an elbow, and a gripper holding a cup.
  const white = mat('#f4f6f8');
  const joint = mat('#2a2f3a');
  const base = new THREE.Group();
  base.position.set(x + 0.05, 0.99, z + 0.12);
  scene.add(base);
  solid(ROUND.armBase, joint, base).position.y = 0.05;
  const shoulder = new THREE.Group();
  shoulder.position.y = 0.12;
  base.add(shoulder);
  solid(ROUND.joint, joint, shoulder);
  box(0.08, 0.38, 0.08, '#f4f6f8', 0, 0.19, 0, shoulder);
  const elbow = new THREE.Group();
  elbow.position.y = 0.38;
  shoulder.add(elbow);
  solid(ROUND.joint, joint, elbow);
  box(0.07, 0.32, 0.07, '#f4f6f8', 0, 0.16, 0, elbow);
  const wrist = new THREE.Group();
  wrist.position.y = 0.32;
  elbow.add(wrist);
  box(0.12, 0.05, 0.05, '#2a2f3a', 0, 0.02, 0, wrist);
  box(0.06, 0.012, 0.06, CYAN, 0, 0.05, 0, wrist, { glow: true, cast: false });
  const held = solid(ROUND.cup, white, wrist);
  held.position.set(0, -0.06, 0);

  let busyFor = 0;
  let last = 0;
  return (t: number, busy: boolean): void => {
    const dt = Math.min(0.1, Math.max(0, t - last));
    last = t;
    busyFor = busy ? busyFor + dt : 0;
    if (busy) {
      // Reach to the cups, swing round to the machine, pour, hand it over: a four-second loop.
      const phase = (busyFor % 4) / 4;
      const swing = Math.sin(phase * Math.PI * 2);
      base.rotation.y = 0.9 * swing;
      shoulder.rotation.z = -0.5 + 0.25 * Math.sin(phase * Math.PI * 4);
      elbow.rotation.z = 1.2 + 0.3 * Math.cos(phase * Math.PI * 4);
      wrist.rotation.z = -0.7 + 0.2 * swing;
    } else {
      // Waiting: folded up, swaying gently.
      base.rotation.y = 0.15 * Math.sin(t * 0.6);
      shoulder.rotation.z = -0.25 + 0.04 * Math.sin(t * 0.9);
      elbow.rotation.z = 1.5 + 0.05 * Math.sin(t * 1.1);
      wrist.rotation.z = -1.2;
    }
    held.visible = busy;
  };
}

/**
 * A tall wall display where the office has a bookshelf: dashboards in light,
 * a chart, a gauge, a map of nodes and a column of code. Two of them, each
 * showing something different. They hold still, like the hologram.
 */
export function dataWall(scene: THREE.Object3D, x: number, z: number, which: number, stocked = true): void {
  const w = 1.9;
  const h = 3.0;
  box(w + 0.12, h + 0.12, 0.06, '#15171c', x, h / 2 + 0.3, z, scene, { cast: false });
  box(w + 0.12, 0.02, 0.02, CYAN, x, 0.25, z + 0.04, scene, { glow: true, cast: false });

  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 404;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ map: tex }));
  screen.position.set(x, h / 2 + 0.3, z + 0.035);
  scene.add(screen);

  const g = c.getContext('2d');
  if (!g) return;
  if (!stocked) {
    // Nothing to show until the office has found some code.
    g.fillStyle = '#060c16';
    g.fillRect(0, 0, 256, 404);
    g.fillStyle = 'rgba(94,231,255,.45)';
    g.font = '700 18px "Atkinson Hyperlegible", sans-serif';
    g.textAlign = 'center';
    g.fillText('NO DATA', 128, 206);
    tex.needsUpdate = true;
    return;
  }
  let r = 7 + which * 31;
  const next = (): number => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647;
  };
  const accent = which === 0 ? '#5ee7ff' : '#b18cff';
  const second = which === 0 ? '#6dffb0' : '#ff7ab6';
  g.fillStyle = '#081322';
  g.fillRect(0, 0, 256, 404);
  const panel = (px: number, py: number, pw: number, ph: number, title: string): void => {
    g.fillStyle = 'rgba(94,231,255,.06)';
    g.fillRect(px, py, pw, ph);
    g.strokeStyle = 'rgba(94,231,255,.35)';
    g.lineWidth = 1;
    g.strokeRect(px + 0.5, py + 0.5, pw - 1, ph - 1);
    g.fillStyle = 'rgba(200,240,255,.75)';
    g.font = '700 10px "Atkinson Hyperlegible", sans-serif';
    g.fillText(title, px + 6, py + 13);
  };

  // A header strip.
  g.fillStyle = accent;
  g.fillRect(10, 10, 60, 6);
  g.fillStyle = 'rgba(200,240,255,.35)';
  g.fillRect(78, 10, 100, 6);

  // A line chart.
  panel(10, 26, 236, 96, which === 0 ? 'Throughput' : 'Latency');
  g.strokeStyle = accent;
  g.lineWidth = 2;
  g.beginPath();
  let y = 90;
  for (let i = 0; i <= 22; i++) {
    y = Math.max(46, Math.min(112, y + (next() - 0.5) * 22));
    const px = 18 + i * 10;
    if (i === 0) g.moveTo(px, y);
    else g.lineTo(px, y);
  }
  g.stroke();

  // Bars and a ring gauge, side by side.
  panel(10, 130, 116, 96, 'Load');
  for (let i = 0; i < 8; i++) {
    const bh = 14 + next() * 56;
    g.fillStyle = i % 3 === 0 ? second : accent;
    g.fillRect(20 + i * 13, 216 - bh, 8, bh);
  }
  panel(130, 130, 116, 96, 'Health');
  const share = 0.55 + next() * 0.35;
  g.lineWidth = 9;
  g.strokeStyle = 'rgba(94,231,255,.15)';
  g.beginPath();
  g.arc(188, 184, 28, 0, Math.PI * 2);
  g.stroke();
  g.strokeStyle = second;
  g.beginPath();
  g.arc(188, 184, 28, -Math.PI / 2, -Math.PI / 2 + share * Math.PI * 2);
  g.stroke();
  g.fillStyle = '#e8f6ff';
  g.font = '700 14px "Atkinson Hyperlegible", sans-serif';
  g.textAlign = 'center';
  g.fillText(`${Math.round(share * 100)}%`, 188, 189);
  g.textAlign = 'left';

  // A map of nodes, or a column of code.
  panel(10, 234, 236, 160, which === 0 ? 'Cluster' : 'Deploy log');
  if (which === 0) {
    const nodes = Array.from({ length: 9 }, () => [26 + next() * 204, 256 + next() * 128] as const);
    g.strokeStyle = 'rgba(94,231,255,.35)';
    g.lineWidth = 1;
    nodes.forEach(([ax, ay], i) => {
      const [bx, by] = nodes[(i + 1 + Math.floor(next() * 3)) % nodes.length] as readonly [number, number];
      g.beginPath();
      g.moveTo(ax, ay);
      g.lineTo(bx, by);
      g.stroke();
    });
    for (const [nx, ny] of nodes) {
      g.fillStyle = next() < 0.25 ? second : accent;
      g.beginPath();
      g.arc(nx, ny, 4, 0, Math.PI * 2);
      g.fill();
    }
  } else {
    for (let i = 0; i < 13; i++) {
      const indent = Math.floor(next() * 3) * 10;
      g.fillStyle = i % 4 === 3 ? second : `rgba(200,240,255,${0.35 + next() * 0.4})`;
      g.fillRect(18 + indent, 254 + i * 11, 40 + next() * 150 - indent, 4);
    }
  }
  tex.needsUpdate = true;
}

/* ---------- windows ---------- */

/** A city at dusk, shared by every pane of the future office's tall windows. */
function skyline(): THREE.CanvasTexture {
  const screen = pixelScreen(64, 96);
  const g = screen.g;
  if (g) {
    const sky = g.createLinearGradient(0, 0, 0, 96);
    sky.addColorStop(0, '#2b3f7a');
    sky.addColorStop(0.6, '#7a8fd0');
    sky.addColorStop(1, '#f2b8a0');
    g.fillStyle = sky;
    g.fillRect(0, 0, 64, 96);
    let bx = 0;
    while (bx < 64) {
      const w = Math.floor(rand(6, 12));
      const h = Math.floor(rand(26, 62));
      g.fillStyle = pick(['#1a2240', '#222b4d', '#151c36']);
      g.fillRect(bx, 96 - h, w - 1, h);
      g.fillStyle = 'rgba(255,220,150,.75)';
      for (let wy = 96 - h + 3; wy < 94; wy += 4) {
        for (let wx = bx + 1; wx < bx + w - 2; wx += 3) if (Math.random() < 0.35) g.fillRect(wx, wy, 1, 2);
      }
      bx += w;
    }
  }
  return screen.tex;
}

/** One tall window onto the city, drawn as on `onWall`'s group. */
function skyWindow(wall: THREE.Object3D, x: number, view: THREE.Material): void {
  box(1.7, 3.3, 0.08, '#252a34', x, 2.45, -9.97, wall, { cast: false });
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 3.0), view);
  pane.position.set(x, 2.45, -9.92);
  wall.add(pane);
  box(0.03, 3.0, 0.04, '#252a34', x, 2.45, -9.9, wall, { cast: false });
  box(1.5, 0.03, 0.04, '#252a34', x, 1.6, -9.9, wall, { cast: false });
}

/**
 * The future office's windows, where the office has its warm ones. No beams
 * of daylight through these: the future office is lit from its ceiling.
 */
export function futureWindows(walls: Walls): void {
  const view = new THREE.MeshBasicMaterial({ map: skyline() });
  const left = onWall(walls, 'left');
  for (const x of WINDOWS.left) skyWindow(left, x, view);
  skyWindow(onWall(walls, 'back'), WINDOWS.back, view);
}

/* ---------- the front of the room ---------- */

/** The white sofas, one with graphite cushions and one with slate, and the lounge's violet chairs. */
const GRAPHITE: Upholstery = { frame: '#eef2f6', seat: '#2f3a4a', leg: '#2a2f3a' };
const SLATE: Upholstery = { frame: '#eef2f6', seat: '#5b6b80', leg: '#2a2f3a' };
const VIOLET: Upholstery = { frame: '#eef2f6', seat: '#8f78d8', leg: '#2a2f3a' };

/** The meeting table's chart, standing up off it in light. Made once and kept. */
const CHART = keep(glowMaterial(0.5));

/** The meeting table: a white top on two pedestals, lit underneath, with a bar chart standing up off a projector in light. */
function holoTable(scene: THREE.Object3D, x: number, z: number, w: number, d: number): void {
  box(w, 0.06, d, '#f2f4f7', x, 0.74, z, scene);
  box(w - 0.1, 0.015, d - 0.1, CYAN, x, 0.704, z, scene, { glow: true, cast: false });
  for (const s of [-1, 1]) {
    box(0.3, 0.7, 0.3, '#2a2f3a', x + s * (w / 2 - 0.7), 0.36, z, scene);
    box(0.6, 0.03, 0.6, '#2a2f3a', x + s * (w / 2 - 0.7), 0.015, z, scene, { cast: false });
  }
  solid(ROUND.puck, mat('#15171c'), scene).position.set(x, 0.785, z);
  [0.18, 0.3, 0.24, 0.42, 0.34].forEach((h, k) => {
    const bar = new THREE.Mesh(geo(0.08, h, 0.08), CHART);
    bar.position.set(x - 0.24 + k * 0.12, 0.81 + h / 2, z);
    scene.add(bar);
  });
}

/** A delivery drone resting on its charging pad, on something whose top is at `y`. */
function drone(parent: THREE.Object3D, x: number, y: number, z: number): void {
  box(0.5, 0.02, 0.5, '#2a2f3a', x, y + 0.01, z, parent, { cast: false });
  box(0.44, 0.005, 0.44, CYAN, x, y + 0.022, z, parent, { glow: true, cast: false });
  box(0.22, 0.07, 0.22, '#f4f6f8', x, y + 0.08, z, parent);
  box(0.46, 0.02, 0.03, '#2a2f3a', x, y + 0.1, z, parent, { cast: false });
  box(0.03, 0.02, 0.46, '#2a2f3a', x, y + 0.1, z, parent, { cast: false });
  for (const [dx, dz] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) {
    box(0.14, 0.008, 0.14, '#9aa8b8', x + dx * 0.22, y + 0.115, z + dz * 0.22, parent, { cast: false });
  }
  box(0.05, 0.02, 0.01, CYAN, x, y + 0.08, z + 0.111, parent, { glow: true, cast: false });
}

/** A water station facing `rot`: a white column with the water lit behind a window, and a tap in a recess. */
function waterStation(parent: THREE.Object3D, x: number, z: number, rot: number): void {
  const g = placed(parent, x, z, rot);
  box(0.42, 1.35, 0.42, '#eef2f6', 0, 0.675, 0, g);
  box(0.28, 0.5, 0.02, '#7fd8f0', 0, 1.0, 0.211, g, { glow: true, cast: false });
  box(0.3, 0.26, 0.06, '#15171c', 0, 0.55, 0.19, g, { cast: false });
  box(0.04, 0.04, 0.06, '#c9d1db', 0, 0.64, 0.2, g, { cast: false });
  box(0.42, 0.02, 0.02, CYAN, 0, 1.36, 0.2, g, { glow: true, cast: false });
}

/** Northern lights over a dark ridge. */
const aurora: Art = (g, w, h) => {
  const sky = g.createLinearGradient(0, 0, 0, h);
  sky.addColorStop(0, '#071025');
  sky.addColorStop(1, '#16304a');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, h);
  g.fillStyle = 'rgba(255,255,255,.8)';
  for (let k = 0; k < 18; k++) {
    const s = Math.sin(k * 53.1) * 7919.3;
    const t = Math.sin(k * 17.9) * 3571.7;
    g.fillRect((s - Math.floor(s)) * w, (t - Math.floor(t)) * h * 0.5, 1, 1);
  }
  const bands: Array<[string, number, number]> = [
    ['rgba(94,231,255,.45)', 0.36, 0.08],
    ['rgba(109,255,176,.4)', 0.46, 0.1],
    ['rgba(177,140,255,.35)', 0.28, 0.06],
  ];
  g.lineWidth = h * 0.08;
  for (const [color, y0, amp] of bands) {
    g.strokeStyle = color;
    g.beginPath();
    for (let i = 0; i <= 20; i++) {
      const px = (i / 20) * w;
      const py = h * (y0 + amp * Math.sin(i * 0.7 + y0 * 10));
      if (i === 0) g.moveTo(px, py);
      else g.lineTo(px, py);
    }
    g.stroke();
  }
  g.fillStyle = '#05080f';
  g.beginPath();
  g.moveTo(0, h);
  g.lineTo(0, h * 0.78);
  g.lineTo(w * 0.3, h * 0.66);
  g.lineTo(w * 0.55, h * 0.8);
  g.lineTo(w * 0.8, h * 0.7);
  g.lineTo(w, h * 0.76);
  g.lineTo(w, h);
  g.closePath();
  g.fill();
};

/**
 * The future office's front: a white sofa by reception with a pod chair
 * across from it, the meeting table with a chart standing up off it in light,
 * and a lounge on a lit rug. Tall windows onto the city on the front and right
 * walls, between screens, pictures and a clock. Returns the clock's step.
 */
export function futureFront(scene: THREE.Object3D, walls: Walls, P: Palette): (t: number) => void {
  const view = new THREE.MeshBasicMaterial({ map: skyline() });
  waitingArea(scene, {
    rug: ['#3fb8d0', '#232a36'],
    sofa: GRAPHITE,
    table: ['#f2f4f7', '#2a2f3a'],
    seat: (x, z, rot) => podChair(scene, x, z, facing(rot)),
  });
  meetingArea(scene, (x, z, w, d) => holoTable(scene, x, z, w, d), podChair);
  loungeArea(scene, { rug: ['#8f78d8', '#232a36'], sofa: SLATE, table: ['#f2f4f7', '#2a2f3a'], seat: (x, z, rot) => armchair(scene, x, z, rot, VIOLET) });
  const { long, short } = rightCabinets(scene, '#eef2f6', '#15171c');
  drone(long, -0.4, 0.87, 0);
  printer(short, 0.2, 0.87, 0);
  waterStation(scene, BESIDE_CABINETS.x, BESIDE_CABINETS.z, BESIDE_CABINETS.rot);
  for (const wall of ['left', 'front', 'right'] as const) plant(walls[wall], CORNERS[wall].x, CORNERS[wall].z, wall === 'right' ? 0.8 : 0.9, P);

  const right = onWall(walls, 'right');
  for (const x of HUNG.right.windows) skyWindow(right, x, view);
  wallScreen(right, HUNG.right.overPerks, 3.1, 1.8, 1.0, '#15171c', dashboard('#081322', CYAN, '#b18cff'));
  const [clockAt, shelfAt] = HUNG.right.overLounge;
  const clock = wallClock(right, clockAt, 3.3, '#eef2f6', '#15171c', CYAN);
  wallShelf(right, shelfAt, 2.2, 1.6, '#eef2f6', ['#5ee7ff', '#2f3a4a', '#b18cff', '#f4f6f8']);

  const front = onWall(walls, 'front');
  const pictures = [aurora, blocks, sea];
  HUNG.front.overLounge.forEach((x, k) => picture(front, x, 2.4, 0.75, 0.95, '#eef2f6', pictures[k] as Art, k ? 20 : 40));
  for (const x of HUNG.front.windows) skyWindow(front, x, view);
  wallScreen(front, HUNG.front.overTable, 2.4, 2.8, 1.6, '#15171c', dashboard('#081322', '#6dffb0', CYAN));
  picture(front, HUNG.front.overWaiting, 2.6, 2.0, 1.3, '#eef2f6', aurora, 40);
  return clock;
}
