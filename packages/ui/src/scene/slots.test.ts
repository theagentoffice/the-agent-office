import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { OFFICE_BASES, OFFICE_SLOTS, type OfficeManifest, type OfficeSlot, type Part } from '@shared';

// The room draws its textures on canvases. Under node there is no page, so hand it canvases that draw nothing.
const g = globalThis as { document?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
const { buildRoom } = await import('./room.js');
const { buildDesks, buildReception, SPOTS, route, seatPlace, DESK_TOPS } = await import('./desks.js');
const { roomStyle } = await import('./style.js');
const { FLOOR_RECTS, WALL_AREAS, floorBox, wallBox, isFloorSlot, isWallSlot, deskOrigin } = await import('./slots.js');
const { manifestWith } = await import('./test-manifest.js');

/** Half the width of a person walking, plus a little: how wide a path is kept clear. */
const PATH = 0.4;

type Rect = { x0: number; x1: number; z0: number; z1: number; name: string };

/** Everything workers walk: every route between every pair of places they go, as thin rectangles. */
function walked(): Rect[] {
  const rects: Rect[] = [];
  const places = [...Object.values(SPOTS).flat()];
  const desks = buildDesks(new THREE.Group(), 'office').desks;
  for (const d of desks) places.push(seatPlace(d));
  places.push({ x: -7.15, z: 6.0, lane: 6.6, face: Math.PI });
  for (const a of places) {
    for (const b of places) {
      const pts = route(a, b);
      for (let i = 1; i < pts.length; i++) {
        const p = pts[i - 1]!;
        const q = pts[i]!;
        rects.push({ x0: Math.min(p.x, q.x) - PATH, x1: Math.max(p.x, q.x) + PATH, z0: Math.min(p.y, q.y) - PATH, z1: Math.max(p.y, q.y) + PATH, name: 'a walked path' });
      }
    }
  }
  // Where each one stands, a person's width.
  for (const a of places) rects.push({ x0: a.x - PATH, x1: a.x + PATH, z0: a.z - PATH, z1: a.z + PATH, name: 'a place to stand' });
  return rects;
}

/** Overlaps of less than this are touching: a shelf's frame ends a centimetre or two inside its slot's edge. */
const TOL = 0.03;

const overlaps = (a: { x0: number; x1: number; z0: number; z1: number }, b: { x0: number; x1: number; z0: number; z1: number }): boolean =>
  a.x0 < b.x1 - TOL && a.x1 > b.x0 + TOL && a.z0 < b.z1 - TOL && a.z1 > b.z0 + TOL;

/** Meshes a worker or a click depends on, as ground footprints: everything standing in a minimal room that is not a wall piece. */
function standing(world: THREE.Object3D): { name: string; box: THREE.Box3 }[] {
  world.updateMatrixWorld(true);
  const found: { name: string; box: THREE.Box3 }[] = [];
  world.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible) return;
    const b = new THREE.Box3().setFromObject(m);
    // The walls, their trim and the floor's edge run the whole room.
    if (b.max.x - b.min.x > 15 || b.max.z - b.min.z > 15) return;
    if (b.max.y < 0.05) return;
    found.push({ name: `${m.geometry.type} at ${b.min.toArray().map((v) => v.toFixed(2))}…${b.max.toArray().map((v) => v.toFixed(2))}`, box: b });
  });
  return found;
}

const SLOTS = Object.keys(OFFICE_SLOTS) as OfficeSlot[];

