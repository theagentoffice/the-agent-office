import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { FRAME, ROOM_CENTER, WALLS, azimuth, camOffset, farWalls, mirrored, panAxes, viewHeight, wrapTurn, type Wall } from './view.js';

const close = (a: number, b: number, what: string): void => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} is not ${b}`);

/** Walls that meet at a corner, in either order. */
const ADJACENT = new Set(['back|left', 'left|front', 'front|right', 'right|back'].flatMap((p) => [p, p.split('|').reverse().join('|')]));

describe('turning the view', () => {
  it('starts from the corner the office has always used', () => {
    assert.deepEqual(camOffset(0), { x: 20, y: 17, z: 20 });
  });

  it('turns a quarter of the way round per step and comes back after four, either way', () => {
    for (const dir of [1, -1]) {
      const seen = new Set<string>();
      for (let k = 0; k <= 4; k++) {
        const c = camOffset(k * dir);
        close(Math.hypot(c.x, c.z), Math.hypot(20, 20), 'distance from the middle');
        close(c.y, 17, 'height');
        seen.add(`${Math.round(c.x)},${Math.round(c.z)}`);
        if (k > 0) {
          const p = camOffset((k - 1) * dir);
          close(p.x * c.x + p.z * c.z, 0, 'a quarter turn');
        }
      }
      const end = camOffset(4 * dir);
      close(end.x, 20, 'back at the start x');
      close(end.z, 20, 'back at the start z');
      assert.equal(seen.size, 4, 'all four corners reached');
      assert.equal(wrapTurn(4 * dir), 0);
    }
  });

  it('shows exactly two walls, meeting at the corner opposite the camera', () => {
    for (let t = -4; t <= 4; t++) {
      const far = farWalls(t);
      assert.equal(far.length, 2, `turn ${t}`);
      assert.ok(ADJACENT.has(far.join('|')), `turn ${t}: ${far.join(' and ')} do not meet`);
      // Each far wall is on the far side of the middle from the camera.
      const c = camOffset(t);
      const side: Record<Wall, [number, number]> = { back: [0, -1], left: [-1, 0], front: [0, 1], right: [1, 0] };
      for (const w of far) assert.ok(side[w][0] * c.x + side[w][1] * c.z < 0, `turn ${t}: ${w} faces the camera`);
    }
    assert.deepEqual(farWalls(0), ['back', 'left']);
    assert.deepEqual(farWalls(2), ['front', 'right']);
    assert.deepEqual(new Set(WALLS.flatMap((_, t) => farWalls(t))).size, 4);
  });

  it('switches walls at the nearest quarter while easing between two', () => {
    assert.deepEqual(farWalls(0.4), farWalls(0));
    assert.deepEqual(farWalls(0.6), farWalls(1));
  });

  it('mirrors figures the way the office always did from the first corner', () => {
    for (let ry = -Math.PI; ry <= Math.PI; ry += 0.1) {
      assert.equal(mirrored(ry, 0), Math.cos(ry) - Math.sin(ry) < 0, `ry ${ry}`);
    }
  });

  it('mirrors a figure the same however far the whole room has turned', () => {
    for (let t = 0; t < 4; t++) {
      for (let ry = -3; ry <= 3; ry += 0.25) assert.equal(mirrored(ry + azimuth(t), azimuth(t)), mirrored(ry, 0), `turn ${t}, ry ${ry}`);
    }
  });

  it('pans along the screen: right is across it, forward is up it and into the room', () => {
    for (let t = 0; t < 4; t++) {
      const c = camOffset(t);
      const cam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 200);
      cam.position.set(ROOM_CENTER.x + c.x, c.y, ROOM_CENTER.z + c.z);
      cam.lookAt(ROOM_CENTER.x, 0, ROOM_CENTER.z);
      cam.updateMatrixWorld();
      const screenRight = new THREE.Vector3(1, 0, 0).transformDirection(cam.matrixWorld);
      const screenUp = new THREE.Vector3(0, 1, 0).transformDirection(cam.matrixWorld);
      const { right, forward } = panAxes(t);
      close(right.x * screenRight.x + right.z * screenRight.z, 1, `turn ${t} right`);
      // Up the screen, flattened onto the floor.
      const up = new THREE.Vector2(screenUp.x, screenUp.z).normalize();
      close(forward.x * up.x + forward.z * up.y, 1, `turn ${t} forward`);
    }
  });
});

describe('framing the room', () => {
  it('takes in the whole frame at zoom 1 however wide the window is, with no more to spare than it must', () => {
    for (const aspect of [0.5, 1, FRAME.across / FRAME.up, 1.6, 16 / 9, 2.5]) {
      const h = viewHeight(aspect, 1);
      assert.ok(h >= FRAME.up - 1e-9 && h * aspect >= FRAME.across - 1e-9, `${aspect} wide: the frame is cut off`);
      assert.ok(Math.abs(h - FRAME.up) < 1e-9 || Math.abs(h * aspect - FRAME.across) < 1e-9, `${aspect} wide: room to spare both ways`);
    }
  });

  it('zooms in by shrinking the view', () => {
    for (const zoom of [0.85, 1.2, 2, 3.8]) close(viewHeight(1.6, zoom), viewHeight(1.6, 1) / zoom, `zoom ${zoom}`);
  });
});
