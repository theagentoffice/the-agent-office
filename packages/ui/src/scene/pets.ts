import * as THREE from 'three';
import { box, keep } from './boxkit.js';
import { DESK_TOPS, route, type DeskTop, type Place } from './desks.js';
import { keepShading } from './shading.js';
import type { Skin } from './skin.js';
import { DESK_TOP_Y } from './slots.js';

/**
 * Office pets: Byte the cat, who roams the office, does cat things and now
 * and then jumps up to loaf on a desk, and the seasons' pets who take over
 * from Byte while their season is on (see `pet` in seasons.ts).
 *
 * In four parts, so everything but the drawing runs under node:
 *
 * - Look: each pet as a voxel rig, and how each pose sets it.
 * - Where: what a room offers a cat (`petRoom`): floor to wander, the sun or
 *   a window, the perks it likes, and the end of every desk.
 * - Behaviour: a state machine stepped by `dt` and driven by a seed, never by
 *   Math.random, so the same seed gives the same cat (`petMind`).
 * - Layer: the pet in the room, kept to one however often the room is
 *   rebuilt or the setting switched (`petLayer`).
 */

/* ---------- the pets ---------- */

/** Every pet the office knows: Byte, and Gobbles, Ruby and Midnight for Thanksgiving, Christmas and the New Year. A dog would be another row. */
export type PetKind = 'byte' | 'turkey' | 'reindeer' | 'owl';

/** What a pet does with its time, each in a few steps (see `plan`). */
export type Activity = 'wander' | 'groom' | 'nap' | 'sun' | 'treat' | 'desk';

export interface PetSpec {
  name: string;
  /** Its colours, by part: Byte's is a `Coat`. */
  coat: Record<string, string>;
  /** How it rests on a desk or a ledge: Byte's favourite, a loaf with its eyes shut. */
  rest: PetPose;
  /** How likely each activity is, where the room has somewhere to do it. */
  weights: Record<Activity, number>;
}

export interface Coat {
  /** Most of the coat, and the long fur of the belly, ruff, muzzle and paws. */
  cream: string;
  white: string;
  /** The patches on the head, back and haunches, the ears and the tail. */
  ginger: string;
  /** The nose and the insides of the ears. */
  pink: string;
  eye: string;
  /** Shut eyes: a line a shade darker than the cap. */
  shut: string;
}

export const PETS = {
  byte: {
    name: 'Byte',
    coat: { cream: '#f3e7d3', white: '#fffaf1', ginger: '#e3873a', pink: '#f2a0ac', eye: '#2b2418', shut: '#9a5a26' } satisfies Coat,
    rest: 'loaf',
    weights: { wander: 3, groom: 2, nap: 2, sun: 2, treat: 1.5, desk: 3 },
  },
  // Struts the floor and pecks at the crumbs by the coffee and the vending machine; roosts on a desk.
  turkey: {
    name: 'Gobbles',
    coat: { body: '#6b4a2e', bars: '#3e2a1a', breast: '#8a5d36', fan: '#9a6a3c', tip: '#f1e2c4', head: '#9fb7d6', wattle: '#d8343a', beak: '#e7b553', leg: '#c98b6b', eye: '#1d1712', shut: '#6e8299' },
    rest: 'loaf',
    weights: { wander: 4, groom: 1.5, nap: 1.5, sun: 1, treat: 3, desk: 2 },
  },
  // A reindeer calf: most at home on a desk or in the sun.
  reindeer: {
    name: 'Ruby',
    coat: { coat: '#8a5a3a', dark: '#5e3c26', belly: '#e6d2b5', antler: '#d9c49a', nose: '#ff2b2b', hoof: '#33261c', eye: '#1f1712', shut: '#4a2f1d' },
    rest: 'loaf',
    weights: { wander: 2.5, groom: 1.5, nap: 2, sun: 3, treat: 1.5, desk: 4 },
  },
  // A night owl: stays up, perched awake on the desks, and hardly ever on the floor.
  owl: {
    name: 'Midnight',
    coat: { plumage: '#3a4466', dark: '#262c45', face: '#c9b99a', belly: '#8d8aa6', eye: '#ffc23a', pupil: '#14121c', beak: '#e0a83c', talon: '#b08a5a', shut: '#262c45' },
    rest: 'sit',
    weights: { wander: 0.5, groom: 1, nap: 1, sun: 0.5, treat: 0.5, desk: 6 },
  },
} satisfies Record<PetKind, PetSpec>;

/* ---------- look ---------- */

/** Every way a pet can be posed. */
export type PetPose = 'walk' | 'trot' | 'hop' | 'look' | 'sit' | 'groom' | 'beg' | 'stretch' | 'nap' | 'loaf';

/** The poses it sleeps in, eyes shut: the bubble says so. */
const ASLEEP: ReadonlySet<PetPose> = new Set<PetPose>(['nap', 'loaf']);
export const isAsleep = (pose: PetPose): boolean => ASLEEP.has(pose);

/**
 * Byte's size, against a worker 1.5 m tall: about 0.45 m nose to rump and,
 * to the tips of the ears, a 0.28 m loaf, standing 0.42 m, without the tail.
 */
export const PET_SIZE = { length: 0.45, width: 0.26, loaf: 0.28, stand: 0.42 } as const;

/** How long the legs are, so how high the body stands. */
const LEG = 0.12;
/** The body, from the rump (the hips' pivot) forward. */
const BODY = { w: 0.22, h: 0.15, l: 0.33 } as const;
/** Where the hips are, along the body from its middle: the rump, half the pet's length back. */
const HIPS_Z = -PET_SIZE.length / 2;
/** How high on the body the head sits, and how much lower it sinks into the shoulders lying down. */
const NECK_Y = 0.12;
const LOAF_NECK_Y = 0.085;
/** How high the hips are lying down: the long fur of the belly just on the floor. */
const LOAF_HIPS_Y = 0.025;
/** How far the body tips back when it sits. */
const SIT = 0.62;
/** Seconds a stretch takes, in and out. */
const STRETCH = 1.6;

/** A pet as a rig, so each frame can pose it. Local +z is the way it faces; the root stands on the floor or on its perch. */
export interface PetRig {
  kind: PetKind;
  root: THREE.Group;
  /** The body, pivoting at the rump. */
  hips: THREE.Group;
  /** The head, pivoting where it meets the body. */
  neck: THREE.Group;
  eyesOpen: THREE.Group;
  eyesShut: THREE.Group;
  /** Each pivoting at the top: front left, front right, back left, back right on four legs, left and right on two. */
  legs: THREE.Group[];
  /** The tail from its root to its tip, each segment pivoting where the last one ends; for the turkey, the feathers of its fan, side by side. */
  tail: THREE.Group[];
  /** A bird's wings, left and right, each pivoting at the shoulder. */
  wings?: [THREE.Group, THREE.Group];
  /** What takes a click: a box round the pet, sized to its pose. */
  hit: THREE.Mesh;
}

/** The parts each kind builds, which `buildPet` makes a rig of. */
type Parts = Omit<PetRig, 'kind' | 'root' | 'hit'>;
type Four = [THREE.Group, THREE.Group, THREE.Group, THREE.Group];
type Two = [THREE.Group, THREE.Group];

/** A box the shape of the pet's hit area, scaled to each pose. One for every pet and every room, so none is ever thrown away. */
const HIT_GEOMETRY = new THREE.BoxGeometry(1, 1, 1);
const HIT_MATERIAL = keep(new THREE.MeshBasicMaterial({ visible: false }));

/**
 * Builds a pet in the style being built in (see `shadedAs`). Every mesh in it
 * says whose it is, in `userData.pet`, for the clicks.
 */
export function buildPet(kind: PetKind): PetRig {
  const root = new THREE.Group();
  root.name = `pet_${kind}`;
  const parts = BUILD[kind](root);
  // Where each moving part was built, for the poses that start from it.
  for (const p of [parts.hips, parts.neck, ...parts.legs, ...parts.tail, ...(parts.wings ?? [])]) p.userData.at = p.position.clone();

  const hit = new THREE.Mesh(HIT_GEOMETRY, HIT_MATERIAL);
  root.add(hit);

  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) o.userData.pet = kind;
  });
  const rig: PetRig = { kind, root, hit, ...parts };
  posePet(rig, 'sit', 0, 0, true);
  return rig;
}

/** A group in `parent` at x, y, z, for a part that moves. */
function joint(parent: THREE.Object3D, x: number, y: number, z: number): THREE.Group {
  const g = new THREE.Group();
  g.position.set(x, y, z);
  parent.add(g);
  return g;
}

