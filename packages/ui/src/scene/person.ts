import * as THREE from 'three';
import { DEFAULT_LOOK, type AgentLook, type WorkerLook } from '@shared';
import { box } from './boxkit.js';
import type { Spot } from './desks.js';
import { effects, type Effects } from './effects.js';

/** A voxel worker, built as a rig so the loop can pose it. */
export interface Person {
  root: THREE.Group;
  hips: THREE.Group;
  legL: THREE.Group;
  legR: THREE.Group;
  armL: THREE.Group;
  armR: THREE.Group;
  head: THREE.Group;
  /** Props, shown only by the pose for the spot they belong to. */
  mug: THREE.Group;
  book: THREE.Group;
  /** Motion on a generated office's add-ons, stepped by `pose`. Absent on every other figure. */
  fx?: Effects;
}

/**
 * What a room can put everyone in, over their own look: on the Imperial deck
 * the workers wear stormtrooper armour and Pam an officer's uniform. Null is
 * the worker's own clothes.
 */
export type Uniform = 'trooper' | 'officer' | null;

/**
 * What a season puts on over everything else. A costume is built last, so it
 * goes on over a worker's own clothes and over the Imperial deck's armour
 * alike; the figure underneath is built exactly as it would be either way, so
 * the end of the season gives back the same worker. One season's at a time:
 * Halloween's, Thanksgiving's, Christmas's and the New Year's.
 */
export type Costume =
  | 'ghost' | 'witch' | 'pumpkin' | 'vampire'
  | 'pilgrim' | 'scarf' | 'turkey'
  | 'santa' | 'elf' | 'antlers' | 'sweater'
  | 'tophat' | 'partyhat' | 'tiara'
  | null;

/**
 * The costumes worn on the head in place of whatever hat the worker has on,
 * or an officer's cap, so the two are never stacked one on the other.
 * Halloween's go on over it, as they always have.
 */
const HATS: ReadonlySet<Costume> = new Set<Costume>(['pilgrim', 'turkey', 'santa', 'elf', 'antlers', 'tophat', 'partyhat', 'tiara']);

/** The parts a uniform dresses. */
type Body = Pick<Person, 'hips' | 'legL' | 'legR' | 'armL' | 'armR' | 'head'>;

const WHITE = '#f3ece0';
const ARMOUR = '#eef0f2';
const UNDERSUIT = '#1b1c20';
const LENS = '#0c0d10';
const VENT = '#8d949d';
const OLIVE = '#67634a';
const BOOT = '#15161a';

export function buildPerson(
  shirt: string,
  hair: string,
  skin: string,
  look: WorkerLook = DEFAULT_LOOK,
  uniform: Uniform = null,
  costume: Costume = null,
  custom: AgentLook | null = null,
): Person {
  const root = new THREE.Group();
  const hips = new THREE.Group();
  hips.position.y = 0.5;
  root.add(hips);

  const legL = new THREE.Group();
  legL.position.set(-0.13, 0, 0);
  hips.add(legL);
  const legR = new THREE.Group();
  legR.position.set(0.13, 0, 0);
  hips.add(legR);
  const armL = new THREE.Group();
  armL.position.set(-0.36, 0.52, 0);
  hips.add(armL);
  const armR = new THREE.Group();
  armR.position.set(0.36, 0.52, 0);
  hips.add(armR);
  const head = new THREE.Group();
  head.position.y = 0.78;
  hips.add(head);

  const body = { hips, legL, legR, armL, armR, head };
  let fx: Effects | undefined;
  if (custom) {
    // A generated office's look takes the place of the worker's own look, the room's uniform and the season's costume.
    fx = effects(false);
    clothes(body, custom.shirt, custom.hair, custom.skin, customLook(custom), false, custom.pants, custom.hairStyle === 'none');
    addons(body, custom, fx);
  } else {
    const hatless = HATS.has(costume);
    if (uniform === 'trooper') armour(body);
    else clothes(body, shirt, hair, skin, look, uniform === 'officer', undefined, false, hatless);
    if (costume) dressUp(body, costume);
  }

  // In the right hand. ZYX undoes the arm's XYZ, so the pose can keep it upright.
  const mug = new THREE.Group();
  mug.position.set(0, -0.52, 0.11);
  mug.rotation.order = 'ZYX';
  mug.visible = false;
  armR.add(mug);
  box(0.12, 0.14, 0.12, '#f3ece0', 0, 0, 0, mug, { cast: false });
  box(0.03, 0.08, 0.05, '#f3ece0', 0.075, 0, 0, mug, { cast: false });
  box(0.1, 0.01, 0.1, '#5a3a20', 0, 0.066, 0, mug, { cast: false });

  // Open between both hands, tipped up towards the face. In uniform it is a datapad, lit.
  const book = new THREE.Group();
  book.position.set(0, 0.44, 0.47);
  book.rotation.x = -0.6;
  book.visible = false;
  hips.add(book);
  box(0.44, 0.04, 0.3, uniform ? '#2a2d33' : '#2f5d50', 0, 0, 0, book, { cast: false });
  box(0.4, 0.03, 0.27, uniform ? '#6fe0c4' : '#f3ece0', 0, 0.025, 0, book, { cast: false, glow: uniform !== null });

  return { root, hips, legL, legR, armL, armR, head, mug, book, ...(fx?.count ? { fx } : {}) };
}

/** The built-in pieces a generated look keeps: its hair style, its outfit, and no hat, beard or colour of the worker's own. */
function customLook(l: AgentLook): WorkerLook {
  return { hair: l.hairStyle === 'none' ? 'crop' : l.hairStyle, hat: 'none', face: 'none', outfit: l.outfit, shirtColor: null, hairColor: null };
}

