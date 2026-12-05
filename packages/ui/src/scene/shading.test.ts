import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/examples/jsm/geometries/RoundedBoxGeometry.js';
import { DEFAULT_LOOK, OFFICE_BASES, type Part } from '@shared';
import {
  glowSurface,
  keepShading,
  onRenderStylePicked,
  pickedRenderStyle,
  pickRenderStyle,
  RENDER_STYLES,
  renderOverride,
  savedRenderStyle,
  shadedAs,
  shading,
  startingRenderStyle,
  sunPenumbra,
  surface,
  toonLight,
  toonSteps,
  type RenderStyle,
} from './shading.js';
import { LIGHTING, RENDER, type Skin } from './skin.js';
import { roomStyle } from './style.js';
import { manifestWith } from './test-manifest.js';
import { seeded, signature } from './test-scene.js';

// The room draws its textures on canvases. Under node there is no page, so hand it canvases that draw nothing.
const g = globalThis as { document?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };
const { buildRoom } = await import('./room.js');
const { buildDesks, buildReception } = await import('./desks.js');
const { SEASON_LAYERS } = await import('./seasons.js');
const { buildPerson } = await import('./person.js');
const { effects } = await import('./effects.js');
const { disposeRoom, sharedSurface } = await import('./boxkit.js');

const SKINS = Object.keys(LIGHTING) as Skin[];

/** How many of the lit materials under `root` are of each kind, which is what the style decides. */
function lit(root: THREE.Object3D): { lambert: number; toon: number; standard: number } {
  const found = { lambert: 0, toon: 0, standard: 0 };
  root.traverse((o) => {
    const m = (o as THREE.Mesh).material;
    for (const one of Array.isArray(m) ? m : m ? [m] : []) {
      if (one instanceof THREE.MeshLambertMaterial) found.lambert++;
      if (one instanceof THREE.MeshToonMaterial) found.toon++;
      if (one instanceof THREE.MeshStandardMaterial) found.standard++;
    }
  });
  return found;
}

/** How many meshes under `root` are boxes with rounded edges. */
function rounded(root: THREE.Object3D): number {
  let found = 0;
  root.traverse((o) => {
    if ((o as THREE.Mesh).geometry instanceof RoundedBoxGeometry) found++;
  });
  return found;
}

/** A room as the office furnishes one, with its desks and the reception. */
function furnished(skin: Skin): { world: THREE.Group; room: ReturnType<typeof buildRoom> } {
  const world = new THREE.Group();
  const room = seeded(() => buildRoom(world, skin));
  buildDesks(world, skin);
  buildReception(world, skin, 'pam');
  return { world, room };
}

describe('the style surfaces are made in', () => {
  it('is voxel outside any build', () => {
    assert.equal(shading(), 'voxel');
  });

  it('is the one a room is being built in, until it is built', () => {
    assert.equal(shadedAs('storybook', shading), 'storybook');
    assert.equal(shading(), 'voxel');
  });

  it('comes back when a build fails part way', () => {
    assert.throws(
      () =>
        shadedAs('storybook', () => {
          throw new Error('no room');
        }),
      /no room/,
    );
    assert.equal(shading(), 'voxel');
  });

  it('is kept by a builder that runs once the room is up', () => {
    const later = shadedAs('storybook', () => keepShading(shading));
    assert.equal(later(), 'storybook');
    assert.equal(shading(), 'voxel');
  });
});

