import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import type { Walls } from './boxkit.js';
import { LIGHTING, MONO_PALETTE, PALETTES, type Skin } from './skin.js';
import { seeded, signature } from './test-scene.js';
import { FRAME, ROOM_CENTER, WALLS, camOffset, farWalls, viewHeight, type Wall } from './view.js';

// The room draws its textures on canvases. Under node there is no page, so
// hand it canvases that draw nothing: the shapes are what is under test.
const g = globalThis as { document?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
const { MONO_LOOK, buildRoom } = await import('./room.js');
const { SPOTS } = await import('./desks.js');

const SKINS = Object.keys(LIGHTING) as Skin[];

/** The world-space box round everything under `root`. */
function bounds(root: THREE.Object3D): THREE.Box3 {
  root.updateMatrixWorld(true);
  return new THREE.Box3().setFromObject(root);
}

/** Whether `o` is built into `group`. */
function inside(o: THREE.Object3D, group: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (p === group) return true;
  return false;
}

/** Whether `o` shows, which it only does if everything it is built into shows too. */
function shown(o: THREE.Object3D): boolean {
  for (let p: THREE.Object3D | null = o; p; p = p.parent) if (!p.visible) return false;
  return true;
}

/** The meshes under `root` that show. */
function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh && shown(o)) found.push(o as THREE.Mesh);
  });
  return found;
}

/** What a piece looks like wherever it hangs: the shape, colour and place of each mesh in it. */
function look(piece: THREE.Object3D): string {
  const parts: string[] = [];
  piece.traverse((o) => {
    const mesh = o as THREE.Mesh;
    if (!mesh.isMesh) return;
    const colour = (mesh.material as THREE.MeshStandardMaterial).color?.getHexString();
    const shape = JSON.stringify((mesh.geometry as THREE.BoxGeometry).parameters);
    parts.push(`${mesh.geometry.type}${shape}@${mesh.position.toArray().map((v) => v.toFixed(2))}#${colour}`);
  });
  return parts.join(';');
}

/** What shows on each wall beyond what all four have, such as the wall itself, its trim and its finish. */
function decoration(walls: Walls): Record<Wall, THREE.Mesh[]> {
  const looks = WALLS.map((w) => new Set(walls[w].children.map(look)));
  const everywhere = (piece: THREE.Object3D): boolean => looks.every((l) => l.has(look(piece)));
  return Object.fromEntries(WALLS.map((w) => [w, walls[w].children.filter((c) => !everywhere(c)).flatMap(meshes)])) as Record<Wall, THREE.Mesh[]>;
}

/** The perks that stand against the right wall, which the opening view looks at from behind. */
const OUT_IN_THE_ROOM = ['vending_machine', 'pinball'];

