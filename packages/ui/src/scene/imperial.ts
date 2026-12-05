import * as THREE from 'three';
import { box, floorSlab, geo, keep, mat, onEveryWall, onWall, pick, rand, DOOR_Z, WINDOWS, type Walls } from './boxkit.js';
import { surface } from './shading.js';
import {
  armchair,
  banner,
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
  wallScreen,
  type Art,
  type Upholstery,
} from './lounge.js';
import { ROOM_CENTER } from './view.js';
import { bugScreen, pixelScreen } from './screens.js';
import type { IdeaCounts } from './room.js';
import type { Palette } from './skin.js';

/**
 * The Imperial deck: the same room and layout as the office, fitted out as a
 * control room aboard a battle station. Black deck plates under cold white
 * light, pale gray wall panels lit along the top, viewports onto open space,
 * black archive racks and a computer bank along the back wall, gray consoles
 * pushed together in fours with their screens tipped up at whoever sits
 * there, and a blast door. Space shows all round the room.
 */

const STEEL = '#6b7179';
const STEEL_DARK = '#4a4f57';
const PANEL = '#5d636b';
const SEAM = '#6a7078';
const GUNMETAL = '#2c2f36';
const BLACK = '#1d1f24';
const VOID = '#0b0c10';
const LIGHT = '#eef4ff';
const RED = '#ff4a3a';
const GREEN = '#4fe08a';
const BLUE = '#4fa3ff';
const AMBER = '#ffc94a';
/** Lit buttons on the consoles. */
const BUTTONS = [RED, GREEN, BLUE, AMBER];
/** The lit labels on the ends of data tapes. */
const TAPE_LIGHTS = [BLUE, BLUE, RED, GREEN, LIGHT];
/** Medal ribbons. */
const RIBBONS = ['#c8553d', '#3b6ea8', '#3e9a5c', '#e0c040'];

/** A seeded run of fractions, so a rebuild draws the same thing every time. */
function seeded(seed: number): () => number {
  let r = seed;
  return () => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647;
  };
}

/** A canvas texture in true colour, drawn now, and again once the web fonts have loaded. */
function lettered(w: number, h: number, paint: (g: CanvasRenderingContext2D) => void): THREE.CanvasTexture {
  const screen = pixelScreen(w, h);
  screen.tex.colorSpace = THREE.SRGBColorSpace;
  const draw = (): void => {
    if (!screen.g) return;
    paint(screen.g);
    screen.tex.needsUpdate = true;
  };
  draw();
  void document.fonts?.ready.then(draw);
  return screen.tex;
}

/* ---------- space ---------- */

/** The office camera's axes from its first corner: into the screen, across it to the right, and up it. */
const INTO = new THREE.Vector3(-20, -17, -20).normalize();
const ACROSS = new THREE.Vector3(1, 0, -1).normalize();
const UP = new THREE.Vector3().crossVectors(ACROSS, INTO);
/**
 * A point out in space, `across` and `up` from the middle of the room as the
 * camera sees it, and `depth` beyond it: past 20 it is behind the whole room.
 * Relative to the middle of the floor, which is where `space` puts its group.
 */
function inSpace(across: number, up: number, depth: number): THREE.Vector3 {
  return new THREE.Vector3().addScaledVector(ACROSS, across).addScaledVector(UP, up).addScaledVector(INTO, depth);
}

/** Faint stars and bright ones, made once and shared by every rebuild of the room. */
const STARFIELDS = [
  { count: 2600, size: 1.5, seed: 11 },
  { count: 420, size: 2.6, seed: 23 },
].map(({ count, size, seed }) => {
  const next = seeded(seed);
  const tints = ['#ffffff', '#dfe8ff', '#ffe9c8', '#c8d8ff'];
  const positions = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const c = new THREE.Color();
  for (let i = 0; i < count; i++) {
    // Wide and tall enough to fill the stage zoomed right out and panned to an edge.
    const p = inSpace((next() - 0.5) * 170, (next() - 0.5) * 100, 40 + next() * 110);
    c.set(tints[Math.floor(next() * tints.length)] as string).multiplyScalar(0.45 + next() * 0.55);
    positions.set([p.x, p.y, p.z], i * 3);
    colors.set([c.r, c.g, c.b], i * 3);
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  return { geometry, material: keep(new THREE.PointsMaterial({ size, sizeAttenuation: false, vertexColors: true })) };
});

/** A gray moon, drawn chunky like the screens, lit from the upper left. */
function moon(): THREE.Sprite {
  const n = 48;
  const screen = pixelScreen(n, n);
  screen.tex.colorSpace = THREE.SRGBColorSpace;
  const g = screen.g;
  if (g) {
    const r = n / 2 - 1;
    const craters: Array<[number, number, number]> = [
      [16, 17, 5],
      [30, 28, 7],
      [19, 33, 3],
      [33, 13, 3],
      [11, 26, 2],
      [26, 40, 2],
    ];
    for (let y = 0; y < n; y++) {
      for (let x = 0; x < n; x++) {
        const dx = (x + 0.5 - n / 2) / r;
        const dy = (y + 0.5 - n / 2) / r;
        const d2 = dx * dx + dy * dy;
        if (d2 > 1) continue;
        const lit = Math.max(0, -0.55 * dx - 0.5 * dy + 0.67 * Math.sqrt(1 - d2));
        const pit = craters.some(([cx, cy, cr]) => (x - cx) ** 2 + (y - cy) ** 2 <= cr * cr) ? 0.76 : 1;
        const v = Math.round((26 + 172 * lit) * pit);
        g.fillStyle = `rgb(${v},${v + 2},${v + 6})`;
        g.fillRect(x, y, 1, 1);
      }
    }
  }
  const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: screen.tex, transparent: true }));
  // In front of every star, still far behind the room.
  sprite.position.copy(inSpace(-10, -5.3, 30));
  sprite.scale.set(3.6, 3.6, 1);
  return sprite;
}

/**
 * Open space all round the room: stars wherever the floor is not, and a moon
 * off in the dark. It is laid out behind the room as the camera sees it from
 * its first corner, round the middle of the floor, so turning the group with
 * the view keeps it behind the room from every corner.
 */
