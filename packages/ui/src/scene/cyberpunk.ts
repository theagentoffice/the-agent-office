import * as THREE from 'three';
import { box, floorSlab, geo, keep, mat, onEveryWall, onWall, WINDOWS, type Walls } from './boxkit.js';
import {
  armchair,
  beanBag,
  BESIDE_CABINETS,
  CORNERS,
  dashboard,
  facing,
  HUNG,
  loungeArea,
  meetingArea,
  placed,
  rightCabinets,
  waitingArea,
  wallClock,
  wallScreen,
  type Art,
  type Upholstery,
} from './lounge.js';
import { pixelScreen } from './screens.js';
import type { IdeaCounts } from './room.js';
import type { Palette } from './skin.js';

/**
 * The Cyberpunk loft: the same room and layout as the office, fitted out as a
 * loft at night in a rainy neon city. Steel deck plates with neon in their
 * seams and the light lying in pools where the floor is wet, dark panelled
 * walls lined in magenta and cyan, windows onto the rain, a sign flickering
 * high on the back wall, data shelves, neon screens for the boards, a noodle
 * bar where the office has its coffee, and dark desks lit along their edges
 * under magenta and cyan pod lights. Nothing in it is drawn from Math.random,
 * so it comes out the same every time it is built.
 */

const MAGENTA = '#ff2bd6';
const CYAN = '#00e5ff';
const VIOLET = '#a35cff';
const LIME = '#c6ff3d';
const AMBER = '#ffb52e';
const LANTERN = '#ff3b4f';
/** What the neon shows against: near black, the furniture's dark, gunmetal and steel. */
const INK = '#0c0b12';
const DARK = '#2c2840';
const GUNMETAL = '#242132';
const STEEL = '#3a3550';
const SEAM = '#2f2b40';
/** The lit labels on the data cartridges. */
const LABELS = [CYAN, MAGENTA, LIME, VIOLET, CYAN];

/** The loft's two neons. */
export const NEON = { magenta: MAGENTA, cyan: CYAN } as const;

/** The neon over each pod and along its desks, in the order desks.ts builds the pods: two magenta and two cyan, set diagonally, so each pod has the other colour beside it. */
export const POD_NEON = [MAGENTA, CYAN, CYAN, MAGENTA] as const;

/** A seeded run of fractions, so a rebuild draws the same thing every time. */
function seeded(seed: number): () => number {
  let r = seed;
  return () => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647;
  };
}

/** Adds a round mesh with shadows. */
function solid(geometry: THREE.BufferGeometry, material: THREE.Material, parent: THREE.Object3D): THREE.Mesh {
  const m = new THREE.Mesh(geometry, material);
  m.castShadow = true;
  m.receiveShadow = true;
  parent.add(m);
  return m;
}

/** Round things for the noodle bar, made once and shared by every rebuild of the room. */
const ROUND = {
  pot: new THREE.CylinderGeometry(0.15, 0.14, 0.24, 16),
  broth: new THREE.CylinderGeometry(0.13, 0.13, 0.01, 16),
  bowl: new THREE.CylinderGeometry(0.085, 0.06, 0.06, 14),
  noodles: new THREE.CylinderGeometry(0.07, 0.07, 0.01, 14),
};

/**
 * A word in neon tube on a clear ground, `w` by `h` pixels: hollow letters in
 * `color` with a glow round them and a pale core, drawn now and again once the
 * web fonts have loaded.
 */
function neonWord(text: string, color: string, w: number, h: number): THREE.CanvasTexture {
  return neonTexture(w, h, color, (g) => {
    let size = h * 0.6;
    g.font = `700 ${size}px Fredoka, sans-serif`;
    const wide = g.measureText(text).width;
    if (wide > w * 0.86) {
      size *= (w * 0.86) / wide;
      g.font = `700 ${size}px Fredoka, sans-serif`;
    }
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    return { line: size * 0.1, trace: () => g.strokeText(text, w / 2, h / 2) };
  });
}

/**
 * Tubes of neon on a clear ground, `w` by `h` pixels: `shape` sets the pen up
 * and says how thick a tube is and how to trace them all. Each is stroked
 * twice in `color` with a glow round it, then once more thinly in white for
 * the hot core, now and again once the web fonts have loaded.
 */
function neonTexture(
  w: number,
  h: number,
  color: string,
  shape: (g: CanvasRenderingContext2D) => { line: number; trace: () => void },
): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const draw = (): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.clearRect(0, 0, w, h);
    g.save();
    const { line, trace } = shape(g);
    g.lineJoin = 'round';
    g.lineCap = 'round';
    g.strokeStyle = color;
    g.shadowColor = color;
    for (const [blur, width] of [[h * 0.28, line * 1.3], [h * 0.1, line]] as const) {
      g.shadowBlur = blur;
      g.lineWidth = width;
      trace();
    }
    g.shadowBlur = 0;
    g.strokeStyle = 'rgba(255,255,255,.8)';
    g.lineWidth = line * 0.35;
    trace();
    g.restore();
    tex.needsUpdate = true;
  };
  draw();
  void document.fonts?.ready.then(draw);
  return tex;
}

/** A sign in neon on a wall, drawn as on `onWall`'s group: the tubes, glowing, in front of the dark raceway they hang from. */
function neonSign(wall: THREE.Object3D, x: number, y: number, w: number, h: number, tubes: THREE.Texture): THREE.MeshBasicMaterial {
  box(w * 0.9, 0.06, 0.04, INK, x, y, -9.97, wall, { cast: false });
  const material = new THREE.MeshBasicMaterial({ map: tubes, transparent: true, depthWrite: false });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(w, h), material);
  sign.position.set(x, y, -9.935);
  wall.add(sign);
  return material;
}

/* ---------- the floor and the walls ---------- */

/** A soft pool of light, brightest in the middle and gone at its edge. */
function poolTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 64;
  c.height = 64;
  const g = c.getContext('2d');
  if (g) {
    for (const [cx, cy, r] of [[28, 30, 27], [40, 37, 20]] as const) {
      const shine = g.createRadialGradient(cx, cy, 0, cx, cy, r);
      shine.addColorStop(0, 'rgba(255,255,255,.7)');
      shine.addColorStop(0.5, 'rgba(255,255,255,.28)');
      shine.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = shine;
      g.fillRect(0, 0, 64, 64);
    }
  }
  return new THREE.CanvasTexture(c);
}

