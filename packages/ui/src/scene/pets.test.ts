import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { OFFICE_BASES, type OfficeManifest } from '@shared';
import type { Skin } from './skin.js';

// The room draws its textures on canvases. Under node there is no page, so hand it canvases that draw nothing.
const g = globalThis as { document?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
const { buildRoom } = await import('./room.js');
const { DESK_TOPS, SPOTS, buildDesks, buildReception, route, seatPlace } = await import('./desks.js');
const { SEASON_LAYERS } = await import('./seasons.js');
const { roomStyle } = await import('./style.js');
const { manifestWith } = await import('./test-manifest.js');
const { DESK_TOP_Y, FLOOR_RECTS } = await import('./slots.js');
const { PETS, PET_COLUMNS, PET_SIZE, buildPet, isAsleep, petLayer, petMind, petRoom, posePet } = await import('./pets.js');
type PetRoom = ReturnType<typeof petRoom>;
type PetKind = keyof typeof PETS;
type PetPose = Parameters<typeof posePet>[1];
const KINDS = Object.keys(PETS) as PetKind[];
const POSES: PetPose[] = ['walk', 'trot', 'hop', 'look', 'sit', 'groom', 'beg', 'stretch', 'nap', 'loaf'];
type PetSpot = PetRoom['spots'][number];

/** The built-in rooms. A generated office can be built on any of them but the Cyberpunk loft (OFFICE_BASES). */
const BASES: Skin[] = ['office', 'future', 'garage', 'scranton', 'imperial', 'cyberpunk'];
const ALL_PERKS = new Set(['coffee_machine', 'game_console', 'vending_machine', 'sofa', 'pinball']);

type Rect = { x0: number; x1: number; z0: number; z1: number };

/** Overlaps of less than this are touching. */
const TOL = 0.01;
const overlaps = (a: Rect, b: Rect): boolean => a.x0 < b.x1 - TOL && a.x1 > b.x0 + TOL && a.z0 < b.z1 - TOL && a.z1 > b.z0 + TOL;
const show = (r: Rect): string => `${r.x0.toFixed(2)}…${r.x1.toFixed(2)} × ${r.z0.toFixed(2)}…${r.z1.toFixed(2)}`;

/** Half the pet's length and width, plus a couple of centimetres: how much floor it needs. */
const HALF_L = PET_SIZE.length / 2 + 0.02;
const HALF_W = PET_SIZE.width / 2 + 0.02;

/** The floor a pet lying or standing at a place takes up, long along the way it faces, with `room` to spare all round. */
function footprint(x: number, z: number, face: number, room = 0.02): Rect {
  const alongX = Math.abs(Math.sin(face)) > 0.7;
  const hx = (alongX ? PET_SIZE.length : PET_SIZE.width) / 2 + room;
  const hz = (alongX ? PET_SIZE.width : PET_SIZE.length) / 2 + room;
  return { x0: x - hx, x1: x + hx, z0: z - hz, z1: z + hz };
}

/** The floor swept walking straight from p to q, long along the way it walks. */
function swept(p: { x: number; y: number }, q: { x: number; y: number }): Rect {
  const alongX = Math.abs(q.x - p.x) > Math.abs(q.y - p.y);
  const hx = alongX ? HALF_L : HALF_W;
  const hz = alongX ? HALF_W : HALF_L;
  return { x0: Math.min(p.x, q.x) - hx, x1: Math.max(p.x, q.x) + hx, z0: Math.min(p.y, q.y) - hz, z1: Math.max(p.y, q.y) + hz };
}

function shown(o: THREE.Object3D | null): boolean {
  for (; o; o = o.parent) if (!o.visible) return false;
  return true;
}

interface Room {
  name: string;
  base: Skin;
  world: THREE.Group;
  pets: PetRoom;
  /** What stands on the floor that a pet would walk into: everything showing below the height it stands, as footprints. */
  standing: { name: string; box: THREE.Box3 }[];
  /** Everything showing, for what is on a desk or a sofa. */
  all: { name: string; box: THREE.Box3 }[];
}

/**
 * A room as the office builds it, every item perk on and, in a built-in room,
 * every season's decorations up at once, so none of them may stand where
 * Byte goes; or a generated office on `base`.
 */
function built(base: Skin, manifest: OfficeManifest | null = null): Room {
  const world = new THREE.Group();
  const style = manifest ? roomStyle(manifest) : undefined;
  const fixtures = buildRoom(world, base, true, style);
  fixtures.setItemVisibility(ALL_PERKS);
  if (!manifest) for (const layer of Object.values(SEASON_LAYERS)) layer.build(world, fixtures.walls, { skin: base, reduceMotion: true, date: new Date(2026, 11, 28) });
  buildDesks(world, base, style);
  buildReception(world, base, 'pam', style);
  world.updateMatrixWorld(true);
  const all: Room['all'] = [];
  world.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !shown(m)) return;
    const material = m.material as THREE.Material;
    // Light, not things: the sun's shafts and patches, and the door's see-through hit area.
    if (material.transparent && !material.depthWrite) return;
    const box = new THREE.Box3().setFromObject(m);
    // The walls, their trim and the floor run the whole room.
    if (box.max.x - box.min.x > 15 || box.max.z - box.min.z > 15) return;
    all.push({ name: `${m.parent?.name || m.geometry.type} ${box.min.toArray().map((v) => v.toFixed(2))}…${box.max.toArray().map((v) => v.toFixed(2))}`, box });
  });
  // Rugs and floor markings are walked over, and a desk top or a tabletop walked under.
  const standing = all.filter(({ box }) => box.max.y > 0.05 && box.min.y < PET_SIZE.stand + 0.05);
  const pets = petRoom(base, { minimal: style?.minimal, perks: ALL_PERKS, deskDecor: manifest?.decorations.some((d) => d.slot === 'desk') });
  return { name: manifest ? `a generated ${manifest.furnishing} office on ${base}` : `the ${base} room`, base, world, pets, standing, all };
}

