import * as THREE from 'three';
import type { WorkerLook } from '@shared';
import { hashString } from '../state/look.js';
import { HAIRS, SHIRTS, SKINS } from './boxkit.js';
import { buildPerson, pose, type Person } from './person.js';

export interface Crew {
  /** True once the crew has let go of its WebGL context, which it does when its canvas is hidden. */
  readonly disposed: boolean;
  throwPlane(): void;
}

const WAVE_FOR = 2.2;
const THROW_FOR = 0.7;
const WATCH_FOR = 2;

export function mountCrew(canvas: HTMLCanvasElement, members: ReadonlyArray<{ look: WorkerLook; seed: string }>): Crew | null {
  let renderer: THREE.WebGLRenderer;
  try {
    renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
  } catch {
    return null;
  }
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  const w = canvas.clientWidth;
  const h = canvas.clientHeight;
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(w, h, false);
  renderer.setClearColor(0x000000, 0);

  const scene = new THREE.Scene();
  scene.add(new THREE.AmbientLight(0xffd9a8, 0.38));
  scene.add(new THREE.HemisphereLight(0xffe6c0, 0x3a2a20, 0.35));
  const sun = new THREE.DirectionalLight(0xffc27a, 0.95);
  sun.position.set(-6, 5, 1.2);
  scene.add(sun);

  const span = 2.3;
  const target = new THREE.Vector3(0, 1.05, 0);
  const view = new THREE.Vector3(20, 17, 20).normalize();
  const cam = new THREE.OrthographicCamera((-span * w) / h / 2, (span * w) / h / 2, span / 2, -span / 2, 0.1, 100);
  cam.position.copy(target).addScaledVector(view, 30);
  cam.lookAt(target);
  cam.updateProjectionMatrix();

  const across = new THREE.Vector3(1, 0, -1).normalize();
  const people: Person[] = members.map(({ look, seed }, i) => {
    const n = hashString(seed);
    const person = buildPerson(
      look.shirtColor ?? (SHIRTS[n % SHIRTS.length] as string),
      look.hairColor ?? (HAIRS[(n >>> 3) % HAIRS.length] as string),
      SKINS[(n >>> 6) % SKINS.length] as string,
      look,
    );
    person.root.position.copy(across).multiplyScalar(i === 0 ? -0.75 : 0.75);
    person.root.rotation.y = i === 0 ? 1.0 : 0.25;
    scene.add(person.root);
    return person;
  });

  const start = performance.now() / 1000;
  let threwAt = -Infinity;
  let disposed = false;

  const frame = (): void => {
    if (!canvas.isConnected || canvas.offsetParent === null) {
      renderer.dispose();
      renderer.forceContextLoss();
      disposed = true;
      return;
    }
    const now = performance.now() / 1000;
    const t = now - start;
    const sinceThrow = now - threwAt;
    people.forEach((p, i) => {
      const waving = i === 1 && t < WAVE_FOR;
      pose(p, {
        mode: 'stand',
        t: t + i * 1.7,
        look: waving ? 'needs' : 'quiet',
        place: null,
        thinking: false,
        mirror: false,
        reduceMotion,
      });
      p.root.position.y = 0;
      if (i === 0 && sinceThrow < THROW_FOR) throwArm(p, sinceThrow / THROW_FOR);
      if (sinceThrow < THROW_FOR + WATCH_FOR) {
        const k = Math.min(1, sinceThrow / 0.3) * Math.min(1, (THROW_FOR + WATCH_FOR - sinceThrow) / 0.4);
        p.head.rotation.x = -0.45 * k;
        p.head.rotation.y = (i === 0 ? -0.3 : 0.5) * k;
      }
    });
    renderer.render(scene, cam);
    if (!reduceMotion) requestAnimationFrame(frame);
  };
  frame();

  return {
    get disposed() {
      return disposed;
    },
    throwPlane() {
      if (reduceMotion) return;
      threwAt = performance.now() / 1000;
    },
  };
}

/**
 * Hands back a crew that can draw on `canvas`, mounting a new one if `current`
 * has been disposed. A canvas whose context was lost on purpose never gets one
 * back, so the new crew goes on a fresh copy of the canvas. Hides the canvas's
 * area when there is no crew to show (no WebGL).
 */
export function ensureCrew(
  current: Crew | null,
  canvas: HTMLCanvasElement,
  mount: (canvas: HTMLCanvasElement) => Crew | null,
): Crew | null {
  if (current && !current.disposed) return current;
  let target = canvas;
  if (current) {
    target = canvas.cloneNode(false) as HTMLCanvasElement;
    canvas.replaceWith(target);
  }
  const crew = mount(target);
  target.parentElement!.hidden = !crew;
  return crew;
}

function throwArm(p: Person, u: number): void {
  const windup = Math.min(1, u / 0.35);
  const release = Math.max(0, (u - 0.35) / 0.65);
  p.armR.rotation.set(windup * 2.5 + release * 2.8, 0, -0.15);
  p.armL.rotation.set(-0.6 * (1 - release), 0, 0.15);
  p.root.position.y = Math.sin(Math.min(1, u * 1.4) * Math.PI) * 0.18;
}