/** Where the floor is wet, and whose light lies in the water: under the windows, the sign, the noodle bar's lanterns, and in the corridors. */
const POOLS: ReadonlyArray<[x: number, z: number, w: number, d: number, color: string, opacity: number]> = [
  [-8.9, -5.2, 1.8, 1.8, '#4f7dff', 0.3],
  [-8.9, -1.6, 1.8, 1.8, '#4f7dff', 0.3],
  [-8.9, 2.2, 1.8, 1.8, '#4f7dff', 0.3],
  [4.9, -7.0, 3.8, 1.6, MAGENTA, 0.28],
  [-8.2, 0.25, 1.4, 1.6, LANTERN, 0.26],
  [-0.6, 0.3, 2.6, 1.3, CYAN, 0.24],
  [3.2, 6.6, 2.8, 1.1, VIOLET, 0.28],
];

/**
 * Steel deck plates two metres square, with a fine tread, bolts at the
 * corners and dark seams, and neon set into the seams that run along the
 * corridors, clear of the desks and of reception. Where the floor is wet the
 * neon's light lies on it in soft pools.
 */
export function loftFloor(scene: THREE.Object3D): void {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 320;
  const g = c.getContext('2d');
  if (g) {
    const next = seeded(4231);
    for (let i = 0; i < 10; i++) {
      for (let j = 0; j < 10; j++) {
        const px = i * 32;
        const py = j * 32;
        const v = Math.floor(next() * 7) - 3;
        const base = (i + j) % 2 === 0 ? 40 : 35;
        g.fillStyle = `rgb(${base + v},${base - 2 + v},${base + 16 + v})`;
        g.fillRect(px, py, 32, 32);
        // The tread: short raised dashes in staggered rows, catching a little light.
        g.fillStyle = 'rgba(160,150,210,.09)';
        for (let ty = 3; ty < 30; ty += 4) {
          for (let tx = 3 + ((ty >> 2) % 2) * 2; tx < 29; tx += 4) g.fillRect(px + tx, py + ty, 2, 1);
        }
        g.fillStyle = 'rgba(190,180,230,.25)';
        for (const [bx, by] of [[2, 2], [29, 2], [2, 29], [29, 29]] as const) g.fillRect(px + bx, py + by, 1, 1);
        g.fillStyle = 'rgba(5,4,10,.9)';
        g.fillRect(px, py, 32, 1);
        g.fillRect(px, py, 1, 32);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  floorSlab(scene, tex, '#0e0d15', MAGENTA);

  // Across the room behind the back pods, between the rows and in front of the front pods, and up the middle between the pods, a hair lower where they cross.
  box(17.9, 0.012, 0.03, CYAN, 0.05, 0.006, -6, scene, { glow: true, cast: false });
  box(17.9, 0.012, 0.03, MAGENTA, 0.05, 0.006, 0, scene, { glow: true, cast: false });
  box(14.4, 0.012, 0.03, CYAN, 1.6, 0.006, 6, scene, { glow: true, cast: false });
  box(0.03, 0.01, 12, VIOLET, 0, 0.005, 0, scene, { glow: true, cast: false });

  const pool = poolTexture();
  for (const [x, z, w, d, color, opacity] of POOLS) {
    const shine = new THREE.MeshBasicMaterial({ color, map: pool, transparent: true, opacity, blending: THREE.AdditiveBlending, depthWrite: false });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(w, d), shine);
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set(x, 0.015, z);
    scene.add(mesh);
  }
}

/**
 * The loft's walls: dark panels with seams between them, a darker band along
 * the foot lined in cyan, and a magenta strip along the top, on every wall;
 * and NIGHT SHIFT in neon high on the back one. Returns the step that
 * flickers the sign.
 */
export function neonWalls(walls: Walls): (t: number) => void {
  onEveryWall(walls, (wall) => {
    for (let x = -7.5; x <= 7.5; x += 2.5) box(0.05, 4.4, 0.02, SEAM, x, 2.6, -9.99, wall, { cast: false });
    box(20, 0.8, 0.03, '#15131f', 0, 0.65, -9.985, wall, { cast: false });
    box(20, 0.025, 0.03, CYAN, 0, 1.06, -9.975, wall, { glow: true, cast: false });
    box(20, 0.05, 0.04, MAGENTA, 0, 4.7, -9.975, wall, { glow: true, cast: false });
  });
  return nightShift(onWall(walls, 'back'));
}

/**
 * NIGHT SHIFT in neon tubes high on the back wall, over the ticket board:
 * NIGHT in magenta and SHIFT in cyan. Every few seconds SHIFT stutters, as an
 * old tube does; at time 0 it is lit, so it holds still with reduced motion.
 * Returns the step that flickers it.
 */
function nightShift(wall: THREE.Object3D): (t: number) => void {
  const x = 4.9;
  // Its letters clear of the season's string of lights below them, under the strip along the top of the wall.
  const y = 4.42;
  for (const dx of [-1.5, 0, 1.5]) box(0.04, 0.42, 0.03, INK, x + dx, y, -9.98, wall, { cast: false });
  neonSign(wall, x - 0.92, y, 1.78, 0.56, neonWord('NIGHT', MAGENTA, 320, 100));
  const shift = neonSign(wall, x + 0.92, y, 1.78, 0.56, neonWord('SHIFT', CYAN, 320, 100));
  let lit = true;
  return (t) => {
    // A burst of stutters every seven seconds, on or off at random each fifteenth of a second of it.
    const stutter = (t + 3) % 7 < 0.9;
    const s = Math.sin(Math.floor(t * 15) * 12.9898) * 43758.5453;
    const on = !stutter || s - Math.floor(s) > 0.45;
    if (on === lit) return;
    lit = on;
    shift.color.setScalar(on ? 1 : 0.16);
  };
}

/* ---------- the windows ---------- */

/** The city at night: towers lit a window here and there, neon on the near ones, and a pink haze over the street. */
function neonCity(): THREE.CanvasTexture {
  const w = 60;
  const h = 104;
  const screen = pixelScreen(w, h);
  screen.tex.colorSpace = THREE.SRGBColorSpace;
  const g = screen.g;
  if (g) {
    const next = seeded(9173);
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#05041a');
    sky.addColorStop(0.45, '#170b38');
    sky.addColorStop(0.8, '#3f1258');
    sky.addColorStop(1, '#5a1660');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    // Far towers, some with a red light on a mast.
    for (let x = -3; x < w; ) {
      const tw = 5 + Math.floor(next() * 6);
      const top = h - 40 - Math.floor(next() * 46);
      g.fillStyle = '#150f30';
      g.fillRect(x, top, tw - 1, h - top);
      for (let wy = top + 3; wy < h - 1; wy += 3) {
        for (let wx = x + 1; wx < x + tw - 2; wx += 2) {
          const r = next();
          if (r > 0.14) continue;
          g.fillStyle = r < 0.05 ? 'rgba(255,90,220,.75)' : r < 0.1 ? 'rgba(80,225,255,.7)' : 'rgba(255,205,130,.55)';
          g.fillRect(wx, wy, 1, 1);
        }
      }
      if (next() < 0.45) {
        const mx = x + Math.floor(tw / 2) - 1;
        g.fillStyle = '#150f30';
        g.fillRect(mx, top - 5, 1, 5);
        g.fillStyle = '#ff3b5c';
        g.fillRect(mx, top - 6, 1, 1);
      }
      x += tw;
    }
    // Near towers, darker, each with a sign on its face.
    for (let x = -4; x < w; ) {
      const tw = 10 + Math.floor(next() * 9);
      const top = h - 20 - Math.floor(next() * 30);
      g.fillStyle = '#0a0819';
      g.fillRect(x, top, tw, h - top);
      const sx = x + 2 + Math.floor(next() * Math.max(1, tw - 6));
      const sy = top + 3 + Math.floor(next() * 8);
      const upright = next() < 0.5;
      g.fillStyle = [MAGENTA, CYAN, AMBER, LIME][Math.floor(next() * 4)] as string;
      if (upright) g.fillRect(sx, sy, 2, 10);
      else g.fillRect(sx - 1, sy, 7, 2);
      x += tw + 1;
    }
    const haze = g.createLinearGradient(0, h * 0.72, 0, h);
    haze.addColorStop(0, 'rgba(255,43,214,0)');
    haze.addColorStop(1, 'rgba(255,43,214,.3)');
    g.fillStyle = haze;
    g.fillRect(0, h * 0.72, w, h * 0.28);
  }
  return screen.tex;
}

/** Rain, for the glass: short streaks on a clear ground, wrapping round top to bottom so it can run down a pane without a seam. */
function rainTexture(): THREE.CanvasTexture {
  const screen = pixelScreen(32, 64);
  const g = screen.g;
  if (g) {
    const next = seeded(611);
    for (let k = 0; k < 34; k++) {
      const x = Math.floor(next() * 32);
      const y = Math.floor(next() * 64);
      const len = 3 + Math.floor(next() * 4);
      g.fillStyle = `rgba(185,210,255,${(0.3 + next() * 0.35).toFixed(2)})`;
      // Slanting a little with the wind.
      for (let i = 0; i < len; i++) g.fillRect((x + Math.floor(i / 3)) % 32, (y + i) % 64, 1, 1);
    }
  }
  screen.tex.wrapS = THREE.RepeatWrapping;
  screen.tex.wrapT = THREE.RepeatWrapping;
  screen.tex.repeat.set(1.5, 1.4);
  return screen.tex;
}

/** The city and the rain over it, for a set of windows, and the step that runs the rain down them: by the clock, so it holds still with reduced motion. */
interface NightView {
  view: THREE.Material;
  rain: THREE.Material;
  step: (t: number) => void;
}

function nightView(): NightView {
  const drops = rainTexture();
  return {
    view: new THREE.MeshBasicMaterial({ map: neonCity() }),
    rain: new THREE.MeshBasicMaterial({ map: drops, transparent: true, depthWrite: false }),
    step: (t) => {
      drops.offset.y = (t * 0.8) % 1;
    },
  };
}

/** One window onto the city, drawn as on `onWall`'s group: a dark steel frame in six lights, the rain running down it, and a sill lit along its edge. */
function cityWindow(wall: THREE.Object3D, x: number, night: NightView): void {
  const y = 2.6;
  box(1.74, 2.9, 0.08, '#15131e', x, y, -9.97, wall, { cast: false });
  for (const [material, out] of [[night.view, 0.075], [night.rain, 0.08]] as const) {
    const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.54, 2.7), material);
    pane.position.set(x, y, -10 + out);
    wall.add(pane);
  }
  box(0.035, 2.7, 0.04, '#15131e', x, y, -9.9, wall, { cast: false });
  for (const dy of [-0.45, 0.45]) box(1.54, 0.035, 0.04, '#15131e', x, y + dy, -9.9, wall, { cast: false });
  box(1.86, 0.06, 0.2, GUNMETAL, x, y - 1.48, -9.88, wall, { cast: false });
  box(1.8, 0.02, 0.02, CYAN, x, y - 1.515, -9.775, wall, { glow: true, cast: false });
}