describe('the room', () => {
  for (const skin of SKINS) {
    it(`is square in the ${skin} skin`, () => {
      const world = new THREE.Group();
      buildRoom(world, skin);
      const floor = world.children.find((o) => (o as THREE.Mesh).geometry instanceof THREE.PlaneGeometry) as THREE.Mesh;
      const { width, height } = (floor.geometry as THREE.PlaneGeometry).parameters;
      assert.deepEqual([width, height], [20, 20]);
      assert.equal(floor.position.z, 2);
    });

    it(`builds all four walls in the ${skin} skin, the same length, round the floor`, () => {
      const world = new THREE.Group();
      const { walls } = buildRoom(world, skin);
      const spans = WALLS.map((w) => {
        // The wall itself, with its trim and skirting, is the first thing built into its group.
        const body = walls[w].children[0];
        assert.ok(body, `${w} wall is empty`);
        const b = bounds(body);
        return { w, b, long: Math.max(b.max.x - b.min.x, b.max.z - b.min.z) };
      });
      for (const { w, long } of spans) assert.ok(long > 20 && long < 21.5, `${w} wall is ${long} long`);
      const at = Object.fromEntries(spans.map(({ w, b }) => [w, b]));
      assert.ok(at.back!.max.z <= -7.85 && at.back!.min.z >= -8.5, 'back wall');
      assert.ok(at.front!.min.z >= 11.85 && at.front!.max.z <= 12.5, 'front wall');
      assert.ok(at.left!.max.x <= -9.85 && at.left!.min.x >= -10.5, 'left wall');
      assert.ok(at.right!.min.x >= 9.85 && at.right!.max.x <= 10.5, 'right wall');
    });

    it(`hangs something on every wall in the ${skin} skin, with no perks bought`, () => {
      const world = new THREE.Group();
      const room = buildRoom(world, skin);
      room.setItemVisibility(new Set());
      const on = decoration(room.walls);
      for (const w of WALLS) assert.ok(on[w].length >= 12, `the ${w} wall has only ${on[w].length} pieces on it`);
    });

    it(`furnishes the front of the room in the ${skin} skin, from one side to the other`, () => {
      const world = new THREE.Group();
      const room = buildRoom(world, skin);
      room.setItemVisibility(new Set());
      world.updateMatrixWorld(true);
      const thirds = [0, 0, 0];
      for (const mesh of meshes(world)) {
        if (WALLS.some((w) => inside(mesh, room.walls[w]))) continue;
        const at = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
        if (at.z > 8.3 && at.y < 1.5) thirds[Math.min(2, Math.floor((at.x + 10) / (20 / 3)))]! += 1;
      }
      thirds.forEach((n, i) => assert.ok(n >= 8, `only ${n} pieces across the ${['left', 'middle', 'right'][i]} of the front`));
    });

    it(`builds anything tall against a wall into that wall in the ${skin} skin, so it hides with it`, () => {
      const world = new THREE.Group();
      const room = buildRoom(world, skin);
      world.updateMatrixWorld(true);
      const loose = world.children.filter((c) => !WALLS.some((w) => c === room.walls[w]) && c !== room.backdrop && !OUT_IN_THE_ROOM.includes(c.name));
      for (const mesh of loose.flatMap((c) => {
        const all: THREE.Mesh[] = [];
        c.traverse((o) => (o as THREE.Mesh).isMesh && all.push(o as THREE.Mesh));
        return all;
      })) {
        const b = new THREE.Box3().setFromObject(mesh);
        const againstWall = b.min.x < -9 || b.max.x > 9 || b.min.z < -7 || b.max.z > 11;
        assert.ok(!(againstWall && b.max.y > 1.5), `a ${b.max.y.toFixed(2)} m piece stands against a wall at (${b.getCenter(new THREE.Vector3()).toArray().map((v) => v.toFixed(2))}) but not in it`);
      }
    });

    it(`stands the pinball machine along the right wall in the ${skin} skin, from its player's end to its backbox, with the player clear of it and facing it`, () => {
      const world = new THREE.Group();
      buildRoom(world, skin);
      const machine = world.getObjectByName('pinball') as THREE.Object3D;
      const b = bounds(machine);
      // Long along the right wall, which it stands against.
      assert.ok(b.max.z - b.min.z > 1.6 * (b.max.x - b.min.x), `it is ${(b.max.x - b.min.x).toFixed(2)} across and ${(b.max.z - b.min.z).toFixed(2)} along the wall`);
      assert.ok(b.min.x > 9 && b.max.x < 10, `it stands ${b.min.x.toFixed(2)}…${b.max.x.toFixed(2)} from the middle of the room`);
      // The backbox, the tallest thing in it, is at the back end, away from the front of the room.
      let tallest: THREE.Box3 | null = null;
      for (const mesh of meshes(machine)) {
        const m = new THREE.Box3().setFromObject(mesh);
        if (!tallest || m.max.y > tallest.max.y) tallest = m;
      }
      const backbox = (tallest as THREE.Box3).getCenter(new THREE.Vector3());
      assert.ok(backbox.y > 1.5 && backbox.z < (b.min.z + b.max.z) / 2, `the tallest part is at (${backbox.toArray().map((v) => v.toFixed(2))})`);
      // The player stands beyond the other end, in line with it and a body's half-depth clear of it, looking along it at the backbox.
      const [player] = SPOTS.pinball;
      assert.ok(player);
      assert.ok(player.x > b.min.x && player.x < b.max.x, `the player is at x ${player.x}`);
      assert.ok(player.z - 0.2 > b.max.z, `the player at z ${player.z} stands in the machine, which ends at ${b.max.z.toFixed(2)}`);
      const facing = new THREE.Vector2(Math.sin(player.face), Math.cos(player.face));
      const toBackbox = new THREE.Vector2(backbox.x - player.x, backbox.z - player.z).normalize();
      assert.ok(facing.dot(toBackbox) > 0.99, 'the player faces the backbox');
      // Close enough to reach the flipper buttons, which are no more than an arm's length from the player.
      assert.ok(player.z - b.max.z < 0.4, `the player stands ${(player.z - b.max.z).toFixed(2)} from the machine`);
    });

    it(`builds what is mounted on a wall, and the coffee and game perks, into their wall in the ${skin} skin`, () => {
      const world = new THREE.Group();
      const room = buildRoom(world, skin);
      const kind = (k: string): THREE.Object3D => room.hitTargets.find((o) => o.userData.kind === k) as THREE.Object3D;
      const named = (n: string): THREE.Object3D => world.getObjectByName(n) as THREE.Object3D;
      assert.ok(inside(room.boardMesh, room.walls.back), 'the ticket board is on the back wall');
      assert.ok(inside(room.trophyGroup, room.walls.back), 'the trophies are against the back wall');
      assert.ok(inside(kind('hire'), room.walls.left), 'the door is in the left wall');
      assert.ok(inside(named('coffee_machine'), room.walls.left), 'the coffee stands against the left wall');
      assert.ok(inside(named('game_console'), room.walls.left), 'the game stands against the left wall');
    });

    it(`fits the whole room in the opening view from every corner, at any window shape, in the ${skin} skin`, () => {
      const world = new THREE.Group();
      const room = buildRoom(world, skin);
      if (room.backdrop) room.backdrop.visible = false;
      const target = new THREE.Vector3(ROOM_CENTER.x, FRAME.lookAt, ROOM_CENTER.z);
      for (let turn = 0; turn < 4; turn++) {
        for (const w of WALLS) room.walls[w].visible = farWalls(turn).includes(w);
        world.updateMatrixWorld(true);
        const corners = meshes(world).flatMap((mesh) => {
          const b = new THREE.Box3().setFromObject(mesh);
          return [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? b.max.x : b.min.x, i & 2 ? b.max.y : b.min.y, i & 4 ? b.max.z : b.min.z));
        });
        for (const aspect of [0.6, 1, 1.6, 16 / 9, 2.4]) {
          const h = viewHeight(aspect, 1);
          const cam = new THREE.OrthographicCamera((-h * aspect) / 2, (h * aspect) / 2, h / 2, -h / 2, 0.1, 200);
          const off = camOffset(turn);
          cam.position.set(target.x + off.x, target.y + off.y, target.z + off.z);
          cam.lookAt(target);
          cam.updateMatrixWorld();
          let fill = 0;
          for (const p of corners) {
            const { x, y } = p.clone().project(cam);
            assert.ok(Math.abs(x) <= 1 && Math.abs(y) <= 1, `turn ${turn}, ${aspect.toFixed(2)} wide: (${p.toArray().map((v) => v.toFixed(2))}) is off the screen`);
            fill = Math.max(fill, Math.abs(x), Math.abs(y));
          }
          assert.ok(fill > 0.85, `turn ${turn}, ${aspect.toFixed(2)} wide: the room fills only ${fill.toFixed(2)} of the view`);
        }
      }
    });
  }
});