/**
 * A look's add-ons, each fixed to the limb it names so it moves with it. The
 * origin of each is the pivot: the head's middle, the middle of the torso, a
 * shoulder or a hip, with arms and legs hanging down −y.
 */
function addons(b: Body, l: AgentLook, fx: Effects): void {
  for (const a of l.addons) {
    let holder: THREE.Object3D;
    if (a.anchor === 'body') {
      holder = new THREE.Group();
      holder.position.set(0, 0.28, 0);
      b.hips.add(holder);
    } else holder = b[a.anchor];
    for (const part of a.parts) fx.add(part, holder);
  }
}

/** The worker's own clothes and face, or an officer's uniform in place of the clothes; `hatless` leaves the head bare for a costume's hat. */
function clothes(b: Body, shirt: string, hair: string, skin: string, look: WorkerLook, officer: boolean, pants = '#33384a', bald = false, hatless = false): void {
  for (const leg of [b.legL, b.legR]) {
    box(0.2, 0.5, 0.22, officer ? OLIVE : pants, 0, -0.25, 0, leg);
    // An officer's boots come up to the knee.
    if (officer) box(0.21, 0.24, 0.23, BOOT, 0, -0.37, 0, leg);
    box(0.22, 0.08, 0.3, '#1e1e24', 0, -0.47, 0.04, leg);
  }

  // A shirt and tie or a lab coat is white; the tie or the pocket takes the colour.
  const cloth = officer ? OLIVE : look.outfit === 'tie' || look.outfit === 'labcoat' || look.outfit === 'cardigan' ? WHITE : shirt;
  box(0.56, 0.56, 0.32, cloth, 0, 0.28, 0, b.hips);
  if (officer) tunic(b.hips);
  else outfit(look.outfit, shirt, b.hips);

  for (const arm of [b.armL, b.armR]) {
    box(0.16, 0.46, 0.18, cloth, 0, -0.2, 0, arm);
    box(0.15, 0.12, 0.16, skin, 0, -0.48, 0, arm);
  }

  const head = b.head;
  box(0.44, 0.42, 0.42, skin, 0, 0, 0, head);
  if (officer) hairUp(hair, head);
  else if (!bald) hairdo(look.hair, hair, head);
  box(0.07, 0.07, 0.02, '#1a1a1a', -0.1, 0.02, 0.215, head, { cast: false });
  box(0.07, 0.07, 0.02, '#1a1a1a', 0.1, 0.02, 0.215, head, { cast: false });
  if (look.face === 'beard') {
    const c = shade(hair, 1.1);
    box(0.44, 0.14, 0.08, c, 0, -0.15, 0.19, head);
    box(0.06, 0.2, 0.3, c, -0.22, -0.1, 0.06, head);
    box(0.06, 0.2, 0.3, c, 0.22, -0.1, 0.06, head);
  }
  if (hatless) return;
  if (!officer) {
    hat(look.hat, shirt, head);
    return;
  }
  officerCap(head);
  if (look.hat === 'headset' || look.hat === 'headphones') comms(head);
}

/**
 * Stormtrooper armour: white plates over a black undersuit that shows only at
 * the joints, black gloves, and a big helmet. Every trooper is the same.
 */
function armour(b: Body): void {
  for (const leg of [b.legL, b.legR]) {
    box(0.17, 0.5, 0.19, UNDERSUIT, 0, -0.25, 0, leg);
    box(0.21, 0.23, 0.23, ARMOUR, 0, -0.145, 0, leg);
    box(0.21, 0.13, 0.23, ARMOUR, 0, -0.355, 0, leg);
    box(0.22, 0.08, 0.3, ARMOUR, 0, -0.45, 0.04, leg);
    box(0.23, 0.02, 0.31, UNDERSUIT, 0, -0.49, 0.04, leg, { cast: false });
  }

  // Chest plate, abdomen plate and belt, with black seams between them and at the neck.
  const hips = b.hips;
  box(0.48, 0.56, 0.28, UNDERSUIT, 0, 0.28, 0, hips);
  box(0.26, 0.06, 0.24, UNDERSUIT, 0, 0.58, 0, hips);
  box(0.56, 0.29, 0.34, ARMOUR, 0, 0.415, 0, hips);
  box(0.5, 0.12, 0.31, ARMOUR, 0, 0.18, 0, hips);
  box(0.56, 0.09, 0.33, ARMOUR, 0, 0.055, 0, hips);
  for (const x of [-0.16, 0, 0.16]) box(0.08, 0.05, 0.02, '#c3c8ce', x, 0.055, 0.17, hips, { cast: false });

  for (const arm of [b.armL, b.armR]) {
    box(0.14, 0.46, 0.16, UNDERSUIT, 0, -0.2, 0, arm);
    box(0.19, 0.25, 0.21, ARMOUR, 0, -0.075, 0, arm);
    box(0.18, 0.18, 0.2, ARMOUR, 0, -0.32, 0, arm);
    box(0.15, 0.12, 0.17, UNDERSUIT, 0, -0.48, 0, arm);
  }

  // The helmet: a domed shell flared at the back, a brow over a black band of
  // teardrop lenses, and a snout with the frown on it.
  const head = b.head;
  box(0.54, 0.33, 0.5, ARMOUR, 0, -0.025, -0.01, head);
  box(0.5, 0.07, 0.46, ARMOUR, 0, 0.175, -0.02, head);
  box(0.42, 0.06, 0.38, ARMOUR, 0, 0.24, -0.03, head);
  box(0.56, 0.09, 0.3, ARMOUR, 0, -0.165, -0.12, head);
  box(0.5, 0.04, 0.03, ARMOUR, 0, 0.12, 0.25, head);
  for (const s of [-1, 1]) {
    const lens = box(0.17, 0.1, 0.02, LENS, s * 0.115, 0.04, 0.245, head, { cast: false });
    lens.rotation.z = -s * 0.12;
    box(0.07, 0.06, 0.02, LENS, s * 0.165, -0.03, 0.245, head, { cast: false });
    box(0.02, 0.05, 0.28, LENS, s * 0.271, 0.06, 0.08, head, { cast: false });
    box(0.025, 0.07, 0.01, VENT, s * 0.16, -0.1, 0.245, head, { cast: false });
    box(0.025, 0.1, 0.1, '#dfe2e6', s * 0.282, -0.05, -0.03, head, { cast: false });
    box(0.01, 0.04, 0.04, VENT, s * 0.297, -0.05, -0.03, head, { cast: false });
    box(0.03, 0.06, 0.012, UNDERSUIT, s * 0.085, -0.11, 0.312, head, { cast: false });
  }
  box(0.24, 0.15, 0.08, ARMOUR, 0, -0.1, 0.27, head);
  box(0.17, 0.028, 0.012, UNDERSUIT, 0, -0.085, 0.312, head, { cast: false });
  box(0.11, 0.045, 0.01, VENT, 0, -0.125, 0.312, head, { cast: false });
}