export function space(scene: THREE.Object3D): THREE.Group {
  const group = new THREE.Group();
  group.position.set(ROOM_CENTER.x, 0, ROOM_CENTER.z);
  scene.add(group);
  for (const { geometry, material } of STARFIELDS) group.add(new THREE.Points(geometry, material));
  group.add(moon());
  return group;
}

/* ---------- the room ---------- */

/** Polished black deck plates with pale seams, and light strips set into the walkways. */
export function deckFloor(scene: THREE.Object3D): void {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 320;
  const g = c.getContext('2d');
  if (g) {
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 20; j++) {
        const v = Math.floor(rand(-3, 3));
        const base = (i + j) % 2 === 0 ? 27 : 23;
        g.fillStyle = `rgb(${base + v},${base + 2 + v},${base + 7 + v})`;
        g.fillRect(i * 16, j * 16, 16, 16);
        // The ceiling light, caught along the far edge of each plate.
        g.fillStyle = 'rgba(200,215,240,.07)';
        g.fillRect(i * 16 + 1, j * 16 + 1, 14, 2);
        g.fillStyle = 'rgba(74,80,90,.5)';
        g.fillRect(i * 16, j * 16, 16, 1);
        g.fillRect(i * 16, j * 16, 1, 16);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  floorSlab(scene, tex, '#16181d', LIGHT);

  // In the corridors, clear of the desks, lying the way each corridor runs.
  const strip = (x: number, z: number, alongX: boolean): void => {
    box(alongX ? 0.7 : 0.08, 0.012, alongX ? 0.08 : 0.7, LIGHT, x, 0.006, z, scene, { glow: true, cast: false });
  };
  for (const x of [-4, -0.6, 3.2, 6.6, 9.2]) strip(x, 0.25, true);
  for (const x of [-4, -0.6, 3.2, 6.6, 9.2]) strip(x, 6.6, true);
  for (const x of [-4, 3.2, 8.4]) strip(x, -6.2, true);
  for (const x of [-7.6, -0.6, 6.6]) {
    strip(x, -3.0, false);
    strip(x, 3.3, false);
  }
}

/** Seams between the wall panels, a darker band along the foot, and light bars up near the top. */
export function wallPanels(walls: Walls): void {
  onEveryWall(walls, (wall) => {
    for (let x = -8; x <= 8; x += 2) box(0.04, 4.7, 0.02, SEAM, x, 2.6, -9.995, wall, { cast: false });
    box(20, 0.8, 0.03, '#737981', 0, 0.65, -9.985, wall, { cast: false });
    box(20, 0.04, 0.04, '#3a3e45', 0, 1.07, -9.98, wall, { cast: false });
    box(20, 0.03, 0.02, SEAM, 0, 4.0, -9.99, wall, { cast: false });
    for (let x = -8.75; x < 10; x += 2.5) {
      box(1.2, 0.16, 0.04, '#3a3e45', x, 4.45, -9.98, wall, { cast: false });
      box(1.1, 0.09, 0.03, LIGHT, x, 4.45, -9.955, wall, { glow: true, cast: false });
    }
  });
}

/** Stars on black, for a viewport; the back wall's has the edge of a planet in it. */
function spaceView(seed: number, planet: boolean): THREE.MeshBasicMaterial {
  const w = 60;
  const h = 84;
  const screen = pixelScreen(w, h);
  screen.tex.colorSpace = THREE.SRGBColorSpace;
  const g = screen.g;
  if (g) {
    const next = seeded(seed);
    g.fillStyle = '#03040a';
    g.fillRect(0, 0, w, h);
    for (let i = 0; i < 80; i++) {
      g.fillStyle = next() < 0.15 ? '#ffffff' : `rgba(220,230,255,${(0.3 + next() * 0.5).toFixed(2)})`;
      g.fillRect(Math.floor(next() * w), Math.floor(next() * h), 1, 1);
    }
    if (planet) {
      const [cx, cy, r] = [6, 104, 46];
      for (let y = h - 34; y < h; y++) {
        for (let x = 0; x < w; x++) {
          const dx = (x + 0.5 - cx) / r;
          const dy = (y + 0.5 - cy) / r;
          const d2 = dx * dx + dy * dy;
          if (d2 > 1) continue;
          const lit = Math.max(0, 0.6 * dx - 0.55 * dy + 0.58 * Math.sqrt(1 - d2));
          const band = Math.sin(y * 0.9 + x * 0.12) > 0.4 ? 0.88 : 1;
          g.fillStyle = `rgb(${Math.round((24 + 110 * lit) * band)},${Math.round((36 + 130 * lit) * band)},${Math.round((58 + 150 * lit) * band)})`;
          g.fillRect(x, y, 1, 1);
        }
      }
    }
  }
  return new THREE.MeshBasicMaterial({ map: screen.tex });
}

/** One viewport, drawn as on `onWall`'s group: a heavy frame round a pane of space, its corners cut off at forty-five degrees. */
function viewport(wall: THREE.Object3D, x: number, view: THREE.Material): void {
  const y = 2.5;
  // Sizes are along the wall, up it, and through it; `out` is how far into the room a part stands.
  const part = (wide: number, h: number, thick: number, color: string, out: number, py: number, at = x): THREE.Mesh =>
    box(wide, h, thick, color, at, py, -10 + out, wall, { cast: false });
  part(2.1, 2.7, 0.1, STEEL_DARK, 0.05, y);
  part(1.8, 2.4, 0.06, BLACK, 0.12, y);
  const pane = new THREE.Mesh(new THREE.PlaneGeometry(1.5, 2.1), view);
  pane.position.set(x, y, -9.845);
  wall.add(pane);
  for (const dy of [-1, 1]) {
    for (const dw of [-1, 1]) part(0.3, 0.3, 0.04, BLACK, 0.17, y + dy * 1.05, x + dw * 0.75).rotation.z = Math.PI / 4;
  }
  part(2.1, 0.08, 0.3, STEEL, 0.15, y - 1.39);
  part(2.1, 0.06, 0.16, STEEL, 0.08, y + 1.38);
}

/** Viewports where the office has its windows: three along the left wall and one in the back wall. */
export function viewports(walls: Walls): void {
  const left = onWall(walls, 'left');
  const view = spaceView(5, false);
  for (const x of WINDOWS.left) viewport(left, x, view);
  viewport(onWall(walls, 'back'), WINDOWS.back, spaceView(9, true));
}

/** Yellow and black diagonal stripes, for the edges of the blast door. */
function hazardStripes(): THREE.CanvasTexture {
  const screen = pixelScreen(16, 128);
  screen.tex.colorSpace = THREE.SRGBColorSpace;
  const g = screen.g;
  if (g) {
    g.fillStyle = '#1a1b1f';
    g.fillRect(0, 0, 16, 128);
    g.fillStyle = '#f2c230';
    for (let y = 0; y < 160; y += 16) {
      g.beginPath();
      g.moveTo(0, y);
      g.lineTo(0, y + 8);
      g.lineTo(16, y - 8);
      g.lineTo(16, y - 16);
      g.closePath();
      g.fill();
    }
  }
  return screen.tex;
}

/**
 * The door as a blast door: two leaves that part sideways into jambs wide
 * enough to swallow them, hazard stripes up both edges, and a light over it
 * that turns from red to green as it opens. Returns the per-frame step.
 */
export function blastDoor(scene: THREE.Object3D, P: Palette): (open: boolean, dt: number) => void {
  const z = DOOR_Z;
  // The way through, dark behind the leaves.
  box(0.04, 2.5, 1.4, VOID, -9.98, 1.25, z, scene, { cast: false });
  const stripes = surface({ map: hazardStripes() });
  for (const s of [-1, 1]) {
    box(0.24, 2.84, 0.72, P.doorFrame, -9.88, 1.42, z + s * 1.01, scene);
    box(0.01, 2.5, 0.03, BLACK, -9.755, 1.3, z + s * 1.2, scene, { cast: false });
    const edge = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 2.6), stripes);
    edge.position.set(-9.755, 1.3, z + s * 0.77);
    edge.rotation.y = Math.PI / 2;
    scene.add(edge);
  }
  box(0.26, 0.34, 2.74, P.doorFrame, -9.87, 2.67, z, scene);
  box(0.02, 0.05, 1.2, P.doorLight, -9.735, 2.6, z, scene, { glow: true, cast: false });
  const shut = mat(RED, true);
  const clear = mat(GREEN, true);
  const signal = box(0.02, 0.07, 0.22, RED, -9.735, 2.75, z, scene, { glow: true, cast: false });

  // The leaves sit inside the jambs' depth, so a retracted leaf is hidden in its jamb.
  const leaves = [-1, 1].map((s) => {
    const leaf = new THREE.Group();
    leaf.position.set(-9.9, 0, z + s * 0.33);
    scene.add(leaf);
    box(0.08, 2.5, 0.66, P.doorLeaf, 0, 1.25, 0, leaf, { cast: false });
    for (const dz of [-0.14, 0.14]) box(0.01, 2.2, 0.035, PANEL, 0.045, 1.25, dz, leaf, { cast: false });
    box(0.01, 0.12, 0.6, PANEL, 0.045, 1.3, 0, leaf, { cast: false });
    box(0.012, 2.5, 0.03, GUNMETAL, 0.045, 1.25, -s * 0.315, leaf, { cast: false });
    return { leaf, s };
  });

  let open = 0;
  let lit = false;
  return (wantOpen, dt) => {
    const target = wantOpen ? 1 : 0;
    // Snaps open and slides shut a little slower.
    open = dt <= 0 ? target : open + (target - open) * Math.min(1, dt * (wantOpen ? 6 : 3.5));
    for (const { leaf, s } of leaves) leaf.position.z = z + s * (0.33 + 0.68 * open);
    const nowLit = open > 0.5;
    if (nowLit !== lit) {
      lit = nowLit;
      signal.material = lit ? clear : shut;
    }
  };
}