const ROOMS: Room[] = [
  ...BASES.map((base) => built(base)),
  ...OFFICE_BASES.flatMap((base) => (['minimal', 'full'] as const).map((furnishing) => built(base, manifestWith({ base, furnishing })))),
];

/** Every route a pet can take between two spots, from where it stands at the first, as the straight stretches it walks. */
function stretches(spots: PetSpot[]): { from: string; to: string; p: THREE.Vector2; q: THREE.Vector2 }[] {
  const out: { from: string; to: string; p: THREE.Vector2; q: THREE.Vector2 }[] = [];
  for (const a of spots) {
    for (const b of spots) {
      if (a === b) continue;
      const pts = [new THREE.Vector2(a.at.x, a.at.z), ...route(a.at, b.at, PET_COLUMNS)];
      for (let i = 1; i < pts.length; i++) out.push({ from: a.id, to: b.id, p: pts[i - 1] as THREE.Vector2, q: pts[i] as THREE.Vector2 });
    }
  }
  return out;
}

/** Where workers walk and stand, as slots.test.ts has them: every route between the places they go, a person wide. */
function workerPaths(): Rect[] {
  const PATH = 0.4;
  const places = [...Object.values(SPOTS).flat(), ...buildDesks(new THREE.Group(), 'office').desks.map(seatPlace), { x: -7.15, z: 6.0, lane: 6.6, face: Math.PI }];
  const rects: Rect[] = [];
  for (const a of places) {
    rects.push({ x0: a.x - PATH, x1: a.x + PATH, z0: a.z - PATH, z1: a.z + PATH });
    for (const b of places) {
      const pts = route(a, b);
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1] as THREE.Vector2;
        const q = pts[i] as THREE.Vector2;
        rects.push({ x0: Math.min(p.x, q.x) - PATH, x1: Math.max(p.x, q.x) + PATH, z0: Math.min(p.y, q.y) - PATH, z1: Math.max(p.y, q.y) + PATH });
      }
    }
  }
  return rects;
}