/** An officer's tunic: a high collar, a rank plaque and code cylinders on the chest, and a black belt with a silver buckle. */
function tunic(hips: THREE.Group): void {
  box(0.3, 0.06, 0.3, OLIVE, 0, 0.58, 0, hips);
  box(0.58, 0.07, 0.34, BOOT, 0, 0.08, 0, hips);
  box(0.1, 0.06, 0.02, '#c9cdd2', 0, 0.08, 0.175, hips, { cast: false });
  box(0.16, 0.085, 0.02, '#9aa1aa', 0.15, 0.42, 0.165, hips, { cast: false });
  for (let k = 0; k < 6; k++) {
    box(0.03, 0.025, 0.01, k < 3 ? '#d83a3a' : '#3a6fd8', 0.1 + (k % 3) * 0.05, 0.437 - Math.floor(k / 3) * 0.035, 0.177, hips, { cast: false });
  }
  for (const x of [-0.12, -0.16]) box(0.02, 0.08, 0.02, '#c9cdd2', x, 0.42, 0.17, hips, { cast: false });
}

/** An officer's cap: a band, a flat crown wider than it, a black peak tipped down, and a brass badge. */
function officerCap(head: THREE.Group): void {
  box(0.5, 0.1, 0.5, OLIVE, 0, 0.26, 0, head);
  box(0.56, 0.08, 0.56, shade(OLIVE, 1.1), 0, 0.35, -0.01, head);
  const peak = box(0.44, 0.03, 0.15, BOOT, 0, 0.225, 0.3, head);
  peak.rotation.x = 0.22;
  box(0.1, 0.055, 0.02, '#d4a63f', 0, 0.27, 0.26, head, { cast: false });
}

/** An officer's hair, worn up under the cap: showing below the band and at the temples, with a bun at the nape. */
function hairUp(c: string, head: THREE.Group): void {
  box(0.47, 0.06, 0.45, c, 0, 0.19, 0, head);
  box(0.46, 0.22, 0.06, c, 0, 0.08, -0.205, head);
  for (const s of [-1, 1]) box(0.04, 0.18, 0.2, c, s * 0.225, 0.09, -0.06, head);
  box(0.2, 0.14, 0.1, shade(c, 0.92), 0, -0.02, -0.27, head);
}

/** A comms headset: an earpiece on the left ear, and a boom along the cheek to the side of the mouth. */
function comms(head: THREE.Group): void {
  const c = '#1d1e22';
  box(0.05, 0.13, 0.13, c, -0.245, 0, 0, head);
  box(0.03, 0.03, 0.2, c, -0.24, -0.1, 0.11, head);
  box(0.1, 0.03, 0.03, c, -0.19, -0.1, 0.215, head, { cast: false });
  box(0.05, 0.045, 0.045, '#3a3d45', -0.13, -0.1, 0.225, head, { cast: false });
}

function hairdo(style: WorkerLook['hair'], c: string, head: THREE.Group): void {
  if (style === 'mohawk') {
    box(0.46, 0.04, 0.44, shade(c, 1.15), 0, 0.22, 0, head);
    box(0.1, 0.2, 0.46, c, 0, 0.32, 0, head);
    return;
  }
  box(0.48, 0.14, 0.46, c, 0, 0.24, 0, head);
  box(0.48, 0.32, 0.12, c, 0, 0.08, -0.19, head);
  if (style === 'bun') box(0.2, 0.18, 0.2, c, 0, 0.38, -0.1, head);
  if (style === 'shoulder') {
    box(0.1, 0.55, 0.34, c, -0.23, -0.05, -0.05, head);
    box(0.1, 0.55, 0.34, c, 0.23, -0.05, -0.05, head);
    box(0.42, 0.38, 0.1, c, 0, -0.05, -0.2, head);
  }
}