/** Windows onto the city where the office has its warm ones: three in the left wall and one in the back. Returns the step that runs the rain down them. */
export function cityWindows(walls: Walls): (t: number) => void {
  const night = nightView();
  const left = onWall(walls, 'left');
  for (const x of WINDOWS.left) cityWindow(left, x, night);
  cityWindow(onWall(walls, 'back'), WINDOWS.back, night);
  return night.step;
}

/* ---------- along the back wall ---------- */

/**
 * Data shelves where the office has a bookshelf: a dark rack of data
 * cartridges, many with a lit label, lit up both sides and under every
 * shelf, once the repos are found; bare shelves, each with a magenta light,
 * until then. `seed` keeps each rack's cartridges where they were.
 */
export function dataShelf(scene: THREE.Object3D, x: number, z: number, P: Palette, stocked: boolean, seed: number): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  scene.add(g);
  box(1.9, 3.2, 0.1, P.shelfFrame, 0, 1.6, -0.25, g);
  for (const sx of [-0.9, 0.9]) {
    box(0.1, 3.2, 0.6, P.shelfFrame, sx, 1.6, 0, g);
    box(0.02, 2.95, 0.02, CYAN, sx, 1.6, 0.305, g, { glow: true, cast: false });
  }
  box(1.9, 0.1, 0.6, P.shelfFrame, 0, 3.2, 0, g);
  box(1.8, 0.02, 0.02, MAGENTA, 0, 3.2, 0.305, g, { glow: true, cast: false });
  const next = seeded(seed);
  for (let s = 0; s < 4; s++) {
    const y = 0.1 + s * 0.78;
    box(1.8, 0.06, 0.58, P.shelf, 0, y, 0, g);
    // A strip under the shelf above, lighting what stands on this one.
    box(1.7, 0.012, 0.02, VIOLET, 0, Math.min(y + 0.735, 3.135), 0.27, g, { glow: true, cast: false });
    if (!stocked) {
      box(0.06, 0.03, 0.01, MAGENTA, 0.76, y, 0.295, g, { glow: true, cast: false });
      continue;
    }
    let bx = -0.82;
    while (bx < 0.74) {
      const w = 0.07 + next() * 0.04;
      const h = 0.4 + next() * 0.16;
      if (next() < 0.07) {
        bx += w;
        continue;
      }
      box(w, h, 0.42, P.books[Math.floor(next() * P.books.length)] as string, bx + w / 2, y + 0.03 + h / 2, 0.02, g, { cast: false });
      if (next() < 0.5) {
        box(w * 0.6, 0.035, 0.01, LABELS[Math.floor(next() * LABELS.length)] as string, bx + w / 2, y + h - 0.05, 0.235, g, { glow: true, cast: false });
      }
      bx += w + 0.012;
    }
  }
}

