import * as THREE from 'three';
import { box, floorSlab, geo, mat, onEveryWall, onWall, sharedSurface, DARKWOOD, WOOD, pick, rand, DOOR_Z, WINDOWS, type Walls } from './boxkit.js';
import { officeChair } from './desks.js';
import {
  armchair,
  BESIDE_CABINETS,
  blocks,
  coatStand,
  CORNERS,
  dashboard,
  hills,
  HUNG,
  loungeArea,
  meetingArea,
  meetingTable,
  picture,
  plant,
  printer,
  rightCabinets,
  sea,
  turned,
  waitingArea,
  wallClock,
  wallScreen,
  wallShelf,
  type Upholstery,
} from './lounge.js';
import { ROOM_CENTER, WALLS } from './view.js';
import { bugScreen, pixelScreen } from './screens.js';
import { cityWindows, cyberpunkFront, dataShelf, loftClutter, loftFloor, neonBoard, neonIdeas, neonWalls, noodleBar } from './cyberpunk.js';
import { keepShading, surface } from './shading.js';
import { MONO_PALETTE, PALETTES, type Palette, type Skin } from './skin.js';
import { monoFloor, userFloor } from './floors.js';
import { decorate, replacesFront } from './decor.js';
import type { RoomStyle } from './style.js';
import { dataWall, futureFront, futureWindows, hologramBoard, robotBarista } from './future.js';
import {
  bicycle,
  cinderblock,
  gardenTools,
  garageFloor,
  garageFront,
  hose,
  paintCans,
  pegboard,
  rollUpDoor,
  stringLights,
  toolChest,
  tyresAndGas,
  utilityShelf,
  workbench,
} from './garage.js';
import {
  archiveRack,
  blastDoor,
  briefingDisplay,
  cafDispenser,
  crateStacks,
  crest,
  deckFloor,
  displayBoard,
  gunneryConsole,
  imperialFront,
  medal,
  space,
  viewports,
  wallPanels,
} from './imperial.js';
import {
  blindWindows,
  companySign,
  copier,
  exitSign,
  filingShelf,
  floorLamp,
  kitchenClock,
  kitchenette,
  paperStacks,
  scrantonFloor,
  scrantonFront,
  territoryMap,
  tvCart,
  vendingMachine,
  watercolor,
  waterCooler,
} from './scranton.js';

/**
 * The room: floor, walls, windows, shelves, plants, door, the server rack and
 * the arcade, and the two interactive fixtures (the ticket board and the
 * trophy cabinet).
 *
 * Ported from the approved mock. Positions are kept verbatim so the room
 * matches the sign-off exactly; the rack and the arcade sit in gaps it left.
 */

export interface RoomFixtures {
  boardMesh: THREE.Mesh;
  redrawBoard: (counts: { todo: number; doing: number; done: number }) => void;
  trophyGroup: THREE.Group;
  drawTrophies: (doneCount: number) => void;
  /** Animates the rack, the arcade and the pinball machine, each busy while a worker stands at it. */
  /** `door` is whether someone is coming in or going out; `dt` is seconds since the last frame (0 snaps). */
  tick: (t: number, busy: { rack: boolean; game: boolean; coffee: boolean; door: boolean; pinball: boolean }, dt: number) => void;
  /** Redraws the Idea corkboard's sticky notes from the count in each lane. */
  redrawIdeas: (counts: IdeaCounts) => void;
  /** Meshes that respond to a click, tagged via userData.kind. */
  hitTargets: THREE.Object3D[];
  /** Update visibility of perk items (coffee machine, game console). */
  setItemVisibility: (enabledPerks: Set<string>) => void;
  /** The four walls, each with what is mounted on it, so the two nearest the camera can be hidden. */
  walls: Walls;
  /** Space round the Imperial deck, which turns with the view so it stays behind the room; null elsewhere. */
  backdrop: THREE.Group | null;
}

/**
 * The four walls round the 20 by 20 floor, each with its top trim, its
 * skirting and, in the future office, its light strips. Each is a group of
 * its own, which whatever is mounted on that wall is built into.
 */
function buildWalls(scene: THREE.Object3D, P: Palette, future: boolean): Walls {
  const walls = Object.fromEntries(
    WALLS.map((w) => {
      const g = new THREE.Group();
      g.name = `wall_${w}`;
      scene.add(g);
      return [w, g];
    }),
  ) as Walls;
  // Long enough to close the corners where it meets the walls either side of it.
  onEveryWall(walls, (wall) => {
    box(20.8, 5, 0.4, P.wall, 0, 2.5, -10.2, wall, { cast: false });
    box(20.9, 0.3, 0.5, P.trim, 0, 5.1, -10.2, wall, { cast: false });
    box(20, 0.25, 0.1, P.skirt, 0, 0.125, -9.97, wall, { cast: false });
    if (future) {
      box(20, 0.04, 0.04, P.doorLight, 0, 4.85, -9.98, wall, { glow: true, cast: false });
      box(20, 0.025, 0.03, P.doorLight, 0, 0.27, -9.9, wall, { glow: true, cast: false });
    }
  });
  return walls;
}

/** How the Manga room departs from the office it is drawn as: pale walls, and a floor with a fine seam of ink. */
export interface RoomLook {
  palette: Palette;
  floor: (scene: THREE.Object3D) => void;
}

export const MONO_LOOK: RoomLook = { palette: MONO_PALETTE, floor: monoFloor };

/**
 * `stocked` is false until the office has found the user's repos, which is
 * one of the first-day quests: until then the shelves stand empty. A style
 * (a generated office) or a look (the Manga room) brings its own palette
 * and floor.
 */