describe('where Byte goes', () => {
  const paths = workerPaths();

  for (const room of ROOMS) {
    describe(`in ${room.name}`, () => {
      it('keeps every spot, and every route between them, inside the walls and clear of the furniture', () => {
        const problems: string[] = [];
        const check = (what: string, r: Rect): void => {
          if (r.x0 < -9.75 || r.x1 > 9.75 || r.z0 < -7.75 || r.z1 > 11.75) problems.push(`${what} leaves the room (${show(r)})`);
          for (const t of room.standing) {
            if (overlaps(r, { x0: t.box.min.x, x1: t.box.max.x, z0: t.box.min.z, z1: t.box.max.z })) problems.push(`${what} runs into ${t.name}`);
          }
          // Where a generated office stands its floor decorations, in any office.
          for (const [slot, f] of Object.entries(FLOOR_RECTS)) if (overlaps(r, f)) problems.push(`${what} is in the ${slot} slot`);
        };
        for (const s of room.pets.spots) check(`standing at ${s.id}`, footprint(s.at.x, s.at.z, s.at.face));
        for (const { from, to, p, q } of stretches(room.pets.spots)) check(`walking ${from} → ${to}`, swept(p, q));
        assert.deepEqual([...new Set(problems)].slice(0, 12), []);
      });

      it('rests off the workers’ paths', () => {
        const problems: string[] = [];
        for (const s of room.pets.spots) {
          if (s.up) continue;
          const r = footprint(s.at.x, s.at.z, s.at.face);
          if (paths.some((p) => overlaps(r, p))) problems.push(`${s.id} (${show(r)})`);
        }
        assert.deepEqual(problems, []);
      });

      it('lies on the perches it hops up to, clear of whatever stands on them', () => {
        const problems: string[] = [];
        for (const s of room.pets.spots) {
          if (!s.up) continue;
          const u = s.up;
          // Lying still, it needs no more than its own size.
          const r = footprint(u.x, u.z, u.face, 0);
          // Held up by something whose top is where it lies, round its middle.
          const under = room.all.find(({ box }) => Math.abs(box.max.y - u.y) < 0.02 && box.min.x < u.x && box.max.x > u.x && box.min.z < u.z && box.max.z > u.z);
          if (!under) problems.push(`${s.id} has nothing under it at ${u.x.toFixed(2)}, ${u.y}, ${u.z.toFixed(2)}`);
          for (const t of room.all) {
            // Clear of anything taller than the perch it lies on, a sticker flat on the desk aside.
            if (t.box.max.y <= u.y + 0.01 || t.box.min.y >= u.y + PET_SIZE.loaf) continue;
            if (overlaps(r, { x0: t.box.min.x, x1: t.box.max.x, z0: t.box.min.z, z1: t.box.max.z })) problems.push(`${s.id} lies in ${t.name}`);
          }
        }
        assert.deepEqual([...new Set(problems)].slice(0, 12), []);
      });
    });
  }
});

describe('Byte on a desk', () => {
  for (const room of ROOMS) {
    const desks = room.pets.spots.filter((s) => s.kind === 'desk');
    it(`lies at the outer end of each desk in ${room.name}, its tail down over the edge`, () => {
      if (room.base === 'scranton' || room.base === 'imperial') {
        // Their desks have no room beside a generated office's decoration.
        if (room.name.startsWith('a generated')) return assert.equal(desks.length, 0);
      }
      assert.equal(desks.length, DESK_TOPS.length);
      DESK_TOPS.forEach((top, i) => {
        const s = desks.find((d) => d.desk === i) as PetSpot;
        const u = s.up as NonNullable<PetSpot['up']>;
        assert.equal(s.id, `desk:${i}`);
        assert.equal(u.y, DESK_TOP_Y[room.base]);
        // Out at the end away from the pod's middle, over the desk top.
        const out = (u.x - top.x) * top.outer;
        assert.ok(out > 0.45 && out + PET_SIZE.width / 2 <= 0.75 + 0.01, `desk ${i} is ${out.toFixed(2)} out along it`);
        // A desk is 0.85 deep: no more than its nose over the edge.
        assert.ok(Math.abs(u.z - top.z) + PET_SIZE.length / 2 <= 0.425 + 0.05, `desk ${i} overhangs the desk`);
        // Its right (+x, turned by how it faces) is outwards when the tail hangs on that side.
        const right = Math.cos(u.face) * u.hang;
        assert.equal(Math.sign(right), top.outer, `desk ${i} hangs its tail over the inner edge`);
      });
    });
  }
});