describe('the Manga room', () => {
  const colours = (root: THREE.Object3D): Set<string> =>
    new Set(meshes(root).map((m) => (m.material as THREE.MeshStandardMaterial).color?.getHexString()));

  it('is the office, with its own pale walls and its own floor, and nothing else changed', () => {
    // Built from the same seed, so the books on the shelves come out the same in both.
    const office = new THREE.Group();
    const plain = seeded(() => buildRoom(office, 'office'));
    const mono = new THREE.Group();
    const laid: string[] = [];
    const room = seeded(() => buildRoom(mono, 'office', true, undefined, { ...MONO_LOOK, floor: (scene) => (laid.push('mono'), MONO_LOOK.floor(scene)) }));
    assert.deepEqual(laid, ['mono'], 'it lays its own floor, once');
    const wall = (r: typeof room) => colours(r.walls.back.children[0]!);
    assert.ok(wall(room).has(MONO_PALETTE.wall.slice(1)), 'its walls are pale');
    assert.ok(!wall(room).has(PALETTES.office.wall.slice(1)), 'not the office indigo');
    assert.ok(wall(plain).has(PALETTES.office.wall.slice(1)), 'the office keeps its own');

    // Apart from the floor, and with the walls' own colours put back, it is the office piece for piece.
    const floor = (m: THREE.Mesh): boolean => m.getWorldPosition(new THREE.Vector3()).y < 0.05;
    const own = (['wall', 'trim', 'skirt'] as const).map((k) => [MONO_PALETTE[k], PALETTES.office[k]].map((c) => `|${c.slice(1)}|`) as [string, string]);
    const asOffice = (piece: string): string => own.reduce((s, [mine, its]) => s.replace(mine, its), piece);
    const pieces = signature(mono, floor);
    assert.ok(pieces.length > 500, 'the room has things in it');
    assert.deepEqual(pieces.map(asOffice), signature(office, floor), 'the same office, piece for piece');
  });
});