/** A rectangle of neon tube `w` by `h` round a screen at (x, y), on a wall facing +z. */
function neonFrame(scene: THREE.Object3D, x: number, y: number, z: number, w: number, h: number, color: string): void {
  for (const s of [-1, 1]) {
    box(w + 0.03, 0.03, 0.03, color, x, y + (s * h) / 2, z, scene, { glow: true, cast: false });
    box(0.03, h, 0.03, color, x + (s * w) / 2, y, z, scene, { glow: true, cast: false });
  }
}

/** A faint grid and scanlines over a dark screen, in `rgb`, so it reads as lit glass. */
function screenGlass(g: CanvasRenderingContext2D, w: number, h: number, rgb: string): void {
  g.fillStyle = `rgba(${rgb},.07)`;
  for (let x = 0; x < w; x += 16) g.fillRect(x, 0, 1, h);
  for (let y = 0; y < h; y += 16) g.fillRect(0, y, w, 1);
  g.fillStyle = `rgba(${rgb},.06)`;
  for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 1);
}

/** A screen's title, lit: `color` with a glow of `glow` round it. */
function glowTitle(g: CanvasRenderingContext2D, text: string, size: number, color: string, glow: string): void {
  g.save();
  g.font = `700 ${size}px Fredoka, sans-serif`;
  g.shadowColor = glow;
  g.shadowBlur = size * 0.45;
  g.fillStyle = color;
  g.fillText(text, 20, size + 14);
  g.restore();
}

/** The ticket board as a neon screen in a magenta frame: a card per ticket in each column, outlined in light. */
export function neonBoard(scene: THREE.Object3D): {
  mesh: THREE.Mesh;
  redraw: (counts: { todo: number; doing: number; done: number }) => void;
} {
  const x = 4.9;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 300;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;

  box(4.3, 2.5, 0.12, INK, x, 2.55, -7.95, scene, { cast: false });
  neonFrame(scene, x, 2.55, -7.875, 4.12, 2.37, MAGENTA);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 2.25), new THREE.MeshBasicMaterial({ map: tex }));
  mesh.position.set(x, 2.55, -7.88);
  mesh.userData.kind = 'board';
  scene.add(mesh);
  // A ledge under it, lit along its edge.
  box(3.6, 0.07, 0.24, GUNMETAL, x, 1.27, -7.82, scene);
  box(3.6, 0.015, 0.015, CYAN, x, 1.27, -7.695, scene, { glow: true, cast: false });

  const redraw = (counts: { todo: number; doing: number; done: number }): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.fillStyle = '#0b0619';
    g.fillRect(0, 0, 512, 300);
    screenGlass(g, 512, 300, '255,43,214');
    glowTitle(g, 'Ticket board', 30, '#ffe1f7', MAGENTA);
    const cols: Array<[string, number, string]> = [
      ['To do', counts.todo, '255,181,46'],
      ['Doing', counts.doing, '0,229,255'],
      ['Done', counts.done, '198,255,61'],
    ];
    cols.forEach(([label, n, rgb], i) => {
      const cx0 = 20 + i * 164;
      g.fillStyle = `rgb(${rgb})`;
      g.font = '700 20px "Atkinson Hyperlegible", sans-serif';
      g.fillText(`${label}  ${n}`, cx0, 82);
      g.fillStyle = `rgba(${rgb},.5)`;
      g.fillRect(cx0, 92, 150, 2);
      for (let k = 0; k < Math.min(n, 8); k++) {
        const cx = cx0 + (k % 2) * 76;
        const cy = 106 + Math.floor(k / 2) * 46;
        g.fillStyle = `rgba(${rgb},.18)`;
        g.fillRect(cx, cy, 68, 38);
        g.strokeStyle = `rgba(${rgb},.95)`;
        g.lineWidth = 2;
        g.strokeRect(cx + 1, cy + 1, 66, 36);
        g.fillStyle = `rgba(${rgb},.9)`;
        g.fillRect(cx + 8, cy + 10, 44, 3);
        g.fillRect(cx + 8, cy + 20, 30, 3);
      }
    });
    tex.needsUpdate = true;
  };

  return { mesh, redraw };
}

/**
 * The Idea board as a neon screen in a cyan frame, between the first data
 * shelf and the window: a lit note per idea in each lane. A click opens the
 * Ideas panel.
 */
export function neonIdeas(scene: THREE.Object3D): { mesh: THREE.Mesh; redraw: (counts: IdeaCounts) => void } {
  const x = -4.8;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 336;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;

  box(2.85, 1.95, 0.12, INK, x, 2.45, -7.96, scene, { cast: false });
  neonFrame(scene, x, 2.45, -7.885, 2.72, 1.82, CYAN);
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.7), new THREE.MeshBasicMaterial({ map: tex }));
  mesh.position.set(x, 2.45, -7.89);
  mesh.userData.kind = 'ideas';
  scene.add(mesh);

  const lanes: Array<[keyof IdeaCounts, string, string]> = [
    ['inbox', 'Inbox', '255,181,46'],
    ['shaping', 'Shaping', '255,43,214'],
    ['ready', 'Ready', '198,255,61'],
    ['ticket', 'Ticketed', '0,229,255'],
  ];

  const redraw = (counts: IdeaCounts): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.fillStyle = '#060a19';
    g.fillRect(0, 0, 512, 336);
    screenGlass(g, 512, 336, '0,229,255');
    glowTitle(g, 'Ideas', 28, '#dcfbff', CYAN);
    lanes.forEach(([key, label, rgb], i) => {
      const lx = 16 + i * 124;
      const n = counts[key];
      g.fillStyle = `rgb(${rgb})`;
      g.font = '700 17px "Atkinson Hyperlegible", sans-serif';
      g.fillText(`${label}  ${n}`, lx, 86);
      for (let k = 0; k < Math.min(n, 6); k++) {
        const cx = lx + (k % 2) * 56;
        const cy = 98 + Math.floor(k / 2) * 76;
        g.fillStyle = `rgba(${rgb},.2)`;
        g.fillRect(cx, cy, 50, 58);
        g.strokeStyle = `rgba(${rgb},.95)`;
        g.lineWidth = 2;
        g.strokeRect(cx + 1, cy + 1, 48, 56);
        g.fillStyle = `rgba(${rgb},.9)`;
        g.fillRect(cx + 9, cy + 18, 32, 4);
        g.fillRect(cx + 9, cy + 28, 22, 4);
      }
    });
    tex.needsUpdate = true;
  };

  return { mesh, redraw };
}