export function buildRoom(scene: THREE.Object3D, skin: Skin, stocked = true, style?: RoomStyle, look?: RoomLook): RoomFixtures {
  const P = style?.palette ?? look?.palette ?? PALETTES[skin];
  const future = skin === 'future';
  const garage = skin === 'garage';
  const scranton = skin === 'scranton';
  const imperial = skin === 'imperial';
  const cyber = skin === 'cyberpunk';
  // A generated office with minimal furnishing drops the base's windows, plants and wall clutter;
  // everything workers use or click (shelves, board, rack, coffee, game, door, trophies) stays.
  const full = !style?.minimal;
  if (style) userFloor(scene, style);
  else if (look) look.floor(scene);
  else if (future) futureFloor(scene);
  else if (garage) garageFloor(scene);
  else if (scranton) scrantonFloor(scene);
  else if (imperial) deckFloor(scene);
  else if (cyber) loftFloor(scene);
  else floor(scene);

  const walls = buildWalls(scene, P, future);
  const { back, left, right } = walls;
  if (garage && full) {
    cinderblock(walls);
    stringLights(walls);
  }
  if (imperial && full) wallPanels(walls);
  // The Cyberpunk loft's neon along the walls, and the sign that flickers high on the back one.
  const neon = cyber && full ? neonWalls(walls) : null;
  const backdrop = imperial ? space(scene) : null;

  // The rain running down the Cyberpunk loft's windows.
  let rain: ((t: number) => void) | null = null;
  if (!full) {
    // Bare walls.
  } else if (future) futureWindows(walls);
  else if (garage) {
    rollUpDoor(left);
    pegboard(onWall(walls, 'back'), WINDOWS.back, 'SHIP IT');
  } else if (scranton) blindWindows(walls);
  else if (imperial) viewports(walls);
  else if (cyber) rain = cityWindows(walls);
  else windows(walls);
  // Tall things against a wall go with it, so they never stand between the camera and the room.
  [-7.4, 1.6].forEach((x, i) =>
    garage
      ? utilityShelf(back, x, -7.6, P, stocked)
      : future
        ? dataWall(back, x, -7.92, i, stocked)
        : scranton
          ? filingShelf(back, x, -7.6, P, stocked)
          : imperial
            ? archiveRack(back, x, -7.6, P, stocked)
            : cyber
              ? dataShelf(back, x, -7.6, P, stocked, 7 + i * 31)
              : bookshelf(back, x, -7.6, P, stocked),
  );
  if (!full) {
    // Nothing else stands about.
  } else if (garage) {
    // The garage keeps its clutter where the office keeps its plants: spots no one walks through.
    gardenTools(back, -9.3, -7.6);
    tyresAndGas(scene, -9.25, 7.25);
    toolChest(scene, 3.3, -7.5);
    bicycle(scene, 9.3, -3.6);
    paintCans(scene, -9.6, 2.0);
    hose(left, -9.92, 3.55);
  } else if (scranton) {
    // Two of the plants make way for a snack machine and the paper this company sells.
    vendingMachine(back, -9.45, -7.5);
    plant(left, -9.25, 7.25, 1, P);
    plant(right, 9.4, -3.6, 0.9, P);
    paperStacks(scene);
    waterCooler(scene, -9.66, 1.16);
    floorLamp(scene, -5.68, 4.66);
    territoryMap(left, -3.4);
    watercolor(left, 6.6);
    exitSign(left, DOOR_Z);
    companySign(back);
  } else if (imperial) {
    crateStacks(scene);
    crest(back);
  } else if (cyber) loftClutter(scene, walls);
  else {
    plant(back, -9.3, -7.3, 1, P);
    plant(left, -9.25, 7.25, 1, P);
    plant(back, 3.35, -7.4, 0.8, P);
    plant(right, 9.4, -3.6, 0.9, P);
  }
  // A decoration on the near side of the room stands where the front dressing would, so that goes too.
  const front = full && !(style && replacesFront(style.manifest)) ? buildFront(scene, walls, skin, P) : null;
  // The coffee and the game stand against the left wall, so they go with it.
  // Coffee machine group (toggleable perk item)
  const coffeeGroup = new THREE.Group();
  coffeeGroup.name = 'coffee_machine';
  left.add(coffeeGroup);
  const barista = future ? robotBarista(coffeeGroup) : imperial ? cafDispenser(coffeeGroup) : cyber ? noodleBar(coffeeGroup) : null;
  if (garage) workbench(coffeeGroup);
  else if (scranton) kitchenette(coffeeGroup);
  else if (!future && !imperial && !cyber) coffee(coffeeGroup);
  const clock = scranton && full ? kitchenClock(walls) : null;
  const swingDoor = imperial ? blastDoor(left, P) : door(left, P);
  const rack = scranton ? copier(scene, P) : serverRack(back, P);

  // Game console group (toggleable perk item)
  const gameGroup = new THREE.Group();
  gameGroup.name = 'game_console';
  left.add(gameGroup);
  const game = future ? gameConsole(gameGroup) : scranton ? tvCart(gameGroup) : imperial ? gunneryConsole(gameGroup) : arcade(gameGroup);

  // Vending machine group (toggleable perk item)
  const vendingGroup = new THREE.Group();
  vendingGroup.name = 'vending_machine';
  scene.add(vendingGroup);
  perkVendingMachine(vendingGroup);

  // Sofa group (toggleable perk item)
  const sofaGroup = new THREE.Group();
  sofaGroup.name = 'sofa';
  scene.add(sofaGroup);
  perkSofa(sofaGroup);

  // Pinball machine group (toggleable perk item)
  const pinballGroup = new THREE.Group();
  pinballGroup.name = 'pinball';
  scene.add(pinballGroup);
  const pinball = perkPinball(pinballGroup);

  const board =
    skin === 'future' ? hologramBoard(back) : skin === 'imperial' ? displayBoard(back) : skin === 'cyberpunk' ? neonBoard(back) : ticketBoard(back, skin);
  const ideas = imperial ? briefingDisplay(back) : cyber ? neonIdeas(back) : ideaBoard(back, skin);
  const trophies = trophyCabinet(back, P, skin);

  // The physical door is decorative, so give it a transparent hit area for the
  // first-hire step. The guide can still hire directly from its speech box.
  const doorHit = new THREE.Mesh(
    new THREE.BoxGeometry(0.2, 2.7, 1.6),
    new THREE.MeshBasicMaterial({ transparent: true, opacity: 0, depthWrite: false }),
  );
  doorHit.position.set(-9.95, 1.35, DOOR_Z);
  doorHit.userData.kind = 'hire';
  left.add(doorHit);

  const decor = style ? decorate(scene, walls, style) : null;

  return {
    boardMesh: board.mesh,
    redrawBoard: board.redraw,
    redrawIdeas: ideas.redraw,
    trophyGroup: trophies.group,
    drawTrophies: trophies.draw,
    tick: (t, busy, dt) => {
      rack(t, busy.rack);
      if (gameGroup.visible) game.draw(t, busy.game);
      if (pinballGroup.visible) pinball(t, busy.pinball);
      swingDoor(busy.door, dt);
      if (coffeeGroup.visible) barista?.(t, busy.coffee);
      clock?.(t);
      neon?.(t);
      rain?.(t);
      front?.(t);
      decor?.tick(t, dt);
    },
    hitTargets: [board.mesh, ideas.mesh, trophies.hit, game.hit, doorHit],
    walls,
    backdrop,
    setItemVisibility: (enabledPerks: Set<string>) => {
      coffeeGroup.visible = enabledPerks.has('coffee_machine');
      gameGroup.visible = enabledPerks.has('game_console');
      vendingGroup.visible = enabledPerks.has('vending_machine');
      sofaGroup.visible = enabledPerks.has('sofa');
      pinballGroup.visible = enabledPerks.has('pinball');
    },
  };
}

/**
 * Where git and cloud work happens. Its lights tick over slowly, and flicker
 * and the console scrolls while someone is standing at it.
 */
function serverRack(scene: THREE.Object3D, P: Palette): (t: number, busy: boolean) => void {
  const x = -0.2;
  const z = -7.55;
  const front = z + 0.4;

  box(1.0, 2.4, 0.8, P.rackBody, x, 1.2, z, scene);
  box(1.06, 0.08, 0.86, P.rackTrim, x, 2.44, z, scene);
  box(1.06, 0.08, 0.86, P.rackTrim, x, 0.04, z, scene);
  for (const side of [-1, 1]) box(0.05, 2.3, 0.05, P.rackPanel, x + side * 0.47, 1.2, front, scene, { cast: false });

  const leds: Array<{ mesh: THREE.Mesh; on: THREE.Material; off: THREE.Material; slow: number; fast: number; phase: number; lit: boolean }> = [];
  for (const y of [0.3, 0.54, 0.78, 1.78, 2.02, 2.26]) {
    box(0.86, 0.2, 0.03, P.rackPanel, x, y, front + 0.015, scene, { cast: false });
    for (let k = 0; k < 4; k++) box(0.1, 0.12, 0.02, P.rackBlank, x - 0.36 + k * 0.13, y, front + 0.035, scene, { cast: false });
    P.leds.forEach(([on, off], k) => {
      leds.push({
        mesh: box(0.04, 0.04, 0.02, off, x + 0.24 + k * 0.07, y, front + 0.04, scene, { cast: false }),
        on: mat(on, true),
        off: mat(off),
        slow: rand(0.8, 2.5),
        fast: rand(9, 16),
        phase: rand(0, Math.PI * 2),
        lit: false,
      });
    });
  }

  // The console: a terminal at eye height over a keyboard tray at hand height.
  box(0.62, 0.42, 0.04, '#111018', x, 1.36, front + 0.02, scene, { cast: false });
  box(0.8, 0.04, 0.34, P.rackTrim, x, 0.93, front + 0.15, scene);
  box(0.6, 0.03, 0.16, P.rackBlank, x, 0.965, front + 0.2, scene, { cast: false });
  const term = pixelScreen(64, 40);
  const screen = new THREE.Mesh(new THREE.PlaneGeometry(0.54, 0.34), new THREE.MeshBasicMaterial({ map: term.tex }));
  screen.position.set(x, 1.36, front + 0.045);
  scene.add(screen);

  const lines = Array.from({ length: 24 }, () => Array.from({ length: Math.floor(rand(1, 5)) }, () => Math.floor(rand(2, 12))));
  const drawTerm = (scroll: number, cursor: boolean): void => {
    const g = term.g;
    if (!g) return;
    g.fillStyle = P.term[0];
    g.fillRect(0, 0, 64, 40);
    g.fillStyle = P.term[1];
    for (let row = 0; row < 6; row++) {
      let lx = 3;
      for (const word of lines[(scroll + row) % lines.length] ?? []) {
        g.fillRect(lx, 3 + row * 6, Math.min(word, 61 - lx), 2);
        lx += word + 3;
        if (lx > 58) break;
      }
    }
    g.fillRect(3, 36, 3, 2);
    if (cursor) g.fillRect(8, 34, 3, 4);
    term.tex.needsUpdate = true;
  };

  let scroll = 0;
  let lastStep = 0;
  let drawn = '';
  return (t, busy) => {
    for (const led of leds) {
      const lit = Math.sin(t * (busy ? led.fast : led.slow) + led.phase) > -0.2;
      if (lit !== led.lit) {
        led.lit = lit;
        led.mesh.material = lit ? led.on : led.off;
      }
    }
    const step = Math.floor(t * 6);
    if (busy && step !== lastStep) scroll++;
    lastStep = step;
    const cursor = Math.floor(t * 2) % 2 === 0;
    const key = `${scroll}:${cursor}`;
    if (key !== drawn) {
      drawn = key;
      drawTerm(scroll, cursor);
    }
  };
}

