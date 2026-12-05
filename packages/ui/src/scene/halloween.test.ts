import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { POP_MAX, POP_SWEETS, buildHalloween, costumeFor, hauntedLighting } from './halloween.js';
import { DEFAULT_LOOK } from '@shared';
import type { Walls } from './boxkit.js';
import { WALLS } from './view.js';
import { buildPerson } from './person.js';
import { LIGHTING, type Skin } from './skin.js';

/**
 * What only Halloween does. What every season does (its groups, its bursts,
 * its costumes handed out, Pam's greeting and its light) is in seasons.test.ts.
 */

const SKINS = Object.keys(LIGHTING) as Skin[];

/** Four empty walls in a room, as buildRoom makes them, for the decorations to hang on. */
function wallsIn(room: THREE.Object3D): Walls {
  return Object.fromEntries(
    WALLS.map((w) => {
      const g = new THREE.Group();
      g.name = `wall_${w}`;
      room.add(g);
      return [w, g];
    }),
  ) as Walls;
}

/** Every mesh under a node, which is what a decoration costs the room. */
function meshes(root: THREE.Object3D): THREE.Mesh[] {
  const found: THREE.Mesh[] = [];
  root.traverse((o) => {
    if ((o as THREE.Mesh).isMesh) found.push(o as THREE.Mesh);
  });
  return found;
}

describe('who wears what', () => {
  it('puts Pam in the witch’s hat, wherever she is working', () => {
    assert.equal(costumeFor('pam', true), 'witch');
    assert.equal(costumeFor('anything-else', true), 'witch');
  });

  it('hides the head under a sheet or a gourd, so no hair pokes out of the top', () => {
    for (const costume of ['ghost', 'pumpkin'] as const) {
      const person = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', { ...DEFAULT_LOOK, hair: 'bun', hat: 'wizard' }, null, costume);
      const own = meshes(person.head).filter((m) => m.visible);
      const hidden = meshes(person.head).filter((m) => !m.visible);
      assert.ok(hidden.length > 0, `${costume} left the head showing`);
      assert.ok(own.length > 0, `${costume} built nothing in its place`);
    }
  });

  it('leaves the face showing under a hat or a collar', () => {
    for (const costume of ['witch', 'vampire'] as const) {
      const person = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', undefined, null, costume);
      assert.ok(meshes(person.head).every((m) => m.visible), `${costume} hid the face`);
    }
  });
});

describe('the season’s light', () => {
  it('is darker than the room’s own in every skin', () => {
    for (const skin of SKINS) {
      const own = LIGHTING[skin];
      const haunted = hauntedLighting(skin);
      assert.ok(haunted.sunIntensity < own.sunIntensity, `${skin} sun`);
      assert.ok(haunted.ambientIntensity <= own.ambientIntensity, `${skin} ambient`);
    }
  });
});

describe('the decorations', () => {
  it('string bulbs and spin cobwebs on every wall', () => {
    const room = new THREE.Group();
    const walls = wallsIn(room);
    buildHalloween(room, walls);
    for (const w of WALLS) assert.ok(meshes(walls[w]).length > 20, `nothing hung on the ${w} wall`);
    assert.ok(meshes(room).length > 50, 'built almost nothing');
  });
});

describe('a finished ticket', () => {
  it('never has more sweets in the air than its bursts at once allow', () => {
    const room = new THREE.Group();
    const haunting = buildHalloween(room, wallsIn(room));
    const before = meshes(room).length;
    for (let i = 0; i < 30; i++) haunting.pop(i, 2, 0);
    assert.ok(meshes(room).length - before <= POP_MAX * POP_SWEETS, 'more bursts in the air than the cap allows');
  });
});