/* ---------- the noodle bar ---------- */

/**
 * A noodle bar where the office has its coffee: a dark counter lit along its
 * edge, a pot of broth on a burner, bowls and chopsticks, NOODLES in neon on
 * the wall over it and a red lantern either side. Steam comes off the pot by
 * the clock, more of it while someone is at the counter. Returns the step
 * that moves the steam.
 */
export function noodleBar(scene: THREE.Object3D): (t: number, busy: boolean) => void {
  const x = -9.5;
  const z = 0.25;
  box(0.8, 0.95, 1.4, DARK, x, 0.475, z, scene);
  box(0.86, 0.05, 1.46, '#3d3852', x, 0.975, z, scene);
  box(0.02, 0.025, 1.42, MAGENTA, x + 0.425, 0.935, z, scene, { glow: true, cast: false });
  for (const dz of [-0.35, 0.35]) box(0.01, 0.66, 0.62, '#241f31', x + 0.405, 0.46, z + dz, scene, { cast: false });

  // The pot of broth, on a burner at the back end of the counter.
  const potX = x - 0.12;
  const potZ = z - 0.38;
  box(0.36, 0.05, 0.36, INK, potX, 1.025, potZ, scene);
  box(0.3, 0.01, 0.3, '#ff6a2a', potX, 1.055, potZ, scene, { glow: true, cast: false });
  solid(ROUND.pot, mat('#a3a9b6'), scene).position.set(potX, 1.18, potZ);
  solid(ROUND.broth, mat('#d9a35a'), scene).position.set(potX, 1.296, potZ);

  // Bowls stacked at the front end, one served with its chopsticks laid across it, and the sauces.
  for (let k = 0; k < 3; k++) solid(ROUND.bowl, mat('#f2ece2'), scene).position.set(x - 0.18, 1.03 + k * 0.05, z + 0.52);
  solid(ROUND.bowl, mat('#c8323f'), scene).position.set(x + 0.18, 1.03, z + 0.16);
  solid(ROUND.noodles, mat('#f2d48a'), scene).position.set(x + 0.18, 1.058, z + 0.16);
  for (const dx of [-0.025, 0.025]) box(0.012, 0.012, 0.26, '#d9b48a', x + 0.18 + dx, 1.07, z + 0.16, scene, { cast: false });
  box(0.05, 0.14, 0.05, '#3a1a12', x - 0.26, 1.07, z + 0.14, scene);
  box(0.05, 0.025, 0.05, LANTERN, x - 0.26, 1.15, z + 0.14, scene, { cast: false });
  box(0.05, 0.11, 0.05, '#b8321e', x - 0.26, 1.055, z + 0.24, scene);

  // NOODLES in neon on the wall over it, facing into the room, between two lanterns hung on arms.
  const sign = new THREE.Mesh(
    new THREE.PlaneGeometry(1.1, 0.36),
    new THREE.MeshBasicMaterial({ map: neonWord('NOODLES', CYAN, 330, 108), transparent: true, depthWrite: false }),
  );
  sign.position.set(-9.94, 1.95, z);
  sign.rotation.y = Math.PI / 2;
  scene.add(sign);
  for (const dz of [-0.8, 0.8]) {
    box(0.3, 0.02, 0.02, INK, -9.82, 2.28, z + dz, scene, { cast: false });
    box(0.02, 0.1, 0.02, INK, -9.72, 2.22, z + dz, scene, { cast: false });
    box(0.24, 0.3, 0.24, LANTERN, -9.72, 2.0, z + dz, scene, { glow: true });
    for (const dy of [-0.16, 0.16]) box(0.2, 0.03, 0.2, INK, -9.72, 2.0 + dy, z + dz, scene, { cast: false });
    box(0.03, 0.08, 0.03, AMBER, -9.72, 1.8, z + dz, scene, { cast: false });
  }

  const steam = new THREE.MeshBasicMaterial({ color: '#e8e4ff', transparent: true, opacity: 0.32, depthWrite: false });
  const puffs = [0, 1, 2].map(() => {
    const puff = new THREE.Mesh(geo(0.1, 0.1, 0.1), steam);
    scene.add(puff);
    return puff;
  });
  return (t, busy) => {
    puffs.forEach((puff, i) => {
      // Each rises and thins over two and a half seconds, a third of the way behind the last.
      const k = (t * 0.42 + i / 3) % 1;
      puff.position.set(potX + Math.sin(t * 1.3 + i * 2.1) * 0.04, 1.36 + k * 0.6, potZ + Math.cos(t * 0.9 + i) * 0.04);
      puff.scale.setScalar((busy ? 1.4 : 1) * (0.5 + k) * (1 - k * 0.7));
    });
  };
}

/* ---------- the clutter ---------- */

/** Old monitors stacked in the back corner, their screens still on. */
function monitorStack(parent: THREE.Object3D): void {
  const crt = (x: number, y: number, z: number, s: number, color: string): void => {
    box(0.62 * s, 0.5 * s, 0.56 * s, STEEL, x, y + 0.25 * s, z, parent);
    box(0.5 * s, 0.38 * s, 0.012, color, x, y + 0.26 * s, z + 0.28 * s + 0.007, parent, { glow: true, cast: false });
  };
  crt(-9.35, 0, -7.45, 1, CYAN);
  crt(-8.76, 0, -7.5, 0.85, MAGENTA);
  crt(-9.3, 0.5, -7.45, 0.9, VIOLET);
}

/** A gaming PC on the floor, its glass side lit violet over two fans ringed in cyan. */
function gamingPc(parent: THREE.Object3D, x: number, z: number): void {
  box(0.24, 0.5, 0.46, INK, x, 0.25, z, parent);
  box(0.005, 0.4, 0.36, VIOLET, x + 0.1225, 0.27, z, parent, { glow: true, cast: false });
  for (const y of [0.17, 0.37]) box(0.006, 0.1, 0.1, CYAN, x + 0.126, y, z + 0.08, parent, { glow: true, cast: false });
  box(0.2, 0.02, 0.01, CYAN, x, 0.46, z + 0.235, parent, { glow: true, cast: false });
}

