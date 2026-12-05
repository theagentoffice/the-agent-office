import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import type { AgentLook } from '@shared';
import { hashString } from '../state/look.js';
import { buildPerson, pose, type Person } from './person.js';
import { hashId, lookFor, lookIndex } from './looks.js';
import { exampleManifest } from './test-manifest.js';

const manifest = exampleManifest();
const captain = manifest.looks[0] as AgentLook;

const wear = (look: AgentLook): Person => buildPerson(look.shirt, look.hair, look.skin, undefined, null, null, look);
const meshes = (g: THREE.Object3D): THREE.Mesh[] => {
  const out: THREE.Mesh[] = [];
  g.traverse((o) => (o as THREE.Mesh).isMesh && out.push(o as THREE.Mesh));
  return out;
};
const hex = (m: THREE.Mesh): string => (m.material as THREE.MeshLambertMaterial).color.getHexString();

describe('which look a worker wears', () => {
  it('hashes ids the way the rest of the app does', () => {
    for (const id of ['a-ada', 'pam', 'worker-123', '', 'ünï']) assert.equal(hashId(id), hashString(id));
  });

  it('is the same one every time, from the worker’s id', () => {
    for (const id of ['a-ada', 'a-bob', 'a-cy']) {
      assert.equal(lookFor(manifest, id).index, lookFor(manifest, id).index);
      assert.equal(lookFor(manifest, id).look, manifest.looks[hashId(id) % manifest.looks.length]);
    }
  });

  it('gives Pam the first look, whatever her id', () => {
    assert.equal(lookFor(manifest, 'anything', true).index, 0);
    assert.equal(lookFor(manifest, 'anything-else', true).look, manifest.looks[0]);
  });

  it('spreads a crew across the looks', () => {
    const used = new Set(Array.from({ length: 16 }, (_, i) => lookIndex(`a-${i}-worker`, false, manifest.looks.length)));
    assert.equal(used.size, manifest.looks.length);
  });
});

describe('the proportions in office-designer/people.md', () => {
  const bare = wear({ ...captain, hairStyle: 'none', addons: [] });
  bare.root.updateMatrixWorld(true);
  const box = (g: THREE.Object3D): THREE.Box3 => new THREE.Box3().setFromObject(g);
  const r = (n: number): number => Number(n.toFixed(3));

  it('stands 1.49 m to the top of the head, on the floor, facing +z', () => {
    const b = box(bare.root);
    assert.equal(r(b.min.y), -0.01);
    assert.equal(r(b.max.y), 1.49);
    // The eyes are on the +z face of the head.
    const eyes = meshes(bare.head).filter((m) => hex(m) === '1a1a1a');
    assert.ok(eyes.length === 2 && eyes.every((m) => m.position.z > 0.2));
  });

  it('has a head 0.44 by 0.42 by 0.42 centred on 1.28 m, and a torso 0.56 by 0.56 by 0.32 centred on 0.78 m', () => {
    const skin = meshes(bare.head).find((m) => hex(m) === captain.skin.slice(1))!;
    const head = box(skin);
    assert.deepEqual([r(head.max.x - head.min.x), r(head.max.y - head.min.y), r(head.max.z - head.min.z)], [0.44, 0.42, 0.42]);
    assert.equal(r((head.max.y + head.min.y) / 2), 1.28);
    const torso = box(meshes(bare.hips).find((m) => (m.geometry as THREE.BoxGeometry).parameters.width === 0.56 && (m.geometry as THREE.BoxGeometry).parameters.height === 0.56)!);
    assert.deepEqual([r(torso.max.x - torso.min.x), r(torso.max.y - torso.min.y), r(torso.max.z - torso.min.z)], [0.56, 0.56, 0.32]);
    assert.equal(r((torso.max.y + torso.min.y) / 2), 0.78);
  });

  it('hangs an arm 0.54 m from the shoulder and a leg 0.5 m from the hip', () => {
    // Without the mug a worker can hold, which is hidden unless they are at the coffee machine.
    const arm = new THREE.Box3();
    for (const m of meshes(bare.armR)) if (!m.parent || m.parent === bare.armR) arm.union(box(m));
    assert.equal(r(arm.max.y), 1.05);
    assert.equal(r(arm.min.y), 0.48);
    assert.deepEqual([r(arm.min.x), r(arm.max.x)].map((n) => Math.abs(n) < 0.5), [true, true]);
    const leg = box(bare.legR);
    assert.equal(r(leg.max.y), 0.5);
    assert.equal(r(leg.min.y), -0.01);
  });
});