/** Byte: a long-haired cream and ginger cat. */
function buildByte(root: THREE.Group): Parts {
  const c = PETS.byte.coat;
  const hips = new THREE.Group();
  hips.position.set(0, LEG, HIPS_Z);
  root.add(hips);
  // A fluffy trunk with long fur hanging under it, a ginger saddle on the back and patches on the haunches, one bigger than the other.
  const mid = BODY.l / 2;
  box(BODY.w, BODY.h, BODY.l, c.cream, 0, BODY.h / 2, mid, hips);
  box(BODY.w - 0.02, 0.03, BODY.l - 0.06, c.white, 0, -0.01, mid + 0.01, hips);
  box(BODY.w - 0.04, 0.025, 0.16, c.ginger, 0, BODY.h + 0.0075, mid - 0.04, hips);
  box(0.02, 0.1, 0.13, c.ginger, BODY.w / 2 + 0.001, 0.08, 0.07, hips);
  box(0.02, 0.075, 0.09, c.ginger, -BODY.w / 2 - 0.001, 0.085, 0.06, hips);
  // The ruff, the long white fur of the chest, a little wider than the body.
  box(BODY.w + 0.02, 0.12, 0.06, c.white, 0, 0.06, BODY.l - 0.01, hips);

  const neck = new THREE.Group();
  neck.position.set(0, NECK_Y, BODY.l - 0.02);
  hips.add(neck);
  // A cream head under a ginger cap, a white muzzle and chin, and a pink nose.
  box(0.17, 0.14, 0.13, c.cream, 0, 0.04, 0.04, neck);
  box(0.176, 0.055, 0.136, c.ginger, 0, 0.0875, 0.038, neck);
  box(0.1, 0.05, 0.03, c.white, 0, 0.005, 0.115, neck);
  box(0.07, 0.02, 0.03, c.white, 0, -0.03, 0.1, neck);
  box(0.03, 0.018, 0.012, c.pink, 0, 0.03, 0.134, neck, { cast: false });
  const eyesOpen = new THREE.Group();
  const eyesShut = new THREE.Group();
  neck.add(eyesOpen, eyesShut);
  for (const x of [-0.042, 0.042]) {
    box(0.028, 0.026, 0.008, c.eye, x, 0.055, 0.108, eyesOpen, { cast: false });
    box(0.032, 0.007, 0.008, c.shut, x, 0.05, 0.109, eyesShut, { cast: false });
    // Ginger ears, pink inside.
    const ear = new THREE.Group();
    ear.position.set(x * 1.33, 0.115, 0.03);
    neck.add(ear);
    box(0.05, 0.055, 0.025, c.ginger, 0, 0.0275, 0, ear);
    box(0.026, 0.032, 0.006, c.pink, 0, 0.022, 0.0135, ear, { cast: false });
  }

  // The tail: a big plume, ginger with long cream fur either side of it, wider than the legs and tapering to a cream tip.
  const tail: THREE.Group[] = [];
  const plume: Array<[number, number, string]> = [
    [0.1, 0.1, c.ginger],
    [0.135, 0.1, c.ginger],
    [0.125, 0.1, c.ginger],
    [0.095, 0.085, c.cream],
  ];
  let at: THREE.Object3D = hips;
  plume.forEach(([w, l, color], i) => {
    const seg = new THREE.Group();
    seg.position.set(0, i ? 0 : 0.115, i ? -(plume[i - 1] as [number, number, string])[1] : 0);
    at.add(seg);
    box(w, w, l, color, 0, 0, -l / 2, seg);
    if (color !== c.cream) box(w + 0.03, w * 0.5, l - 0.012, c.cream, 0, -w * 0.3, -l / 2, seg);
    tail.push(seg);
    at = seg;
  });

  // The legs, white socks and all.
  const legs = [
    [-0.065, 0.06],
    [0.065, 0.06],
    [-0.07, HIPS_Z + 0.05],
    [0.07, HIPS_Z + 0.05],
  ].map(([x, z]) => {
    const leg = new THREE.Group();
    leg.position.set(x as number, LEG, z as number);
    root.add(leg);
    box(0.055, LEG, 0.06, c.white, 0, -LEG / 2, 0, leg);
    box(0.06, 0.025, 0.075, c.white, 0, -LEG + 0.0125, 0.01, leg, { cast: false });
    return leg;
  });

  return { hips, neck, eyesOpen, eyesShut, legs, tail };
}

/**
 * Poses the rig for one frame. `t` is seconds into the pose, which drives its
 * motion; `hang` is the side (±1, along local x) a tail hangs down over a
 * ledge on, or 0 for a tail curled round on the floor. `still` holds every
 * pose at rest, for reduced motion.
 */
export function posePet(r: PetRig, pose: PetPose, t: number, hang: number, still = false): void {
  const asleep = isAsleep(pose);
  r.eyesOpen.visible = !asleep;
  r.eyesShut.visible = asleep;
  POSE[r.kind](r, pose, t, hang, still);
  sizeHit(r, pose);
}

function poseByte(r: PetRig, pose: PetPose, t: number, hang: number, still: boolean): void {
  const m = still ? 0 : 1;
  const { hips, neck, legs, tail } = r;
  const [fl, fr, bl, br] = legs as Four;
  hips.position.set(0, LEG, HIPS_Z);
  hips.rotation.set(0, 0, 0);
  hips.scale.set(1, 1, 1);
  neck.position.y = NECK_Y;
  neck.rotation.set(0, 0, 0);
  for (const leg of legs) {
    leg.visible = true;
    leg.rotation.set(0, 0, 0);
    leg.scale.set(1, 1, 1);
  }
  fl.position.set(-0.065, LEG, 0.06);
  fr.position.set(0.065, LEG, 0.06);
  bl.position.set(-0.07, LEG, HIPS_Z + 0.05);
  br.position.set(0.07, LEG, HIPS_Z + 0.05);
  for (const seg of tail) seg.rotation.set(0, 0, 0);
  (tail[0] as THREE.Group).position.x = 0;
  /** The tail up and curving over at the tip, swaying by `sway`. */
  const tailUp = (lift: number, sway: number): void => {
    (tail[0] as THREE.Group).rotation.set(lift, sway, 0);
    tail.slice(1).forEach((seg, i) => seg.rotation.set(-0.22 - i * 0.1, sway * 0.5, 0));
  };

  switch (pose) {
    case 'walk':
    case 'trot': {
      const trot = pose === 'trot';
      const ph = t * (trot ? 15 : 9) * m;
      const swing = trot ? 0.6 : 0.45;
      fl.rotation.x = br.rotation.x = Math.sin(ph) * swing;
      fr.rotation.x = bl.rotation.x = -Math.sin(ph) * swing;
      hips.position.y = LEG + Math.abs(Math.cos(ph)) * 0.01 * m;
      neck.rotation.x = Math.sin(ph * 2) * 0.03;
      tailUp(trot ? 0.9 : 1.15, Math.sin(ph * 0.5) * 0.15);
      break;
    }
    case 'hop':
      // Stretched out through the jump: front legs reaching, back legs pushing off, tail straight out behind.
      hips.rotation.x = -0.25;
      fl.rotation.x = fr.rotation.x = -0.9;
      bl.rotation.x = br.rotation.x = 0.9;
      neck.rotation.x = 0.2;
      (tail[0] as THREE.Group).rotation.x = 0.3;
      break;
    case 'look':
      // Standing still, looking round the room.
      neck.rotation.set(-0.1, Math.sin(t * 0.8) * 0.8 * m, 0);
      tailUp(1.0, Math.sin(t * 1.3) * 0.25 * m);
      break;
    case 'stretch': {
      // Front paws out, chest down, rump up, and back again.
      const k = still ? 0.6 : Math.sin(Math.min(1, t / STRETCH) * Math.PI);
      hips.position.y = LEG + 0.015 * k;
      hips.rotation.x = 0.3 * k;
      fl.rotation.x = fr.rotation.x = -1.1 * k;
      fl.position.z = fr.position.z = 0.06 + 0.04 * k;
      neck.rotation.x = -0.5 * k;
      tailUp(1.35, 0);
      break;
    }
    case 'sit':
    case 'groom':
    case 'beg': {
      sit(r);
      if (pose === 'groom') {
        // Licking a raised paw, the tip of the tail flicking.
        fr.rotation.x = -1.75 + Math.sin(t * 6) * 0.12 * m;
        fr.scale.y *= 0.55;
        neck.rotation.set(SIT + 0.5 + Math.sin(t * 7) * 0.08 * m, -0.3, 0.12);
        (tail[3] as THREE.Group).rotation.y += Math.sin(t * 4) * 0.6 * m;
      } else if (pose === 'beg') {
        // Looking up at the machine, hopefully, the tail tip twitching now and then.
        neck.rotation.set(SIT - 0.45, Math.sin(t * 0.6) * 0.15 * m, 0);
        (tail[3] as THREE.Group).rotation.y += Math.max(0, Math.sin(t * 1.7)) * 0.5 * m;
      } else neck.rotation.set(SIT - 0.05, Math.sin(t * 0.5) * 0.6 * m, 0);
      break;
    }
    case 'nap':
    case 'loaf': {
      // Down on its belly with its paws tucked in, breathing slowly.
      hips.position.y = LOAF_HIPS_Y;
      hips.scale.y = 1 + Math.sin(t * 2.1) * 0.03 * m;
      neck.position.y = LOAF_NECK_Y;
      for (const leg of legs) leg.visible = false;
      if (pose === 'nap') neck.rotation.set(0.42, 0.5, 0.1);
      else neck.rotation.set(0.1, 0, 0);
      if (hang) hangTail(tail, hang, t * m);
      else curlTail(tail);
      break;
    }
  }
}