/** Worn on the head group, so a hat follows every turn and nod of the head. */
function hat(kind: WorkerLook['hat'], shirt: string, head: THREE.Group): void {
  switch (kind) {
    case 'cap': {
      const c = shade(shirt, 0.8);
      box(0.5, 0.14, 0.48, c, 0, 0.28, 0, head);
      box(0.42, 0.03, 0.22, shade(c, 0.85), 0, 0.22, 0.3, head);
      return;
    }
    case 'headphones':
      box(0.5, 0.06, 0.08, '#2a2a33', 0, 0.33, 0, head);
      for (const x of [-0.27, 0.27]) {
        box(0.06, 0.24, 0.06, '#2a2a33', x, 0.2, 0, head);
        box(0.1, 0.18, 0.16, '#f2a93b', x, 0.03, 0, head);
      }
      return;
    case 'headset':
      box(0.5, 0.045, 0.055, '#34323b', 0, 0.31, 0, head);
      box(0.07, 0.18, 0.12, '#34323b', -0.26, 0.04, 0, head);
      box(0.24, 0.035, 0.035, '#34323b', -0.15, -0.04, 0.2, head, { cast: false });
      box(0.055, 0.055, 0.055, '#202027', -0.02, -0.04, 0.215, head, { cast: false });
      return;
    case 'wizard': {
      const c = '#7a4fd0';
      box(0.62, 0.04, 0.6, c, 0, 0.24, 0, head);
      box(0.4, 0.14, 0.4, c, 0, 0.32, 0, head);
      box(0.28, 0.14, 0.28, c, 0.02, 0.46, -0.02, head);
      box(0.16, 0.12, 0.16, c, 0.05, 0.58, -0.05, head);
      box(0.06, 0.06, 0.06, '#f2c230', 0.09, 0.67, -0.08, head);
      box(0.06, 0.05, 0.02, '#f2c230', 0.1, 0.33, 0.205, head, { cast: false });
      return;
    }
    case 'crown':
      box(0.48, 0.1, 0.46, '#f2c230', 0, 0.3, 0, head);
      for (const [x, z] of [[-0.2, 0.19], [0, 0.19], [0.2, 0.19], [-0.2, -0.19], [0.2, -0.19]] as const) {
        box(0.08, 0.08, 0.08, '#f2c230', x, 0.39, z, head);
      }
      return;
  }
}

function outfit(kind: WorkerLook['outfit'], shirt: string, hips: THREE.Group): void {
  switch (kind) {
    case 'hoodie': {
      const dark = shade(shirt, 0.78);
      box(0.42, 0.16, 0.14, dark, 0, 0.54, -0.17, hips);
      box(0.32, 0.14, 0.03, dark, 0, 0.13, 0.17, hips, { cast: false });
      for (const x of [-0.06, 0.06]) box(0.025, 0.14, 0.02, WHITE, x, 0.44, 0.17, hips, { cast: false });
      return;
    }
    case 'tie':
      box(0.3, 0.06, 0.34, WHITE, 0, 0.55, 0, hips);
      box(0.09, 0.07, 0.02, shirt, 0, 0.5, 0.17, hips, { cast: false });
      box(0.08, 0.3, 0.02, shirt, 0, 0.3, 0.17, hips, { cast: false });
      return;
    case 'labcoat':
      box(0.6, 0.22, 0.36, WHITE, 0, -0.06, 0, hips);
      box(0.04, 0.5, 0.02, '#d9d0c0', 0, 0.22, 0.17, hips, { cast: false });
      box(0.1, 0.1, 0.02, shirt, -0.16, 0.42, 0.17, hips, { cast: false });
      box(0.12, 0.03, 0.02, '#4f7fe0', 0.16, 0.44, 0.172, hips, { cast: false });
      return;
    case 'cardigan': {
      const knit = shade(shirt, 0.88);
      box(0.19, 0.5, 0.04, knit, -0.19, 0.27, 0.17, hips, { cast: false });
      box(0.19, 0.5, 0.04, knit, 0.19, 0.27, 0.17, hips, { cast: false });
      box(0.08, 0.06, 0.03, WHITE, 0, 0.5, 0.19, hips, { cast: false });
      for (const y of [0.38, 0.25, 0.12]) box(0.025, 0.025, 0.025, '#d8c2a6', 0.02, y, 0.2, hips, { cast: false });
      return;
    }
  }
}

/* ---------- costumes ---------- */

const SHEET = '#e8e6de';
const NIGHT = '#1c1a28';
/** The light inside a carved pumpkin. */
const CARVED = '#ffcf4a';
const BRASS = '#f2c230';
const GOURD = '#e8762b';
const CAPE = '#2a1020';
const CAPE_LINING = '#8a1a2a';
const SPELL = '#7a4fd0';

/**
 * Puts a costume on over whatever the figure is already wearing. A sheet and a
 * gourd go over the head rather than on it, so what is under them is hidden
 * instead of poking out of the top — a hat and a face still show under a
 * witch's hat or a vampire's collar. The other seasons' hats go on a bare
 * head (HATS), and leave the face showing.
 */
function dressUp(b: Body, kind: Exclude<Costume, null>): void {
  switch (kind) {
    case 'ghost':
      cover(b.head);
      return ghost(b);
    case 'witch':
      return witch(b);
    case 'pumpkin':
      cover(b.head);
      return pumpkinHead(b.head);
    case 'vampire':
      return vampire(b);
    case 'pilgrim':
      return pilgrim(b);
    case 'scarf':
      return scarf(b.hips);
    case 'turkey':
      return turkey(b.head);
    case 'santa':
      return santa(b);
    case 'elf':
      return elf(b);
    case 'antlers':
      return antlers(b.head);
    case 'sweater':
      return sweater(b);
    case 'tophat':
      return topHat(b);
    case 'partyhat':
      return partyHat(b.head);
    case 'tiara':
      return tiara(b.head);
  }
}