/** Steps a mind through an hour of office time, a twentieth of a second at a time, and records what it did. */
function anHour(room: PetRoom, seed = 7, taken = new Set<number>([0, 5, 9, 14]), kind: PetKind = 'byte'): { poses: Set<string>; spots: Set<string>; trace: string[]; deskLoafs: number; bad: string[] } {
  const mind = petMind(kind, seed, room);
  const poses = new Set<string>();
  const spots = new Set<string>();
  const trace: string[] = [];
  const bad: string[] = [];
  const ids = new Set(room.spots.map((s) => s.id));
  const perches = room.spots.filter((s) => s.up).map((s) => s.up as NonNullable<PetSpot['up']>);
  let deskLoafs = 0;
  let wasOnDesk = false;
  for (let i = 0; i < 20 * 3600; i++) {
    mind.step(1 / 20, taken);
    const s = mind.state;
    poses.add(s.pose);
    spots.add(s.spot);
    if (!ids.has(s.spot)) bad.push(`went to ${s.spot}`);
    const onPerch = perches.some((p) => Math.hypot(p.x - s.x, p.z - s.z) < 1e-6 && Math.abs(p.y - s.y) < 1e-6);
    if (s.y > 1e-6 && s.pose !== 'hop' && !onPerch) bad.push(`up at ${s.x.toFixed(2)}, ${s.y.toFixed(2)}, ${s.z.toFixed(2)} on nothing`);
    const onDesk = s.pose === PETS[kind].rest && s.spot.startsWith('desk:') && onPerch;
    if (onDesk && !wasOnDesk) deskLoafs++;
    wasOnDesk = onDesk;
    if (i % 20 === 0) trace.push(`${s.x.toFixed(3)},${s.y.toFixed(3)},${s.z.toFixed(3)},${s.ry.toFixed(3)},${s.pose}`);
  }
  return { poses, spots, trace, deskLoafs, bad: [...new Set(bad)].slice(0, 8) };
}