/**
 * Bug Blaster, for workers between turns. Attract mode until somebody is at
 * the controls, then rows of bugs marching at a ship.
 */
function arcade(scene: THREE.Object3D): { hit: THREE.Mesh; draw: (t: number, playing: boolean) => void } {
  const z = -3.4;
  const body = '#2b2350';

  // Back to the left wall, facing into the room along +x.
  box(0.8, 0.86, 1.2, body, -9.55, 0.43, z, scene);
  box(0.6, 0.86, 1.2, body, -9.65, 1.36, z, scene);
  box(0.8, 0.28, 1.2, body, -9.55, 1.93, z, scene);
  box(0.84, 0.04, 1.24, '#1a1530', -9.55, 2.09, z, scene);
  box(0.03, 0.14, 1.12, '#1a1530', -9.135, 0.09, z, scene, { cast: false });
  box(0.8, 0.035, 0.02, '#ff4fa3', -9.55, 0.42, z + 0.605, scene, { glow: true, cast: false });
  box(0.8, 0.035, 0.02, '#3ad1ff', -9.55, 0.5, z + 0.605, scene, { glow: true, cast: false });

  box(0.03, 0.3, 0.34, '#3a3550', -9.135, 0.52, z, scene, { cast: false });
  for (const dz of [-0.08, 0.08]) box(0.02, 0.07, 0.05, '#ff4a3a', -9.12, 0.58, z + dz, scene, { glow: true, cast: false });

  box(0.4, 0.1, 1.2, '#3b2f6b', -9.0, 0.88, z, scene);
  box(0.02, 0.05, 1.2, '#ff4fa3', -8.79, 0.88, z, scene, { glow: true, cast: false });
  // One stick and two buttons per player, under the hands of whoever stands at each place.
  for (const pz of [z - 0.32, z + 0.32]) {
    box(0.12, 0.02, 0.12, '#1a1a1a', -8.92, 0.94, pz - 0.2, scene, { cast: false });
    box(0.03, 0.06, 0.03, '#1a1a1a', -8.92, 0.96, pz - 0.2, scene, { cast: false });
    box(0.07, 0.07, 0.07, '#e23b3b', -8.92, 1.0, pz - 0.2, scene, { cast: false });
    box(0.06, 0.025, 0.06, '#3ad1ff', -8.94, 0.94, pz + 0.13, scene, { glow: true, cast: false });
    box(0.06, 0.025, 0.06, '#ffcf4a', -8.94, 0.94, pz + 0.24, scene, { glow: true, cast: false });
  }

  box(0.04, 0.66, 0.96, '#111018', -9.33, 1.36, z, scene, { cast: false });
  const screen = bugScreen();
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(0.84, 0.56), new THREE.MeshBasicMaterial({ map: screen.tex }));
  glass.position.set(-9.305, 1.36, z);
  glass.rotation.y = Math.PI / 2;
  scene.add(glass);

  const marquee = pixelScreen(128, 26);
  const sign = new THREE.Mesh(new THREE.PlaneGeometry(1.1, 0.22), new THREE.MeshBasicMaterial({ map: marquee.tex }));
  sign.position.set(-9.145, 1.93, z);
  sign.rotation.y = Math.PI / 2;
  scene.add(sign);
  const drawMarquee = (): void => {
    const g = marquee.g;
    if (!g) return;
    g.fillStyle = '#1a1036';
    g.fillRect(0, 0, 128, 26);
    g.font = '700 17px Fredoka, sans-serif';
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineWidth = 3;
    g.strokeStyle = '#ff4fa3';
    g.strokeText('BUG BLASTER', 64, 14);
    g.fillStyle = '#ffcf4a';
    g.fillText('BUG BLASTER', 64, 14);
    marquee.tex.needsUpdate = true;
  };
  drawMarquee();
  void document.fonts?.ready.then(drawMarquee);

  const hit = new THREE.Mesh(geo(1.0, 2.1, 1.3), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.set(-9.45, 1.05, z);
  hit.userData.kind = 'arcade';
  scene.add(hit);

  return { hit, draw: screen.draw };
}