/** Hides the head a costume is worn over, hair, hat and all. */
function cover(head: THREE.Group): void {
  for (const part of head.children) part.visible = false;
}

/**
 * A sheet with two eye holes. It hangs from the shoulders to the shins and
 * leaves the arms out either side, so a raised hand still reads across the room.
 */
function ghost(b: Body): void {
  box(0.84, 0.11, 0.54, SHEET, 0, 0.59, 0, b.hips);
  box(0.64, 0.74, 0.48, SHEET, 0, 0.23, 0, b.hips);
  box(0.72, 0.14, 0.54, SHEET, 0, -0.17, 0, b.hips);
  box(0.6, 0.56, 0.56, SHEET, 0, 0.02, 0, b.head);
  for (const s of [-1, 1]) box(0.11, 0.13, 0.02, NIGHT, s * 0.13, 0.04, 0.285, b.head, { cast: false });
}

/** A pointed hat with a buckled band, and a short cape. Pam wears this at reception. */
function witch(b: Body): void {
  const head = b.head;
  box(0.68, 0.045, 0.66, NIGHT, 0, 0.245, 0, head);
  box(0.44, 0.14, 0.44, NIGHT, 0, 0.33, 0, head);
  box(0.32, 0.14, 0.32, NIGHT, 0.02, 0.46, -0.02, head);
  box(0.2, 0.14, 0.2, NIGHT, 0.05, 0.59, -0.05, head);
  box(0.1, 0.12, 0.1, NIGHT, 0.08, 0.71, -0.08, head);
  box(0.46, 0.06, 0.45, SPELL, 0, 0.3, 0, head, { cast: false });
  box(0.08, 0.05, 0.02, BRASS, 0, 0.3, 0.232, head, { cast: false });

  box(0.64, 0.8, 0.05, NIGHT, 0, 0.22, -0.19, b.hips);
  box(0.5, 0.1, 0.14, SPELL, 0, 0.6, -0.14, b.hips);
}

/** A carved gourd over the whole head, lit from the inside. */
function pumpkinHead(head: THREE.Group): void {
  box(0.6, 0.54, 0.58, GOURD, 0, 0.04, 0, head);
  box(0.64, 0.46, 0.5, GOURD, 0, 0.04, 0, head, { cast: false });
  box(0.09, 0.12, 0.09, '#4f7a2a', 0, 0.36, 0, head);
  // Diamonds for eyes and a nose, and a grin with two teeth left in it.
  for (const s of [-1, 1]) {
    const eye = box(0.13, 0.13, 0.02, CARVED, s * 0.13, 0.09, 0.295, head, { glow: true, cast: false });
    eye.rotation.z = Math.PI / 4;
  }
  const nose = box(0.07, 0.07, 0.02, CARVED, 0, -0.02, 0.295, head, { glow: true, cast: false });
  nose.rotation.z = Math.PI / 4;
  box(0.3, 0.08, 0.02, CARVED, 0, -0.15, 0.295, head, { glow: true, cast: false });
  for (const s of [-1, 1]) box(0.06, 0.05, 0.015, GOURD, s * 0.08, -0.13, 0.3, head, { cast: false });
}

/** A high-collared cape, red inside, over slicked-back hair. */
function vampire(b: Body): void {
  const hips = b.hips;
  box(0.66, 0.92, 0.05, CAPE, 0, 0.18, -0.2, hips);
  box(0.6, 0.86, 0.02, CAPE_LINING, 0, 0.18, -0.165, hips, { cast: false });
  box(0.52, 0.1, 0.16, CAPE, 0, 0.6, -0.14, hips);
  for (const s of [-1, 1]) box(0.1, 0.34, 0.06, CAPE, s * 0.24, 0.76, -0.17, hips);
  box(0.07, 0.07, 0.02, BRASS, 0, 0.46, 0.17, hips, { cast: false });

  box(0.5, 0.12, 0.48, '#17161c', 0, 0.26, 0, b.head);
  box(0.1, 0.06, 0.02, '#17161c', 0, 0.19, 0.215, b.head, { cast: false });
}

const HAT_BLACK = '#1f1d24';
const PILGRIM_BAND = '#3a3542';
const KNIT = '#b8452a';
const KNIT_STRIPE = '#e8b23a';
const TURKEY = '#7a4a24';
const TURKEY_LIGHT = '#9a6436';
const FEATHERS = ['#7a4422', '#c8512a', '#e8a33a', '#c8512a', '#7a4422'];
const BEAK = '#f2b632';
const WATTLE = '#d8342c';
const SANTA = '#d22b2b';
const FUR = '#f4f1ea';
const BELT = '#1b1a1f';
const ELF = '#2f8a3e';
const ANTLER = '#8a5a32';
const HEADBAND = '#4a3020';
const NOSE = '#ff2a2a';
const JUMPER = '#2e7a3c';
const PARTY = ['#ff4fb0', '#f2c230'];
const POMPOM = '#3fd6ff';
const SILVER = '#dfe3ea';
const GEM = '#ff5ad1';