describe('what Byte does', () => {
  for (const kind of KINDS) {
    for (const room of ROOMS) {
      it(`${PETS[kind].name} does at least three pet things in an hour in ${room.name}, and rests on a desk where it can`, () => {
        const hour = anHour(room.pets, 7, undefined, kind);
        assert.deepEqual(hour.bad, []);
        const idle = ['look', 'groom', 'stretch', 'nap', 'beg', 'loaf'].filter((p) => hour.poses.has(p));
        assert.ok(idle.length >= 3, `only ${idle.join(', ')}`);
        const desks = room.pets.spots.some((s) => s.kind === 'desk');
        if (desks) assert.ok(hour.deskLoafs >= 2, `rested on a desk ${hour.deskLoafs} times`);
      });
    }

    it(`${PETS[kind].name} does the same thing given the same seed, and something else given another`, () => {
      const room = (ROOMS[0] as Room).pets;
      const once = anHour(room, 42, undefined, kind).trace;
      assert.deepEqual(anHour(room, 42, undefined, kind).trace, once);
      assert.notDeepEqual(anHour(room, 43, undefined, kind).trace, once);
    });
  }

  it('never goes anywhere the room does not have: no sofa, sun or coffee in a bare room', () => {
    const bare = petRoom('garage', { minimal: true, perks: new Set() });
    assert.deepEqual([...new Set(bare.spots.map((s) => s.kind))].sort(), ['desk', 'floor']);
    const hour = anHour(bare);
    assert.deepEqual(hour.bad, []);
    for (const id of hour.spots) assert.ok(id.startsWith('floor:') || id.startsWith('desk:'), id);
  });

  it('offers the sofa, the coffee and the vending machine only while their perks are on', () => {
    const kinds = (perks: string[]): string[] => petRoom('office', { perks: new Set(perks) }).spots.map((s) => s.kind).filter((k) => ['sofa', 'coffee', 'vending'].includes(k));
    assert.deepEqual(kinds([]), []);
    assert.deepEqual(kinds(['sofa']), ['sofa']);
    assert.deepEqual(kinds(['coffee_machine', 'vending_machine', 'sofa', 'pinball']).sort(), ['coffee', 'sofa', 'vending']);
  });

  it('suns itself in the office’s patches of sun, by a window in the skins with windows, and nowhere in the garage or a bare room', () => {
    const kinds = (base: Skin, minimal = false): string[] => [...new Set(petRoom(base, { minimal }).spots.map((s) => s.kind).filter((k) => k === 'sun' || k === 'window'))];
    assert.deepEqual(kinds('office'), ['sun']);
    for (const base of ['future', 'scranton', 'imperial', 'cyberpunk'] as const) assert.deepEqual(kinds(base), ['window'], base);
    assert.deepEqual(kinds('garage'), []);
    for (const base of BASES) assert.deepEqual(kinds(base, true), [], base);
  });

  it('starts again on the floor when the perch it is on goes, as when the sofa is switched off', () => {
    const withSofa = petRoom('office', { perks: new Set(['sofa']) });
    const mind = petMind('byte', 3, withSofa);
    // Walk it until it is up on the sofa.
    for (let i = 0; i < 20 * 3600 && !(mind.state.spot === 'sofa' && mind.state.y > 0.5); i++) mind.step(1 / 20);
    assert.equal(mind.state.spot, 'sofa', 'never napped on the sofa');
    mind.setRoom(petRoom('office', { perks: new Set() }));
    assert.equal(mind.state.y, 0);
    assert.notEqual(mind.state.spot, 'sofa');
    for (let i = 0; i < 20 * 600; i++) mind.step(1 / 20);
    assert.notEqual(mind.state.spot, 'sofa');
  });

  it('stays on its desk when the room changes under it, a garage desk standing a centimetre higher', () => {
    const mind = petMind('byte', 7, petRoom('office'));
    const loafing = (): boolean => mind.state.spot.startsWith('desk:') && mind.state.pose === 'loaf' && mind.state.y > 0.5;
    for (let i = 0; i < 20 * 3600 && !loafing(); i++) mind.step(1 / 20);
    assert.ok(loafing(), 'never loafed on a desk');
    const { spot, x, z } = mind.state;
    mind.setRoom(petRoom('garage'));
    assert.deepEqual([mind.state.spot, mind.state.pose, mind.state.x, mind.state.y, mind.state.z], [spot, 'loaf', x, DESK_TOP_Y.garage, z]);
    // And it hops down off the garage's desk when it is done, to the floor.
    for (let i = 0; i < 20 * 120 && mind.state.y > 0; i++) mind.step(1 / 20);
    assert.equal(mind.state.y, 0);
  });

  it('stays asleep in one spot with reduced motion', () => {
    const room = (ROOMS[0] as Room).pets;
    const mind = petMind('byte', 7, room, true);
    const at = { ...mind.state };
    for (let i = 0; i < 20 * 600; i++) mind.step(1 / 20, new Set([1, 2, 3]));
    assert.deepEqual({ ...mind.state }, at);
    assert.ok(isAsleep(mind.state.pose));
    assert.equal(mind.state.spot.startsWith('sun:'), true, 'asleep in the sun');
  });
});

/** The pets in a room's group. */
const cats = (world: THREE.Object3D): THREE.Object3D[] => world.children.filter((o) => o.name === 'pet_byte');
const petsIn = (world: THREE.Object3D): string[] => world.children.filter((o) => o.name.startsWith('pet_')).map((o) => o.name);