/** Paints the crest `n` pixels across with its top left at (left, top), drawn chunky: gray on black in a gray ring. */
function paintCrest(g: CanvasRenderingContext2D, left: number, top: number, n: number): void {
  const c = n / 2;
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; x++) {
      const dx = x + 0.5 - c;
      const dy = y + 0.5 - c;
      const d = Math.hypot(dx, dy);
      if (d > c - 0.5) continue;
      // Six spokes, one straight up, widening from the hub out to the rim.
      const a = Math.atan2(dy, dx) + Math.PI / 2;
      const sector = Math.PI / 3;
      const off = Math.abs(a - Math.round(a / sector) * sector) * d;
      const rim = d > c * 0.64 && d < c * 0.82;
      const hub = d > c * 0.16 && d < c * 0.3;
      const spoke = d >= c * 0.3 && d <= c * 0.64 && off < 1.1 + (d - c * 0.3) * 0.42;
      g.fillStyle = d > c - 2.5 ? '#5d636b' : rim || hub || spoke ? '#c9cdd2' : '#2c2f36';
      g.fillRect(left + x, top + y, 1, 1);
    }
  }
}

/** The Imperial crest on a round plate, high on the back wall over the computer bank. */
export function crest(scene: THREE.Object3D): void {
  const n = 56;
  const screen = pixelScreen(n, n);
  screen.tex.colorSpace = THREE.SRGBColorSpace;
  if (screen.g) paintCrest(screen.g, 0, 0, n);
  const plate = new THREE.Mesh(new THREE.PlaneGeometry(1.4, 1.4), surface({ map: screen.tex, alphaTest: 0.5 }));
  plate.position.set(-0.2, 3.55, -7.975);
  scene.add(plate);
}

/** A supply crate, banded top and bottom, stencilled on the sides that face the room. */
function crate(scene: THREE.Object3D, x: number, y: number, z: number, turn: number): void {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  g.rotation.y = turn;
  scene.add(g);
  box(0.62, 0.5, 0.62, '#3d4249', 0, 0.25, 0, g);
  for (const by of [0.03, 0.47]) box(0.64, 0.06, 0.64, GUNMETAL, 0, by, 0, g);
  box(0.24, 0.1, 0.01, '#c9cdd2', -0.1, 0.27, 0.315, g, { cast: false });
  box(0.08, 0.1, 0.01, '#b8382c', 0.16, 0.27, 0.315, g, { cast: false });
  box(0.01, 0.1, 0.24, '#c9cdd2', 0.315, 0.27, 0.1, g, { cast: false });
}