/** A speaker facing `rot`: a dark cabinet with two cones, each in a square of light. */
function speaker(parent: THREE.Object3D, x: number, z: number, rot: number): void {
  const g = placed(parent, x, z, rot);
  box(0.46, 1.1, 0.42, INK, 0, 0.55, 0, g);
  for (const [y, r] of [[0.82, 0.12], [0.38, 0.16]] as const) {
    box(r * 2, r * 2, 0.02, STEEL, 0, y, 0.215, g, { cast: false });
    for (const s of [-1, 1]) {
      box(r * 2 + 0.03, 0.015, 0.01, s < 0 ? CYAN : MAGENTA, 0, y + s * (r + 0.008), 0.228, g, { glow: true, cast: false });
      box(0.015, r * 2, 0.01, s < 0 ? CYAN : MAGENTA, s * (r + 0.008), y, 0.228, g, { glow: true, cast: false });
    }
  }
}

/**
 * What the loft keeps where the office keeps its plants, in spots no one
 * walks through: old monitors in the back corner, a gaming PC under the end
 * of the board, a speaker by the door, and a bean bag by the right wall.
 */
export function loftClutter(scene: THREE.Object3D, walls: Walls): void {
  monitorStack(walls.back);
  gamingPc(walls.back, 3.35, -7.4);
  speaker(walls.left, -9.4, 7.35, Math.PI / 2);
  beanBag(scene, 9.3, -3.6, -Math.PI / 2, '#3a2e55', '#2c2342');
}

/* ---------- the stations ---------- */

/**
 * A dark desk lit along its edge on the sitter's side: a top on two panel
 * legs, and a panel between it and the desk facing it. Returns the top,
 * which takes the clicks.
 */
export function neonDesk(scene: THREE.Object3D, x: number, z: number, cz: number, side: number, glow: string): THREE.Mesh {
  const top = box(1.5, 0.05, 0.85, DARK, x, 0.725, z, scene);
  box(1.5, 0.02, 0.012, glow, x, 0.715, z + side * 0.431, scene, { glow: true, cast: false });
  for (const lx of [-0.71, 0.71]) box(0.06, 0.7, 0.8, '#1d1a28', x + lx, 0.35, z, scene);
  box(1.4, 0.4, 0.04, '#1d1a28', x, 0.45, cz + side * 0.04, scene);
  return top;
}

/** A slim monitor on a thin neck, its screen to whoever sits on its `side` and a strip of `glow` across its back. Returns the screen. */
export function slimMonitor(scene: THREE.Object3D, x: number, mz: number, side: number, color: string, glow: string, lift = 0): THREE.Mesh {
  box(0.24, 0.014, 0.16, INK, x, 0.757 + lift, mz, scene);
  box(0.04, 0.26, 0.03, STEEL, x, 0.89 + lift, mz - side * 0.03, scene);
  box(0.66, 0.39, 0.025, INK, x, 1.1 + lift, mz, scene);
  box(0.5, 0.014, 0.006, glow, x, 1.24 + lift, mz - side * 0.0155, scene, { glow: true, cast: false });
  return box(0.62, 0.35, 0.006, color, x, 1.1 + lift, mz + side * 0.0155, scene, { glow: true, cast: false });
}

/** A keyboard with its keys lit in `glow`. */
export function rgbKeyboard(scene: THREE.Object3D, x: number, z: number, glow: string, lift = 0): void {
  box(0.48, 0.022, 0.16, '#15131f', x, 0.761 + lift, z, scene);
  box(0.42, 0.005, 0.11, glow, x, 0.774 + lift, z, scene, { glow: true, cast: false });
}

/** A gaming chair facing `dir`: a bucket seat on a star base, a tall back with wings in `accent`, armrests, and a light along the top of the back. */
export function gamingChair(scene: THREE.Object3D, x: number, z: number, dir: { x: number; z: number }, accent: string = MAGENTA): void {
  const g = placed(scene, x, z, Math.atan2(dir.x, dir.z));
  box(0.58, 0.04, 0.08, INK, 0, 0.05, 0, g);
  box(0.08, 0.04, 0.58, INK, 0, 0.05, 0, g);
  box(0.06, 0.34, 0.06, STEEL, 0, 0.24, 0, g);
  box(0.52, 0.09, 0.5, '#26222f', 0, 0.45, 0.02, g);
  for (const s of [-1, 1]) {
    box(0.06, 0.07, 0.46, accent, s * 0.26, 0.52, 0.02, g, { cast: false });
    box(0.05, 0.14, 0.05, INK, s * 0.29, 0.57, 0.06, g, { cast: false });
    box(0.07, 0.03, 0.26, '#26222f', s * 0.29, 0.65, 0.06, g);
  }
  box(0.48, 0.68, 0.1, '#26222f', 0, 0.84, -0.25, g);
  for (const s of [-1, 1]) box(0.06, 0.56, 0.14, accent, s * 0.26, 0.8, -0.22, g);
  box(0.3, 0.12, 0.1, '#26222f', 0, 1.24, -0.25, g);
  box(0.26, 0.02, 0.03, accent, 0, 1.31, -0.23, g, { glow: true, cast: false });
}

/** A pod's light: a neon bar on a post over the middle of the pod, which goes dark with the pod's light. */
export function podNeon(scene: THREE.Object3D, cx: number, cz: number, color: string): { mesh: THREE.Mesh; on: THREE.Material; off: THREE.Material } {
  box(0.2, 0.03, 0.2, INK, cx, 0.765, cz, scene);
  box(0.04, 0.5, 0.04, STEEL, cx, 1.0, cz, scene);
  box(0.66, 0.05, 0.12, INK, cx, 1.28, cz, scene);
  const mesh = box(0.62, 0.025, 0.1, color, cx, 1.245, cz, scene, { glow: true, cast: false });
  return { mesh, on: mat(color, true), off: mat('#2a2633') };
}

/**
 * Reception's neon, round the counter at (x, z) and its return at (rx, rz):
 * a phone with a lit screen where the office has its desk phone, and strips
 * along the counter's front and down the return.
 */
export function receptionNeon(scene: THREE.Object3D, x: number, z: number, rx: number, rz: number): void {
  box(0.38, 0.06, 0.28, INK, x + 0.7, 0.84, z, scene);
  box(0.24, 0.008, 0.16, CYAN, x + 0.66, 0.874, z + 0.03, scene, { glow: true, cast: false });
  box(0.4, 0.05, 0.08, '#2a2638', x + 0.7, 0.895, z - 0.1, scene);
  box(2.3, 0.02, 0.02, MAGENTA, x, 0.79, z - 0.36, scene, { glow: true, cast: false });
  box(0.02, 0.02, 1.15, MAGENTA, rx + 0.36, 0.79, rz, scene, { glow: true, cast: false });
}

/* ---------- the front of the room ---------- */