function floor(scene: THREE.Object3D): void {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 320;
  const g = c.getContext('2d');
  if (g) {
    for (let i = 0; i < 20; i++) {
      for (let j = 0; j < 20; j++) {
        const light = (i + j) % 2 === 0;
        const v = Math.floor(rand(-6, 6));
        g.fillStyle = light ? `rgb(${226 + v},${178 + v},${116 + v})` : `rgb(${201 + v},${146 + v},${88 + v})`;
        g.fillRect(i * 16, j * 16, 16, 16);
        g.fillStyle = 'rgba(255,240,210,.18)';
        g.fillRect(i * 16, j * 16, 16, 2);
        g.fillRect(i * 16, j * 16, 2, 16);
        g.fillStyle = 'rgba(80,40,10,.18)';
        g.fillRect(i * 16, j * 16 + 14, 16, 2);
        g.fillRect(i * 16 + 14, j * 16, 2, 16);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  floorSlab(scene, tex, '#5a321a');
}

/** Warm windows: three in the left wall, each throwing a shaft of sun across the floor, and one in the back wall. */
function windows(walls: Walls): void {
  const { left, back } = walls;
  const shaftMat = new THREE.MeshBasicMaterial({
    color: 0xffcf80,
    transparent: true,
    opacity: 0.075,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
  const patchMat = new THREE.MeshBasicMaterial({
    color: 0xffcf80,
    transparent: true,
    opacity: 0.16,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });

  const inLeft = onWall(walls, 'left');
  for (const along of WINDOWS.left) {
    officeWindow(inLeft, along);
    const z = ROOM_CENTER.z - along;
    const shaft = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.35), shaftMat);
    shaft.position.set(-7.2, 1.5, z);
    shaft.rotation.set(0, 0, -0.42);
    left.add(shaft);

    const patch = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 1.4), patchMat);
    patch.rotation.x = -Math.PI / 2;
    patch.position.set(-5.4, 0.01, z);
    left.add(patch);
  }

  const x = WINDOWS.back;
  box(1.6, 2.3, 0.12, DARKWOOD, x, 2.6, -7.96, back, { cast: false });
  box(1.35, 2.0, 0.06, '#ffd486', x, 2.6, -7.9, back, { glow: true, cast: false });
  for (let k = 0; k < 5; k++) {
    box(1.35, 0.06, 0.05, '#e9a44f', x, 3.5 - k * 0.18, -7.86, back, { glow: true, cast: false });
  }
}

/** One of the office's warm windows, drawn as on `onWall`'s group. Only the left wall's let in shafts of sun. */
function officeWindow(wall: THREE.Object3D, x: number): void {
  box(1.6, 2.3, 0.12, DARKWOOD, x, 2.5, -9.96, wall, { cast: false });
  box(1.35, 2.0, 0.06, '#ffd486', x, 2.5, -9.9, wall, { glow: true, cast: false });
  for (let k = 0; k < 5; k++) box(1.35, 0.06, 0.05, '#e9a44f', x, 3.4 - k * 0.18, -9.86, wall, { glow: true, cast: false });
  box(1.7, 0.08, 0.3, DARKWOOD, x, 1.32, -9.85, wall, { cast: false });
}

/** The waiting area's rust velvet, and the lounge's teal. */
const RUST: Upholstery = { frame: '#8a3a26', seat: '#a8482e', leg: DARKWOOD };
const TEAL: Upholstery = { frame: '#2f6b6b', seat: '#3d8585', leg: DARKWOOD };

/**
 * The front of the office: a waiting area by the door, a meeting table and a
 * lounge, all low enough to see the desks over from any corner, with windows,
 * pictures and a clock on the front and right walls. Returns the clock's step.
 */
function officeFront(scene: THREE.Object3D, walls: Walls, P: Palette): (t: number) => void {
  waitingArea(scene, { rug: ['#5a2a1e', '#7b2d26'], sofa: RUST, table: [WOOD, DARKWOOD], seat: (x, z, rot) => armchair(scene, x, z, rot, RUST) });
  meetingArea(scene, (x, z, w, d) => meetingTable(scene, x, z, w, d, WOOD, DARKWOOD), officeChair);
  loungeArea(scene, { rug: ['#2c3a5c', '#3f5a8a'], sofa: TEAL, table: [WOOD, DARKWOOD], seat: (x, z, rot) => armchair(scene, x, z, rot, TEAL) });
  const { short } = rightCabinets(scene, WOOD, DARKWOOD);
  printer(short, 0.2, 0.87, 0);
  turned(scene, BESIDE_CABINETS.x, BESIDE_CABINETS.z, BESIDE_CABINETS.rot, (g) => waterCooler(g, 0, 0));

  coatStand(walls.left, CORNERS.left.x, CORNERS.left.z, DARKWOOD, '#3b4f7a');
  plant(walls.front, CORNERS.front.x, CORNERS.front.z, 0.9, P);
  plant(walls.right, CORNERS.right.x, CORNERS.right.z, 0.8, P);

  const right = onWall(walls, 'right');
  for (const x of HUNG.right.windows) officeWindow(right, x);
  picture(right, HUNG.right.overPerks, 3.0, 1.7, 1.1, '#c9a227', hills);
  const [clockAt, shelfAt] = HUNG.right.overLounge;
  const clock = wallClock(right, clockAt, 3.3, '#3a2a20', '#f6f0e2', '#2a1c12');
  wallShelf(right, shelfAt, 2.2, 1.6, DARKWOOD, ['#7b2d26', '#4f7a2a', '#3b4f7a', '#c9a227']);

  const front = onWall(walls, 'front');
  const [first, middle, last] = HUNG.front.overLounge;
  picture(front, first, 2.3, 0.8, 1.0, DARKWOOD, sea);
  picture(front, middle, 2.4, 0.7, 0.7, DARKWOOD, blocks);
  picture(front, last, 2.3, 0.8, 1.0, DARKWOOD, hills);
  for (const x of HUNG.front.windows) officeWindow(front, x);
  wallScreen(front, HUNG.front.overTable, 2.3, 2.6, 1.5, '#1d1e22', dashboard('#0f1a14', '#3ddc84', '#ffb340'));
  picture(front, HUNG.front.overWaiting, 2.6, 2.0, 1.3, '#c9a227', blocks);
  return clock;
}

/** The front of the room in the skin's style. Returns the step for whatever on it moves. */
function buildFront(scene: THREE.Object3D, walls: Walls, skin: Skin, P: Palette): ((t: number) => void) | null {
  if (skin === 'future') return futureFront(scene, walls, P);
  if (skin === 'imperial') return imperialFront(scene, walls);
  if (skin === 'cyberpunk') return cyberpunkFront(scene, walls);
  if (skin === 'office') return officeFront(scene, walls, P);
  if (skin === 'garage') garageFront(scene, walls, P);
  else scrantonFront(scene, walls, P);
  return null;
}

function bookshelf(scene: THREE.Object3D, x: number, z: number, P: Palette, stocked = true): void {
  const g = new THREE.Group();
  g.position.set(x, 0, z);
  scene.add(g);
  box(1.9, 3.2, 0.1, P.shelfFrame, 0, 1.6, -0.25, g);
  box(0.1, 3.2, 0.6, P.shelfFrame, -0.9, 1.6, 0, g);
  box(0.1, 3.2, 0.6, P.shelfFrame, 0.9, 1.6, 0, g);
  box(1.9, 0.1, 0.6, P.shelfFrame, 0, 3.2, 0, g);
  const books = P.books;
  for (let s = 0; s < 4; s++) {
    const y = 0.1 + s * 0.78;
    box(1.8, 0.08, 0.58, P.shelf, 0, y, 0, g);
    if (!stocked) continue;
    let bx = -0.82;
    while (bx < 0.78) {
      const w = rand(0.08, 0.14);
      const h = rand(0.42, 0.6);
      if (Math.random() < 0.08) {
        bx += w;
        continue;
      }
      box(w, h, 0.42, pick(books), bx + w / 2, y + 0.04 + h / 2, 0.02, g, { cast: false });
      bx += w + 0.01;
    }
  }
}

function coffee(scene: THREE.Object3D): void {
  box(0.8, 0.95, 1.4, WOOD, -9.5, 0.475, 0.25, scene);
  box(0.86, 0.06, 1.46, DARKWOOD, -9.5, 0.98, 0.25, scene);
  box(0.42, 0.6, 0.45, '#2b2b33', -9.55, 1.31, 0.0, scene);
  box(0.06, 0.06, 0.06, '#ff4a3a', -9.32, 1.5, 0.0, scene, { glow: true });
  box(0.14, 0.16, 0.14, '#f3ece0', -9.4, 1.09, 0.55, scene);
  box(0.14, 0.16, 0.14, '#4f7fe0', -9.6, 1.09, 0.7, scene);
}

/** A vending machine with snacks behind glass. Placed next to the sofa, facing into the room. */
function perkVendingMachine(scene: THREE.Object3D): void {
  const x = 9.5;
  const z = 4.5;
  // Main body against the right wall, facing -x
  box(0.8, 1.9, 0.96, '#30343c', x, 0.95, z, scene);
  // Red accent strip
  box(0.02, 0.14, 0.9, '#e04a3a', x - 0.41, 1.78, z, scene, { glow: true, cast: false });
  // Behind the glass: a lit back and five rows of snacks
  const front = x - 0.4;
  box(0.02, 1.2, 0.62, '#e9eef2', front - 0.005, 1.1, z + 0.12, scene, { glow: true, cast: false });
  const snacks = ['#e23b3b', '#f2b632', '#3b6ea8', '#e8762b', '#3e9a5c', '#7a5cc4', '#c8553d'];
  for (let r = 0; r < 5; r++) {
    const y = 0.6 + r * 0.23;
    box(0.04, 0.015, 0.6, '#9aa0a8', front - 0.03, y - 0.02, z + 0.12, scene, { cast: false });
    for (let c = 0; c < 4; c++) box(0.02, 0.15, 0.12, pick(snacks), front - 0.03, y + 0.07, z + 0.12 + 0.225 - c * 0.15, scene, { cast: false });
  }
  // The price display, the keypad, the coin slot
  box(0.02, 1.2, 0.2, '#8a9099', front - 0.005, 1.1, z - 0.36, scene, { cast: false });
  box(0.01, 0.06, 0.14, '#5dff8a', front - 0.02, 1.5, z - 0.36, scene, { glow: true, cast: false });
  for (let r = 0; r < 4; r++) {
    for (let c = 0; c < 3; c++) box(0.01, 0.035, 0.035, '#d9dce0', front - 0.02, 1.36 - r * 0.05, z - 0.36 + 0.045 - c * 0.045, scene, { cast: false });
  }
  box(0.01, 0.08, 0.03, '#1e1e22', front - 0.02, 1.08, z - 0.36, scene, { cast: false });
}

/** A comfortable sofa for thinking. Placed along the right wall. */
function perkSofa(scene: THREE.Object3D): void {
  const x = 9.4;
  const z = 2.0;
  // Base/seat
  box(0.9, 0.4, 1.8, '#4a6b8a', x, 0.2, z, scene);
  // Back cushion
  box(0.25, 0.5, 1.7, '#4a6b8a', x + 0.32, 0.55, z, scene);
  // Seat cushions (two)
  box(0.7, 0.12, 0.8, '#5a7b9a', x - 0.05, 0.46, z - 0.45, scene);
  box(0.7, 0.12, 0.8, '#5a7b9a', x - 0.05, 0.46, z + 0.45, scene);
  // Armrests
  box(0.7, 0.35, 0.15, '#4a6b8a', x - 0.05, 0.38, z - 0.92, scene);
  box(0.7, 0.35, 0.15, '#4a6b8a', x - 0.05, 0.38, z + 0.92, scene);
  // Legs
  for (const dz of [-0.75, 0.75]) {
    box(0.08, 0.1, 0.08, '#2a2a2a', x - 0.35, 0.05, z + dz, scene, { cast: false });
    box(0.08, 0.1, 0.08, '#2a2a2a', x + 0.35, 0.05, z + dz, scene, { cast: false });
  }
}

/** The pinball machine's round parts, made once and shared by every rebuild of the room. */
const PINBALL_ROUND = {
  bumper: new THREE.CylinderGeometry(0.05, 0.056, 0.045, 14),
  cap: new THREE.CylinderGeometry(0.044, 0.044, 0.016, 14),
  ball: new THREE.SphereGeometry(0.022, 12, 8),
  speaker: new THREE.CylinderGeometry(0.06, 0.06, 0.012, 16),
};

/** One of the pinball machine's lights: what it shows in, lit and dark, and which it is showing. */
interface PinballLamp {
  mesh: THREE.Mesh;
  on: THREE.Material;
  off: THREE.Material;
  lit: boolean;
}

/** A fraction for each pair, the same every time, for which lights flash and which flipper flips from moment to moment. */
function pinballNoise(a: number, b: number): number {
  const s = Math.sin(a * 12.9898 + b * 78.233) * 43758.5453;
  return s - Math.floor(s);
}

/**
 * The playfield, painted on deep blue: an arch and three lanes at the top,
 * stars down the middle, the outlanes and slingshots over the flippers, and
 * the drain between them. The top of the picture is the backbox's end.
 */
function playfield(): THREE.CanvasTexture {
  const screen = pixelScreen(40, 80);
  screen.tex.colorSpace = THREE.SRGBColorSpace;
  const g = screen.g;
  if (g) {
    const field = g.createLinearGradient(0, 0, 0, 80);
    field.addColorStop(0, '#3a1a7a');
    field.addColorStop(1, '#14245e');
    g.fillStyle = field;
    g.fillRect(0, 0, 40, 80);
    g.strokeStyle = '#ffcf4a';
    g.lineWidth = 1;
    g.beginPath();
    g.arc(20, 21, 17.5, Math.PI, 0);
    g.stroke();
    g.fillStyle = '#e8e4f0';
    for (const x of [13, 20, 27]) g.fillRect(x, 5, 1, 8);
    for (const s of [-1, 1]) {
      g.fillRect(20 + s * 15, 52, 1, 16);
      g.beginPath();
      g.moveTo(20 + s * 12, 56);
      g.lineTo(20 + s * 12, 66);
      g.lineTo(20 + s * 6, 70);
      g.closePath();
      g.fill();
    }
    g.fillStyle = 'rgba(255,255,255,.6)';
    for (const [x, y] of [[8, 30], [31, 27], [14, 45], [26, 41], [6, 53], [34, 51]] as const) g.fillRect(x, y, 1, 1);
    g.fillStyle = '#05040c';
    g.fillRect(15, 76, 10, 4);
  }
  return screen.tex;
}

/** The backglass: the machine's name in gold over a starburst, on deep violet. */
function backglass(): THREE.CanvasTexture {
  const w = 216;
  const h = 184;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  const draw = (): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    const sky = g.createLinearGradient(0, 0, 0, h);
    sky.addColorStop(0, '#2a0e5a');
    sky.addColorStop(1, '#0c0a2a');
    g.fillStyle = sky;
    g.fillRect(0, 0, w, h);
    g.save();
    g.translate(w / 2, h * 0.44);
    for (let k = 0; k < 16; k++) {
      g.rotate(Math.PI / 8);
      g.fillStyle = k % 2 ? 'rgba(255,90,200,.32)' : 'rgba(90,200,255,.28)';
      g.beginPath();
      g.moveTo(0, 0);
      g.lineTo(w, -16);
      g.lineTo(w, 16);
      g.closePath();
      g.fill();
    }
    g.restore();
    g.textAlign = 'center';
    g.textBaseline = 'middle';
    g.lineJoin = 'round';
    g.font = '700 46px Fredoka, sans-serif';
    g.lineWidth = 8;
    g.strokeStyle = '#7a1028';
    g.strokeText('HOTFIX', w / 2, h * 0.44);
    g.fillStyle = '#ffd34a';
    g.fillText('HOTFIX', w / 2, h * 0.44);
    g.font = '700 18px Fredoka, sans-serif';
    g.fillStyle = '#ffffff';
    g.fillText('PINBALL', w / 2, h * 0.75);
    tex.needsUpdate = true;
  };
  draw();
  void document.fonts?.ready.then(draw);
  return tex;
}

