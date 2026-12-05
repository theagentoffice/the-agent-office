import assert from 'node:assert/strict';
import { afterEach, describe, it } from 'node:test';
import * as THREE from 'three';
import { OFFICE_BASES, OFFICE_SLOTS, type Decoration, type OfficeManifest, type OfficeSlot, type Part } from '@shared';

// The room draws its textures on canvases. Under node there is no page, so hand it canvases that draw nothing.
const g = globalThis as { document?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
const { buildRoom } = await import('./room.js');
const { buildDesks, buildReception, DESK_TOPS } = await import('./desks.js');
const { roomStyle } = await import('./style.js');
const { WALL_AREAS, FLOOR_RECTS, floorBox, wallBox, deskOrigin } = await import('./slots.js');
const { clearBoxes, replacesFront } = await import('./decor.js');
const { particleCount, particles } = await import('./particles.js');
const { disposeRoom } = await import('./boxkit.js');
const { exampleManifest, manifestWith } = await import('./test-manifest.js');
const { seeded, signature } = await import('./test-scene.js');
const { LIGHTING, PALETTES } = await import('./skin.js');

const box = (size: [number, number, number], at: [number, number, number], color = '#c0a060', effect?: Part['effect']): Part => ({ shape: 'box', size, at, color, ...(effect ? { effect } : {}) });

/** A one-block decoration small enough for every slot. */
function block(slot: OfficeSlot, effect?: Part['effect']): Decoration {
  const [w, h, d] = OFFICE_SLOTS[slot].max;
  const kind = OFFICE_SLOTS[slot].kind;
  const size: [number, number, number] = [Math.min(w, 0.5), Math.min(h, 0.5), Math.min(d, 0.2)];
  const at: [number, number, number] = kind === 'wall' ? [0, 0, size[2] / 2] : [0, size[1] / 2, 0];
  return { slot, name: `block in ${slot}`, parts: [box(size, at, '#c0a060', effect)] };
}

const ALL_SLOTS = Object.keys(OFFICE_SLOTS) as OfficeSlot[];
const built: THREE.Object3D[] = [];
afterEach(() => {
  for (const w of built.splice(0)) disposeRoom(w);
});

function build(manifest: OfficeManifest, reduceMotion = false) {
  const world = new THREE.Group();
  built.push(world);
  const style = roomStyle(manifest, { reduceMotion });
  const room = seeded(() => buildRoom(world, manifest.base, true, style));
  buildDesks(world, manifest.base, style);
  buildReception(world, manifest.base, 'pam', style);
  return { world, room, style };
}

describe('the designer’s example office', () => {
  for (const base of OFFICE_BASES) {
    for (const furnishing of ['full', 'minimal'] as const) {
      it(`builds in the ${base} room, ${furnishing}ly furnished`, () => {
        const { world, room } = build(manifestWith({ base, furnishing }));
        room.tick(1, { rack: false, game: false, coffee: false, door: false, pinball: false }, 0.016);
        const names: string[] = [];
        world.traverse((o) => o.name.startsWith('decor_') && names.push(o.name));
        for (const slot of ['back-left-corner', 'front-centre', 'right-wall', 'back-wall-high']) assert.ok(names.includes(`decor_${slot}`), slot);
        assert.equal(names.filter((n) => n.startsWith('decor_desk_')).length, 16);
      });
    }
  }
});

describe('decorations', () => {
  it('go into the wall group of the wall their slot is on, so they hide with it', () => {
    for (const slot of Object.keys(WALL_AREAS) as (keyof typeof WALL_AREAS)[]) {
      const { world, room } = build(manifestWith({ decorations: [block(slot)] }));
      const found = world.getObjectByName(`decor_${slot}`);
      assert.ok(found, slot);
      const wall = WALL_AREAS[slot].wall;
      let inWall = false;
      for (let p: THREE.Object3D | null = found; p; p = p.parent) if (p === room.walls[wall]) inWall = true;
      assert.ok(inWall, `${slot} is not in the ${wall} wall`);
      for (const other of ['back', 'left', 'right', 'front'] as const) {
        if (other === wall) continue;
        let inOther = false;
        for (let p: THREE.Object3D | null = found; p; p = p.parent) if (p === room.walls[other]) inOther = true;
        assert.ok(!inOther, `${slot} is also in the ${other} wall`);
      }
    }
  });

  it('puts a wall decoration on its wall’s face with its +z into the room', () => {
    for (const slot of Object.keys(WALL_AREAS) as (keyof typeof WALL_AREAS)[]) {
      const { world } = build(manifestWith({ decorations: [block(slot)] }));
      const found = world.getObjectByName(`decor_${slot}`) as THREE.Group;
      world.updateMatrixWorld(true);
      const face = new THREE.Vector3();
      found.getWorldPosition(face);
      const into = new THREE.Vector3(0, 0, 1).transformDirection(found.matrixWorld);
      const wall = WALL_AREAS[slot].wall;
      const want = { back: [0, -1], front: [0, 1], left: [-1, 0], right: [1, 0] }[wall];
      // The face is on the wall, and +z points away from it, into the room.
      assert.ok(Math.abs(wall === 'back' ? face.z + 8 : wall === 'front' ? face.z - 12 : wall === 'left' ? face.x + 10 : face.x - 10) < 1e-6, `${slot} is not on its wall`);
      assert.ok(into.x * -want![0]! + into.z * -want![1]! > 0.999, `${slot} does not face into the room`);
      // And its middle is where the slot says, along the wall.
      const box = wallBox(slot);
      const along = wall === 'back' || wall === 'front' ? face.x : face.z;
      const lo = wall === 'back' || wall === 'front' ? box.min[0] : box.min[2];
      const hi = wall === 'back' || wall === 'front' ? box.max[0] : box.max[2];
      assert.ok(Math.abs(along - (lo + hi) / 2) < 1e-6, `${slot} is not centred on its area`);
      assert.ok(Math.abs(face.y - (box.min[1] + box.max[1]) / 2) < 1e-6, `${slot} is not at the area's height`);
    }
  });

  it('stand in the middle of their floor slot', () => {
    for (const slot of Object.keys(FLOOR_RECTS) as (keyof typeof FLOOR_RECTS)[]) {
      const { world } = build(manifestWith({ decorations: [block(slot)] }));
      const found = world.getObjectByName(`decor_${slot}`) as THREE.Group;
      const b = floorBox(slot);
      assert.ok(Math.abs(found.position.x - (b.min[0] + b.max[0]) / 2) < 1e-9 && Math.abs(found.position.z - (b.min[2] + b.max[2]) / 2) < 1e-9, slot);
      assert.equal(found.position.y, 0);
    }
  });

  it('are repeated on all sixteen desks, one to a desk, each on its desk top', () => {
    for (const base of OFFICE_BASES) {
      const { world } = build(manifestWith({ base, decorations: [block('desk')] }));
      const groups: THREE.Object3D[] = [];
      world.traverse((o) => o.name.startsWith('decor_desk_') && groups.push(o));
      assert.equal(groups.length, 16);
      groups.forEach((gr, i) => {
        const top = DESK_TOPS[i]!;
        const o = deskOrigin(top, base);
        assert.deepEqual([gr.position.x, gr.position.y, gr.position.z], [o.x, o.y, o.z]);
        // Beside the screen, not over it: on the side of the desk away from the pod's middle, within the desk's width.
        assert.ok(Math.abs(o.x - top.x) <= 0.75 && Math.sign(o.x - top.x) === top.outer, `${base} desk ${i}`);
      });
    }
  });

  it('turn the desk decoration to face whoever sits at the desk', () => {
    const { world } = build(manifestWith({ decorations: [block('desk')] }));
    const first = world.getObjectByName('decor_desk_0') as THREE.Group;
    world.updateMatrixWorld(true);
    const facing = new THREE.Vector3(0, 0, 1).transformDirection(first.matrixWorld);
    // Desk 0 is on the back side of its pod (side -1): the sitter is at lower z.
    assert.ok(facing.z < -0.99);
  });

  it('drops the base room’s clutter from where one goes, and no fixture with it', () => {
    // Every slot taken in a fully furnished room: nothing of the base's is left standing in any slot's box.
    for (const base of OFFICE_BASES) {
      const { world, room } = build(manifestWith({ base, furnishing: 'full', decorations: ALL_SLOTS.map((s) => block(s)) }));
      world.updateMatrixWorld(true);
      const b = new THREE.Box3();
      const problems: string[] = [];
      world.traverse((o) => {
        const m = o as THREE.Mesh;
        if (!m.isMesh || o.parent?.name.startsWith('decor_') || m.userData.kind) return;
        b.setFromObject(m);
        if (b.max.x - b.min.x > 15 || b.max.z - b.min.z > 15) return;
        for (const slot of Object.keys(FLOOR_RECTS) as (keyof typeof FLOOR_RECTS)[]) {
          const box = floorBox(slot);
          if (b.min.x < box.max[0] - 0.03 && b.max.x > box.min[0] + 0.03 && b.min.y < box.max[1] && b.max.y > 0 && b.min.z < box.max[2] - 0.03 && b.max.z > box.min[2] + 0.03) {
            problems.push(`${base}: ${slot} still has a ${m.geometry.type} at ${b.min.toArray().map((v) => v.toFixed(2))}`);
          }
        }
      });
      assert.deepEqual(problems.slice(0, 5), []);
      // The fixtures workers click are all still in the room.
      for (const hit of room.hitTargets) {
        let attached = false;
        for (let p: THREE.Object3D | null = hit; p; p = p.parent) if (p === world) attached = true;
        assert.ok(attached, `${base}: a clickable fixture was cleared`);
      }
    }
  });

  it('clears only what is in the box it is given', () => {
    const world = new THREE.Group();
    const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    a.position.set(0, 0.5, 0);
    const b = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1));
    b.position.set(5, 0.5, 0);
    world.add(a, b);
    assert.equal(clearBoxes(world, [{ min: [-1, 0, -1], max: [1, 3, 1] }]), 1);
    assert.equal(world.children.length, 1);
    assert.equal(world.children[0], b);
  });

  it('makes the base’s front dressing give way only to a decoration on the near side', () => {
    assert.equal(replacesFront({ decorations: [block('back-wall-high')] }), false);
    assert.equal(replacesFront({ decorations: [block('desk'), block('back-left-corner')] }), false);
    assert.equal(replacesFront({ decorations: [block('front-centre')] }), true);
    assert.equal(replacesFront({ decorations: [block('right-wall')] }), true);
  });

  it('give a glowing part an emissive material and a still one none', () => {
    const { world } = build(manifestWith({ decorations: [{ slot: 'front-centre', name: 'lamp', parts: [box([0.2, 0.2, 0.2], [0, 0.1, 0], '#ff0000', 'glow'), box([0.2, 0.2, 0.2], [0.5, 0.1, 0], '#00ff00')] }] }));
    const [lit, plain] = (world.getObjectByName('decor_front-centre') as THREE.Group).children as THREE.Mesh[];
    assert.ok((lit!.material as THREE.MeshLambertMaterial).emissiveIntensity > 0);
    assert.equal((plain!.material as THREE.MeshLambertMaterial).emissive.getHex(), 0);
  });

  it('animate the way their effect says, and hold still with reduced motion', () => {
    const parts: Part[] = [
      box([0.2, 0.2, 0.2], [0, 0.5, 0], '#ff0000', 'float'),
      { shape: 'cylinder', size: [0.4, 0.1, 0.4], at: [1, 0.5, 0], color: '#00ff00', effect: 'spin' },
      box([0.2, 0.2, 0.2], [2, 0.5, 0], '#ffff00', 'flicker'),
      box([0.2, 0.2, 0.2], [-1, 0.5, 0], '#ff00ff', 'pulse'),
    ];
    const m = manifestWith({ decorations: [{ slot: 'front-centre', name: 'things', parts }] });
    for (const reduce of [false, true]) {
      const { world, room } = build(m, reduce);
      const [float, spin, flicker, pulse] = (world.getObjectByName('decor_front-centre') as THREE.Group).children as THREE.Mesh[];
      const before = { y: float!.position.y, r: spin!.rotation.y, e1: (flicker!.material as THREE.MeshLambertMaterial).emissiveIntensity, e2: (pulse!.material as THREE.MeshLambertMaterial).emissiveIntensity };
      room.tick(1.3, { rack: false, game: false, coffee: false, door: false, pinball: false }, 0.016);
      const after = { y: float!.position.y, r: spin!.rotation.y, e1: (flicker!.material as THREE.MeshLambertMaterial).emissiveIntensity, e2: (pulse!.material as THREE.MeshLambertMaterial).emissiveIntensity };
      if (reduce) assert.deepEqual(after, before, 'reduced motion');
      else {
        assert.notEqual(after.y, before.y);
        assert.notEqual(after.r, before.r);
        assert.notEqual(after.e1, before.e1);
        assert.notEqual(after.e2, before.e2);
      }
    }
  });

  it('draws round parts as round geometry, shared between parts', () => {
    const { world } = build(manifestWith({ decorations: [{ slot: 'front-centre', name: 'balls', parts: [
      { shape: 'sphere', size: [0.4, 0.4, 0.4], at: [0, 0.2, 0], color: '#ffffff' },
      { shape: 'sphere', size: [0.2, 0.2, 0.2], at: [1, 0.1, 0], color: '#ffffff' },
      { shape: 'cone', size: [0.3, 0.5, 0.3], at: [-1, 0.25, 0], color: '#ffffff' },
    ] }] }));
    const [a, b, c] = (world.getObjectByName('decor_front-centre') as THREE.Group).children as THREE.Mesh[];
    assert.equal(a!.geometry, b!.geometry);
    assert.equal(a!.geometry.type, 'SphereGeometry');
    assert.notEqual(a!.geometry, c!.geometry);
    assert.deepEqual(b!.scale.toArray(), [0.2, 0.2, 0.2]);
  });
});