/** Crates stacked where the office keeps its plants: corners no one walks through. */
export function crateStacks(scene: THREE.Object3D): void {
  crate(scene, -9.5, 0, -7.55, 0.05);
  crate(scene, -8.86, 0, -7.6, -0.08);
  crate(scene, -9.3, 0.5, -7.56, 0.22);
  crate(scene, -9.5, 0, 7.4, 0.1);
  crate(scene, 9.45, 0, -3.95, 0);
  crate(scene, 9.42, 0, -3.28, 0.12);
  crate(scene, 9.44, 0.5, -3.62, -0.12);
}

/**
 * A black archive rack where the office has a bookshelf: rows of data tapes,
 * some with a lit label, once the repos are found; bare shelves with a red
 * light at each until then.
 */
export function archiveRack(scene: THREE.Object3D, x: number, z: number, P: Palette, stocked = true): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  scene.add(g);
  box(1.9, 3.2, 0.1, P.shelfFrame, 0, 1.6, -0.25, g);
  for (const sx of [-0.9, 0.9]) {
    box(0.1, 3.2, 0.6, P.shelfFrame, sx, 1.6, 0, g);
    box(0.02, 2.9, 0.02, BLUE, sx, 1.6, 0.305, g, { glow: true, cast: false });
  }
  box(1.9, 0.1, 0.6, P.shelfFrame, 0, 3.2, 0, g);
  for (let s = 0; s < 4; s++) {
    const y = 0.1 + s * 0.78;
    box(1.8, 0.06, 0.58, P.shelf, 0, y, 0, g);
    box(0.06, 0.03, 0.01, stocked ? GREEN : RED, 0.76, y, 0.295, g, { glow: true, cast: false });
    if (!stocked) continue;
    let bx = -0.82;
    while (bx < 0.74) {
      const w = rand(0.07, 0.1);
      const h = rand(0.46, 0.58);
      if (Math.random() < 0.06) {
        bx += w;
        continue;
      }
      box(w, h, 0.42, pick(P.books), bx + w / 2, y + 0.03 + h / 2, 0.02, g, { cast: false });
      if (Math.random() < 0.45) {
        box(w * 0.6, 0.035, 0.01, pick(TAPE_LIGHTS), bx + w / 2, y + h - 0.05, 0.235, g, { glow: true, cast: false });
      }
      bx += w + 0.012;
    }
  }
}

/**
 * The caf dispenser on a steel counter, where the office has its coffee. Its
 * light goes green while someone is taking a cup. Returns the per-frame step.
 */
export function cafDispenser(scene: THREE.Object3D): (t: number, busy: boolean) => void {
  const x = -9.5;
  const z = 0.25;
  box(0.8, 0.92, 1.4, STEEL_DARK, x, 0.46, z, scene);
  box(0.84, 0.05, 1.44, BLACK, x, 0.945, z, scene);
  for (const dz of [-0.35, 0.35]) box(0.01, 0.7, 0.64, PANEL, x + 0.405, 0.46, z + dz, scene, { cast: false });

  // The dispenser at the back end of the counter, its cup bay turned to the room.
  const dz = z - 0.3;
  box(0.52, 1.1, 0.62, STEEL, x - 0.12, 1.52, dz, scene);
  box(0.56, 0.06, 0.66, STEEL_DARK, x - 0.12, 2.1, dz, scene);
  box(0.03, 0.36, 0.4, VOID, x + 0.155, 1.24, dz, scene, { cast: false });
  box(0.12, 0.04, 0.1, '#9aa1aa', x + 0.12, 1.4, dz, scene, { cast: false });
  box(0.14, 0.02, 0.24, '#3a3e45', x + 0.1, 0.985, dz, scene, { cast: false });
  box(0.02, 0.14, 0.3, VOID, x + 0.15, 1.72, dz, scene, { cast: false });
  box(0.01, 0.04, 0.22, '#4fe0b0', x + 0.162, 1.74, dz, scene, { glow: true, cast: false });
  const ready = mat(GREEN, true);
  const idle = mat('#16402a');
  const light = box(0.02, 0.05, 0.05, '#16402a', x + 0.162, 1.9, dz, scene, { cast: false });

  // A stack of cups at the front end, and a mug left out.
  for (let k = 0; k < 3; k++) box(0.12, 0.05, 0.12, '#d9dde2', x - 0.05, 0.995 + k * 0.05, z + 0.5, scene, { cast: false });
  box(0.12, 0.13, 0.12, BLACK, x + 0.2, 1.035, z + 0.28, scene);

  let lit = false;
  return (_t, busy) => {
    if (busy === lit) return;
    lit = busy;
    light.material = busy ? ready : idle;
  };
}

/* ---------- the room's fixtures ---------- */

/**
 * Bug Blaster on a gunnery console, where the office has its arcade cabinet:
 * the screen in a black housing under a hood, a control deck with a firing
 * grip and buttons under each player's hands, the game's name lit across
 * the top, and a panel of switches on the wall above it.
 */