/**
 * A pinball machine against the right wall, beside the vending machine. It
 * runs along the wall: four legs under a cabinet that slopes up to an upright
 * backbox at the vending machine's end, with the backglass lit and an orange
 * score display under it; pop bumpers, slingshots, flippers and a ball under
 * the glass; and at the front, towards the front of the room, where the
 * player stands, a flipper button in each side, a plunger and a coin door.
 * Its lights chase round on their own; while someone plays they flash, the
 * flippers flip, the ball runs and the score counts up, all by the clock.
 * Nothing in it is drawn from Math.random, so it comes out the same every
 * time. Returns the step that runs it.
 */
function perkPinball(scene: THREE.Object3D): (t: number, playing: boolean) => void {
  const g = new THREE.Group();
  g.position.set(9.5, 0, 6.5);
  scene.add(g);
  const W = 0.64;
  const L = 1.34;
  const BODY = '#17141d';
  const CHROME = '#c9ced6';
  const ART = '#c8283c';
  // The cabinet's top rises 10 cm from the front to the back, about its middle.
  const slope = Math.atan2(0.1, L);
  const top = 0.95;
  const deep = 0.36;

  const lamp = (mesh: THREE.Mesh, color: string, dark: string): PinballLamp => {
    const l = { mesh, on: mat(color, true), off: mat(dark), lit: false };
    mesh.material = l.off;
    return l;
  };
  const light = (l: PinballLamp, on: boolean): void => {
    if (l.lit === on) return;
    l.lit = on;
    l.mesh.material = on ? l.on : l.off;
  };

  // Four legs, longer at the back where the cabinet stands higher, each bolted on with a plate.
  for (const sz of [-1, 1]) {
    const lz = sz * (L / 2 - 0.09);
    const h = top - deep * Math.cos(slope) - lz * Math.sin(slope);
    for (const sx of [-1, 1]) {
      const lx = sx * (W / 2 - 0.05);
      box(0.06, h, 0.06, CHROME, lx, h / 2, lz, g);
      box(0.09, 0.03, 0.09, '#2a2a30', lx, 0.015, lz, g, { cast: false });
      box(0.012, 0.1, 0.1, CHROME, sx * (W / 2 + 0.006), h + 0.02, lz, g, { cast: false });
    }
  }

  // The cabinet, tilted so its top slopes up to the backbox, its front (+z) the player's end.
  const cab = new THREE.Group();
  cab.position.set(0, top, 0);
  cab.rotation.x = slope;
  g.add(cab);
  box(W, deep, L, BODY, 0, -deep / 2, 0, cab);
  for (const s of [-1, 1]) {
    // Red side art with a gold stripe through it, a rail along the top edge, and a flipper button under each hand.
    box(0.008, 0.24, L - 0.16, ART, s * (W / 2 + 0.004), -0.17, 0, cab, { cast: false });
    box(0.01, 0.04, L - 0.24, '#ffcf4a', s * (W / 2 + 0.006), -0.12, 0.02, cab, { cast: false });
    box(0.04, 0.07, L, CHROME, s * (W / 2 - 0.02), 0.035, 0, cab);
    box(0.024, 0.045, 0.07, '#e23b3b', s * (W / 2 + 0.012), -0.06, L / 2 - 0.1, cab, { cast: false });
  }
  const front = L / 2;
  box(W + 0.02, 0.05, 0.09, CHROME, 0, 0.045, front - 0.045, cab);
  // The coin door, its slots lit, with the coin return under them; the plunger on the right and the start button on the left.
  box(0.3, 0.2, 0.012, '#2c2b33', 0, -0.2, front + 0.006, cab, { cast: false });
  for (const dx of [-0.065, 0.065]) box(0.04, 0.06, 0.012, '#ff8a2a', dx, -0.17, front + 0.014, cab, { glow: true, cast: false });
  box(0.16, 0.035, 0.012, '#0b0a10', 0, -0.255, front + 0.014, cab, { cast: false });
  box(0.06, 0.06, 0.02, '#0b0a10', 0.22, -0.08, front + 0.01, cab, { cast: false });
  box(0.016, 0.016, 0.06, CHROME, 0.22, -0.08, front + 0.04, cab, { cast: false });
  box(0.045, 0.045, 0.03, '#e23b3b', 0.22, -0.08, front + 0.085, cab, { cast: false });
  const start = lamp(box(0.04, 0.03, 0.02, '#4fe08a', -0.22, -0.07, front + 0.01, cab, { cast: false }), '#4fe08a', '#1f4a2c');

  // The playfield, from the lockdown bar back to the backbox, under a faint pane of glass.
  const field = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.08, 1.0), new THREE.MeshBasicMaterial({ map: playfield() }));
  field.rotation.x = -Math.PI / 2;
  field.position.set(0, 0.003, 0.06);
  cab.add(field);
  const pane = new THREE.Mesh(
    new THREE.PlaneGeometry(W - 0.08, 1.0),
    new THREE.MeshBasicMaterial({ color: '#d8ecff', transparent: true, opacity: 0.1, depthWrite: false }),
  );
  pane.rotation.x = -Math.PI / 2;
  pane.position.set(0, 0.066, 0.06);
  cab.add(pane);
  // Three pop bumpers towards the top, their caps lit red, gold and blue.
  const caps = ([[-0.1, -0.26, '#ff3b5c', '#5a1424'], [0.1, -0.26, '#ffd34a', '#5a4a14'], [0, -0.1, '#3ad1ff', '#123f52']] as const).map(([bx, bz, on, off]) => {
    const skirt = new THREE.Mesh(PINBALL_ROUND.bumper, mat('#f2f2f2'));
    skirt.position.set(bx, 0.026, bz);
    cab.add(skirt);
    const cap = new THREE.Mesh(PINBALL_ROUND.cap, mat(off));
    cap.position.set(bx, 0.056, bz);
    cab.add(cap);
    return lamp(cap, on, off);
  });
  // Inserts up the middle, which light in turn from the flippers up, and the slingshots over the flippers, each with a kicker light.
  const inserts = [0.24, 0.16, 0.08, 0].map((iz, k) =>
    lamp(box(0.035, 0.005, 0.035, '#ffd34a', 0, 0.005, iz, cab, { cast: false }), k % 2 ? '#3ad1ff' : '#ffd34a', k % 2 ? '#123f52' : '#5a4a14'),
  );
  const kickers = [-1, 1].map((s) => {
    box(0.1, 0.03, 0.025, '#f2f2f2', s * 0.16, 0.016, 0.3, cab, { cast: false }).rotation.y = s * 0.95;
    return lamp(box(0.03, 0.006, 0.03, '#ff3b5c', s * 0.14, 0.006, 0.26, cab, { cast: false }), '#ff3b5c', '#4a1420');
  });
  // The flippers, each turning about its outer end, at rest with their tips down towards the drain.
  const flippers = [-1, 1].map((s) => {
    const pivot = new THREE.Group();
    pivot.position.set(s * 0.1, 0.016, 0.44);
    pivot.rotation.y = s * 0.5;
    cab.add(pivot);
    box(0.11, 0.022, 0.03, '#f2f2f2', -s * 0.055, 0, 0, pivot, { cast: false });
    box(0.104, 0.012, 0.034, '#e23b3b', -s * 0.055, 0, 0, pivot, { cast: false });
    return { pivot, s };
  });
  // The ball, waiting in the shooter lane at the plunger.
  const rest = new THREE.Vector3(0.255, 0.025, 0.5);
  const ball = new THREE.Mesh(PINBALL_ROUND.ball, mat('#e8ecf2'));
  ball.position.copy(rest);
  ball.castShadow = true;
  cab.add(ball);

  // The backbox, upright on the back of the cabinet, its face to the player.
  const bz = -L / 2 + 0.11;
  const face = bz + 0.11;
  box(W, 0.88, 0.22, BODY, 0, 1.41, bz, g);
  box(W + 0.02, 0.04, 0.24, CHROME, 0, 1.87, bz, g);
  for (const s of [-1, 1]) box(0.008, 0.62, 0.16, ART, s * (W / 2 + 0.004), 1.5, bz, g, { cast: false });
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(W - 0.1, 0.46), new THREE.MeshBasicMaterial({ map: backglass() }));
  glass.position.set(0, 1.58, face + 0.004);
  g.add(glass);
  // Bulbs round the backglass, in the order a chase runs: up the left, across the top, down the right.
  const bulbs: PinballLamp[] = [];
  const bulb = (x: number, y: number): void => {
    bulbs.push(lamp(box(0.03, 0.03, 0.012, '#ffd34a', x, y, face + 0.006, g, { cast: false }), '#ffd34a', '#4a3e18'));
  };
  for (const y of [1.42, 1.58, 1.74]) bulb(-0.297, y);
  for (let k = 0; k < 6; k++) bulb(-0.25 + k * 0.1, 1.832);
  for (const y of [1.74, 1.58, 1.42]) bulb(0.297, y);
  // The speaker panel under it, with the score display between the speakers.
  box(W - 0.06, 0.3, 0.01, '#0b0a10', 0, 1.16, face + 0.005, g, { cast: false });
  for (const s of [-1, 1]) {
    const cone = new THREE.Mesh(PINBALL_ROUND.speaker, mat('#2a2a30'));
    cone.rotation.x = Math.PI / 2;
    cone.position.set(s * 0.2, 1.16, face + 0.016);
    g.add(cone);
  }
  const dmd = pixelScreen(64, 16);
  dmd.tex.colorSpace = THREE.SRGBColorSpace;
  const display = new THREE.Mesh(new THREE.PlaneGeometry(0.28, 0.07), new THREE.MeshBasicMaterial({ map: dmd.tex }));
  display.position.set(0, 1.16, face + 0.012);
  g.add(display);
  let shown = '';
  const show = (text: string): void => {
    const d = dmd.g;
    if (!d || text === shown) return;
    shown = text;
    d.fillStyle = '#1a0b02';
    d.fillRect(0, 0, 64, 16);
    d.fillStyle = '#ff8a1f';
    d.font = '700 8px monospace';
    d.textAlign = 'center';
    d.textBaseline = 'middle';
    d.fillText(text, 32, 8.5);
    dmd.tex.needsUpdate = true;
  };

  return (t, playing) => {
    // Waiting, a light chases round the backglass and up the inserts, the bumpers pulse and the start button blinks.
    // In a game everything flashes, the flippers flip, the ball runs round the playfield and the score counts up.
    const step = Math.floor(t * (playing ? 12 : 4));
    bulbs.forEach((b, i) => light(b, playing ? (i + Math.floor(t * 8)) % 2 === 0 : (((i - step) % 3) + 3) % 3 === 0));
    inserts.forEach((l, i) => light(l, playing ? pinballNoise(i, step) > 0.45 : step % (inserts.length + 3) === i));
    caps.forEach((l, i) => light(l, playing ? pinballNoise(i + 7, Math.floor(t * 9)) > 0.55 : Math.floor(t * 1.2) % 2 === 0));
    kickers.forEach((l, i) => light(l, playing && pinballNoise(i + 13, Math.floor(t * 9)) > 0.7));
    light(start, playing || Math.floor(t * 2.5) % 2 === 0);
    for (const f of flippers) f.pivot.rotation.y = playing && pinballNoise(f.s + 20, Math.floor(t * 6)) > 0.55 ? -f.s * 0.4 : f.s * 0.5;
    if (playing) ball.position.set(Math.sin(t * 2.9) * 0.2, 0.025, 0.04 + Math.sin(t * 1.7 + 1) * 0.36);
    else ball.position.copy(rest);
    show(playing ? ((Math.floor(t * 7) * 1370) % 9990000).toLocaleString('en-US') : Math.floor(t / 3) % 2 ? 'HI 4,760,820' : 'PRESS START');
  };
}