describe('a generated office’s style', () => {
  it('merges its palette over the base’s and replaces the base’s lighting', () => {
    const m = exampleManifest();
    const style = roomStyle(m);
    assert.equal(style.palette.wall, m.palette.wall);
    assert.equal(style.palette.rackBody, PALETTES[m.base].rackBody);
    assert.equal(style.palette.leds, PALETTES[m.base].leds);
    assert.equal(style.lighting.sunIntensity, m.lighting.sunIntensity);
    assert.equal(style.lighting.clear, 0x1a0f0a);
    assert.notEqual(style.lighting.clear, LIGHTING[m.base].clear);
  });

  it('colours the walls and the desks’ idle screens from the palette', () => {
    const { world } = build(manifestWith({ palette: { wall: '#123456', screenOff: '#abcdef' } }));
    const colours = new Set<string>();
    world.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) colours.add((m.material as THREE.MeshLambertMaterial).color?.getHexString());
    });
    assert.ok(colours.has('123456'));
    assert.ok(colours.has('abcdef'));
  });

  it('keeps the base’s clutter when fully furnished and drops it when minimal, keeping the shelves', () => {
    const count = (furnishing: 'full' | 'minimal', base: (typeof OFFICE_BASES)[number]): number => {
      const { world } = build(manifestWith({ base, furnishing, decorations: [] }));
      return signature(world).length;
    };
    for (const base of OFFICE_BASES) assert.ok(count('minimal', base) < count('full', base), base);
  });
});