/** A pilgrim's tall black hat, buckled at the band, and a broad white collar. Pam wears this at reception at Thanksgiving. */
function pilgrim(b: Body): void {
  const head = b.head;
  box(0.66, 0.04, 0.64, HAT_BLACK, 0, 0.3, 0, head);
  box(0.42, 0.3, 0.42, HAT_BLACK, 0, 0.46, 0, head);
  box(0.44, 0.08, 0.44, PILGRIM_BAND, 0, 0.36, 0, head, { cast: false });
  box(0.13, 0.1, 0.02, BRASS, 0, 0.36, 0.225, head, { cast: false });
  box(0.07, 0.05, 0.025, HAT_BLACK, 0, 0.36, 0.227, head, { cast: false });
  box(0.58, 0.06, 0.36, WHITE, 0, 0.56, 0, b.hips);
  box(0.34, 0.12, 0.02, WHITE, 0, 0.48, 0.185, b.hips, { cast: false });
}

/** A striped knitted scarf, wound up to the chin with one end down the front. */
function scarf(hips: THREE.Group): void {
  box(0.5, 0.12, 0.46, KNIT, 0, 0.6, 0, hips);
  box(0.13, 0.38, 0.05, KNIT, 0.12, 0.38, 0.2, hips);
  for (const y of [0.5, 0.38, 0.26]) box(0.14, 0.04, 0.056, KNIT_STRIPE, 0.12, y, 0.2, hips, { cast: false });
}

/** A turkey on the head: a plump brown bird, its fan of tail feathers up behind. */
function turkey(head: THREE.Group): void {
  box(0.42, 0.16, 0.44, TURKEY, 0, 0.38, 0, head);
  box(0.32, 0.07, 0.34, TURKEY_LIGHT, 0, 0.49, 0, head, { cast: false });
  FEATHERS.forEach((color, k) => {
    const a = (k - 2) * 0.45;
    const feather = box(0.1, 0.3, 0.04, color, Math.sin(a) * 0.2, 0.5 + Math.cos(a) * 0.2, -0.25, head, { cast: false });
    feather.rotation.z = -a;
  });
  box(0.08, 0.17, 0.08, TURKEY_LIGHT, 0, 0.5, 0.21, head);
  box(0.05, 0.035, 0.08, BEAK, 0, 0.56, 0.27, head, { cast: false });
  box(0.035, 0.07, 0.03, WATTLE, 0, 0.5, 0.265, head, { cast: false });
}

/** Santa: a red hat trimmed in white, its tip and bobble flopped to one side, and a red coat belted in black. Pam wears this at reception at Christmas. */
function santa(b: Body): void {
  const head = b.head;
  box(0.52, 0.1, 0.5, FUR, 0, 0.31, 0, head);
  box(0.42, 0.14, 0.42, SANTA, 0, 0.43, -0.01, head);
  box(0.3, 0.12, 0.3, SANTA, 0.04, 0.54, -0.04, head);
  box(0.18, 0.1, 0.18, SANTA, 0.12, 0.61, -0.08, head);
  box(0.13, 0.13, 0.13, FUR, 0.22, 0.58, -0.1, head);
  jacket(b, SANTA, FUR);
  belted(b.hips);
  box(0.07, 0.3, 0.02, FUR, 0, 0.41, 0.188, b.hips, { cast: false });
}

/** An elf: a pointed green hat with a red band and a bell on the end of it, and a green tunic belted at the waist. */
function elf(b: Body): void {
  const head = b.head;
  box(0.5, 0.08, 0.48, SANTA, 0, 0.31, 0, head);
  box(0.4, 0.14, 0.4, ELF, 0, 0.42, -0.02, head);
  box(0.28, 0.13, 0.28, ELF, 0, 0.53, -0.08, head);
  box(0.17, 0.12, 0.17, ELF, 0, 0.62, -0.15, head);
  box(0.09, 0.1, 0.09, ELF, 0, 0.67, -0.23, head);
  box(0.08, 0.08, 0.08, BRASS, 0, 0.64, -0.3, head, { cast: false });
  jacket(b, ELF, SANTA);
  belted(b.hips);
}

/** Reindeer antlers on a headband, and a red nose. */
function antlers(head: THREE.Group): void {
  box(0.5, 0.05, 0.08, HEADBAND, 0, 0.34, 0, head);
  for (const s of [-1, 1]) {
    box(0.05, 0.16, 0.08, HEADBAND, s * 0.26, 0.24, 0, head);
    const beam = box(0.06, 0.28, 0.06, ANTLER, s * 0.15, 0.49, 0, head);
    beam.rotation.z = -s * 0.35;
    const tine = box(0.05, 0.15, 0.05, ANTLER, s * 0.27, 0.56, 0, head);
    tine.rotation.z = -s * 0.95;
    const brow = box(0.045, 0.12, 0.045, ANTLER, s * 0.13, 0.63, 0.02, head);
    brow.rotation.z = s * 0.3;
  }
  box(0.09, 0.08, 0.05, NOSE, 0, -0.06, 0.225, head, { glow: true, cast: false });
}

/** A Christmas jumper: green, a band of white across the chest with red diamonds on it, and a white tree with a star below. */
function sweater(b: Body): void {
  jacket(b, JUMPER, FUR);
  const hips = b.hips;
  box(0.62, 0.09, 0.38, FUR, 0, 0.42, 0, hips, { cast: false });
  for (const x of [-0.18, 0, 0.18]) {
    const diamond = box(0.06, 0.06, 0.02, SANTA, x, 0.42, 0.195, hips, { cast: false });
    diamond.rotation.z = Math.PI / 4;
  }
  [0.18, 0.11, 0.05].forEach((w, k) => box(w, 0.05, 0.02, FUR, 0, 0.13 + k * 0.05, 0.188, hips, { cast: false }));
  box(0.04, 0.04, 0.02, BRASS, 0, 0.29, 0.188, hips, { cast: false });
}

