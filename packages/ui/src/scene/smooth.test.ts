import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { sunPenumbra } from './shading.js';
import { softenSun } from './smooth.js';

/** How the sun has been softened, in metres: how much a shadow's edge blurs for each metre it falls from what casts it, and as far as it goes on blurring. */
function softened(camera: { left: number; right: number; near: number; far: number }): { perMetre: number; reach: number } {
  const sun = new THREE.DirectionalLight();
  Object.assign(sun.shadow.camera, camera);
  softenSun(sun);
  const span = camera.right - camera.left;
  const perMetre = (sunPenumbra.value.x / (camera.far - camera.near)) * span;
  return { perMetre, reach: (sunPenumbra.value.y * span) / perMetre };
}

describe('the smooth style’s sun', () => {
  it('blurs a shadow’s edge in step with how far it falls from what casts it, a few centimetres a metre', () => {
    const { perMetre } = softened({ left: -16, right: 16, near: 1, far: 60 });
    assert.ok(perMetre > 0.01 && perMetre < 0.05, `${perMetre}`);
  });

  it('blurs the same in the room whatever its shadow camera takes in, and stops blurring as far off', () => {
    const office = softened({ left: -16, right: 16, near: 1, far: 60 });
    const wider = softened({ left: -24, right: 24, near: 0.5, far: 90 });
    assert.ok(Math.abs(wider.perMetre - office.perMetre) < 1e-12);
    assert.ok(Math.abs(wider.reach - office.reach) < 1e-9);
    assert.ok(office.reach >= 2, 'the shadow of a desk or a shelf blurs all the way down');
  });
});