describe('the built-in rooms', () => {
  // A user office that keeps the base's own palette, lighting and every piece of furniture draws the built-in room:
  // the style threads through the builders and changes nothing else. Compared apart from the floor, whose pattern is the manifest's.
  const lowFloor = (m: THREE.Mesh): boolean => {
    const p = new THREE.Vector3();
    m.getWorldPosition(p);
    // The floor and its edge, whose pattern is the manifest's.
    return p.y < 0.05;
  };

  for (const base of OFFICE_BASES) {
    it(`draw the ${base} room as they always have when the style is the base’s own`, () => {
      const m = manifestWith({ base, furnishing: 'full', decorations: [], palette: {}, particles: { kind: 'none', color: '#ffffff', density: 0 } });
      const style = roomStyle(m);
      const plain = new THREE.Group();
      seeded(() => buildRoom(plain, base));
      buildDesks(plain, base);
      buildReception(plain, base, 'pam');
      built.push(plain);

      const styled = new THREE.Group();
      seeded(() => buildRoom(styled, base, true, style));
      buildDesks(styled, base, style);
      buildReception(styled, base, 'pam', style);
      built.push(styled);

      const a = signature(plain, lowFloor);
      const b = signature(styled, lowFloor);
      // The particles and decorations are the style's own: with none, there are none.
      assert.ok(a.length > 500, 'the room has things in it');
      assert.deepEqual(b, a);
    });
  }

  it('make no particles and no decoration groups when drawn plainly', () => {
    const world = new THREE.Group();
    built.push(world);
    buildRoom(world, 'office');
    let found = 0;
    world.traverse((o) => {
      if (o.name.startsWith('decor_') || o.name === 'particles') found++;
    });
    assert.equal(found, 0);
  });
});