describe('slot placement', () => {
  it('has a place for every slot the contract names', () => {
    for (const id of SLOTS) {
      assert.ok(id === 'desk' || isFloorSlot(id) || isWallSlot(id), id);
    }
    assert.equal(Object.keys(FLOOR_RECTS).length + Object.keys(WALL_AREAS).length + 1, SLOTS.length);
  });

  it('is big enough for the largest thing the contract lets in each slot', () => {
    for (const id of Object.keys(FLOOR_RECTS) as (keyof typeof FLOOR_RECTS)[]) {
      const r = FLOOR_RECTS[id];
      const [w, , d] = OFFICE_SLOTS[id].max;
      assert.ok(r.x1 - r.x0 >= w - 1e-9, `${id} is ${r.x1 - r.x0} wide, the contract allows ${w}`);
      assert.ok(r.z1 - r.z0 >= d - 1e-9, `${id} is ${r.z1 - r.z0} deep, the contract allows ${d}`);
    }
  });

  it('keeps the floor slots apart from each other', () => {
    const ids = Object.keys(FLOOR_RECTS) as (keyof typeof FLOOR_RECTS)[];
    for (const a of ids) for (const b of ids) if (a < b) assert.ok(!overlaps({ ...FLOOR_RECTS[a] }, { ...FLOOR_RECTS[b] }), `${a} and ${b}`);
  });

  it('keeps the floor slots inside the room', () => {
    for (const [id, r] of Object.entries(FLOOR_RECTS)) {
      assert.ok(r.x0 >= -10 && r.x1 <= 10 && r.z0 >= -8 && r.z1 <= 12, id);
    }
  });

  for (const base of OFFICE_BASES) {
    describe(`in the ${base} room`, () => {
      const manifest = manifestWith({ base, furnishing: 'minimal', decorations: [] });
      const world = new THREE.Group();
      const style = roomStyle(manifest);
      buildRoom(world, base, true, style);
      const { hitTargets } = buildDesks(world, base, style);
      buildReception(world, base, 'pam', style);
      void hitTargets;
      const things = standing(world);
      const paths = walked();

      it('puts no floor slot on a desk, a fixture, a walked path or a place to stand', () => {
        const problems: string[] = [];
        for (const id of Object.keys(FLOOR_RECTS) as (keyof typeof FLOOR_RECTS)[]) {
          const box = floorBox(id);
          const r = { x0: box.min[0], x1: box.max[0], z0: box.min[2], z1: box.max[2] };
          for (const t of things) {
            if (t.box.min.y >= box.max[1]) continue;
            if (overlaps(r, { x0: t.box.min.x, x1: t.box.max.x, z0: t.box.min.z, z1: t.box.max.z })) problems.push(`${id} overlaps ${t.name}`);
          }
          for (const p of paths) {
            if (overlaps(r, p)) problems.push(`${id} is on ${p.name} (${p.x0.toFixed(2)}…${p.x1.toFixed(2)}, ${p.z0.toFixed(2)}…${p.z1.toFixed(2)})`);
          }
        }
        assert.deepEqual([...new Set(problems)].slice(0, 12), []);
      });

      it('puts no wall slot in front of a fixture on its wall', () => {
        const problems: string[] = [];
        for (const id of Object.keys(WALL_AREAS) as (keyof typeof WALL_AREAS)[]) {
          const box = wallBox(id);
          for (const t of things) {
            const hit =
              t.box.min.x < box.max[0] - TOL && t.box.max.x > box.min[0] + TOL &&
              t.box.min.y < box.max[1] - TOL && t.box.max.y > box.min[1] + TOL &&
              t.box.min.z < box.max[2] - TOL && t.box.max.z > box.min[2] + TOL;
            if (hit) problems.push(`${id} overlaps ${t.name}`);
          }
        }
        assert.deepEqual(problems.slice(0, 12), []);
      });

      it('puts the desk decoration beside the screen, clear of the keyboard and the pod lamp', () => {
        // The decoration's largest box on each desk, against everything on the desk tops.
        const [w, h, d] = OFFICE_SLOTS.desk.max;
        const problems: string[] = [];
        DESK_TOPS.forEach((top, i) => {
          const o = deskOrigin(top, base);
          const box = new THREE.Box3(new THREE.Vector3(o.x - w / 2, o.y + 0.005, o.z - d / 2), new THREE.Vector3(o.x + w / 2, o.y + h, o.z + d / 2));
          for (const t of things) {
            // Only what stands above the desk top; the desks and chairs are below it.
            if (t.box.max.y <= o.y + 0.01) continue;
            if (overlapsStrictly(box, t.box)) problems.push(`desk ${i} overlaps ${t.name}`);
          }
        });
        assert.deepEqual(problems.slice(0, 12), []);
      });
    });
  }
});

function overlapsStrictly(a: THREE.Box3, b: THREE.Box3): boolean {
  return a.min.x < b.max.x - TOL && a.max.x > b.min.x + TOL && a.min.y < b.max.y - TOL && a.max.y > b.min.y + TOL && a.min.z < b.max.z - TOL && a.max.z > b.min.z + TOL;
}

export type { OfficeManifest, Part };