/** Sitting up: rump down, front legs straight under the chest, the back legs folded under, the tail round the front paws. */
function sit(r: PetRig): void {
  const { hips, neck, legs, tail } = r;
  const [fl, fr, bl, br] = legs as Four;
  const low = 0.06;
  hips.position.y = low;
  hips.rotation.x = -SIT;
  // Where the chest is once the body has tipped back: the front legs come straight down from it.
  const chest = BODY.l * 0.8;
  const y = low + Math.sin(SIT) * chest;
  const z = HIPS_Z + Math.cos(SIT) * chest;
  for (const [leg, x] of [[fl, -0.06], [fr, 0.06]] as const) {
    leg.position.set(x, y, z);
    leg.scale.y = y / LEG;
  }
  for (const [leg, x] of [[bl, -0.075], [br, 0.075]] as const) {
    leg.position.set(x, low, HIPS_Z + 0.09);
    leg.rotation.x = -1.45;
  }
  neck.rotation.x = SIT;
  curlTail(tail, SIT);
}

/** How steeply the tail drops from the rump to the floor, curled. */
const TAIL_DROP = 1.2;

/**
 * The tail down to the floor from the rump and curled round the side towards
 * the front, flat on the floor. `tip` is how far the body is tipped back,
 * which the first segment takes off its drop.
 */
function curlTail(tail: THREE.Group[], tip = 0): void {
  // Round its left (+x) side, the side the room's camera first sees a pet facing the front wall from.
  (tail[0] as THREE.Group).rotation.set(tip - TAIL_DROP, 0, 0);
  (tail[1] as THREE.Group).rotation.set(TAIL_DROP, -0.9, 0);
  (tail[2] as THREE.Group).rotation.set(0, -0.8, 0);
  (tail[3] as THREE.Group).rotation.set(0, -0.7, 0);
}

/**
 * The tail from the flank on the `hang` side out over the edge the pet lies
 * along, and straight down, swaying a little at the tip.
 */
function hangTail(tail: THREE.Group[], hang: number, t: number): void {
  const root = tail[0] as THREE.Group;
  root.position.x = hang * (BODY.w / 2 - 0.02);
  root.rotation.set(-0.15, -hang * 1.35, 0);
  (tail[1] as THREE.Group).rotation.set(-1.2, 0, 0);
  (tail[2] as THREE.Group).rotation.set(-0.2, 0, Math.sin(t * 0.9) * 0.08);
  (tail[3] as THREE.Group).rotation.set(-0.1, 0, Math.sin(t * 0.9 + 1) * 0.1);
}

/** Every moving part back where it was built (see `buildPet`): unturned, unscaled and showing. */
function unpose(r: PetRig): void {
  for (const p of [r.hips, r.neck, ...r.legs, ...r.tail, ...(r.wings ?? [])]) {
    p.position.copy(p.userData.at as THREE.Vector3);
    p.rotation.set(0, 0, 0);
    p.scale.set(1, 1, 1);
    p.visible = true;
  }
}

/** Both wings out from the sides by `a`, 0 folded. */
function spread(r: PetRig, a: number): void {
  const [left, right] = r.wings as Two;
  left.rotation.z = a;
  right.rotation.z = -a;
}

/* Gobbles the turkey: a round bronze body on two legs, a bare blue head with a red wattle, and a tail that folds back or fans up behind it. */

const T_LEG = 0.13;
/** Where the body pivots, at its back end, and where on it the neck and the fan's root are. */
const T_HIPS_Z = -0.15;
const T_NECK = { y: 0.14, z: 0.24 } as const;
const T_FAN = { y: 0.15, z: -0.005 } as const;
const FEATHERS = 7;
/** How far the outer feathers spread either side of upright, fanned, and how far back they all lean, fanned and folded. */
const FAN_SPREAD = 0.75;
const FAN_UP = -0.3;
const FAN_DOWN = -1.35;
/** How far its neck sinks into its shoulders, roosting. */
const T_ROOST = 0.035;

function buildTurkey(root: THREE.Group): Parts {
  const c = PETS.turkey.coat;
  const hips = joint(root, 0, T_LEG, T_HIPS_Z);
  // A round brown body barred darker over the back, and a bronze breast.
  box(0.2, 0.17, 0.26, c.body, 0, 0.085, 0.12, hips);
  box(0.16, 0.02, 0.2, c.bars, 0, 0.175, 0.1, hips);
  box(0.17, 0.13, 0.04, c.breast, 0, 0.08, 0.255, hips);

  const neck = joint(hips, 0, T_NECK.y, T_NECK.z);
  neck.rotation.order = 'YXZ';
  // A bare blue neck and head, a yellow beak, the snood over it and the wattle under the chin.
  box(0.045, 0.11, 0.045, c.head, 0, 0.055, 0.01, neck);
  box(0.065, 0.06, 0.07, c.head, 0, 0.12, 0.03, neck);
  box(0.022, 0.02, 0.035, c.beak, 0, 0.11, 0.08, neck, { cast: false });
  box(0.014, 0.045, 0.014, c.wattle, 0.014, 0.1, 0.085, neck, { cast: false });
  box(0.028, 0.045, 0.022, c.wattle, 0, 0.07, 0.05, neck);
  const eyesOpen = new THREE.Group();
  const eyesShut = new THREE.Group();
  neck.add(eyesOpen, eyesShut);
  for (const x of [-0.034, 0.034]) {
    box(0.006, 0.016, 0.016, c.eye, x, 0.13, 0.045, eyesOpen, { cast: false });
    box(0.006, 0.005, 0.02, c.shut, x, 0.128, 0.045, eyesShut, { cast: false });
  }

  // Wings folded along the flanks, with a pale bar along the bottom.
  const wings = [1, -1].map((side) => {
    const wing = joint(hips, side * 0.1, 0.15, 0.2);
    box(0.025, 0.12, 0.2, c.bars, side * 0.0125, -0.055, -0.08, wing);
    box(0.027, 0.02, 0.18, c.tip, side * 0.0135, -0.1, -0.08, wing, { cast: false });
    return wing;
  }) as Two;

  // The fan: feathers side by side from one root, each barred dark and tipped pale, the middle one in front.
  const tail = Array.from({ length: FEATHERS }, (_, i) => {
    const feather = joint(hips, 0, T_FAN.y, T_FAN.z - Math.abs(i - (FEATHERS - 1) / 2) * 0.004);
    box(0.05, 0.15, 0.012, c.fan, 0, 0.075, 0, feather);
    box(0.052, 0.02, 0.014, c.bars, 0, 0.11, 0, feather, { cast: false });
    box(0.052, 0.025, 0.014, c.tip, 0, 0.14, 0, feather, { cast: false });
    return feather;
  });

  const legs = [0.05, -0.05].map((x) => {
    const leg = joint(root, x, T_LEG, -0.02);
    box(0.025, T_LEG, 0.025, c.leg, 0, -T_LEG / 2, 0, leg);
    box(0.05, 0.012, 0.07, c.leg, 0, -T_LEG + 0.006, 0.02, leg, { cast: false });
    return leg;
  });

  return { hips, neck, eyesOpen, eyesShut, legs, tail, wings };
}