/**
 * The door: a frame, a dark doorway, and a leaf hinged on its far edge that
 * swings into the room while someone comes in or goes out, and shuts behind
 * them. Returns the per-frame step that moves it.
 */
function door(scene: THREE.Object3D, P: Palette): (open: boolean, dt: number) => void {
  const z = DOOR_Z;
  box(0.14, 2.6, 1.5, P.doorFrame, -9.96, 1.3, z, scene, { cast: false });
  box(0.02, 2.4, 1.25, '#120e18', -9.935, 1.2, z, scene, { cast: false });
  box(0.04, 0.04, 1.4, P.doorLight, -9.88, 2.55, z, scene, { glow: true, cast: false });

  // Hinged on the window side, so the open door stands clear of the path
  // workers take along the wall towards the front corridor.
  const hinge = new THREE.Group();
  hinge.position.set(-9.9, 0, z - 0.625);
  scene.add(hinge);
  box(0.1, 2.4, 1.25, P.doorLeaf, 0, 1.2, 0.625, hinge, { cast: false });
  box(0.1, 0.1, 0.1, P.doorHandle, 0.07, 1.2, 1.075, hinge, { cast: false });

  const OPEN = 1.35;
  let angle = 0;
  return (open, dt) => {
    const target = open ? OPEN : 0;
    // Opens briskly and closes a little slower, like a door on a closer.
    angle = dt <= 0 ? target : angle + (target - angle) * Math.min(1, dt * (open ? 7 : 4));
    hinge.rotation.y = angle;
  };
}

export interface IdeaCounts {
  inbox: number;
  shaping: number;
  ready: number;
  ticket: number;
}