/** Black vinyl, and violet. */
const VINYL: Upholstery = { frame: '#221e2c', seat: '#332e42', leg: INK };
const VIOLET_VINYL: Upholstery = { frame: '#221e2c', seat: '#3d3058', leg: INK };

/** A low table of smoked glass on a dark frame, lit round its edge. */
function glassTable(scene: THREE.Object3D, x: number, z: number, w: number, d: number, glow: string): void {
  box(w, 0.04, d, '#2a2340', x, 0.42, z, scene);
  box(w + 0.02, 0.012, d + 0.02, glow, x, 0.396, z, scene, { glow: true, cast: false });
  for (const s of [-1, 1]) box(0.06, 0.38, d - 0.12, INK, x + s * (w / 2 - 0.08), 0.19, z, scene);
}

/** The meeting table's skyline, standing up off it in light. Made once and kept. */
const SKYLINE = keep(new THREE.MeshBasicMaterial({ color: MAGENTA, transparent: true, opacity: 0.5, blending: THREE.AdditiveBlending, depthWrite: false }));

/** The meeting table: a dark top lit round its edge on two pedestals, with the city standing up in light off a projector in its middle. */
function skylineTable(scene: THREE.Object3D, x: number, z: number, w: number, d: number): void {
  box(w, 0.07, d, DARK, x, 0.74, z, scene);
  box(w + 0.02, 0.015, d + 0.02, CYAN, x, 0.7, z, scene, { glow: true, cast: false });
  for (const s of [-1, 1]) {
    box(0.16, 0.7, d * 0.55, INK, x + s * (w / 2 - 0.45), 0.36, z, scene);
    box(0.5, 0.04, d * 0.7, INK, x + s * (w / 2 - 0.45), 0.02, z, scene, { cast: false });
  }
  box(0.62, 0.02, 0.3, INK, x, 0.785, z, scene, { cast: false });
  box(0.58, 0.006, 0.26, CYAN, x, 0.797, z, scene, { glow: true, cast: false });
  [0.22, 0.36, 0.28, 0.5, 0.3, 0.42, 0.26].forEach((h, k) => {
    const tower = new THREE.Mesh(geo(0.07, h, 0.07), SKYLINE);
    tower.position.set(x - 0.24 + k * 0.08, 0.8 + h / 2, z + (k % 2 ? 0.05 : -0.05));
    scene.add(tower);
  });
}

/** A jukebox facing `rot`: a dark cabinet stepped in at the top, neon up both sides and over it, the records lit amber behind glass, and a grille. */
function jukebox(parent: THREE.Object3D, x: number, z: number, rot: number): void {
  const g = placed(parent, x, z, rot);
  box(0.7, 1.08, 0.5, DARK, 0, 0.54, 0, g);
  box(0.58, 0.16, 0.46, DARK, 0, 1.16, 0, g);
  box(0.44, 0.1, 0.42, DARK, 0, 1.29, 0, g);
  for (const s of [-1, 1]) box(0.035, 1.1, 0.035, s < 0 ? MAGENTA : CYAN, s * 0.33, 0.62, 0.24, g, { glow: true, cast: false });
  box(0.46, 0.035, 0.035, VIOLET, 0, 1.36, 0.2, g, { glow: true, cast: false });
  box(0.44, 0.28, 0.012, AMBER, 0, 0.9, 0.252, g, { glow: true, cast: false });
  for (let k = 0; k < 5; k++) box(0.012, 0.22, 0.01, INK, -0.16 + k * 0.08, 0.9, 0.262, g, { cast: false });
  box(0.5, 0.34, 0.012, INK, 0, 0.38, 0.252, g, { cast: false });
  for (let k = 0; k < 4; k++) box(0.46, 0.02, 0.01, STEEL, 0, 0.26 + k * 0.08, 0.262, g, { cast: false });
}

/** What stands on the cabinets against the right wall: two little monitors on the long one, a lava lamp and a stack of game cartridges on the short one. */
function cabinetTops(long: THREE.Object3D, short: THREE.Object3D): void {
  for (const [dx, color] of [[-0.45, CYAN], [0.4, MAGENTA]] as const) {
    box(0.42, 0.34, 0.36, STEEL, dx, 1.04, 0, long);
    box(0.34, 0.25, 0.01, color, dx, 1.05, 0.185, long, { glow: true, cast: false });
  }
  box(0.14, 0.06, 0.14, INK, -0.35, 0.9, 0, short);
  box(0.09, 0.3, 0.09, MAGENTA, -0.35, 1.08, 0, short, { glow: true, cast: false });
  box(0.12, 0.05, 0.12, INK, -0.35, 1.255, 0, short, { cast: false });
  [VIOLET, STEEL, CYAN, STEEL].forEach((color, k) => box(0.2, 0.03, 0.14, color, 0.3, 0.885 + k * 0.03, 0, short, { cast: false }));
}

/** A floor lamp of one tall neon tube on a weighted foot. */
function tubeLamp(parent: THREE.Object3D, x: number, z: number, color: string): void {
  box(0.34, 0.05, 0.34, INK, x, 0.025, z, parent);
  box(0.08, 2.3, 0.08, color, x, 1.2, z, parent, { glow: true, cast: false });
  box(0.12, 0.05, 0.12, INK, x, 2.375, z, parent, { cast: false });
}

/** A synthwave sunset: a sun cut in bands over a grid running off to the horizon, under a violet sky. */
const sunset: Art = (g, w, h) => {
  const horizon = h * 0.6;
  const sky = g.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, '#1a0638');
  sky.addColorStop(1, '#ff4fa8');
  g.fillStyle = sky;
  g.fillRect(0, 0, w, horizon);
  const r = Math.min(w, h) * 0.28;
  const sun = g.createLinearGradient(0, horizon - r, 0, horizon);
  sun.addColorStop(0, '#ffe46a');
  sun.addColorStop(1, '#ff5a8a');
  g.fillStyle = sun;
  g.beginPath();
  g.arc(w / 2, horizon, r, Math.PI, 0);
  g.fill();
  // The bands cut out of its lower half show the sky behind.
  g.fillStyle = sky;
  for (let k = 0; k < 4; k++) g.fillRect(w / 2 - r, horizon - r * (0.5 - k * 0.13), r * 2, Math.max(1, r * (0.04 + k * 0.025)));
  g.fillStyle = '#0d0420';
  g.fillRect(0, horizon, w, h - horizon);
  g.strokeStyle = 'rgba(0,229,255,.9)';
  g.lineWidth = Math.max(1, h / 90);
  g.beginPath();
  for (let k = 1; k <= 6; k++) {
    const y = horizon + (h - horizon) * (k / 6) ** 2;
    g.moveTo(0, y);
    g.lineTo(w, y);
  }
  for (let k = -6; k <= 6; k++) {
    g.moveTo(w / 2 + k * w * 0.04, horizon);
    g.lineTo(w / 2 + k * w * 0.3, h);
  }
  g.stroke();
};