/** The fan as open as `open` (1 fanned right out, 0 folded back), each feather `shimmer` off its place. */
function fan(tail: THREE.Group[], open: number, shimmer = (_i: number) => 0): void {
  tail.forEach((feather, i) => {
    const across = (i / (tail.length - 1)) * 2 - 1;
    feather.rotation.set(FAN_DOWN + (FAN_UP - FAN_DOWN) * open, 0, across * FAN_SPREAD * open + shimmer(i));
  });
}

function poseTurkey(r: PetRig, pose: PetPose, t: number, _hang: number, still: boolean): void {
  const m = still ? 0 : 1;
  unpose(r);
  const { hips, neck, legs, tail } = r;
  const [left, right] = legs as Two;
  const [leftWing] = r.wings as Two;
  switch (pose) {
    case 'walk':
    case 'trot': {
      // A strut: one leg then the other, rolling a little, the head pumping forward with every step, the fan half up walking and down at a run.
      const trot = pose === 'trot';
      const ph = t * (trot ? 13 : 7) * m;
      left.rotation.x = Math.sin(ph) * 0.5;
      right.rotation.x = -Math.sin(ph) * 0.5;
      hips.position.y += Math.abs(Math.cos(ph)) * 0.012 * m;
      hips.rotation.z = Math.sin(ph) * 0.06;
      neck.position.z += Math.max(0, Math.sin(ph * 2)) * 0.03;
      fan(tail, trot ? 0 : 0.35);
      break;
    }
    case 'hop':
      // A flap up or down, wings out and legs trailing.
      spread(r, 1.3);
      left.rotation.x = right.rotation.x = 0.7;
      neck.rotation.x = 0.2;
      fan(tail, 0.2);
      break;
    case 'look':
      // Showing off: chest out, head back, wings drooped and the fan right up, its feathers quivering.
      fan(tail, 1, (i) => Math.sin(t * 3 + i) * 0.03 * m);
      spread(r, 0.15);
      neck.rotation.set(-0.25, Math.sin(t * 0.8) * 0.6 * m, 0);
      break;
    case 'sit':
      // Standing about, the fan folded, looking round now and then.
      fan(tail, 0.1);
      neck.rotation.y = Math.sin(t * 0.5) * 0.5 * m;
      break;
    case 'groom':
      // Preening: the beak in the feathers of its shoulder, a wing a little out.
      fan(tail, 0.1);
      neck.rotation.set(0.9 + Math.sin(t * 6) * 0.1 * m, 0.6, 0);
      leftWing.rotation.z = 0.3 + Math.sin(t * 5) * 0.05 * m;
      break;
    case 'beg':
      // Pecking at the crumbs on the floor, tipped forward.
      fan(tail, 0.2);
      hips.rotation.x = 0.3;
      neck.rotation.x = 0.5 + Math.max(0, Math.sin(t * 5)) ** 3 * 1.1 * m;
      break;
    case 'stretch': {
      // Wings out and the fan up, and back again.
      const k = still ? 0.6 : Math.sin(Math.min(1, t / STRETCH) * Math.PI);
      spread(r, 1.2 * k);
      fan(tail, k);
      neck.rotation.x = -0.3 * k;
      break;
    }
    case 'nap':
    case 'loaf':
      // Roosting: down on its belly with its legs under it, the fan folded and the neck sunk, breathing slowly.
      hips.position.y = 0.02;
      hips.scale.y = 1 + Math.sin(t * 2.1) * 0.03 * m;
      neck.position.y -= T_ROOST;
      for (const leg of legs) leg.visible = false;
      fan(tail, 0);
      // Napping, it turns its head back over its shoulder.
      if (pose === 'nap') neck.rotation.set(0.3, 2.4, 0);
      else neck.rotation.x = 0.15;
      break;
  }
}

/* Ruby the reindeer calf: brown, pale underneath and on the rump, with a red nose that glows, short antlers and a stub of a tail. */

const R_LEG = 0.13;
const R_HIPS_Z = -0.21;
const R_BODY = { w: 0.17, h: 0.13, l: 0.3 } as const;
/** How high lying down its body is, on its folded legs, and how far its neck sinks. */
const R_DOWN = 0.03;
const R_SINK = 0.02;

function buildReindeer(root: THREE.Group): Parts {
  const c = PETS.reindeer.coat;
  const hips = joint(root, 0, R_LEG, R_HIPS_Z);
  const mid = R_BODY.l / 2;
  box(R_BODY.w, R_BODY.h, R_BODY.l, c.coat, 0, R_BODY.h / 2, mid, hips);
  box(R_BODY.w - 0.02, 0.025, R_BODY.l - 0.06, c.belly, 0, 0, mid, hips);
  box(0.1, 0.01, R_BODY.l - 0.04, c.dark, 0, R_BODY.h + 0.004, mid, hips, { cast: false });
  // A pale patch on the rump.
  box(0.12, 0.08, 0.01, c.belly, 0, 0.075, -0.004, hips, { cast: false });

  const neck = joint(hips, 0, 0.09, R_BODY.l - 0.03);
  neck.rotation.order = 'YXZ';
  box(0.07, 0.11, 0.07, c.coat, 0, 0.055, 0, neck);
  box(0.1, 0.085, 0.11, c.coat, 0, 0.105, 0.04, neck);
  // A pale muzzle, and the nose: red, and glowing, so it shows from across the room.
  box(0.065, 0.055, 0.055, c.belly, 0, 0.085, 0.12, neck);
  box(0.036, 0.03, 0.02, c.nose, 0, 0.1, 0.155, neck, { glow: true, cast: false });
  const eyesOpen = new THREE.Group();
  const eyesShut = new THREE.Group();
  neck.add(eyesOpen, eyesShut);
  for (const x of [-0.035, 0.035]) {
    box(0.02, 0.02, 0.008, c.eye, x, 0.12, 0.096, eyesOpen, { cast: false });
    box(0.024, 0.006, 0.008, c.shut, x, 0.115, 0.097, eyesShut, { cast: false });
    // Ears out to the sides, and short antlers, each with a tine out and one forward.
    box(0.05, 0.025, 0.02, c.coat, Math.sign(x) * 0.075, 0.135, 0.02, neck);
    box(0.018, 0.05, 0.018, c.antler, x * 0.86, 0.17, 0.02, neck);
    box(0.03, 0.016, 0.016, c.antler, x * 1.43, 0.188, 0.02, neck, { cast: false });
    box(0.016, 0.016, 0.03, c.antler, x * 0.86, 0.178, 0.045, neck, { cast: false });
  }

  // A stub of a pale tail.
  const tail = [joint(hips, 0, 0.11, 0)];
  box(0.05, 0.04, 0.05, c.belly, 0, 0, -0.025, tail[0] as THREE.Group);

  // Slim legs, dark at the hoof.
  const legs = [
    [-0.055, R_BODY.l - 0.03],
    [0.055, R_BODY.l - 0.03],
    [-0.06, 0.04],
    [0.06, 0.04],
  ].map(([x, z]) => {
    const leg = joint(root, x as number, R_LEG, R_HIPS_Z + (z as number));
    box(0.04, R_LEG, 0.045, c.coat, 0, -R_LEG / 2, 0, leg);
    box(0.045, 0.025, 0.05, c.hoof, 0, -R_LEG + 0.0125, 0.005, leg, { cast: false });
    return leg;
  });

  return { hips, neck, eyesOpen, eyesShut, legs, tail };
}