export function gunneryConsole(scene: THREE.Object3D): { hit: THREE.Mesh; draw: (t: number, playing: boolean) => void } {
  const z = -3.4;

  // Back to the left wall, facing into the room along +x.
  box(0.8, 0.84, 1.5, GUNMETAL, -9.6, 0.42, z, scene);
  box(0.02, 0.5, 1.3, BLACK, -9.19, 0.45, z, scene, { cast: false });
  for (let k = 0; k < 6; k++) {
    box(0.02, 0.05, 0.1, k % 2 ? GREEN : RED, -9.175, 0.6, z - 0.45 + k * 0.18, scene, { glow: true, cast: false });
  }

  box(0.46, 0.1, 1.5, STEEL_DARK, -8.99, 0.88, z, scene);
  box(0.02, 0.04, 1.5, BLUE, -8.75, 0.88, z, scene, { glow: true, cast: false });
  // A grip in the left hand and buttons under the right, for whoever stands at each place.
  for (const pz of [z - 0.32, z + 0.32]) {
    box(0.08, 0.1, 0.08, BLACK, -8.92, 0.98, pz - 0.18, scene, { cast: false });
    box(0.06, 0.06, 0.2, '#15171b', -8.92, 1.05, pz - 0.18, scene, { cast: false });
    box(0.04, 0.03, 0.04, RED, -8.9, 1.09, pz - 0.26, scene, { glow: true, cast: false });
    box(0.06, 0.025, 0.06, GREEN, -8.94, 0.94, pz + 0.12, scene, { glow: true, cast: false });
    box(0.06, 0.025, 0.06, AMBER, -8.94, 0.94, pz + 0.24, scene, { glow: true, cast: false });
  }

  box(0.5, 1.06, 1.5, GUNMETAL, -9.75, 1.46, z, scene);
  box(0.04, 0.8, 1.22, VOID, -9.49, 1.46, z, scene, { cast: false });
  const screen = bugScreen();
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.08, 0.72), new THREE.MeshBasicMaterial({ map: screen.tex }));
  glass.position.set(-9.465, 1.46, z);
  glass.rotation.y = Math.PI / 2;
  scene.add(glass);
  box(0.62, 0.08, 1.56, STEEL_DARK, -9.69, 2.03, z, scene);

  box(0.3, 0.32, 1.5, BLACK, -9.85, 2.24, z, scene);
  const marquee = lettered(128, 26, (g) => {
    g.fillStyle = VOID;
    g.fillRect(0, 0, 128, 26);
    g.font = '700 17px Fredoka, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.fillStyle = RED;
    g.fillText('BUG BLASTER', 64, 14);
  });
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.3, 0.26), new THREE.MeshBasicMaterial({ map: marquee }));
  sign.position.set(-9.695, 2.24, z);
  sign.rotation.y = Math.PI / 2;
  scene.add(sign);

  box(0.05, 0.5, 0.62, BLACK, -9.975, 2.95, z, scene, { cast: false });
  for (let k = 0; k < 6; k++) {
    box(0.02, 0.07, 0.07, k < 3 ? RED : GREEN, -9.94, 3.06 - Math.floor(k / 3) * 0.2, z - 0.16 + (k % 3) * 0.16, scene, { glow: true, cast: false });
  }

  const hit = new THREE.Mesh(geo(1.1, 2.4, 1.6), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.set(-9.45, 1.2, z);
  hit.userData.kind = 'arcade';
  scene.add(hit);

  return { hit, draw: screen.draw };
}

/** A faint grid and scanlines over a display, so it reads as lit glass. */
function displayGlass(g: CanvasRenderingContext2D, w: number, h: number, rgb: string): void {
  g.fillStyle = `rgba(${rgb},.06)`;
  for (let x = 0; x < w; x += 16) g.fillRect(x, 0, 1, h);
  for (let y = 0; y < h; y += 16) g.fillRect(0, y, w, 1);
  g.fillStyle = `rgba(${rgb},.07)`;
  for (let y = 0; y < h; y += 4) g.fillRect(0, y, w, 1);
  g.strokeStyle = `rgba(${rgb},.9)`;
  g.lineWidth = 3;
  g.strokeRect(4, 4, w - 8, h - 8);
}