/**
 * The Idea board: a corkboard on the back wall, between the first bookshelf
 * and the window, with a pinned sticky note per idea in each lane. It is where
 * ideas start, before they become tickets on the whiteboard; a click opens the
 * Ideas panel.
 */
function ideaBoard(scene: THREE.Object3D, skin: Skin): {
  mesh: THREE.Mesh;
  redraw: (counts: IdeaCounts) => void;
} {
  const future = skin === 'future';
  const x = -4.8;
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 336;
  const tex = new THREE.CanvasTexture(canvas);

  // Frame, then the cork, facing into the room like the whiteboard.
  const frame = future ? '#b8c2ce' : skin === 'scranton' ? '#b4b0a6' : DARKWOOD;
  box(2.85, 1.95, 0.12, frame, x, 2.45, -7.96, scene, { cast: false });
  const mesh = new THREE.Mesh(
    new THREE.PlaneGeometry(2.6, 1.7),
    surface({ map: tex, emissive: future ? 0x1a2028 : 0x2a1a0c }),
  );
  mesh.position.set(x, 2.45, -7.89);
  mesh.userData.kind = 'ideas';
  scene.add(mesh);

  // The cork's speckle is drawn once and kept; only the notes change.
  const cork = document.createElement('canvas');
  cork.width = 512;
  cork.height = 336;
  const c = cork.getContext('2d');
  if (c && future) {
    c.fillStyle = '#eef2f6';
    c.fillRect(0, 0, 512, 336);
    c.fillStyle = 'rgba(90,110,140,.12)';
    for (let gx = 0; gx < 512; gx += 24) c.fillRect(gx, 0, 1, 336);
    for (let gy = 0; gy < 336; gy += 24) c.fillRect(0, gy, 512, 1);
  } else if (c) {
    c.fillStyle = '#b98653';
    c.fillRect(0, 0, 512, 336);
    for (let i = 0; i < 900; i++) {
      c.fillStyle = Math.random() < 0.5 ? 'rgba(90,52,24,.28)' : 'rgba(240,200,150,.22)';
      c.fillRect(Math.random() * 512, Math.random() * 336, 2 + Math.random() * 3, 2 + Math.random() * 2);
    }
  }

  const lanes: Array<[keyof IdeaCounts, string, string]> = [
    ['inbox', 'Inbox', '#ffe27a'],
    ['shaping', 'Shaping', '#ffb3c7'],
    ['ready', 'Ready', '#b8f0a8'],
    ['ticket', 'Ticketed', '#a8c8ff'],
  ];

  const redraw = (counts: IdeaCounts): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.drawImage(cork, 0, 0);

    // The title on a pinned paper label.
    g.fillStyle = future ? '#ffffff' : '#f4f1e8';
    g.fillRect(16, 12, 112, 40);
    g.fillStyle = future ? '#2a2f3a' : '#c8553d';
    g.beginPath();
    g.arc(72, 16, 5, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = '#2a1c12';
    g.font = '700 28px Fredoka, sans-serif';
    g.fillText('Ideas', 36, 44);

    lanes.forEach(([key, label, color], i) => {
      const x = 16 + i * 124;
      const n = counts[key];
      g.fillStyle = '#2a1c12';
      g.font = '700 17px "Atkinson Hyperlegible", sans-serif';
      g.fillText(`${label}  ${n}`, x, 86);
      // Up to six notes a lane, slightly askew, each with a pin.
      for (let k = 0; k < Math.min(n, 6); k++) {
        const cx = x + (k % 2) * 56;
        const cy = 98 + Math.floor(k / 2) * 76;
        g.save();
        g.translate(cx + 25, cy + 30);
        g.rotate((((k * 7 + i * 3) % 5) - 2) * 0.03);
        g.fillStyle = 'rgba(0,0,0,.22)';
        g.fillRect(-23, -26, 50, 58);
        g.fillStyle = color;
        g.fillRect(-25, -30, 50, 58);
        g.fillStyle = 'rgba(0,0,0,.22)';
        g.fillRect(-16, -12, 32, 4);
        g.fillRect(-16, -2, 22, 4);
        g.fillStyle = future ? '#2a2f3a' : '#c8553d';
        g.beginPath();
        g.arc(0, -25, 4, 0, Math.PI * 2);
        g.fill();
        g.restore();
      }
    });
    tex.needsUpdate = true;
  };

  return { mesh, redraw };
}

const BOARD_INK: Record<Exclude<Skin, 'future' | 'imperial' | 'cyberpunk'>, { bg: string; title: string; label: string; rule: string; cards: string[]; card: string }> = {
  office: { bg: '#f4f1e8', title: '#2a1c12', label: '#6b5a48', rule: '#d8d2c2', cards: ['#ffd86b', '#9cc2ff', '#9fe0b0'], card: 'rgba(0,0,0,.25)' },
  garage: { bg: '#f4f1e8', title: '#2a1c12', label: '#6b5a48', rule: '#d8d2c2', cards: ['#ffd86b', '#9cc2ff', '#9fe0b0'], card: 'rgba(0,0,0,.25)' },
  scranton: { bg: '#f6f5f0', title: '#1d2230', label: '#5b6170', rule: '#d8d6ce', cards: ['#ffd86b', '#9cc2ff', '#9fe0b0'], card: 'rgba(0,0,0,.25)' },
};

/**
 * The whiteboard, with a card per ticket. The future office has a hologram
 * instead, in future.ts, the Imperial deck a wall display, in imperial.ts,
 * and the Cyberpunk loft a neon screen, in cyberpunk.ts.
 */
function ticketBoard(scene: THREE.Object3D, skin: Exclude<Skin, 'future' | 'imperial' | 'cyberpunk'>): {
  mesh: THREE.Mesh;
  redraw: (counts: { todo: number; doing: number; done: number }) => void;
} {
  const ink = BOARD_INK[skin];
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 300;
  const tex = new THREE.CanvasTexture(canvas);

  box(4.3, 2.5, 0.12, '#a7a299', 4.9, 2.55, -7.95, scene, { cast: false });
  const mesh = new THREE.Mesh(new THREE.PlaneGeometry(4.0, 2.25), surface({ map: tex, emissive: 0x302820 }));
  mesh.position.set(4.9, 2.55, -7.88);
  mesh.userData.kind = 'board';
  scene.add(mesh);
  box(3.6, 0.08, 0.22, '#a7a299', 4.9, 1.33, -7.8, scene);

  const redraw = (counts: { todo: number; doing: number; done: number }): void => {
    const g = canvas.getContext('2d');
    if (!g) return;
    g.fillStyle = ink.bg;
    g.fillRect(0, 0, 512, 300);
    g.fillStyle = ink.title;
    g.font = '700 30px Fredoka, sans-serif';
    g.fillText('Ticket board', 20, 42);
    const cols: [string, number, string][] = [
      ['To do', counts.todo, ink.cards[0] as string],
      ['Doing', counts.doing, ink.cards[1] as string],
      ['Done', counts.done, ink.cards[2] as string],
    ];
    cols.forEach(([label, n, color], i) => {
      const x = 20 + i * 164;
      g.fillStyle = ink.label;
      g.font = '700 20px "Atkinson Hyperlegible", sans-serif';
      g.fillText(`${label}  ${n}`, x, 82);
      g.fillStyle = ink.rule;
      g.fillRect(x, 92, 150, 3);
      for (let k = 0; k < Math.min(n, 8); k++) {
        const cx = x + (k % 2) * 76;
        const cy = 106 + Math.floor(k / 2) * 46;
        g.fillStyle = color;
        g.fillRect(cx, cy, 68, 38);
        g.fillStyle = ink.card;
        g.fillRect(cx + 8, cy + 10, 44, 4);
        g.fillRect(cx + 8, cy + 20, 30, 4);
      }
    });
    tex.needsUpdate = true;
  };

  return { mesh, redraw };
}

/**
 * A row of books along one shelf, from a seed, so the same shelf always gets
 * the same books.
 */
function shelfOfBooks(parent: THREE.Object3D, x: number, y: number, z: number, width: number, seed: number, books: string[]): void {
  let r = seed;
  const next = (): number => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647;
  };
  let bx = x - width / 2;
  while (bx < x + width / 2 - 0.1) {
    const w = 0.08 + next() * 0.06;
    const h = 0.42 + next() * 0.18;
    if (next() < 0.08) {
      bx += w;
      continue;
    }
    box(w, h, 0.42, books[Math.floor(next() * books.length)] as string, bx + w / 2, y + 0.04 + h / 2, z + 0.02, parent, { cast: false });
    bx += w + 0.01;
  }
}