function poseReindeer(r: PetRig, pose: PetPose, t: number, _hang: number, still: boolean): void {
  const m = still ? 0 : 1;
  unpose(r);
  const { hips, neck, legs } = r;
  const [fl, fr, bl, br] = legs as Four;
  const tail = r.tail[0] as THREE.Group;
  switch (pose) {
    case 'walk':
    case 'trot': {
      const trot = pose === 'trot';
      const ph = t * (trot ? 14 : 8) * m;
      const swing = trot ? 0.55 : 0.4;
      fl.rotation.x = br.rotation.x = Math.sin(ph) * swing;
      fr.rotation.x = bl.rotation.x = -Math.sin(ph) * swing;
      hips.position.y += Math.abs(Math.cos(ph)) * 0.012 * m;
      neck.rotation.x = Math.sin(ph * 2) * 0.05;
      tail.rotation.x = 0.4 + Math.sin(ph) * 0.2;
      break;
    }
    case 'hop':
      // A bound: front legs tucked, back legs pushing off, nose up.
      hips.rotation.x = -0.2;
      fl.rotation.x = fr.rotation.x = 0.9;
      bl.rotation.x = br.rotation.x = 0.8;
      neck.rotation.x = -0.1;
      tail.rotation.x = 0.6;
      break;
    case 'look':
      neck.rotation.set(-0.1, Math.sin(t * 0.8) * 0.7 * m, 0);
      tail.rotation.y = Math.sin(t * 2.3) * 0.3 * m;
      break;
    case 'sit':
      // A reindeer stands at ease, looking about.
      neck.rotation.y = Math.sin(t * 0.5) * 0.4 * m;
      tail.rotation.x = Math.max(0, Math.sin(t * 1.1)) * 0.3 * m;
      break;
    case 'groom':
      // Licking its flank, its head turned round.
      neck.rotation.set(0.9, 2.0 + Math.sin(t * 5) * 0.1 * m, 0);
      break;
    case 'beg':
      // Nose up to the machine, the tail wagging.
      neck.rotation.set(-0.5, Math.sin(t * 0.6) * 0.15 * m, 0);
      tail.rotation.set(0.5, Math.sin(t * 6) * 0.3 * m, 0);
      break;
    case 'stretch': {
      // Front legs out, chest down, rump up, and back again.
      const k = still ? 0.6 : Math.sin(Math.min(1, t / STRETCH) * Math.PI);
      hips.position.y += 0.01 * k;
      hips.rotation.x = 0.25 * k;
      fl.rotation.x = fr.rotation.x = -0.9 * k;
      fl.position.z += 0.03 * k;
      fr.position.z += 0.03 * k;
      neck.rotation.x = -0.4 * k;
      break;
    }
    case 'nap':
    case 'loaf':
      // Lying down on its folded legs, the front ones out in front, breathing slowly.
      hips.position.y = R_DOWN;
      hips.scale.y = 1 + Math.sin(t * 2.1) * 0.03 * m;
      neck.position.y -= R_SINK;
      for (const [leg, x] of [[fl, -0.065], [fr, 0.065], [bl, -0.08], [br, 0.08]] as const) {
        leg.position.x = x;
        leg.position.y = R_DOWN;
        leg.rotation.x = -1.5;
        leg.scale.y = 0.55;
      }
      // Napping, it lays its head round against its side.
      if (pose === 'nap') neck.rotation.set(0.5, 1.1, 0);
      else neck.rotation.x = 0.05;
      break;
  }
}

/* Midnight the night owl: dark blue, a pale face with big amber eyes, ear tufts, and short feathered legs. */

const O_LEG = 0.05;
/** Where the head sits on the body, and how far it sinks into the fluffed-up feathers roosting. */
const O_NECK_Y = 0.18;
const O_ROOST_NECK_Y = 0.15;

function buildOwl(root: THREE.Group): Parts {
  const c = PETS.owl.coat;
  const hips = joint(root, 0, O_LEG, 0);
  box(0.2, 0.19, 0.18, c.plumage, 0, 0.095, 0, hips);
  box(0.14, 0.13, 0.012, c.belly, 0, 0.085, 0.092, hips);
  for (const y of [0.06, 0.1]) box(0.1, 0.012, 0.014, c.dark, 0, y, 0.093, hips, { cast: false });

  const neck = joint(hips, 0, O_NECK_Y, 0);
  neck.rotation.order = 'YXZ';
  box(0.2, 0.13, 0.17, c.plumage, 0, 0.065, 0, neck);
  box(0.17, 0.105, 0.01, c.face, 0, 0.06, 0.088, neck, { cast: false });
  box(0.024, 0.035, 0.02, c.beak, 0, 0.04, 0.1, neck, { cast: false });
  const eyesOpen = new THREE.Group();
  const eyesShut = new THREE.Group();
  neck.add(eyesOpen, eyesShut);
  for (const x of [-0.042, 0.042]) {
    box(0.05, 0.05, 0.008, c.eye, x, 0.07, 0.095, eyesOpen, { glow: true, cast: false });
    box(0.022, 0.022, 0.006, c.pupil, x, 0.07, 0.1, eyesOpen, { cast: false });
    box(0.05, 0.008, 0.008, c.shut, x, 0.065, 0.095, eyesShut, { cast: false });
    box(0.03, 0.045, 0.03, c.dark, x * 1.67, 0.15, 0, neck);
  }

  const wings = [1, -1].map((side) => {
    const wing = joint(hips, side * 0.1, 0.16, 0);
    box(0.024, 0.15, 0.15, c.dark, side * 0.012, -0.07, -0.01, wing);
    return wing;
  }) as Two;

  const tail = [joint(hips, 0, 0.02, -0.09)];
  box(0.08, 0.02, 0.06, c.dark, 0, 0, -0.03, tail[0] as THREE.Group);

  // Short legs, feathered, and talons.
  const legs = [0.045, -0.045].map((x) => {
    const leg = joint(root, x, O_LEG, 0.03);
    box(0.03, O_LEG, 0.03, c.belly, 0, -O_LEG / 2, 0, leg);
    box(0.045, 0.012, 0.05, c.talon, 0, -O_LEG + 0.006, 0.015, leg, { cast: false });
    return leg;
  });

  return { hips, neck, eyesOpen, eyesShut, legs, tail, wings };
}

function poseOwl(r: PetRig, pose: PetPose, t: number, _hang: number, still: boolean): void {
  const m = still ? 0 : 1;
  unpose(r);
  const { hips, neck, legs } = r;
  const [left, right] = legs as Two;
  const [leftWing] = r.wings as Two;
  switch (pose) {
    case 'walk': {
      // A waddle, rocking from foot to foot.
      const ph = t * 6 * m;
      hips.rotation.z = Math.sin(ph) * 0.12;
      left.rotation.x = Math.max(0, Math.sin(ph)) * 0.5;
      right.rotation.x = Math.max(0, -Math.sin(ph)) * 0.5;
      break;
    }
    case 'trot': {
      // Further, it flies, low, with its feet tucked up.
      const ph = t * 14 * m;
      for (const leg of legs) leg.visible = false;
      hips.position.y += 0.08 + Math.sin(ph) * 0.015 * m;
      hips.rotation.x = 0.3;
      spread(r, 0.9 + Math.sin(ph) * 0.6);
      break;
    }
    case 'hop':
      spread(r, 1.3);
      left.rotation.x = right.rotation.x = 0.5;
      break;
    case 'look':
      // Its head right round, as only an owl's goes.
      neck.rotation.y = Math.sin(t * 0.6) * 1.5 * m;
      break;
    case 'sit':
      // Perched upright, wide awake, turning its head now and then.
      neck.rotation.y = Math.sin(t * 0.4) ** 3 * 1.2 * m;
      break;
    case 'groom':
      // Preening under a wing.
      neck.rotation.set(0.6, 1.1 + Math.sin(t * 6) * 0.12 * m, 0);
      leftWing.rotation.z = 0.4;
      break;
    case 'beg': {
      // Hooting: puffing up and tipping its head back with each hoot.
      const hoot = Math.max(0, Math.sin(t * 3)) * m;
      hips.scale.y = 1 + hoot * 0.06;
      neck.rotation.x = -0.25 - hoot * 0.15;
      break;
    }
    case 'stretch': {
      // Both wings out and up, and folded again.
      const k = still ? 0.6 : Math.sin(Math.min(1, t / STRETCH) * Math.PI);
      spread(r, 1.4 * k);
      neck.rotation.x = -0.2 * k;
      break;
    }
    case 'nap':
    case 'loaf':
      // Roosting, fluffed up over its feet, the head sunk into its feathers.
      for (const leg of legs) leg.visible = false;
      hips.position.y = 0.005;
      hips.scale.set(1.06, 0.88 + Math.sin(t * 2.1) * 0.02 * m, 1.06);
      neck.position.y = O_ROOST_NECK_Y;
      if (pose === 'nap') neck.rotation.set(0.25, 0.4, 0);
      break;
  }
}

/** How each kind is built, and posed. */
const BUILD: Record<PetKind, (root: THREE.Group) => Parts> = { byte: buildByte, turkey: buildTurkey, reindeer: buildReindeer, owl: buildOwl };
const POSE: Record<PetKind, (r: PetRig, pose: PetPose, t: number, hang: number, still: boolean) => void> = {
  byte: poseByte,
  turkey: poseTurkey,
  reindeer: poseReindeer,
  owl: poseOwl,
};

