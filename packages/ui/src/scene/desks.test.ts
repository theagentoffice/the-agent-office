import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { DESK_TOPS, besidePlace, buildDesks, seatPlace } from './desks.js';
import { PALETTES, type Skin } from './skin.js';

describe('the desk tops anything standing on a desk is placed from', () => {
  for (const skin of Object.keys(PALETTES) as Skin[]) {
    it(`are where the ${skin} room really puts its desks`, () => {
      const { hitTargets } = buildDesks(new THREE.Group(), skin);
      assert.equal(hitTargets.length, DESK_TOPS.length);
      DESK_TOPS.forEach((top, i) => {
        const real = hitTargets[i] as THREE.Mesh;
        assert.ok(Math.abs(real.position.x - top.x) < 1e-9, `desk ${i} x`);
        assert.ok(Math.abs(real.position.z - top.z) < 1e-9, `desk ${i} z`);
      });
    });
  }
});

describe('where a reviewer stands', () => {
  for (const skin of Object.keys(PALETTES) as Skin[]) {
    it(`is at the worker's shoulder in the ${skin} room, clear of every seat`, () => {
      const { desks } = buildDesks(new THREE.Group(), skin);
      for (const desk of desks) {
        const seat = seatPlace(desk);
        const spot = besidePlace(desk);
        assert.equal(spot.lane, seat.lane);
        assert.equal(spot.face, seat.face);
        assert.ok(Math.hypot(spot.x - seat.x, spot.z - seat.z) < 1, 'close to the seat');

        // Behind the chair: further from the desk the sitter faces than the seat is.
        const front = { x: seat.x + Math.sin(seat.face), z: seat.z + Math.cos(seat.face) };
        assert.ok(Math.hypot(spot.x - front.x, spot.z - front.z) > Math.hypot(seat.x - front.x, seat.z - front.z));

        for (const other of desks) {
          assert.ok(Math.hypot(spot.x - other.x, spot.z - other.z) > 0.5, 'not standing on a seat');
        }
      }
    });
  }
});

describe('where a reviewer and three helpers stand at one desk', () => {
  for (const skin of Object.keys(PALETTES) as Skin[]) {
    it(`gives each its own spot behind the chair in the ${skin} room, clear of every seat`, () => {
      const { desks } = buildDesks(new THREE.Group(), skin);
      for (const desk of desks) {
        const seat = seatPlace(desk);
        const front = { x: seat.x + Math.sin(seat.face), z: seat.z + Math.cos(seat.face) };
        const spots = [0, 1, 2, 3].map((slot) => besidePlace(desk, slot));
        assert.deepEqual(besidePlace(desk, 0), besidePlace(desk), 'slot 0 is the reviewer’s spot');
        spots.forEach((spot, i) => {
          assert.equal(spot.lane, seat.lane);
          assert.ok(Math.hypot(spot.x - seat.x, spot.z - seat.z) < 1.4, `slot ${i} close to the seat`);
          assert.ok(Math.hypot(spot.x - front.x, spot.z - front.z) > Math.hypot(seat.x - front.x, seat.z - front.z), `slot ${i} behind the chair`);
          for (const other of desks) assert.ok(Math.hypot(spot.x - other.x, spot.z - other.z) > 0.5, `slot ${i} not on a seat`);
          for (const next of spots.slice(i + 1)) assert.ok(Math.hypot(spot.x - next.x, spot.z - next.z) >= 0.6, `slot ${i} apart from the others`);
        });
      }
    });
  }
});