describe('the pets in the room', () => {
  const room = petRoom('office', { perks: ALL_PERKS });

  it('are one Byte however often they are let in or the room is rebuilt, and none once sent home', () => {
    const layer = petLayer({ on: true });
    const world = new THREE.Group();
    layer.build(world, room);
    assert.equal(cats(world).length, 1);
    layer.set(true);
    assert.equal(cats(world).length, 1);
    // A new skin or style: the room is cleared and built again.
    world.clear();
    layer.build(world, room);
    layer.build(world, room);
    assert.equal(cats(world).length, 1);
    layer.set(false);
    assert.equal(cats(world).length, 0);
    assert.deepEqual(layer.targets(), []);
    assert.equal(layer.label('byte'), null);
    layer.set(true);
    layer.set(true);
    assert.equal(cats(world).length, 1);
    assert.equal(layer.targets().length, 1);
  });

  it('come in at once when switched on in a room built with them off', () => {
    const layer = petLayer({ on: false });
    const world = new THREE.Group();
    layer.build(world, room);
    assert.equal(cats(world).length, 0);
    layer.set(true);
    assert.equal(cats(world).length, 1);
  });

  it('keep the same cat, where it was, through a rebuild', () => {
    const layer = petLayer({ on: true, seed: 11 });
    const world = new THREE.Group();
    layer.build(world, room);
    for (let i = 0; i < 20 * 40; i++) layer.tick(1 / 20, new Set());
    const before = (cats(world)[0] as THREE.Object3D).position.clone();
    world.clear();
    layer.build(world, room);
    const after = (cats(world)[0] as THREE.Object3D).position;
    assert.ok(after.distanceTo(before) < 1e-9);
  });

  it('take a click on the cat, which gives its name and whether it is asleep, for the office to draw, and no emoji', () => {
    const layer = petLayer({ on: true });
    layer.build(new THREE.Group(), room);
    const [hit] = layer.targets();
    assert.equal(hit?.userData.pet, 'byte');
    const awake = layer.label('byte');
    // It comes in sitting up.
    assert.equal(awake?.name, 'Byte');
    assert.equal(awake?.asleep, false);
    const sleepy = petLayer({ on: true, reduceMotion: true });
    sleepy.build(new THREE.Group(), room);
    assert.equal(sleepy.label('byte')?.asleep, true);
    for (const label of [awake, sleepy.label('byte')]) assert.doesNotMatch(JSON.stringify(label), /\p{Extended_Pictographic}/u);
  });

  it('let out only the kind the room is built with, and swap it for another on a rebuild, as when the season changes', () => {
    const layer = petLayer({ on: true });
    const world = new THREE.Group();
    for (const kind of [...KINDS, 'byte' as const]) {
      world.clear();
      layer.build(world, room, kind);
      assert.deepEqual(petsIn(world), [`pet_${kind}`]);
      assert.deepEqual(layer.targets().map((t) => t.userData.pet), [kind]);
      for (const other of KINDS) if (other !== kind) assert.equal(layer.label(other), null, `${other} is out with ${kind}`);
    }
    // Built again without the room being cleared: still only one.
    layer.build(world, room, 'turkey');
    layer.build(world, room, 'owl');
    assert.deepEqual(petsIn(world), ['pet_owl']);
  });

  it('let out none of any kind with pets switched off', () => {
    for (const kind of KINDS) {
      const layer = petLayer({ on: false });
      const world = new THREE.Group();
      layer.build(world, room, kind);
      assert.deepEqual(petsIn(world), [], kind);
      assert.equal(layer.label(kind), null);
      layer.set(true);
      assert.deepEqual(petsIn(world), [`pet_${kind}`]);
      layer.set(false);
      assert.deepEqual(petsIn(world), [], kind);
    }
  });

  it('give each pet its own name when clicked', () => {
    const names = KINDS.map((kind) => {
      const layer = petLayer({ on: true });
      layer.build(new THREE.Group(), room, kind);
      const [hit] = layer.targets();
      assert.equal(hit?.userData.pet, kind);
      return layer.label(kind)?.name;
    });
    assert.deepEqual(names, ['Byte', 'Gobbles', 'Ruby', 'Midnight']);
  });
});