/** The hit box round the pet as it is posed: low and long lying down, taller standing. */
function sizeHit(r: PetRig, pose: PetPose): void {
  const low = pose === 'nap' || pose === 'loaf';
  const sitting = pose === 'sit' || pose === 'groom' || pose === 'beg';
  const h = low ? PET_SIZE.loaf + 0.04 : sitting ? 0.46 : PET_SIZE.stand + 0.04;
  const l = sitting ? 0.36 : PET_SIZE.length + 0.08;
  r.hit.scale.set(PET_SIZE.width + 0.08, h, l);
  r.hit.position.set(0, h / 2, sitting ? -0.06 : 0);
}

/* ---------- where ---------- */

/** What a pet goes somewhere for. */
export type SpotKind = 'floor' | 'sun' | 'window' | 'sofa' | 'coffee' | 'vending' | 'desk';

/** Up off the floor: where on the perch it lies, how high that is, the way it faces, and the side its tail hangs down (see `posePet`). */
export interface Perch {
  x: number;
  y: number;
  z: number;
  face: number;
  hang: number;
}

export interface PetSpot {
  /** Unique in a room, and the same in every room that has it: 'desk:3', 'floor:0', 'sofa'. */
  id: string;
  kind: SpotKind;
  /** Where the pet stands on the floor, the way it faces there, and the lane it comes and goes by (see `route`). */
  at: Place;
  /** For a desk or the sofa: where it hops up to from `at`. */
  up?: Perch;
  /** For a desk: which one, in `deskIndex` order. */
  desk?: number;
}

/** What a room offers a pet. */
export interface PetRoom {
  base: Skin;
  spots: PetSpot[];
}

/**
 * The corridors a pet crosses the room along (z): behind the back pods,
 * between the two rows (one either side of the workers' own corridor there),
 * and in front of the front pods, where it shares the strip the workers take
 * to the sofa and the pinball machine. Each is clear of every chair in every
 * skin. A pet crosses the workers' ways, but never rests on them.
 */
export const PET_LANES = { back: -5.5, middle: -0.75, aisle: 1.2, front: 7.4 } as const;

/** The gaps it crosses between them by (x), clear of the pods and of the workers' corridors and columns. */
export const PET_COLUMNS: readonly number[] = [-1.6, 0.6, 5.85, 7.5];

const { back, middle, aisle, front } = PET_LANES;
/** The ways to face, as a figure's turn about +y: towards +z (the front wall), +x (the right wall) and so on. */
const FRONT_WALL = 0;
const RIGHT_WALL = Math.PI / 2;
const BACK_WALL = Math.PI;
const LEFT_WALL = -Math.PI / 2;

/** Open floor, off the workers' paths and out of the slots a generated office decorates, to wander to, groom and nap on. */
const FLOOR: Place[] = [
  { x: -4.0, z: back, lane: back, face: FRONT_WALL },
  { x: 3.2, z: back, lane: back, face: FRONT_WALL },
  { x: -1.6, z: -3.0, lane: middle, face: RIGHT_WALL },
  { x: 5.85, z: -3.0, lane: middle, face: LEFT_WALL },
  { x: 0.6, z: 3.3, lane: aisle, face: RIGHT_WALL },
  { x: 7.5, z: 3.3, lane: aisle, face: LEFT_WALL },
  // In front of the front pods, short of the workers' front corridors.
  { x: -1.6, z: 5.5, lane: aisle, face: RIGHT_WALL },
  { x: 5.85, z: 5.5, lane: aisle, face: LEFT_WALL },
];

/** The office's patches of sun under its three left-wall windows (see `windows` in room.ts), clear of the desks. */
const SUN: Place[] = [
  { x: -6.3, z: -5.2, lane: back, face: FRONT_WALL },
  { x: -6.3, z: -1.6, lane: middle, face: FRONT_WALL },
  { x: -6.3, z: 2.2, lane: aisle, face: FRONT_WALL },
];

/** Under the same three windows, in the skins whose windows throw no sun on the floor. */
const UNDER_WINDOWS: Place[] = [
  { x: -9.0, z: -5.2, lane: back, face: FRONT_WALL },
  { x: -9.0, z: -1.6, lane: middle, face: FRONT_WALL },
  { x: -9.05, z: 2.2, lane: aisle, face: FRONT_WALL },
];

/** Beside the coffee, at the end of its counter, looking up at it. */
const COFFEE: Place = { x: -9.05, z: 1.45, lane: aisle, face: BACK_WALL };
/** Beside the vending machine, between it and the pinball machine. */
const VENDING: Place = { x: 8.95, z: 5.3, lane: front, face: BACK_WALL };
/** In front of the sofa, and on the seat cushion nearer the vending machine. */
const SOFA: { at: Place; up: Perch } = {
  at: { x: 8.6, z: 2.45, lane: front, face: RIGHT_WALL },
  up: { x: 9.3, y: 0.52, z: 2.45, face: BACK_WALL, hang: 0 },
};

/**
 * Where on a desk top a pet lies, per base, measured from the desk's middle:
 * `u` out towards the end away from the pod's middle, where no screen or
 * keyboard is, and `v` towards whoever sits there. A generated office's
 * decoration stands at that end too (see `deskOrigin` in slots.ts), so there
 * the pet lies on the sitter's side of it, in the bases with room for it, and
 * stays off the desks in the others.
 */
const DESK_REST: Record<Skin, { bare: [number, number]; decor: [number, number] | null }> = {
  office: { bare: [0.6, 0], decor: [0.6, 0.22] },
  future: { bare: [0.6, 0], decor: [0.6, 0.22] },
  garage: { bare: [0.6, 0], decor: [0.6, 0.22] },
  // A phone at the outer end on the sitter's side, and the deck's console spine along the back.
  scranton: { bare: [0.6, -0.235], decor: null },
  imperial: { bare: [0.6, 0.12], decor: null },
  // No generated office is built on the loft.
  cyberpunk: { bare: [0.6, 0], decor: null },
};

/** Desks with something standing on the floor at their outer end, in the rooms that have it: the pet hops up from the sitter's side there. */
const CROWDED_ENDS: Partial<Record<Skin, readonly number[]>> = { scranton: [2, 4, 13, 15] };

/** Which corridor a desk is reached by: the back pods' far sides from the back, the rest from between the rows. */
function deskLane(top: DeskTop, fromSitter: boolean): number {
  const backPod = top.z < 0;
  if (backPod) return top.side < 0 ? back : middle;
  return fromSitter && top.side > 0 ? front : aisle;
}

/**
 * A desk as a perch: the pet comes to the floor at the desk's outer end (or
 * at the sitter's side of it, where the end is crowded), hops up, and lies
 * along the end facing the pod's middle, its tail hanging down over the edge.
 */
function deskSpot(top: DeskTop, index: number, base: Skin, rest: [number, number], crowded: boolean): PetSpot {
  const [u, v] = rest;
  const at: Place = crowded
    ? { x: top.x + top.outer * 0.62, z: top.z + top.side * 0.72, lane: deskLane(top, true), face: top.side > 0 ? BACK_WALL : FRONT_WALL }
    : { x: top.x + top.outer * 1.05, z: top.z, lane: deskLane(top, false), face: top.outer > 0 ? LEFT_WALL : RIGHT_WALL };
  return {
    id: `desk:${index}`,
    kind: 'desk',
    at,
    desk: index,
    up: { x: top.x + top.outer * u, y: DESK_TOP_Y[base], z: top.z + top.side * v, face: top.side > 0 ? BACK_WALL : FRONT_WALL, hang: -top.outer * top.side },
  };
}

/**
 * What a room offers a pet. `minimal` is a generated office with its base's
 * windows and clutter left out; `perks` are the items switched on, of which
 * the coffee, the vending machine and the sofa each give it somewhere to go;
 * `deskDecor` is a generated office with a decoration on every desk.
 */
export function petRoom(base: Skin, o: { minimal?: boolean; perks?: ReadonlySet<string>; deskDecor?: boolean } = {}): PetRoom {
  const perks = o.perks ?? new Set<string>();
  const spots: PetSpot[] = FLOOR.map((at, i) => ({ id: `floor:${i}`, kind: 'floor', at }));
  if (!o.minimal && base === 'office') SUN.forEach((at, i) => spots.push({ id: `sun:${i}`, kind: 'sun', at }));
  else if (!o.minimal && base !== 'garage') UNDER_WINDOWS.forEach((at, i) => spots.push({ id: `window:${i}`, kind: 'window', at }));
  if (perks.has('coffee_machine')) spots.push({ id: 'coffee', kind: 'coffee', at: COFFEE });
  if (perks.has('vending_machine')) spots.push({ id: 'vending', kind: 'vending', at: VENDING });
  if (perks.has('sofa')) spots.push({ id: 'sofa', kind: 'sofa', at: SOFA.at, up: SOFA.up });
  const rest = o.deskDecor ? DESK_REST[base].decor : DESK_REST[base].bare;
  const crowded = o.minimal ? [] : (CROWDED_ENDS[base] ?? []);
  if (rest) DESK_TOPS.forEach((top, i) => spots.push(deskSpot(top, i, base, rest, crowded.includes(i))));
  return { base, spots };
}