describe('particles', () => {
  it('are a modest few dozen to a couple of hundred points, by density', () => {
    assert.equal(particleCount(0), 0);
    assert.ok(particleCount(0.01) >= 16 && particleCount(0.01) < 30);
    assert.ok(particleCount(1) <= 250);
    assert.ok(particleCount(0.5) > particleCount(0.2));
  });

  it('stay inside the room as time goes on', () => {
    for (const kind of ['snow', 'embers', 'bubbles', 'dust', 'leaves', 'sparkles'] as const) {
      const style = roomStyle(manifestWith({ particles: { kind, color: '#ffffff', density: 1 } }));
      const p = particles(style)!;
      assert.ok(p, kind);
      for (const t of [0, 3.3, 40, 1000.7]) {
        p.tick(t);
        const pos = p.points.geometry.attributes.position!.array as Float32Array;
        for (let i = 0; i < pos.length; i += 3) {
          assert.ok(pos[i]! > -10 && pos[i]! < 10, `${kind} x ${pos[i]}`);
          assert.ok(pos[i + 1]! >= 0 && pos[i + 1]! < 5.2, `${kind} y ${pos[i + 1]}`);
          assert.ok(pos[i + 2]! > -8 && pos[i + 2]! < 12, `${kind} z ${pos[i + 2]}`);
        }
      }
    }
  });

  it('are none at all with reduced motion, with density 0 or of kind none', () => {
    const base = { kind: 'snow' as const, color: '#ffffff', density: 1 };
    assert.equal(particles(roomStyle(manifestWith({ particles: base }), { reduceMotion: true })), null);
    assert.equal(particles(roomStyle(manifestWith({ particles: { ...base, density: 0 } }))), null);
    assert.equal(particles(roomStyle(manifestWith({ particles: { ...base, kind: 'none' } }))), null);
    assert.ok(particles(roomStyle(manifestWith({ particles: base }))));
  });

  it('are in the room, for the example office, and gone with it', () => {
    const { world } = build(exampleManifest());
    assert.ok(world.getObjectByName('particles'));
  });
});