/** A circuit board in light: traces turning at right angles between pads, on green-black. */
const circuit: Art = (g, w, h) => {
  g.fillStyle = '#04110f';
  g.fillRect(0, 0, w, h);
  const next = seeded(331);
  const pad = Math.max(2, w / 30);
  g.lineWidth = Math.max(1, w / 60);
  for (let k = 0; k < 14; k++) {
    let x = next() * w;
    let y = next() * h;
    const color = k % 4 === 0 ? MAGENTA : CYAN;
    g.strokeStyle = color;
    g.fillStyle = color;
    g.fillRect(x - pad / 2, y - pad / 2, pad, pad);
    g.beginPath();
    g.moveTo(x, y);
    for (let s = 0; s < 4; s++) {
      if (s % 2 === 0) x = Math.max(pad, Math.min(w - pad, x + (next() - 0.5) * w * 0.6));
      else y = Math.max(pad, Math.min(h - pad, y + (next() - 0.5) * h * 0.6));
      g.lineTo(x, y);
    }
    g.stroke();
    g.fillRect(x - pad / 2, y - pad / 2, pad, pad);
  }
};

/** A test card gone wrong: bars of colour, slipped sideways where the signal broke up, under scanlines. */
const glitch: Art = (g, w, h) => {
  const bars = [CYAN, MAGENTA, LIME, VIOLET, AMBER, '#f4f2ff', '#0b0619'];
  const bw = w / bars.length;
  bars.forEach((color, k) => {
    g.fillStyle = color;
    g.fillRect(k * bw, 0, bw + 1, h);
  });
  const next = seeded(97);
  for (let k = 0; k < 7; k++) {
    const y = Math.floor(next() * h);
    const bh = Math.max(1, Math.floor(h * (0.02 + next() * 0.06)));
    g.drawImage(g.canvas, 0, y, w, bh, Math.round((next() - 0.5) * w * 0.4), y, w, bh);
  }
  g.fillStyle = 'rgba(0,0,0,.28)';
  for (let y = 0; y < h; y += 3) g.fillRect(0, y, w, 1);
};

/** Byte in neon: a cat's head in one tube, ears up and whiskers out. */
function neonCat(color: string): THREE.CanvasTexture {
  const w = 220;
  const h = 200;
  return neonTexture(w, h, color, (g) => ({
    line: 9,
    trace: () => {
      g.beginPath();
      g.moveTo(52, 82);
      g.lineTo(60, 26);
      g.lineTo(94, 58);
      g.quadraticCurveTo(110, 54, 126, 58);
      g.lineTo(160, 26);
      g.lineTo(168, 82);
      g.quadraticCurveTo(180, 166, 110, 172);
      g.quadraticCurveTo(40, 166, 52, 82);
      // The eyes, the nose and mouth, and the whiskers.
      for (const ex of [84, 136]) {
        g.moveTo(ex - 9, 104);
        g.quadraticCurveTo(ex, 94, ex + 9, 104);
      }
      g.moveTo(102, 124);
      g.lineTo(118, 124);
      g.moveTo(110, 128);
      g.quadraticCurveTo(100, 142, 92, 136);
      g.moveTo(110, 128);
      g.quadraticCurveTo(120, 142, 128, 136);
      for (const s of [-1, 1]) {
        for (const dy of [-6, 8]) {
          g.moveTo(110 + s * 42, 128 + dy * 0.3);
          g.lineTo(110 + s * 96, 122 + dy);
        }
      }
      g.stroke();
    },
  }));
}

/**
 * The Cyberpunk front: black vinyl by reception with a gaming chair across
 * from it, the meeting table with the city standing up off it in light, a
 * lounge on a cyan rug, a jukebox by the cabinets and neon tube lamps in the
 * corners. Windows onto the rain on the front and right walls, between neon
 * signs, backlit posters, a clock and a big screen. Returns the step for the
 * clock and the rain.
 */
export function cyberpunkFront(scene: THREE.Object3D, walls: Walls): (t: number) => void {
  const night = nightView();
  waitingArea(scene, {
    rug: [MAGENTA, '#16131f'],
    sofa: VINYL,
    table: (x, z) => glassTable(scene, x, z, 0.7, 1.1, MAGENTA),
    seat: (x, z, rot) => gamingChair(scene, x, z, facing(rot), CYAN),
  });
  meetingArea(scene, (x, z, w, d) => skylineTable(scene, x, z, w, d), gamingChair);
  loungeArea(scene, {
    rug: [CYAN, '#16131f'],
    sofa: VIOLET_VINYL,
    table: (x, z) => glassTable(scene, x, z, 1.3, 0.7, CYAN),
    seat: (x, z, rot) => armchair(scene, x, z, rot, VINYL),
  });
  const { long, short } = rightCabinets(scene, '#15131e', '#262233');
  cabinetTops(long, short);
  jukebox(scene, BESIDE_CABINETS.x, BESIDE_CABINETS.z, BESIDE_CABINETS.rot);
  (['left', 'front', 'right'] as const).forEach((wall, k) => tubeLamp(walls[wall], CORNERS[wall].x, CORNERS[wall].z, [MAGENTA, CYAN, VIOLET][k] as string));

  const right = onWall(walls, 'right');
  for (const x of HUNG.right.windows) cityWindow(right, x, night);
  neonSign(right, HUNG.right.overPerks, 3.0, 2.5, 0.5, neonWord('INSERT COIN', CYAN, 500, 100));
  const [clockAt, catAt] = HUNG.right.overLounge;
  const clock = wallClock(right, clockAt, 3.3, MAGENTA, INK, CYAN);
  neonSign(right, catAt, 2.6, 1.1, 1.0, neonCat(MAGENTA));

  const front = onWall(walls, 'front');
  const posters = [sunset, circuit, glitch];
  HUNG.front.overLounge.forEach((x, k) => wallScreen(front, x, 2.4, 0.75, 0.95, INK, posters[k] as Art));
  for (const x of HUNG.front.windows) cityWindow(front, x, night);
  wallScreen(front, HUNG.front.overTable, 2.5, 2.8, 1.6, INK, dashboard('#0b0619', CYAN, MAGENTA));
  wallScreen(front, HUNG.front.overWaiting, 2.6, 2.0, 1.3, INK, sunset);
  return (t) => {
    clock(t);
    night.step(t);
  };
}