/** The spots each activity is done at. */
const DONE_AT: Record<Activity, readonly SpotKind[]> = {
  wander: ['floor'],
  groom: ['floor'],
  nap: ['floor', 'sofa'],
  sun: ['sun', 'window'],
  treat: ['coffee', 'vending'],
  desk: ['desk'],
};

/* ---------- behaviour ---------- */

/** Where a pet is and what it is doing, for drawing it and for its bubble. */
export interface PetState {
  x: number;
  y: number;
  z: number;
  /** Its turn about +y. */
  ry: number;
  pose: PetPose;
  /** Seconds into the pose. */
  t: number;
  /** The side its tail hangs over a ledge on, or 0. */
  hang: number;
  /** The spot it is at, or on its way to. */
  spot: string;
  /** The activity it is in the middle of: null before its first, and when it has had to start again. */
  doing: Activity | null;
}

export interface PetMind {
  readonly kind: PetKind;
  readonly state: Readonly<PetState>;
  /** Moves the pet on by `dt` seconds. `taken` are the desks someone is at, which it likes to keep company. */
  step(dt: number, taken?: ReadonlySet<number>): void;
  /**
   * The room has changed what it offers. A pet goes on with whatever it is
   * doing where the room still has the spot, following its perch if that
   * stands a little differently now; where the spot has gone, or is come to
   * from somewhere else, it starts again from the floor.
   */
  setRoom(room: PetRoom): void;
}

/** A pseudo-random sequence in [0, 1) from a seed (mulberry32): the same seed, the same pet. */
export function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s + 0x6d2b79f5) >>> 0;
    let t = s;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** One step of an activity: walk somewhere, hop up or down, or hold a pose a while. */
type Step =
  | { kind: 'go'; to: PetSpot; trot: boolean }
  | { kind: 'hop'; spot: PetSpot; up: boolean }
  | { kind: 'do'; pose: PetPose; seconds: number };

/** Metres a second, walking and trotting. */
const WALK = 0.5;
const TROT = 1.05;
/** Seconds a hop takes, and how far above the higher end it arcs. */
const HOP = 0.55;
const HOP_ARC = 0.18;

/**
 * A pet's mind: picks an activity, walks there by the pet's own lanes and
 * columns, does it, pauses, and picks another. Everything it chooses comes
 * from `seed`, so the same seed stepped the same way gives the same pet.
 * With `reduceMotion` it lies asleep in one spot and never moves.
 */
export function petMind(kind: PetKind, seed: number, room: PetRoom, reduceMotion = false): PetMind {
  const spec = PETS[kind];
  const rnd = seeded(seed);
  const between = (a: number, b: number): number => a + rnd() * (b - a);
  const choose = <T>(list: readonly T[]): T => list[Math.floor(rnd() * list.length)] as T;

  let here: PetSpot = reduceMotion ? restingSpot(room) : choose(room.spots.filter((s) => s.kind === 'floor'));
  const state: PetState = {
    x: here.at.x,
    y: 0,
    z: here.at.z,
    ry: here.at.face,
    pose: reduceMotion ? spec.rest : 'sit',
    t: 0,
    hang: 0,
    spot: here.id,
    doing: null,
  };
  /** What is left of the activity under way, the step it is on, and that step's own progress. */
  let queue: Step[] = [{ kind: 'do', pose: 'sit', seconds: between(1, 3) }];
  let current: Step | null = null;
  let path: THREE.Vector2[] = [];
  let hop: { from: THREE.Vector3; to: THREE.Vector3; heading: number } | null = null;
  let hold = 0;
  /** The perch it is up on, if it is. */
  let up: Perch | null = null;
  let last: Activity | null = null;

  /** An activity the room has somewhere for, by weight, and not the last one again if another will do. */
  function pickActivity(): Activity {
    const open = (Object.keys(spec.weights) as Activity[]).filter((a) => room.spots.some((s) => DONE_AT[a].includes(s.kind)));
    const fresh = open.length > 1 ? open.filter((a) => a !== last) : open;
    let roll = rnd() * fresh.reduce((sum, a) => sum + spec.weights[a], 0);
    for (const a of fresh) {
      roll -= spec.weights[a];
      if (roll < 0) return a;
    }
    return fresh[fresh.length - 1] as Activity;
  }

  /** Where to do it: anywhere it is done but where the pet already is, and for a desk, one someone is at, two times in three. */
  function pickSpot(activity: Activity, taken: ReadonlySet<number>): PetSpot {
    const all = room.spots.filter((s) => DONE_AT[activity].includes(s.kind));
    const away = all.length > 1 ? all.filter((s) => s.id !== here.id) : all;
    if (activity === 'desk') {
      const company = away.filter((s) => s.desk !== undefined && taken.has(s.desk));
      if (company.length && rnd() < 2 / 3) return choose(company);
    }
    return choose(away);
  }

  /** The steps of an activity, ending in a pause. */
  function plan(activity: Activity, spot: PetSpot): Step[] {
    const far = Math.abs(spot.at.x - state.x) + Math.abs(spot.at.z - state.z) > 7;
    const steps: Step[] = [{ kind: 'go', to: spot, trot: far && rnd() < 0.5 }];
    switch (activity) {
      case 'wander':
        steps.push({ kind: 'do', pose: 'look', seconds: between(3, 6) });
        break;
      case 'groom':
        steps.push({ kind: 'do', pose: 'groom', seconds: between(6, 10) });
        break;
      case 'nap':
        steps.push({ kind: 'do', pose: 'stretch', seconds: STRETCH });
        if (spot.up) steps.push({ kind: 'hop', spot, up: true });
        steps.push({ kind: 'do', pose: 'nap', seconds: between(25, 50) });
        if (spot.up) steps.push({ kind: 'hop', spot, up: false });
        break;
      case 'sun':
        steps.push({ kind: 'do', pose: 'loaf', seconds: between(20, 40) });
        break;
      case 'treat':
        steps.push({ kind: 'do', pose: 'beg', seconds: between(6, 10) });
        break;
      case 'desk':
        steps.push({ kind: 'hop', spot, up: true }, { kind: 'do', pose: spec.rest, seconds: between(20, 40) }, { kind: 'hop', spot, up: false });
        break;
    }
    steps.push({ kind: 'do', pose: 'sit', seconds: between(1.5, 4) });
    return steps;
  }

  /** Starts the next step, planning the next activity once the last one is done. */
  function next(taken: ReadonlySet<number>): void {
    if (!queue.length) {
      const activity = pickActivity();
      last = activity;
      state.doing = activity;
      queue = plan(activity, pickSpot(activity, taken));
    }
    const s = queue.shift() as Step;
    current = s;
    state.t = 0;
    state.hang = 0;
    if (s.kind === 'go') {
      const from: Place = { x: state.x, z: state.z, lane: here.at.lane, face: state.ry };
      path = s.to.id === here.id ? [] : route(from, s.to.at, PET_COLUMNS);
      here = s.to;
      state.spot = here.id;
      state.pose = s.trot ? 'trot' : 'walk';
    } else if (s.kind === 'hop') {
      const perch = s.spot.up as Perch;
      const floor = new THREE.Vector3(s.spot.at.x, 0, s.spot.at.z);
      const top = new THREE.Vector3(perch.x, perch.y, perch.z);
      const [from, to] = s.up ? [floor, top] : [top, floor];
      hop = { from, to, heading: Math.atan2(to.x - from.x, to.z - from.z) };
      up = s.up ? perch : null;
      state.pose = 'hop';
    } else {
      state.pose = s.pose;
      if (up && isAsleep(s.pose)) state.hang = up.hang;
      hold = s.seconds;
    }
  }

  /** The perch it is on, or hopping onto or off, stands a little differently in a new room (a garage desk is a centimetre higher): it goes with it. */
  function follow(perch: Perch): void {
    if (current?.kind === 'hop' && hop) {
      const at = new THREE.Vector3(perch.x, perch.y, perch.z);
      if (current.up) {
        hop.to = at;
        up = perch;
      } else hop.from = at;
      return;
    }
    if (!up) return;
    up = perch;
    Object.assign(state, { x: perch.x, y: perch.y, z: perch.z });
    if (isAsleep(state.pose)) state.hang = perch.hang;
  }

  function turnTo(heading: number, rate: number): void {
    const diff = Math.atan2(Math.sin(heading - state.ry), Math.cos(heading - state.ry));
    state.ry += diff * Math.min(1, rate);
  }

  /** Runs the step under way for up to `dt` seconds, and gives back what is left of them if it ends sooner. */
  function run(dt: number): number {
    const s = current as Step;
    if (s.kind === 'go') {
      const speed = s.trot ? TROT : WALK;
      let remain = speed * dt;
      while (remain > 1e-9 && path.length) {
        const target = path[0] as THREE.Vector2;
        const dx = target.x - state.x;
        const dz = target.y - state.z;
        const d = Math.hypot(dx, dz);
        if (d > 1e-6) turnTo(Math.atan2(dx, dz), dt * 10);
        const mv = Math.min(d, remain);
        if (d > 1e-6) {
          state.x += (dx / d) * mv;
          state.z += (dz / d) * mv;
        }
        remain -= mv;
        if (mv >= d) path.shift();
      }
      state.t += dt - remain / speed;
      if (path.length) return 0;
      state.x = here.at.x;
      state.z = here.at.z;
      current = null;
      return remain / speed;
    }
    if (s.kind === 'hop' && hop) {
      const used = Math.min(dt, HOP - state.t);
      state.t += used;
      const k = state.t / HOP;
      state.x = hop.from.x + (hop.to.x - hop.from.x) * k;
      state.z = hop.from.z + (hop.to.z - hop.from.z) * k;
      state.y = hop.from.y + (hop.to.y - hop.from.y) * k + 4 * HOP_ARC * k * (1 - k);
      if (Math.hypot(hop.to.x - hop.from.x, hop.to.z - hop.from.z) > 0.05) turnTo(hop.heading, used * 14);
      if (state.t < HOP) return 0;
      hop = null;
      current = null;
      return dt - used;
    }
    // Holding a pose, turned the way the spot (or the perch) faces.
    const used = Math.min(dt, hold - state.t);
    state.t += used;
    turnTo(up ? up.face : here.at.face, used * 6);
    if (state.t < hold) return 0;
    current = null;
    return dt - used;
  }

  return {
    kind,
    state,
    step(dt, taken = new Set<number>()) {
      if (reduceMotion) return;
      // A frame can finish one step and start the next: what is left of it goes on into that.
      let left = dt;
      for (let guard = 0; left > 0 && guard < 8; guard++) {
        if (!current) next(taken);
        left = run(left);
      }
    },
    setRoom(next) {
      room = next;
      const same = next.spots.find((s) => s.id === here.id);
      // Still there, from the same place on the floor: it carries on, on the perch where this room has it.
      if (same && sameFloor(same, here) && (!up || same.up)) {
        if (same.up) follow(same.up);
        here = same;
        queue = queue.map((s) => (s.kind === 'hop' && s.spot.id === same.id ? { ...s, spot: same } : s));
        return;
      }
      // Gone, or moved: it starts again on the floor, at the nearest spot the room still has.
      here = reduceMotion ? restingSpot(next) : (same ?? nearest(next, state.x, state.z));
      Object.assign(state, { x: here.at.x, y: 0, z: here.at.z, ry: here.at.face, spot: here.id, hang: 0, t: 0 });
      path = [];
      hop = null;
      up = null;
      if (reduceMotion) return;
      state.pose = 'sit';
      state.doing = null;
      current = null;
      queue = [{ kind: 'do', pose: 'sit', seconds: between(1, 3) }];
    },
  };
}

