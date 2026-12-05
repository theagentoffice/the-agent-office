import type * as THREE from 'three';
import { pass, type Pass } from './pass.js';

/**
 * The storybook style's last pass. The room is drawn into a texture, depth
 * and all, then onto the screen with ink where the depth folds or jumps (the
 * edges of things, and the corners between their faces) and a grain of paper
 * over everything.
 *
 * Lines are found from the depth alone. Across a flat face the depth changes
 * evenly from pixel to pixel, so its second difference is nothing; at a
 * corner the slope changes, and at an edge the depth jumps. Measured against
 * how much of the room one pixel spans, both read the same at any zoom, so a
 * line keeps its weight as the view zooms in and out.
 */

/** How far either side of an edge its line reaches, in CSS pixels. */
const INK_REACH = 1;
/** How sharply the surface has to turn (in slope) to start a line, and to draw it at full strength. */
const INK_FROM = 0.7;
const INK_TO = 1.8;

const fragmentShader = /* glsl */ `
// How much of a line there is at uv, looking r texels either side: how
// sharply the depth turns there, in slope, so a flat face at any tilt has none.
float fold(vec2 uv, float c, float r) {
  vec2 dx = vec2(texel.x * r, 0.0);
  vec2 dy = vec2(0.0, texel.y * r);
  float f = abs(dist(uv - dx) + dist(uv + dx) - 2.0 * c) + abs(dist(uv - dy) + dist(uv + dy) - 2.0 * c);
  return smoothstep(${INK_FROM.toFixed(3)}, ${INK_TO.toFixed(3)}, f / (r * pixelWorld));
}

// A hash without sine, so it is steady on every GPU (Dave Hoskins, "Hash without Sine").
float hash(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), f.x), mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), f.x), f.y);
}

void main() {
  vec4 seen = texture2D(tColor, vUv);
  vec3 rgb = seen.rgb;

  // Looked for at the line's full reach and at half of it, so a line is solid
  // close to its edge and half as dark further out: without the falloff it
  // crawls a whole pixel at a time as the room moves under it.
  float reach = max(1.0, floor(${INK_REACH.toFixed(3)} * pixelRatio + 0.5));
  float c = dist(vUv);
  float line = 0.5 * (fold(vUv, c, max(1.0, floor(reach * 0.5 + 0.5))) + fold(vUv, c, reach));
  // Ink takes the colour it is drawn over, darkened, so a line reads as drawn
  // rather than cut out. What gives light was drawn with no alpha, and is left be.
  rgb = darken(rgb, mix(vec3(1.0), vec3(0.16, 0.12, 0.11), line * 0.92 * seen.a));

  // Paper: fibres, flecks and a slow mottle, at the screen's own scale so it stays put as the room moves.
  vec2 css = gl_FragCoord.xy / pixelRatio;
  float grain = noise(css * 1.3) * 0.45 + noise(css * 0.31) * 0.35 + noise(css * 0.04) * 0.2;
  rgb = darken(rgb, vec3(1.0 + (grain - 0.5) * 0.14));

  gl_FragColor = vec4(rgb, 1.0);
}
`;

export function ink(renderer: THREE.WebGLRenderer): Pass {
  // Not multisampled: the lines come from the depth, which has one sample a
  // pixel either way, so four would cost 160 MB at a Retina size and two
  // milliseconds a frame and leave the lines crawling as before.
  return pass(renderer, fragmentShader);
}