/** Frosted glass, for the future office's trophy shelves. Shared, so a room switch keeps it. */
const GLASS = sharedSurface({ color: '#cfe9f5', transparent: true, opacity: 0.55 });

/** Boxes and bins along a shelf, the garage's books: seeded, so a redraw never reshuffles them. */
function shelfOfBoxes(parent: THREE.Object3D, x: number, y: number, z: number, width: number, seed: number, colors: string[]): void {
  let r = seed;
  const next = (): number => {
    r = (r * 16807) % 2147483647;
    return r / 2147483647;
  };
  let bx = x - width / 2;
  while (bx < x + width / 2 - 0.3) {
    const w = Math.min(0.3 + next() * 0.22, x + width / 2 - bx);
    const h = 0.28 + next() * 0.24;
    box(w - 0.03, h, 0.42, colors[Math.floor(next() * colors.length)] as string, bx + w / 2, y + 0.03 + h / 2, z, parent, { cast: false });
    if (next() < 0.5) box(0.14, 0.07, 0.01, '#f4f1e8', bx + w / 2, y + 0.03 + h * 0.6, z + 0.215, parent, { cast: false });
    bx += w;
  }
}

/**
 * The trophy cabinet: a trophy per finished ticket, on shelves padded with
 * books; in the garage, steel shelving padded with boxes; in the future
 * office, a glass case with nothing but the trophies; on the Imperial deck,
 * a glass case of medals; in the Cyberpunk loft, a glass case lit magenta.
 */
function trophyCabinet(scene: THREE.Object3D, P: Palette, skin: Skin): {
  group: THREE.Group;
  hit: THREE.Mesh;
  draw: (doneCount: number) => void;
} {
  const group = new THREE.Group();
  scene.add(group);

  const x = 8.6;
  const z = -7.6;
  const garage = skin === 'garage';
  const imperial = skin === 'imperial';
  const cyber = skin === 'cyberpunk';
  const glass = skin === 'future' || imperial || cyber;
  const fill = garage ? shelfOfBoxes : glass ? () => undefined : shelfOfBooks;
  if (garage) {
    for (const dx of [-0.8, 0.8]) {
      for (const dz of [-0.24, 0.24]) box(0.05, 3.2, 0.05, P.trophyFrame, x + dx, 1.6, z + dz, scene);
    }
  } else {
    box(1.7, 3.2, 0.1, P.trophyFrame, x, 1.6, z - 0.25, scene);
    box(0.1, 3.2, 0.6, P.trophyFrame, x - 0.8, 1.6, z, scene);
    box(0.1, 3.2, 0.6, P.trophyFrame, x + 0.8, 1.6, z, scene);
    box(1.7, 0.1, 0.6, P.trophyFrame, x, 3.2, z, scene);
  }
  for (let s = 0; s < 4; s++) {
    if (glass) {
      // Glass shelves, each lit along its front edge.
      const shelf = new THREE.Mesh(geo(1.6, 0.04, 0.56), GLASS());
      shelf.position.set(x, 0.1 + s * 0.78, z);
      scene.add(shelf);
      box(1.6, 0.012, 0.012, imperial ? '#eef4ff' : cyber ? '#ff2bd6' : '#5ee7ff', x, 0.1 + s * 0.78 - 0.02, z + 0.28, scene, { glow: true, cast: false });
    } else box(1.6, garage ? 0.05 : 0.08, garage ? 0.54 : 0.58, P.trophyShelf, x, 0.1 + s * 0.78, z, scene);
  }
  // The bottom shelf never holds trophies, so what fills it stays.
  fill(scene, x, 0.1, z, 1.5, 11, P.books);

  const hit = new THREE.Mesh(geo(1.7, 3.2, 0.7), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.set(x, 1.6, z);
  hit.userData.kind = 'trophies';
  scene.add(hit);

  const draw = keepShading((doneCount: number): void => {
    while (group.children.length) group.remove(group.children[0] as THREE.Object3D);
    const n = Math.min(doneCount, 12);
    // Trophies fill from the top shelf down; a shelf with none yet holds books,
    // the same books each time, so a redraw never reshuffles them.
    for (let s = 0; s < 3; s++) {
      const trophiesHere = Math.max(0, Math.min(4, n - (2 - s) * 4));
      if (!trophiesHere) fill(group, x, 0.1 + (s + 1) * 0.78, z, 1.5, 23 + s * 7, P.books);
    }
    for (let i = 0; i < n; i++) {
      const s = 2 - Math.floor(i / 4);
      const col = i % 4;
      const tx = 8.6 - 0.54 + col * 0.36;
      const ty = 0.14 + (s + 1) * 0.78;
      const tz = -7.55;
      if (imperial) {
        medal(group, tx, ty - 0.02, tz, i);
        continue;
      }
      box(0.2, 0.06, 0.2, '#7a5a1a', tx, ty + 0.03, tz, group);
      box(0.06, 0.14, 0.06, '#d9a520', tx, ty + 0.13, tz, group, { glow: true });
      box(0.24, 0.18, 0.24, '#f0c23a', tx, ty + 0.29, tz, group, { glow: true });
    }
  });

  return { group, hit, draw };
}

/** Polished graphite tiles with thin seams, for the future office. */
function futureFloor(scene: THREE.Object3D): void {
  const c = document.createElement('canvas');
  c.width = 320;
  c.height = 320;
  const g = c.getContext('2d');
  if (g) {
    for (let i = 0; i < 10; i++) {
      for (let j = 0; j < 10; j++) {
        const v = Math.floor(rand(-4, 4));
        const base = (i + j) % 2 === 0 ? 50 : 45;
        g.fillStyle = `rgb(${base + v},${base + 6 + v},${base + 16 + v})`;
        g.fillRect(i * 32, j * 32, 32, 32);
        g.fillStyle = 'rgba(255,255,255,.05)';
        g.fillRect(i * 32 + 3, j * 32 + 3, 12, 2);
        g.fillStyle = 'rgba(10,14,22,.7)';
        g.fillRect(i * 32, j * 32, 32, 1);
        g.fillRect(i * 32, j * 32, 1, 32);
      }
    }
  }
  const tex = new THREE.CanvasTexture(c);
  tex.magFilter = THREE.NearestFilter;
  tex.minFilter = THREE.NearestFilter;
  floorSlab(scene, tex, '#161a21', '#5ee7ff');
}

/**
 * Bug Blaster on a wall-mounted flatscreen, with a games console on a low
 * media unit under it, where the office has its arcade cabinet.
 */
function gameConsole(scene: THREE.Object3D): { hit: THREE.Mesh; draw: (t: number, playing: boolean) => void } {
  const z = -3.4;

  box(0.5, 0.4, 1.9, '#eef2f6', -9.75, 0.2, z, scene);
  box(0.52, 0.03, 1.92, '#15171c', -9.75, 0.415, z, scene);
  box(0.02, 0.02, 1.8, '#5ee7ff', -9.49, 0.06, z, scene, { glow: true, cast: false });

  const cz = z - 0.6;
  for (const dz of [-0.065, 0.065]) box(0.36, 0.52, 0.04, '#f4f6f8', -9.75, 0.69, cz + dz, scene);
  box(0.3, 0.48, 0.09, '#15171c', -9.75, 0.69, cz, scene);
  box(0.02, 0.4, 0.02, '#4fa3ff', -9.57, 0.71, cz, scene, { glow: true, cast: false });

  box(0.12, 0.07, 1.1, '#15171c', -9.72, 0.465, z + 0.2, scene);
  for (const pz of [z + 0.62, z + 0.8]) {
    box(0.1, 0.035, 0.16, '#f4f6f8', -9.6, 0.448, pz, scene, { cast: false });
    box(0.03, 0.01, 0.06, '#15171c', -9.6, 0.47, pz, scene, { cast: false });
  }

  box(0.06, 1.04, 1.72, '#0f1218', -9.95, 1.75, z, scene, { cast: false });
  const screen = bugScreen();
  const glass = new THREE.Mesh(new THREE.PlaneGeometry(1.62, 0.96), new THREE.MeshBasicMaterial({ map: screen.tex }));
  glass.position.set(-9.915, 1.75, z);
  glass.rotation.y = Math.PI / 2;
  scene.add(glass);

  const hit = new THREE.Mesh(geo(0.7, 2.3, 1.9), new THREE.MeshBasicMaterial({ visible: false }));
  hit.position.set(-9.65, 1.15, z);
  hit.userData.kind = 'arcade';
  scene.add(hit);

  return { hit, draw: screen.draw };
}