/** Where a pet sleeps the whole time with reduced motion: in the sun if the room has any, else on the first stretch of floor. */
function restingSpot(room: PetRoom): PetSpot {
  return (room.spots.find((s) => s.kind === 'sun' || s.kind === 'window') ?? room.spots.find((s) => s.kind === 'floor')) as PetSpot;
}

function nearest(room: PetRoom, x: number, z: number): PetSpot {
  const floor = room.spots.filter((s) => !s.up);
  return floor.reduce((best, s) => (Math.hypot(s.at.x - x, s.at.z - z) < Math.hypot(best.at.x - x, best.at.z - z) ? s : best));
}

/** Whether two spots are come to at the same place on the floor, the same way. */
function sameFloor(a: PetSpot, b: PetSpot): boolean {
  return JSON.stringify(a.at) === JSON.stringify(b.at);
}

/* ---------- layer ---------- */

export interface PetLayer {
  /**
   * Builds the pet into a room just built, in the style it was built in (call
   * it inside `shadedAs`), replacing any from the room before: `kind`, Byte or
   * the season's own, and only that one.
   */
  build(parent: THREE.Object3D, room: PetRoom, kind?: PetKind): void;
  /** The room still stands but offers something else, as when a perk is switched. */
  setRoom(room: PetRoom): void;
  /** Lets the pets in or sends them home, at once. On twice is still one of each. */
  set(on: boolean): void;
  readonly on: boolean;
  /** Moves and poses them for a frame. */
  tick(dt: number, taken: ReadonlySet<number>): void;
  /** What a click can land on: each pet's hit box, tagged `userData.pet`. */
  targets(): THREE.Object3D[];
  /** A pet's name, whether it is asleep, and where its bubble goes, just over its head. Null while it is not out. */
  label(kind: PetKind): { name: string; asleep: boolean; x: number; y: number; z: number } | null;
}

/** Each kind's place in the seeds, so each has a mind of its own. */
const KINDS = Object.keys(PETS) as PetKind[];

/**
 * The office's pets. Each has one mind for the life of the page, so a room
 * rebuilt round it (a new skin, a new style) keeps the same cat where it was;
 * the rig is the room's, and goes when the room is cleared. One is out at a
 * time: the kind the room was last built with.
 */
export function petLayer(o: { on: boolean; seed?: number; reduceMotion?: boolean }): PetLayer {
  let on = o.on;
  let parent: THREE.Object3D | null = null;
  let room: PetRoom | null = null;
  let make: ((kind: PetKind) => PetRig) | null = null;
  let out: PetKind = 'byte';
  const minds = new Map<PetKind, PetMind>();
  const rigs = new Map<PetKind, PetRig>();

  function pose(kind: PetKind): void {
    const rig = rigs.get(kind);
    const mind = minds.get(kind);
    if (!rig || !mind) return;
    const s = mind.state;
    rig.root.position.set(s.x, s.y, s.z);
    rig.root.rotation.y = s.ry;
    posePet(rig, s.pose, s.t, s.hang, o.reduceMotion);
  }

  function letOut(): void {
    if (!parent || !room || !make) return;
    const kind = out;
    if (!minds.has(kind)) minds.set(kind, petMind(kind, (o.seed ?? 0x0b17e) + KINDS.indexOf(kind), room, o.reduceMotion));
    if (rigs.has(kind)) return;
    const rig = make(kind);
    parent.add(rig.root);
    rigs.set(kind, rig);
    pose(kind);
  }

  function sendHome(): void {
    for (const rig of rigs.values()) rig.root.parent?.remove(rig.root);
    rigs.clear();
  }

  return {
    build(into, next, kind = 'byte') {
      // The room before is gone, and its pets with it.
      sendHome();
      parent = into;
      room = next;
      out = kind;
      make = keepShading(buildPet);
      for (const mind of minds.values()) mind.setRoom(next);
      if (on) letOut();
    },
    setRoom(next) {
      room = next;
      for (const mind of minds.values()) mind.setRoom(next);
    },
    set(next) {
      on = next;
      if (on) letOut();
      else sendHome();
    },
    get on() {
      return on;
    },
    tick(dt, taken) {
      for (const [kind, mind] of minds) {
        if (!rigs.has(kind)) continue;
        mind.step(dt, taken);
        pose(kind);
      }
    },
    targets() {
      return [...rigs.values()].map((r) => r.hit);
    },
    label(kind) {
      const mind = minds.get(kind);
      if (!rigs.has(kind) || !mind) return null;
      const s = mind.state;
      const asleep = isAsleep(s.pose);
      return { name: PETS[kind].name, asleep, x: s.x, y: s.y + (asleep ? PET_SIZE.loaf : PET_SIZE.stand) + 0.12, z: s.z };
    },
  };
}
