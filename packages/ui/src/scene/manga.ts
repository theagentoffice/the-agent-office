import * as THREE from 'three';
import { drawn, sheet, type Pass } from './pass.js';
import { ROOM_CENTER } from './view.js';

/**
 * The Manga room's last pass: the room as a manga drawing. It is drawn
 * in the storybook style's flat steps of light, then onto the screen in black
 * ink on white paper: a line where the depth folds or jumps hard, as in
 * ink.ts, solid black for the very darkest things (hair, hats, a screen), and
 * a light screentone on the walls, which frames the room. Everything else is
 * paper.
 *
 * Only clear edges are inked, and only the walls are toned: the office is
 * made of a great many small boxes, and a tone on their faces or a line at
 * every one of their corners turned the desks and chairs into noise.
 */

/** How far either side of an edge its line reaches, in CSS pixels. */
const INK_REACH = 1;
/**
 * How much further out than that an edge is looked for. A gentle corner, like
 * those along a desk's front, only shows clearly a little way out: looked for
 * no further than its line reaches, it came and went pixel by pixel on a 1x
 * screen.
 */
const INK_LOOK = 2;
/**
 * How sharply the surface has to turn (in slope) to start a line, and to draw
 * it at full strength: well past storybook's, so only clear edges are drawn,
 * and soon after, so each one that is comes out black rather than grey.
 */
const INK_FROM = 1.4;
const INK_TO = 1.8;
/** A line's strength is this much over its edge's, so the pen reads as solid ink. */
const INK_WEIGHT = 1.5;
/** How dark the room has to be (0 black to 1 white) to be filled in solid. */
const SOLID_BELOW = 0.16;
/** How far the walls' inner faces stand from the middle of the floor, in metres (see ROOM_CENTER). */
const WALL_AT = 10;
/** The radius of the walls' screentone dots, in CSS pixels, as the interface's --tone has them. */
const TONE_DOT = 0.9;

const fragmentShader = /* glsl */ `
uniform mat4 camWorld;
uniform vec4 frustum;

// How sharply the depth turns at uv, looking r texels either side.
float turn(vec2 uv, float c, float r) {
  vec2 dx = vec2(texel.x * r, 0.0);
  vec2 dy = vec2(0.0, texel.y * r);
  return abs(dist(uv - dx) + dist(uv + dx) - 2.0 * c) + abs(dist(uv - dy) + dist(uv + dy) - 2.0 * c);
}

// How much of a line a turn seen r texels out makes: measured in slope, so a
// flat face at any tilt makes none.
float edge(float t, float r) {
  return smoothstep(${INK_FROM.toFixed(3)}, ${INK_TO.toFixed(3)}, t / (r * pixelWorld));
}

// Where in the room the surface at uv is, d metres from the camera.
vec3 world(vec2 uv, float d) {
  vec2 v = vec2(mix(frustum.x, frustum.y, uv.x), mix(frustum.z, frustum.w, uv.y));
  return (camWorld * vec4(v, -d, 1.0)).xyz;
}

// A screentone as the interface's --tone has it: dots on a 45° grid of 6 CSS
// px squares, fixed to the screen as a tone sheet is to the page.
float tone() {
  vec2 p = gl_FragCoord.xy / pixelRatio;
  vec2 a = p - 6.0 * floor(p / 6.0 + 0.5);
  vec2 b = p - 3.0 - 6.0 * floor((p - 3.0) / 6.0 + 0.5);
  float aa = 0.5 / pixelRatio;
  return 1.0 - smoothstep(${TONE_DOT.toFixed(3)} - aa, ${TONE_DOT.toFixed(3)} + aa, min(length(a), length(b)));
}

void main() {
  vec4 seen = texture2D(tColor, vUv);
  float light = dot(seen.rgb, vec3(0.2126, 0.7152, 0.0722));
  float ink = light < ${SOLID_BELOW.toFixed(3)} ? 1.0 : 0.0;

  // The walls themselves are toned, and not what hangs on them, which stands
  // out from them: the windows, the door and the boards stay paper.
  float c = dist(vUv);
  vec3 at = world(vUv, c);
  vec2 off = abs(at.xz - vec2(${ROOM_CENTER.x.toFixed(3)}, ${ROOM_CENTER.z.toFixed(3)}));
  if (at.y > 0.01 && abs(max(off.x, off.y) - ${WALL_AT.toFixed(3)}) < 0.03) ink = max(ink, tone());

  // An edge is looked for out to INK_LOOK reaches, but drawn only where it is
  // within one, which is where the near look sees some of it: so every line
  // is as thin as the reach, and a gentle corner is drawn as surely as a sharp one.
  float reach = max(1.0, floor(${INK_REACH.toFixed(3)} * pixelRatio + 0.5));
  float look = reach * ${INK_LOOK.toFixed(1)};
  float close = turn(vUv, c, reach);
  float wide = turn(vUv, c, look);
  float line = max(edge(close, reach), edge(wide, look) * smoothstep(0.1, 0.3, close / max(wide, 1e-6)));
  // What gives light was drawn with no alpha, and gets no line.
  ink = max(ink, min(1.0, line * ${INK_WEIGHT.toFixed(3)}) * seen.a);

  gl_FragColor = vec4(mix(vec3(1.0), vec3(0.067), ink), 1.0);
}
`;

export function manga(renderer: THREE.WebGLRenderer): Pass {
  const room = drawn(renderer);
  // Where the camera stands and how much it sees, to find the walls by.
  const uniforms = { ...room.uniforms, camWorld: { value: new THREE.Matrix4() }, frustum: { value: new THREE.Vector4() } };
  const page = sheet(renderer, uniforms, fragmentShader);
  return {
    render(scene, cam, far) {
      room.draw(scene, cam, far);
      uniforms.camWorld.value.copy(cam.matrixWorld);
      // The view's edges at the camera's zoom, as three works them out.
      const w = (cam.right - cam.left) / (2 * cam.zoom);
      const h = (cam.top - cam.bottom) / (2 * cam.zoom);
      const x = (cam.right + cam.left) / 2;
      const y = (cam.top + cam.bottom) / 2;
      uniforms.frustum.value.set(x - w, x + w, y - h, y + h);
      page.draw(null);
    },
    resize: () => room.resize(),
    dispose() {
      room.dispose();
      page.dispose();
    },
  };
}