describe('a person in a generated look', () => {
  it('wears the look’s own colours', () => {
    const p = wear({ ...captain, skin: '#112233', shirt: '#445566', pants: '#778899', hair: '#aabbcc', hairStyle: 'crop', outfit: 'tee', addons: [] });
    const colours = (g: THREE.Object3D) => new Set(meshes(g).map(hex));
    assert.ok(colours(p.head).has('112233'), 'skin');
    assert.ok(colours(p.head).has('aabbcc'), 'hair');
    assert.ok(colours(p.hips).has('445566'), 'shirt');
    assert.ok(colours(p.legL).has('778899') && colours(p.legR).has('778899'), 'pants');
  });

  it('has no hair when the style is none', () => {
    const base = { ...captain, hair: '#aabbcc', addons: [] };
    assert.ok(meshes(wear({ ...base, hairStyle: 'crop' }).head).some((m) => hex(m) === 'aabbcc'));
    assert.ok(!meshes(wear({ ...base, hairStyle: 'none' }).head).some((m) => hex(m) === 'aabbcc'));
  });

  it('is dressed in the look’s outfit, and not in the room’s uniform or the worker’s own look', () => {
    const tee = wear({ ...captain, outfit: 'tee', addons: [] });
    const lab = wear({ ...captain, outfit: 'labcoat', addons: [] });
    assert.notEqual(meshes(tee.hips).length, meshes(lab.hips).length);
    // Given a trooper's armour and a costume, the custom look still wins.
    const worn = buildPerson('#ffffff', '#ffffff', '#ffffff', undefined, 'trooper', 'ghost', { ...captain, addons: [] });
    assert.equal(meshes(worn.head).length, meshes(wear({ ...captain, addons: [] }).head).length);
  });

  it('wears each add-on on the limb it names, where the contract measures it from', () => {
    const dot = (at: [number, number, number]) => ({ shape: 'box' as const, size: [0.1, 0.1, 0.1] as [number, number, number], at, color: '#ff00ff' });
    const look: AgentLook = {
      ...captain,
      addons: (['head', 'body', 'armL', 'armR', 'legL', 'legR'] as const).map((anchor) => ({ anchor, parts: [dot([0, 0, 0])] })),
    };
    const p = wear(look);
    p.root.updateMatrixWorld(true);
    const world = (g: THREE.Object3D): THREE.Vector3 => {
      const marked = meshes(g).find((m) => hex(m) === 'ff00ff')!;
      return marked.getWorldPosition(new THREE.Vector3());
    };
    const at = (v: THREE.Vector3) => v.toArray().map((n) => Number(n.toFixed(3)));
    // The head's middle, the middle of the torso, the shoulders and the hips of a figure standing at the origin.
    assert.deepEqual(at(world(p.head)), [0, 1.28, 0]);
    assert.deepEqual(at(world(p.hips.children.find((c) => c !== p.legL && c !== p.legR && c !== p.armL && c !== p.armR && c !== p.head && c.children.some((k) => (k as THREE.Mesh).isMesh && hex(k as THREE.Mesh) === 'ff00ff'))!)), [0, 0.78, 0]);
    assert.deepEqual(at(world(p.armL)), [-0.36, 1.02, 0]);
    assert.deepEqual(at(world(p.armR)), [0.36, 1.02, 0]);
    assert.deepEqual(at(world(p.legL)), [-0.13, 0.5, 0]);
    assert.deepEqual(at(world(p.legR)), [0.13, 0.5, 0]);
  });

  it('moves an add-on with its limb', () => {
    const look: AgentLook = { ...captain, addons: [{ anchor: 'armR', parts: [{ shape: 'box', size: [0.1, 0.1, 0.1], at: [0, -0.5, 0], color: '#ff00ff' }] }] };
    const p = wear(look);
    const marked = meshes(p.armR).find((m) => hex(m) === 'ff00ff')!;
    p.root.updateMatrixWorld(true);
    const down = marked.getWorldPosition(new THREE.Vector3());
    p.armR.rotation.x = Math.PI;
    p.root.updateMatrixWorld(true);
    const up = marked.getWorldPosition(new THREE.Vector3());
    assert.ok(down.y < 1.02 && up.y > 1.02, 'hanging down, then raised over the head');
  });

  it('still reads in all four states: a raised hand when it needs you, hands off the keys when quiet', () => {
    const p = wear(captain);
    const input = { mode: 'sit' as const, t: 1, place: null, thinking: false, mirror: false, reduceMotion: false };
    pose(p, { ...input, look: 'working' });
    const typing = p.armR.rotation.x;
    pose(p, { ...input, look: 'needs' });
    assert.ok(Math.abs(p.armR.rotation.x - Math.PI) < 1e-9, 'a full overhead arm');
    pose(p, { ...input, look: 'review' });
    assert.ok(p.armR.rotation.x > typing, 'looking over a shoulder, arms not at the keys');
    pose(p, { ...input, look: 'quiet' });
    assert.ok(p.armR.rotation.x > typing);
    assert.equal(p.head.rotation.x > 0, true);
  });

  it('animates an add-on’s effect from the pose’s clock, and holds it still with reduced motion', () => {
    const spinner: AgentLook = { ...captain, addons: [{ anchor: 'head', parts: [{ shape: 'cylinder', size: [0.4, 0.05, 0.4], at: [0, 0.3, 0], color: '#00ffff', effect: 'spin' }] }] };
    const input = { mode: 'sit' as const, look: 'working' as const, place: null, thinking: false, mirror: false };
    const p = wear(spinner);
    const blade = meshes(p.head).find((m) => hex(m) === '00ffff')!;
    pose(p, { ...input, t: 0, reduceMotion: false });
    const a = blade.rotation.y;
    pose(p, { ...input, t: 1.5, reduceMotion: false });
    assert.notEqual(blade.rotation.y, a);
    pose(p, { ...input, t: 1.5, reduceMotion: true });
    assert.equal(blade.rotation.y, a);
  });

  it('adds no motion machinery to a figure that has nothing animated', () => {
    assert.equal(wear({ ...captain, addons: [] }).fx, undefined);
    assert.equal(buildPerson('#fff', '#000', '#eee').fx, undefined);
  });
});
