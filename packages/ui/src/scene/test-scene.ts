import { mock } from 'node:test';
import * as THREE from 'three';

/**
 * For tests only: runs `run` with a deterministic Math.random for the room's own use, so the shelves' books and the plants'
 * leaves come out the same. Three draws its object ids from Math.random too, which would knock the sequence
 * out of step whenever one build makes an object another does not, so those calls are let through.
 * The time stands still too, so a wall clock's hands are where they were in the last build, a second earlier.
 */
export function seeded<T>(run: () => T): T {
  const real = Math.random;
  let s = 12345;
  Math.random = () => {
    if (/three\.module\.js/.test(new Error().stack ?? '')) return real();
    return (s = (Math.imul(s, 1664525) + 1013904223) >>> 0) / 4294967296;
  };
  mock.timers.enable({ apis: ['Date'], now: new Date(2026, 0, 5, 10, 10, 30) });
  try {
    return run();
  } finally {
    Math.random = real;
    mock.timers.reset();
  }
}

/**
 * For tests only: what each mesh in `root` looks like and where it is: shape, place, turn, size and colour.
 * A box is known by how big it is, so one with rounded edges (whose size is in its corners) is the same box.
 */
export function signature(root: THREE.Object3D, skip: (m: THREE.Mesh) => boolean = () => false): string[] {
  root.updateMatrixWorld(true);
  const out: string[] = [];
  root.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || skip(m)) return;
    const mat = m.material as THREE.MeshLambertMaterial;
    const p = new THREE.Vector3();
    m.getWorldPosition(p);
    const g = m.geometry;
    if (g instanceof THREE.BoxGeometry && !g.boundingBox) g.computeBoundingBox();
    out.push(
      [
        g.type,
        g instanceof THREE.BoxGeometry
          ? g.boundingBox!.getSize(new THREE.Vector3()).toArray().map((v) => v.toFixed(3)).join(',')
          : JSON.stringify((g as THREE.BoxGeometry).parameters ?? {}),
        p.toArray().map((v) => v.toFixed(3)).join(','),
        m.rotation.toArray().slice(0, 3).map((v) => Number(v).toFixed(3)).join(','),
        m.scale.toArray().map((v) => v.toFixed(3)).join(','),
        mat.color?.getHexString(),
        mat.emissive?.getHexString(),
      ].join('|'),
    );
  });
  return out;
}