describe('a surface', () => {
  it('is Lambert in the voxel style, as the office has always been', () => {
    assert.ok(surface({ color: '#c0a060' }) instanceof THREE.MeshLambertMaterial);
  });

  it('is toon in the storybook style, stepped by the one ramp, and keeps what it was made with', () => {
    const m = shadedAs('storybook', () => surface({ color: '#c0a060', transparent: true, opacity: 0.5 }));
    assert.ok(m instanceof THREE.MeshToonMaterial);
    assert.equal(m.gradientMap, toonSteps());
    assert.equal(m.color.getHexString(), 'c0a060');
    assert.equal(m.opacity, 0.5);
    assert.equal(m.transparent, true);
  });

  it('is physically based in the smooth style, rough and not metal, and keeps what it was made with', () => {
    const m = shadedAs('smooth', () => surface({ color: '#c0a060', transparent: true, opacity: 0.5 }));
    assert.ok(m instanceof THREE.MeshStandardMaterial);
    assert.equal(m.metalness, 0);
    assert.ok(m.roughness > 0.4 && m.roughness < 1);
    assert.equal(m.color.getHexString(), 'c0a060');
    assert.equal(m.opacity, 0.5);
    assert.equal(m.transparent, true);
  });

  it('takes the soft sun in the smooth style, in place of three’s own shadows, which voxel and storybook surfaces keep', () => {
    const smooth = shadedAs('smooth', () => surface({ color: '#c0a060' }));
    const shader = { ...THREE.ShaderLib.standard, uniforms: {} as Record<string, THREE.IUniform> };
    smooth.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
    assert.doesNotMatch(shader.fragmentShader, /#include <shadowmap_pars_fragment>/);
    assert.match(shader.fragmentShader, /float softSun\(/);
    assert.match(shader.fragmentShader, /if \( frustumTest \) \{\s*return softSun\( shadowMap, shadowMapSize, shadowCoord \);/);
    assert.equal(shader.uniforms.sunPenumbra, sunPenumbra);
    for (const [style, lib] of [['voxel', THREE.ShaderLib.lambert], ['storybook', THREE.ShaderLib['toon']!]] as const) {
      const other = { ...lib };
      shadedAs(style, () => surface({ color: '#c0a060' })).onBeforeCompile(other, {} as THREE.WebGLRenderer);
      assert.equal(other.fragmentShader, lib.fragmentShader, style);
    }
  });

  it('that glows writes no alpha in the storybook and smooth styles, so their last pass leaves it be, and is left alone in the voxel one', () => {
    const compile = (m: THREE.Material, from: THREE.Shader): string => {
      const shader = { ...from, uniforms: {} };
      m.onBeforeCompile(shader, {} as THREE.WebGLRenderer);
      return shader.fragmentShader;
    };
    const story = shadedAs('storybook', () => glowSurface('#ffcc00', 0.9));
    const smooth = shadedAs('smooth', () => glowSurface('#ffcc00', 0.9));
    const voxel = glowSurface('#ffcc00', 0.9);
    assert.match(compile(story, THREE.ShaderLib['toon']!), /#include <output_fragment>\s*gl_FragColor\.a = 0\.0;/);
    assert.match(compile(smooth, THREE.ShaderLib.standard), /#include <output_fragment>\s*gl_FragColor\.a = 0\.0;/);
    assert.match(compile(smooth, THREE.ShaderLib.standard), /float softSun\(/, 'a smooth glow without the soft sun');
    assert.equal(compile(voxel, THREE.ShaderLib.lambert), THREE.ShaderLib.lambert.fragmentShader);
    for (const m of [story, smooth, voxel]) {
      assert.equal(m.emissive.getHexString(), 'ffcc00');
      assert.equal(m.emissiveIntensity, 0.9);
    }
  });
});

describe('the storybook light', () => {
  it('is none turned away or grazed, then three flat steps up to all of it', () => {
    assert.deepEqual([-1, 0, 0.1, 0.2, 0.5, 0.8, 1].map(toonLight), [0, 0, 0, 0.3, 0.7, 1, 1]);
  });

  it('never drops as a face turns towards it', () => {
    for (let c = -1; c < 1; c += 0.01) assert.ok(toonLight(c + 0.01) >= toonLight(c), `at ${c.toFixed(2)}`);
  });

  it('is read off a ramp, made once, that steps where it does', () => {
    const ramp = toonSteps();
    assert.equal(toonSteps(), ramp);
    assert.equal(ramp.magFilter, THREE.NearestFilter);
    const { data, width } = ramp.image;
    // The toon shader looks a cosine c up at (c + 1) / 2.
    for (const c of [-0.5, 0.05, 0.25, 0.55, 0.9]) {
      assert.equal(data[Math.floor(((c + 1) / 2) * width) * 4], Math.round(toonLight(c) * 255), `at ${c}`);
    }
  });
});

describe('a style asked for in the address', () => {
  it('is taken when it is one there is', () => {
    assert.equal(renderOverride('?render=storybook'), 'storybook');
    assert.equal(renderOverride('?render=smooth'), 'smooth');
    assert.equal(renderOverride('?room=garage&render=voxel'), 'voxel');
  });

  it('is nothing when none is asked for, or the one asked for is not there', () => {
    assert.equal(renderOverride(''), null);
    assert.equal(renderOverride('?render=watercolour'), null);
  });
});

describe('a style picked in Settings', () => {
  function memory(): Pick<Storage, 'getItem' | 'setItem'> {
    const items = new Map<string, string>();
    return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v) };
  }

  it('is kept, drawn in from then on, and heard by whoever is listening', () => {
    const storage = memory();
    const heard: RenderStyle[] = [];
    const stop = onRenderStylePicked((style) => heard.push(style));
    try {
      pickRenderStyle('smooth', storage);
      assert.equal(pickedRenderStyle(), 'smooth');
      assert.equal(savedRenderStyle(storage), 'smooth');
      pickRenderStyle('storybook', storage);
      assert.equal(pickedRenderStyle(), 'storybook');
      assert.equal(savedRenderStyle(storage), 'storybook');
      assert.deepEqual(heard, ['smooth', 'storybook']);
    } finally {
      stop();
    }
  });

  it('is what the next visit starts in, unless its address asks for another', () => {
    const storage = memory();
    pickRenderStyle('smooth', storage);
    assert.equal(startingRenderStyle('', storage), 'smooth');
    assert.equal(startingRenderStyle('?room=garage', storage), 'smooth');
    assert.equal(startingRenderStyle('?render=storybook', storage), 'storybook');
  });

  it('is none when none was kept, or the one kept is not one there is', () => {
    const storage = memory();
    assert.equal(startingRenderStyle('', storage), null);
    for (const bad of ['watercolour', 'Smooth', '']) {
      storage.setItem('agent-office.render', bad);
      assert.equal(savedRenderStyle(storage), null, `kept ${JSON.stringify(bad)}`);
    }
  });
});

describe('a surface every room shares', () => {
  it('is one for each style, the same each time it is asked for', () => {
    const glass = sharedSurface({ color: '#cfe9f5', transparent: true, opacity: 0.55 });
    const voxel = glass();
    const story = shadedAs('storybook', glass);
    const smooth = shadedAs('smooth', glass);
    assert.ok(voxel instanceof THREE.MeshLambertMaterial);
    assert.ok(story instanceof THREE.MeshToonMaterial);
    assert.ok(smooth instanceof THREE.MeshStandardMaterial);
    assert.equal(glass(), voxel);
    assert.equal(shadedAs('storybook', glass), story);
    assert.equal(shadedAs('smooth', glass), smooth);
  });

  it('is made at once in the style of the moment, as the material it stands for was, so a room draws in the order it always has', () => {
    const before = new THREE.MeshLambertMaterial().id;
    const glass = sharedSurface({ color: '#cfe9f5' });
    assert.equal(new THREE.MeshLambertMaterial().id, before + 2, 'made only when first asked for');
    assert.equal(glass().id, before + 1);
  });

  it('outlasts a room that is thrown away, in any style', () => {
    const glass = sharedSurface({ color: '#cfe9f5', transparent: true, opacity: 0.55 });
    const room = new THREE.Group();
    let disposed = 0;
    for (const style of RENDER_STYLES) {
      const m = shadedAs(style, glass);
      m.addEventListener('dispose', () => disposed++);
      room.add(new THREE.Mesh(new THREE.BoxGeometry(), m));
    }
    disposeRoom(room);
    assert.equal(disposed, 0);
  });
});

describe('a room in the storybook style', () => {
  for (const skin of SKINS) {
    it(`is the ${skin} room, the same shapes in the same colours, with every lit surface toon`, () => {
      const voxel = furnished(skin).world;
      const story = shadedAs('storybook', () => furnished(skin)).world;
      assert.deepEqual(signature(story), signature(voxel));
      assert.equal(lit(story).lambert, 0, 'a Lambert surface in the storybook room');
      assert.ok(lit(story).toon > 20);
      assert.equal(lit(voxel).toon, 0, 'a toon surface in the voxel room');
      disposeRoom(voxel);
      disposeRoom(story);
    });
  }

  for (const [id, layer] of Object.entries(SEASON_LAYERS)) {
    it(`keeps its style in what is built once it is up: trophies as tickets are done, and ${id}’s bursts`, () => {
      const world = new THREE.Group();
      const { room, decor } = shadedAs('storybook', () => {
        const room = seeded(() => buildRoom(world, 'office'));
        return { room, decor: layer.build(world, room.walls, { skin: 'office', reduceMotion: false, date: new Date(2026, 11, 31) }) };
      });
      const before = lit(world).toon;
      room.drawTrophies(12);
      decor.pop(0, 2, 0);
      decor.cheer?.('2026-12-31');
      const after = lit(world);
      assert.ok(after.toon > before, 'nothing was built');
      assert.equal(after.lambert, 0);
      disposeRoom(world);
    });
  }

  it('dresses its workers, and what they carry that flickers, in toon', () => {
    const flicker: Part = { shape: 'box', size: [0.1, 0.1, 0.1], at: [0, 0, 0], color: '#ffaa00', effect: 'flicker' };
    const person = shadedAs('storybook', () => buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', { ...DEFAULT_LOOK, hat: 'wizard' }));
    const holder = new THREE.Group();
    shadedAs('storybook', () => effects(false).add(flicker, holder));
    assert.equal(lit(person.root).lambert + lit(holder).lambert, 0);
    assert.ok(lit(person.root).toon > 0 && lit(holder).toon === 1);
  });
});

describe('a room in the smooth style', () => {
  for (const skin of SKINS) {
    it(`is the ${skin} room, the same shapes in the same colours, physically based with its boxes rounded`, () => {
      const voxel = furnished(skin).world;
      const smooth = shadedAs('smooth', () => furnished(skin)).world;
      assert.deepEqual(signature(smooth), signature(voxel));
      assert.equal(lit(smooth).lambert, 0, 'a Lambert surface in the smooth room');
      assert.ok(lit(smooth).standard > 20);
      assert.ok(rounded(smooth) > 100);
      assert.equal(lit(voxel).standard, 0, 'a physically based surface in the voxel room');
      assert.equal(rounded(voxel), 0, 'a rounded box in the voxel room');
      disposeRoom(voxel);
      disposeRoom(smooth);
    });
  }

  it('dresses its workers in it, rounded too', () => {
    const person = shadedAs('smooth', () => buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', DEFAULT_LOOK));
    assert.equal(lit(person.root).lambert, 0);
    assert.ok(lit(person.root).standard > 0 && rounded(person.root) > 0);
  });
});

describe('the style a room is drawn in', () => {
  it('is voxel for every room there is today, so each draws as it always has', () => {
    for (const skin of SKINS) assert.equal(RENDER[skin], 'voxel', skin);
  });

  it('is the base’s for a generated office', () => {
    for (const base of OFFICE_BASES) assert.equal(roomStyle(manifestWith({ base })).render, RENDER[base]);
  });
});