describe('how Byte looks', () => {
  const byte = buildPet('byte');
  const coat = PETS.byte.coat;
  const colours = (root: THREE.Object3D): string[] => {
    const out: string[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && (m.material as THREE.MeshLambertMaterial).visible !== false) out.push(`#${(m.material as THREE.MeshLambertMaterial).color.getHexString()}`);
    });
    return out;
  };
  const widths = (root: THREE.Object3D): number[] => {
    const out: number[] = [];
    root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) out.push((m.geometry as THREE.BoxGeometry).parameters.width);
    });
    return out;
  };

  it('is mostly cream and white, with ginger patches on the head, back and haunches', () => {
    const body = colours(byte.hips).filter((_, i, all) => all.length && i < 6);
    assert.equal(body[0], coat.cream);
    assert.ok(body.filter((c) => c === coat.ginger).length >= 3, 'a saddle and two haunches');
    const head = colours(byte.neck);
    assert.equal(head[0], coat.cream);
    assert.equal(head[1], coat.ginger, 'a ginger cap');
    assert.ok(head.includes(coat.white), 'a white muzzle and chin');
  });

  it('has a pink nose, ginger ears that are pink inside, and eyes it shuts to sleep', () => {
    const head = colours(byte.neck);
    assert.equal(head.filter((c) => c === coat.pink).length, 3, 'a nose and the inside of two ears');
    posePet(byte, 'look', 0, 0);
    assert.equal(byte.eyesOpen.visible, true);
    assert.equal(byte.eyesShut.visible, false);
    posePet(byte, 'loaf', 0, 0);
    assert.equal(byte.eyesOpen.visible, false);
    assert.equal(byte.eyesShut.visible, true);
  });

  it('has a plumed ginger and cream tail, wider than its legs and tapering to the tip', () => {
    const tail = byte.tail.map((seg) => (seg.children.filter((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh[]).map((m) => (m.geometry as THREE.BoxGeometry).parameters.width));
    const legs = Math.max(...byte.legs.flatMap(widths));
    const thickest = tail.map((w) => Math.max(...w));
    assert.ok(Math.min(...thickest) > legs, `the tail is ${thickest.join(', ')} wide, the legs ${legs}`);
    assert.ok((thickest[3] as number) < (thickest[1] as number), 'it tapers');
    const tailColours = byte.tail.flatMap((seg) => (seg.children.filter((c) => (c as THREE.Mesh).isMesh) as THREE.Mesh[]).map((m) => `#${(m.material as THREE.MeshLambertMaterial).color.getHexString()}`));
    assert.ok(tailColours.includes(coat.ginger) && tailColours.includes(coat.cream));
  });

  it('is about 0.45 m nose to rump and loafs about 0.28 m high, against a worker 1.5 m tall', () => {
    posePet(byte, 'loaf', 0, 0);
    byte.root.updateMatrixWorld(true);
    // The body and head, without the tail and the hit box round it all.
    const body = new THREE.Box3();
    const tail = byte.tail[0] as THREE.Object3D;
    byte.root.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh || o === byte.hit) return;
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === tail) return;
      body.expandByObject(o);
    });
    const size = body.getSize(new THREE.Vector3());
    assert.ok(Math.abs(size.z - PET_SIZE.length) < 0.02, `it is ${size.z.toFixed(3)} long`);
    assert.ok(Math.abs(body.max.y - PET_SIZE.loaf) < 0.02, `the loaf is ${body.max.y.toFixed(3)} high`);
    assert.ok(Math.abs(body.max.z + body.min.z) < 0.02, 'centred on where it stands');
  });
});