/** A black top hat with a gold band, and a bow tie. Pam wears this at reception at the New Year. */
function topHat(b: Body): void {
  const head = b.head;
  box(0.6, 0.04, 0.58, HAT_BLACK, 0, 0.3, 0, head);
  box(0.4, 0.38, 0.4, HAT_BLACK, 0, 0.5, 0, head);
  box(0.42, 0.07, 0.42, BRASS, 0, 0.36, 0, head, { cast: false });
  box(0.42, 0.03, 0.42, HAT_BLACK, 0, 0.7, 0, head, { cast: false });
  for (const s of [-1, 1]) box(0.1, 0.08, 0.03, HAT_BLACK, s * 0.06, 0.52, 0.18, b.hips, { cast: false });
  box(0.04, 0.05, 0.035, HAT_BLACK, 0, 0.52, 0.185, b.hips, { cast: false });
}

/** A striped party hat with a pompom, worn at an angle. */
function partyHat(head: THREE.Group): void {
  const hat = new THREE.Group();
  hat.position.set(0.05, 0.28, 0);
  hat.rotation.z = -0.25;
  head.add(hat);
  [0.3, 0.22, 0.15, 0.08].forEach((w, k) => box(w, 0.1, w, PARTY[k % PARTY.length] as string, 0, 0.05 + k * 0.1, 0, hat));
  box(0.11, 0.11, 0.11, POMPOM, 0, 0.43, 0, hat, { cast: false });
}

/** A silver tiara with a gem at its point. */
function tiara(head: THREE.Group): void {
  box(0.44, 0.05, 0.05, SILVER, 0, 0.34, 0.17, head);
  for (const s of [-1, 1]) box(0.05, 0.05, 0.38, SILVER, s * 0.22, 0.34, -0.01, head);
  for (const [x, h] of [[-0.16, 0.08], [-0.08, 0.12], [0, 0.18], [0.08, 0.12], [0.16, 0.08]] as const) {
    box(0.045, h, 0.03, SILVER, x, 0.355 + h / 2, 0.17, head, { cast: false });
  }
  box(0.06, 0.06, 0.03, GEM, 0, 0.43, 0.19, head, { glow: true, cast: false });
}

/** A coat or a jumper: over the body and down the arms, trimmed at the hem and the cuffs, over armour as well as clothes. */
function jacket(b: Body, cloth: string, trim: string): void {
  box(0.6, 0.57, 0.36, cloth, 0, 0.28, 0, b.hips);
  box(0.62, 0.07, 0.38, trim, 0, 0.03, 0, b.hips, { cast: false });
  for (const arm of [b.armL, b.armR]) {
    box(0.21, 0.44, 0.23, cloth, 0, -0.16, 0, arm);
    box(0.22, 0.06, 0.24, trim, 0, -0.38, 0, arm, { cast: false });
  }
}

/** A black belt round a coat, with a gold buckle. */
function belted(hips: THREE.Group): void {
  box(0.62, 0.07, 0.38, BELT, 0, 0.22, 0, hips, { cast: false });
  box(0.11, 0.09, 0.02, BRASS, 0, 0.22, 0.195, hips, { cast: false });
}

/** Lightens or darkens a hex colour, for trim cut from the worker's own colours. */
function shade(hex: string, k: number): string {
  const n = parseInt(hex.slice(1), 16);
  const f = (v: number): string => Math.max(0, Math.min(255, Math.round(v * k))).toString(16).padStart(2, '0');
  return `#${f(n >> 16)}${f((n >> 8) & 255)}${f(n & 255)}`;
}

export type Pose = 'sit' | 'walk' | 'stand';

export interface PoseInput {
  mode: Pose;
  /** Drives the idle animation; seeded per worker so they are out of phase. */
  t: number;
  /** The visual state, already mapped from the server's AgentStatus. */
  look: 'working' | 'needs' | 'review' | 'quiet';
  /** Where a standing worker is, which says what it is doing there. */
  place: Spot | null;
  /** Mid-turn between steps: chin in hand rather than typing. */
  thinking: boolean;
  /** Gesture with the left arm: turned away from the camera, the right one is hidden. */
  mirror: boolean;
  reduceMotion: boolean;
}

/**
 * Poses the rig for one frame. The raised hand for `needs` is the single most
 * important read in the room, so it is a full overhead arm, not a subtle cue.
 */