/** The ticket board as a wall display: blue on black, a column per state, a card per ticket. */
export function displayBoard(scene: THREE.Object3D): {
  mesh: THREE.Mesh;
  redraw: (counts: { todo: number; doing: number; done: number }) => void;
} {
  const x = 4.9;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 300;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;

  box(4.3, 2.5, 0.12, BLACK, x, 2.55, -7.95, scene, { cast: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 2.25), new THREE.MeshBasicMaterial({ map: tex }));
  mesh.position.set(x, 2.55, -7.88);
  mesh.userData.kind = 'board';
  scene.add(mesh);
  // A console ledge under it, with its controls lit.
  box(3.6, 0.1, 0.3, GUNMETAL, x, 1.2, -7.82, scene);
  box(3.6, 0.02, 0.02, BLUE, x, 1.2, -7.665, scene, { glow: true, cast: false });
  for (let k = 0; k < 8; k++) box(0.06, 0.02, 0.06, BUTTONS[k % BUTTONS.length] as string, x - 1.4 + k * 0.4, 1.255, -7.8, scene, { glow: true, cast: false });

  const redraw = (counts: { todo: number; doing: number; done: number }): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.fillStyle = '#030a16';
    g.fillRect(0, 0, 512, 300);
    displayGlass(g, 512, 300, '79,163,255');
    g.fillStyle = '#d6ebff';
    g.font = '700 30px Fredoka, sans-serif';
    g.fillText('Ticket board', 20, 42);
    const cols: Array<[string, number, string]> = [
      ['To do', counts.todo, '255,207,90'],
      ['Doing', counts.doing, '120,190,255'],
      ['Done', counts.done, '109,255,176'],
    ];
    cols.forEach(([label, n, rgb], i) => {
      const cx0 = 20 + i * 164;
      g.fillStyle = '#9fcfff';
      g.font = '700 20px "Atkinson Hyperlegible", sans-serif';
      g.fillText(`${label}  ${n}`, cx0, 82);
      g.fillStyle = 'rgba(79,163,255,.55)';
      g.fillRect(cx0, 92, 150, 2);
      for (let k = 0; k < Math.min(n, 8); k++) {
        const cx = cx0 + (k % 2) * 76;
        const cy = 106 + Math.floor(k / 2) * 46;
        g.fillStyle = `rgba(${rgb},.22)`;
        g.fillRect(cx, cy, 68, 38);
        g.strokeStyle = `rgba(${rgb},.9)`;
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
 * The Idea board as a briefing display, red on black, between the first
 * archive rack and the viewport: a lit card per idea in each lane. A click
 * opens the Ideas panel.
 */
export function briefingDisplay(scene: THREE.Object3D): { mesh: THREE.Mesh; redraw: (counts: IdeaCounts) => void } {
  const x = -4.8;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 336;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;

  box(2.85, 1.95, 0.12, BLACK, x, 2.45, -7.96, scene, { cast: false });
  box(2.65, 0.03, 0.03, RED, x, 1.5, -7.89, scene, { glow: true, cast: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.7), new THREE.MeshBasicMaterial({ map: tex }));
  mesh.position.set(x, 2.45, -7.89);
  mesh.userData.kind = 'ideas';
  scene.add(mesh);

  const lanes: Array<[keyof IdeaCounts, string, string]> = [
    ['inbox', 'Inbox', '255,226,122'],
    ['shaping', 'Shaping', '255,160,190'],
    ['ready', 'Ready', '170,240,160'],
    ['ticket', 'Ticketed', '160,200,255'],
  ];

  const redraw = (counts: IdeaCounts): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.fillStyle = '#120507';
    g.fillRect(0, 0, 512, 336);
    displayGlass(g, 512, 336, '255,90,74');
    g.fillStyle = '#ffe1d6';
    g.font = '700 28px Fredoka, sans-serif';
    g.fillText('Ideas', 20, 44);
    lanes.forEach(([key, label, rgb], i) => {
      const lx = 16 + i * 124;
      const n = counts[key];
      g.fillStyle = '#ffb8a8';
      g.font = '700 17px "Atkinson Hyperlegible", sans-serif';
      g.fillText(`${label}  ${n}`, lx, 86);
      for (let k = 0; k < Math.min(n, 6); k++) {
        const cx = lx + (k % 2) * 56;
        const cy = 98 + Math.floor(k / 2) * 76;
        g.fillStyle = `rgba(${rgb},.22)`;
        g.fillRect(cx, cy, 50, 58);
        g.strokeStyle = `rgba(${rgb},.9)`;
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

/** A medal on a little black stand, where the office puts a trophy for a finished ticket. */
export function medal(parent: THREE.Object3D, x: number, y: number, z: number, i: number): void {
  box(0.24, 0.04, 0.16, BLACK, x, y + 0.02, z, parent);
  box(0.2, 0.34, 0.03, '#15171b', x, y + 0.21, z - 0.05, parent);
  box(0.1, 0.13, 0.012, RIBBONS[i % RIBBONS.length] as string, x, y + 0.31, z - 0.03, parent, { cast: false });
  box(0.13, 0.13, 0.025, '#f0c23a', x, y + 0.17, z - 0.025, parent, { glow: true });
}

/* ---------- the stations ---------- */

/**
 * A gray console desk: a steel top on a pedestal at its outer end, a panel
 * between it and the console facing it, and its half of the raised spine
 * down the middle of the pod. `outer` is which end of the pod the desk is
 * at. Returns the top, which takes the clicks.
 */
export function consoleDesk(scene: THREE.Object3D, x: number, z: number, cz: number, side: number, outer: number): THREE.Mesh {
  const top = box(1.5, 0.06, 0.85, STEEL, x, 0.72, z, scene);
  box(0.44, 0.69, 0.78, PANEL, x + outer * 0.5, 0.345, z, scene);
  const end = x + outer * 0.725;
  for (const dz of [-0.13, 0.13]) {
    for (const y of [0.3, 0.46]) box(0.01, 0.08, 0.08, '#8a9199', end, y, z + dz, scene, { cast: false });
  }
  box(0.01, 0.025, 0.2, GREEN, end, 0.6, z, scene, { glow: true, cast: false });
  box(0.05, 0.69, 0.78, STEEL_DARK, x - outer * 0.72, 0.345, z, scene);
  box(1.4, 0.4, 0.04, STEEL_DARK, x, 0.45, cz + side * 0.04, scene);
  box(1.5, 0.26, 0.28, PANEL, x, 0.88, cz + side * 0.14, scene);
  return top;
}

/**
 * A console screen in a black housing under a hood, on a stand, tipped back
 * so it looks up at whoever sits on its `side`. Returns the screen.
 */
export function consoleScreen(scene: THREE.Object3D, x: number, z: number, side: number, color: string, lift = 0): THREE.Mesh {
  box(0.22, 0.16, 0.14, GUNMETAL, x, 0.83 + lift, z, scene);
  const tilt = new THREE.Group();
  tilt.position.set(x, 1.13 + lift, z);
  tilt.rotation.x = -side * 0.32;
  scene.add(tilt);
  box(0.68, 0.46, 0.1, BLACK, 0, 0, 0, tilt);
  box(0.72, 0.05, 0.16, STEEL_DARK, 0, 0.25, side * 0.02, tilt);
  return box(0.58, 0.36, 0.01, color, 0, -0.01, side * 0.051, tilt, { glow: true, cast: false });
}

/** A keyboard set into the console, with a block of lit buttons beside it. */
export function controlPanel(scene: THREE.Object3D, x: number, z: number, lift = 0): void {
  box(0.5, 0.03, 0.17, '#25282e', x - 0.06, 0.765 + lift, z, scene);
  for (let k = 0; k < 4; k++) {
    box(0.035, 0.014, 0.035, BUTTONS[k] as string, x + 0.27 + (k % 2) * 0.06, 0.757 + lift, z - 0.035 + Math.floor(k / 2) * 0.07, scene, {
      glow: true,
      cast: false,
    });
  }
}

/** A black swivel chair on a star base, a steel band across its back. */
export function swivelChair(scene: THREE.Object3D, x: number, z: number, dir: { x: number; z: number }): void {
  box(0.52, 0.08, 0.5, BLACK, x, 0.44, z, scene);
  box(0.06, 0.34, 0.06, STEEL_DARK, x, 0.23, z, scene);
  box(0.56, 0.04, 0.08, '#15171b', x, 0.05, z, scene);
  box(0.08, 0.04, 0.56, '#15171b', x, 0.05, z, scene);
  const bx = x - dir.x * 0.26;
  const bz = z - dir.z * 0.26;
  box(0.5, 0.7, 0.08, BLACK, bx, 0.86, bz, scene);
  box(0.52, 0.06, 0.09, PANEL, bx, 1.15, bz, scene);
}

/** The light down the middle of a pod's spine, which goes dark with the pod's light. */
export function spineLight(scene: THREE.Object3D, cx: number, cz: number): { mesh: THREE.Mesh; on: THREE.Material; off: THREE.Material } {
  const mesh = box(2.9, 0.02, 0.06, LIGHT, cx, 1.02, cz, scene, { glow: true, cast: false });
  return { mesh, on: mat(LIGHT, true), off: mat('#3a3e45') };
}

/**
 * Reception's console top, around the counter at (x, z) and its return at
 * (rx, rz): a comms unit where the office has a phone, a row of lit switches
 * along the counter, and a light strip down the front edge.
 */
export function receptionConsole(scene: THREE.Object3D, x: number, z: number, rx: number, rz: number): void {
  box(0.42, 0.09, 0.3, BLACK, x + 0.7, 0.86, z, scene);
  box(0.36, 0.012, 0.2, '#25282e', x + 0.7, 0.911, z, scene, { cast: false });
  for (let k = 0; k < 6; k++) {
    box(0.04, 0.014, 0.04, BUTTONS[k % BUTTONS.length] as string, x + 0.56 + (k % 3) * 0.08, 0.92, z - 0.04 + Math.floor(k / 3) * 0.08, scene, {
      glow: true,
      cast: false,
    });
  }
  box(0.12, 0.05, 0.04, '#9aa1aa', x + 0.86, 0.93, z + 0.1, scene, { cast: false });
  for (let k = 0; k < 8; k++) {
    box(0.05, 0.014, 0.05, BUTTONS[(k + 1) % BUTTONS.length] as string, x - 0.98 + k * 0.08, 0.817, z - 0.22, scene, { glow: true, cast: false });
  }
  box(2.3, 0.02, 0.02, BLUE, x, 0.79, z - 0.36, scene, { glow: true, cast: false });
  box(0.02, 0.02, 1.15, BLUE, rx + 0.36, 0.79, rz, scene, { glow: true, cast: false });
}

/* ---------- the front of the room ---------- */

/** The bench by reception, and the ready room's couch. */
const BENCH: Upholstery = { frame: STEEL_DARK, seat: BLACK, leg: GUNMETAL };
const READY_ROOM: Upholstery = { frame: GUNMETAL, seat: '#3a3e45', leg: BLACK };

/** Round shapes for the briefing table, made once and shared by every rebuild of the room. */
const ROUND = {
  emitter: new THREE.CylinderGeometry(0.2, 0.24, 0.06, 20),
  lens: new THREE.CylinderGeometry(0.14, 0.14, 0.01, 20),
  ring: new THREE.TorusGeometry(0.34, 0.012, 6, 36),
  core: new THREE.SphereGeometry(0.07, 12, 8),
};

/** The hologram's light, made once and kept when a room is thrown away. */
const HOLOGRAM = keep(
  new THREE.MeshBasicMaterial({ color: BLUE, transparent: true, opacity: 0.6, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }),
);

/**
 * The briefing table: gunmetal edged in blue light, on two pedestals, with a
 * projector in the middle throwing up the station in rings of light. Returns
 * the step that turns it.
 */
function briefingTable(scene: THREE.Object3D, x: number, z: number, w: number, d: number): (t: number) => void {
  box(w, 0.07, d, GUNMETAL, x, 0.74, z, scene);
  box(w + 0.02, 0.02, d + 0.02, BLUE, x, 0.7, z, scene, { glow: true, cast: false });
  for (const s of [-1, 1]) {
    box(0.16, 0.7, d * 0.55, STEEL_DARK, x + s * (w / 2 - 0.45), 0.36, z, scene);
    box(0.5, 0.04, d * 0.7, BLACK, x + s * (w / 2 - 0.45), 0.02, z, scene, { cast: false });
  }
  const emitter = new THREE.Mesh(ROUND.emitter, mat(BLACK));
  emitter.position.set(x, 0.805, z);
  scene.add(emitter);
  const lens = new THREE.Mesh(ROUND.lens, mat(BLUE, true));
  lens.position.set(x, 0.84, z);
  scene.add(lens);
  const station = new THREE.Group();
  station.position.set(x, 1.3, z);
  scene.add(station);
  for (let k = 0; k < 3; k++) {
    const meridian = new THREE.Mesh(ROUND.ring, HOLOGRAM);
    meridian.rotation.y = (k * Math.PI) / 3;
    station.add(meridian);
  }
  const equator = new THREE.Mesh(ROUND.ring, HOLOGRAM);
  equator.rotation.x = Math.PI / 2;
  station.add(equator);
  station.add(new THREE.Mesh(ROUND.core, HOLOGRAM));
  return (t) => {
    station.rotation.y = t * 0.5;
  };
}

/** A comms terminal on a pedestal, facing `rot`, its screen tipped up at whoever stands at it. */
function commsTerminal(parent: THREE.Object3D, x: number, z: number, rot: number): void {
  const g = placed(parent, x, z, rot);
  box(0.5, 0.06, 0.4, STEEL_DARK, 0, 0.03, 0, g);
  box(0.36, 0.9, 0.28, GUNMETAL, 0, 0.51, -0.02, g);
  box(0.46, 0.05, 0.36, STEEL_DARK, 0, 0.985, 0, g);
  for (let k = 0; k < 4; k++) box(0.05, 0.015, 0.05, BUTTONS[k] as string, -0.12 + k * 0.08, 1.017, 0.1, g, { glow: true, cast: false });
  const tilt = new THREE.Group();
  tilt.position.set(0, 1.22, -0.1);
  tilt.rotation.x = -0.45;
  g.add(tilt);
  box(0.5, 0.36, 0.06, BLACK, 0, 0, 0, tilt);
  box(0.42, 0.28, 0.01, '#45d8b0', 0, 0, 0.031, tilt, { glow: true, cast: false });
}

/** A power column standing in a corner: black between steel collars, with a light running up each face. */
function powerColumn(parent: THREE.Object3D, x: number, z: number): void {
  box(0.5, 2.6, 0.5, BLACK, x, 1.3, z, parent);
  for (const y of [0.05, 2.55]) box(0.56, 0.1, 0.56, STEEL_DARK, x, y, z, parent);
  for (const s of [-1, 1]) {
    box(0.01, 2.1, 0.06, BLUE, x + s * 0.255, 1.3, z, parent, { glow: true, cast: false });
    box(0.06, 2.1, 0.01, BLUE, x, 1.3, z + s * 0.255, parent, { glow: true, cast: false });
  }
}

/** What stands on the cabinets against the right wall: a rack of data tapes on the long one, a comms unit on the short one. */
function cabinetTops(long: THREE.Object3D, short: THREE.Object3D): void {
  for (let k = 0; k < 9; k++) {
    box(0.07, 0.24, 0.3, k % 3 ? '#3a3e45' : GUNMETAL, -0.6 + k * 0.09, 0.99, 0, long, { cast: false });
    if (k % 2 === 0) box(0.04, 0.02, 0.01, TAPE_LIGHTS[k % TAPE_LIGHTS.length] as string, -0.6 + k * 0.09, 1.06, 0.151, long, { glow: true, cast: false });
  }
  box(0.42, 0.09, 0.3, BLACK, 0.2, 0.915, 0, short);
  box(0.36, 0.012, 0.2, '#25282e', 0.2, 0.966, 0, short, { cast: false });
  for (let k = 0; k < 6; k++) {
    box(0.04, 0.014, 0.04, BUTTONS[k % BUTTONS.length] as string, 0.06 + (k % 3) * 0.08, 0.975, -0.04 + Math.floor(k / 3) * 0.08, short, { glow: true, cast: false });
  }
}

/** A tactical display: range rings round the station with contacts on them, and a column of readouts. */
const tactical: Art = (g, w, h) => {
  g.fillStyle = '#030a16';
  g.fillRect(0, 0, w, h);
  displayGlass(g, w, h, '79,163,255');
  const cx = w * 0.36;
  const cy = h * 0.52;
  const r = h * 0.38;
  g.strokeStyle = 'rgba(79,163,255,.7)';
  g.lineWidth = Math.max(1, h / 100);
  for (let k = 1; k <= 3; k++) {
    g.beginPath();
    g.arc(cx, cy, (r * k) / 3, 0, Math.PI * 2);
    g.stroke();
  }
  g.beginPath();
  g.moveTo(cx - r, cy);
  g.lineTo(cx + r, cy);
  g.moveTo(cx, cy - r);
  g.lineTo(cx, cy + r);
  g.stroke();
  g.fillStyle = 'rgba(79,163,255,.18)';
  g.beginPath();
  g.moveTo(cx, cy);
  g.arc(cx, cy, r, -Math.PI / 2, -Math.PI / 2 + 0.7);
  g.closePath();
  g.fill();
  const contacts: Array<[number, number, string]> = [
    [0.5, -0.3, RED],
    [-0.6, 0.2, RED],
    [0.2, 0.62, GREEN],
    [-0.25, -0.7, GREEN],
    [0.72, 0.4, AMBER],
  ];
  const dot = Math.max(2, Math.round(h / 30));
  for (const [dx, dy, color] of contacts) {
    g.fillStyle = color;
    g.fillRect(cx + dx * r - dot / 2, cy + dy * r - dot / 2, dot, dot);
  }
  g.fillStyle = 'rgba(214,235,255,.85)';
  for (let k = 0; k < 6; k++) g.fillRect(w * 0.72, h * (0.16 + k * 0.11), w * (0.12 + ((k * 7) % 5) * 0.025), Math.max(2, h / 40));
  g.fillStyle = RED;
  g.fillRect(w * 0.72, h * 0.84, w * 0.2, Math.max(2, h / 30));
};

/** A banner: red, a black band down the middle, and the crest at the top of it. */
const standard: Art = (g, w, h) => {
  g.fillStyle = '#8f1d1d';
  g.fillRect(0, 0, w, h);
  g.fillStyle = BLACK;
  g.fillRect(w * 0.28, 0, w * 0.44, h);
  const n = Math.round(w * 0.56);
  paintCrest(g, Math.round((w - n) / 2), Math.round(h * 0.08), n);
};

/**
 * The Imperial front: a bench by reception, the briefing table with the
 * station turning over it, and a ready room in the corner. Viewports on the
 * front and right walls, between tactical displays and banners, and power
 * columns in the corners. Returns the step that turns the hologram.
 */
export function imperialFront(scene: THREE.Object3D, walls: Walls): (t: number) => void {
  const swivel = (x: number, z: number, rot: number): void => swivelChair(scene, x, z, facing(rot));
  waitingArea(scene, { rug: ['#3a3e45', '#25282e'], sofa: BENCH, table: [GUNMETAL, STEEL_DARK], seat: swivel });
  const turn = meetingArea(scene, (x, z, w, d) => briefingTable(scene, x, z, w, d), swivelChair);
  loungeArea(scene, { rug: ['#3a3e45', '#2c2f36'], sofa: READY_ROOM, table: [STEEL, STEEL_DARK], seat: (x, z, rot) => armchair(scene, x, z, rot, READY_ROOM) });
  const { long, short } = rightCabinets(scene, STEEL_DARK, GUNMETAL);
  cabinetTops(long, short);
  commsTerminal(scene, BESIDE_CABINETS.x, BESIDE_CABINETS.z, BESIDE_CABINETS.rot);
  for (const wall of ['left', 'front', 'right'] as const) powerColumn(walls[wall], CORNERS[wall].x, CORNERS[wall].z);

  const view = spaceView(13, false);
  const right = onWall(walls, 'right');
  for (const x of HUNG.right.windows) viewport(right, x, view);
  wallScreen(right, HUNG.right.overPerks, 3.1, 1.9, 1.1, BLACK, tactical);
  const [status, panel] = HUNG.right.overLounge;
  wallScreen(right, status, 2.7, 1.3, 0.8, BLACK, dashboard('#030a16', BLUE, RED));
  box(0.62, 0.5, 0.05, BLACK, panel, 2.7, -9.975, right, { cast: false });
  for (let k = 0; k < 6; k++) {
    box(0.07, 0.07, 0.02, BUTTONS[k % BUTTONS.length] as string, panel - 0.16 + (k % 3) * 0.16, 2.8 - Math.floor(k / 3) * 0.2, -9.94, right, { glow: true, cast: false });
  }

  const front = onWall(walls, 'front');
  banner(front, HUNG.front.overLounge[1], 4.0, 1.0, 2.3, STEEL, standard);
  for (const x of HUNG.front.windows) viewport(front, x, view);
  wallScreen(front, HUNG.front.overTable, 2.5, 2.8, 1.6, BLACK, tactical);
  banner(front, HUNG.front.overWaiting, 4.0, 1.0, 2.3, STEEL, standard);
  return turn;
}