describe('how the seasons’ pets look', () => {
  /** The rig posed, measured without its tail, a turkey's fan aside. */
  const measured = (kind: PetKind, pose: PetPose): THREE.Box3 => {
    const rig = buildPet(kind);
    posePet(rig, pose, 0, 0);
    rig.root.updateMatrixWorld(true);
    const box = new THREE.Box3();
    const tail = new Set<THREE.Object3D>(rig.tail);
    rig.root.traverse((o) => {
      if (!(o as THREE.Mesh).isMesh || o === rig.hit || !shown(o)) return;
      for (let p: THREE.Object3D | null = o; p; p = p.parent) if (tail.has(p)) return;
      box.expandByObject(o);
    });
    return box;
  };

  for (const kind of ['turkey', 'reindeer', 'owl'] as const) {
    const name = PETS[kind].name;
    it(`${name} is no bigger than Byte: as long in every pose, and as wide and as tall standing about or lying down`, () => {
      for (const pose of POSES) {
        const size = measured(kind, pose).getSize(new THREE.Vector3());
        assert.ok(size.z <= PET_SIZE.length + 0.02, `${pose}: ${size.z.toFixed(3)} long`);
      }
      // Wings out or a leg up, it is in the middle of something; these are how it takes up the floor or a desk.
      for (const pose of ['walk', 'look', 'sit', 'nap', 'loaf'] as const) {
        const box = measured(kind, pose);
        const size = box.getSize(new THREE.Vector3());
        assert.ok(size.x <= PET_SIZE.width + 0.03, `${pose}: ${size.x.toFixed(3)} wide`);
        const high = isAsleep(pose) ? PET_SIZE.loaf : PET_SIZE.stand;
        assert.ok(box.max.y <= high + 0.02, `${pose}: ${box.max.y.toFixed(3)} tall`);
        assert.ok(box.min.y >= -0.001, `${pose}: below the floor`);
      }
      const standing = measured(kind, 'look');
      assert.ok(Math.abs(standing.max.z + standing.min.z) < 0.04, 'centred on where it stands');
    });

    it(`${name} shuts its eyes asleep, and only then`, () => {
      const rig = buildPet(kind);
      for (const pose of POSES) {
        posePet(rig, pose, 1, 0);
        assert.equal(rig.eyesShut.visible, isAsleep(pose), pose);
        assert.equal(rig.eyesOpen.visible, !isAsleep(pose), pose);
      }
    });
  }

  it('gives the turkey a fan of feathers and the birds two legs and two wings', () => {
    const turkey = buildPet('turkey');
    assert.ok(turkey.tail.length >= 5, 'a fan');
    for (const kind of ['turkey', 'owl'] as const) {
      const bird = buildPet(kind);
      assert.equal(bird.legs.length, 2);
      assert.equal(bird.wings?.length, 2);
    }
    assert.equal(buildPet('reindeer').legs.length, 4);
    // The fan opens up to show off, and folds away to roost.
    const spread = (pose: PetPose): number => {
      posePet(turkey, pose, 0, 0);
      return Math.abs((turkey.tail[0] as THREE.Object3D).rotation.z - (turkey.tail.at(-1) as THREE.Object3D).rotation.z);
    };
    assert.ok(spread('look') > 1, 'fanned');
    assert.equal(spread('loaf'), 0);
  });

  it('gives Ruby a red nose that glows', () => {
    const rig = buildPet('reindeer');
    const nose = PETS.reindeer.coat.nose;
    let glows = false;
    rig.neck.traverse((o) => {
      const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined;
      if (m && `#${m.color.getHexString()}` === nose && m.emissive?.getHex()) glows = true;
    });
    assert.ok(glows);
  });

  it('holds every pose of every pet still with reduced motion', () => {
    const transforms = (rig: ReturnType<typeof buildPet>): string => {
      rig.root.updateMatrixWorld(true);
      const out: string[] = [];
      rig.root.traverse((o) => out.push(`${o.visible}:${o.matrixWorld.elements.map((v) => v.toFixed(5)).join(',')}`));
      return out.join('|');
    };
    for (const kind of KINDS) {
      const rig = buildPet(kind);
      for (const pose of POSES) {
        posePet(rig, pose, 0, 0, true);
        const at0 = transforms(rig);
        posePet(rig, pose, 5, 0, true);
        assert.equal(transforms(rig), at0, `${kind} ${pose} moves`);
      }
    }
  });
});