export function pose(p: Person, i: PoseInput): void {
  const { t } = i;
  const m = i.reduceMotion ? 0 : 1;
  p.fx?.tick(i.reduceMotion ? 0 : t);
  p.mug.visible = i.mode === 'stand' && i.place === 'coffee';
  p.book.visible = i.mode === 'stand' && i.place === 'books';

  // One-armed gestures are written for the right arm; `s` mirrors their sideways tilt.
  const near = i.mirror ? p.armL : p.armR;
  const far = i.mirror ? p.armR : p.armL;
  const s = i.mirror ? -1 : 1;

  if (i.mode === 'sit') {
    p.hips.position.y = 0.5;
    p.legL.rotation.x = -Math.PI / 2;
    p.legR.rotation.x = -Math.PI / 2;

    if (i.look === 'needs') {
      raiseHand(near, far, p.head, t, m);
    } else if (i.look === 'review') {
      p.armR.rotation.set(-0.5, 0, 0);
      p.armL.rotation.set(-0.5, 0, 0);
      p.head.rotation.set(-0.15, Math.sin(t * 0.8) * 0.3, 0);
    } else if (i.look === 'quiet') {
      // Idle or errored: hands off the keyboard, glancing around the room.
      // Still visibly breathing, or it reads as a frozen scene rather than a
      // worker with nothing to do.
      const breathe = Math.sin(t * 1.6) * 0.03 * m;
      p.hips.position.y = 0.5 + breathe;
      p.armL.rotation.set(-0.2 + breathe, 0, 0.05);
      p.armR.rotation.set(-0.2 + breathe, 0, -0.05);
      p.head.rotation.set(0.05 + breathe, Math.sin(t * 0.45) * 0.45 * m, 0);
    } else if (i.thinking) {
      // A straight arm only reaches the chin pointed up and well inwards.
      near.rotation.set(-1.88, 0, -0.86 * s);
      far.rotation.set(-0.9, 0, 0.1 * s);
      p.head.rotation.set(-0.15, Math.sin(t * 0.5) * 0.3 * m, 0.08 * s);
    } else {
      const k = 0.12 * m;
      p.armL.rotation.set(-1.25 + Math.sin(t * 14) * k, 0, 0);
      p.armR.rotation.set(-1.25 + Math.sin(t * 14 + 1.7) * k, 0, 0);
      p.head.rotation.set(0.1, 0, 0);
    }
    return;
  }

  if (i.mode === 'walk') {
    const s = i.reduceMotion ? 0.25 : 0.7;
    const ph = t * 9;
    p.hips.position.y = 0.5 + Math.abs(Math.sin(ph)) * 0.04 * m;
    p.legL.rotation.x = Math.sin(ph) * s;
    p.legR.rotation.x = -Math.sin(ph) * s;
    p.armL.rotation.set(-Math.sin(ph) * s * 0.8, 0, 0);
    p.armR.rotation.set(Math.sin(ph) * s * 0.8, 0, 0);
    p.head.rotation.set(0, 0, 0);
    return;
  }

  p.hips.position.y = 0.5;
  p.legL.rotation.x = 0;
  p.legR.rotation.x = 0;

  if (i.look === 'needs' && i.place !== 'trophy') {
    raiseHand(near, far, p.head, t, m);
    return;
  }

  switch (i.place) {
    case 'rack': {
      const k = 0.12 * m;
      p.armL.rotation.set(-1.5 + Math.sin(t * 14) * k, 0, 0.12);
      p.armR.rotation.set(-1.5 + Math.sin(t * 14 + 1.7) * k, 0, -0.12);
      p.head.rotation.set(0.05 + Math.sin(t * 0.7) * 0.08 * m, 0, 0);
      return;
    }
    case 'board':
      // Pointing at a card, reading along the columns.
      near.rotation.set(-2.5 + Math.sin(t * 0.8) * 0.15 * m, 0, -0.1 * s);
      far.rotation.set(0, 0, 0.05 * s);
      p.head.rotation.set(-0.35, Math.sin(t * 0.6) * 0.2 * m, 0);
      return;
    case 'books':
      p.armL.rotation.set(-1.35, 0, 0.3);
      p.armR.rotation.set(-1.35, 0, -0.3);
      p.head.rotation.set(0.45, Math.sin(t * 0.4) * 0.1 * m, 0);
      return;
    case 'coffee': {
      const sip = Math.max(0, Math.sin(t * 1.3)) ** 3 * m;
      p.armR.rotation.set(-1.2 - sip * 0.8, 0, -0.35);
      p.armL.rotation.set(0, 0, 0.05);
      p.head.rotation.set(-0.05 - sip * 0.15, 0, 0);
      p.mug.rotation.set(-p.armR.rotation.x, 0, -p.armR.rotation.z);
      return;
    }
    case 'game':
      // Stick in the left hand, buttons under the right.
      p.hips.position.y = 0.5 + Math.abs(Math.sin(t * 4.5)) * 0.015 * m;
      p.armL.rotation.set(-1.45, 0, 0.3 + Math.sin(t * 9) * 0.12 * m);
      p.armR.rotation.set(-1.45 + Math.abs(Math.sin(t * 11)) * 0.12 * m, 0, -0.3);
      p.head.rotation.set(-0.05, Math.sin(t * 2.3) * 0.06 * m, 0);
      return;
    case 'pinball':
      // A hand on the flipper button in each side of the cabinet, pressing them in turn, eyes down on the ball.
      p.hips.position.y = 0.5 + Math.abs(Math.sin(t * 3.1)) * 0.012 * m;
      p.armL.rotation.set(-1.2, 0, 0.04 + Math.max(0, Math.sin(t * 7.7)) * 0.1 * m);
      p.armR.rotation.set(-1.2, 0, -0.04 - Math.max(0, Math.sin(t * 6.1 + 1.3)) * 0.1 * m);
      p.head.rotation.set(0.38, Math.sin(t * 1.9) * 0.12 * m, 0);
      return;
    case 'trophy':
      p.armR.rotation.set(Math.PI * 0.95, 0, 0);
      p.armL.rotation.set(Math.PI * 0.95, 0, 0);
      p.head.rotation.set(-0.2, 0, 0);
      return;
    default:
      p.armL.rotation.set(0, 0, 0);
      p.armR.rotation.set(-0.3, 0, 0.2);
      p.head.rotation.set(-0.2, Math.sin(t * 0.9) * 0.35 * m, 0);
  }
}

function raiseHand(near: THREE.Group, far: THREE.Group, head: THREE.Group, t: number, m: number): void {
  near.rotation.set(Math.PI, 0, Math.sin(t * 6) * 0.25 * m);
  far.rotation.set(-0.3, 0, 0);
  head.rotation.set(0, 0, 0);
}
