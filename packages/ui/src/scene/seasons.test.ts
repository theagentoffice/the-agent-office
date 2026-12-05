import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import * as THREE from 'three';
import { DEFAULT_LOOK } from '@shared';
import { SEASON_LAYERS, petFor, type SeasonDecor, type SeasonRoom } from './seasons.js';
import { seasonFor } from './office.js';
import { PETS } from './pets.js';
import * as halloween from './halloween.js';
import * as thanksgiving from './thanksgiving.js';
import * as christmas from './christmas.js';
import * as newyear from './newyear.js';
import { SHIRTS, mat, type Walls } from './boxkit.js';
import { BURST_MAX } from './bursts.js';
import { buildPerson, type Costume } from './person.js';
import { LIGHTING, type Skin } from './skin.js';
import { WALLS } from './view.js';
import { hashString } from '../state/look.js';
import { SEASONS, dayKey, inWindow, type SeasonId } from '../state/season.js';

// The New Year's banner is painted on a canvas. Under node there is no page, so hand it canvases that draw nothing.
const g = globalThis as { document?: unknown; localStorage?: unknown };
g.document ??= { createElement: () => ({ width: 0, height: 0, getContext: () => null }) };

const SKINS = Object.keys(LIGHTING) as Skin[];

/** What each season is, beyond what the office asks of it: who wears what, and what Pam says. */
const KITS: { id: SeasonId; costumes: readonly Costume[]; pam: Costume; greetings: readonly string[]; greetingFor: (day: string) => string }[] = [
  { id: 'halloween', costumes: halloween.COSTUMES, pam: 'witch', greetings: halloween.GREETINGS, greetingFor: halloween.greetingFor },
  { id: 'thanksgiving', costumes: thanksgiving.COSTUMES, pam: 'pilgrim', greetings: thanksgiving.GREETINGS, greetingFor: thanksgiving.greetingFor },
  { id: 'christmas', costumes: christmas.COSTUMES, pam: 'santa', greetings: christmas.GREETINGS, greetingFor: christmas.greetingFor },
  { id: 'newyear', costumes: newyear.COSTUMES, pam: 'tophat', greetings: newyear.GREETINGS, greetingFor: newyear.greetingFor },
];

/** Four empty walls in a room, as buildRoom makes them, for the decorations to hang on. */
function wallsIn(room: THREE.Object3D): Walls {
  return Object.fromEntries(
    WALLS.map((w) => {
      const wall = new THREE.Group();
      wall.name = `wall_${w}`;
      room.add(wall);
      return [w, wall];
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

/** A season put up in an empty room, on a day of its own. */
function built(id: SeasonId, room: Partial<SeasonRoom> = {}): { room: THREE.Group; walls: Walls; decor: SeasonDecor } {
  const world = new THREE.Group();
  const walls = wallsIn(world);
  const decor = SEASON_LAYERS[id].build(world, walls, { skin: 'office', reduceMotion: false, date: new Date(2026, 11, 28, 12), ...room });
  return { room: world, walls, decor };
}

/** Every day of a season's window, the one that begins in 2026. */
function daysOf(id: SeasonId): string[] {
  const season = SEASONS.find((s) => s.id === id);
  assert.ok(season);
  const days: string[] = [];
  for (let d = new Date(2026, season.from[0] - 1, season.from[1], 12); inWindow(season, d); d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) days.push(dayKey(d));
  return days;
}

/** Runs `fn` with a storage of its own in place of the page's, which node does not have. */
function withStorage(fn: () => void): void {
  const items = new Map<string, string>();
  g.localStorage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
  try {
    fn();
  } finally {
    delete g.localStorage;
  }
}

for (const kit of KITS) {
  const layer = SEASON_LAYERS[kit.id];

  describe(`${kit.id}: the decorations`, () => {
    it('go in one group of their own, and one on each wall', () => {
      const { room, walls } = built(kit.id);
      assert.equal(room.children.length, 5, 'added more than its own group');
      assert.equal(room.children[4]?.name, kit.id);
      for (const w of WALLS) {
        assert.deepEqual(walls[w].children.map((c) => c.name), [kit.id], `${w} wall`);
        assert.ok(meshes(walls[w]).length > 20, `nothing hung on the ${w} wall`);
      }
      assert.ok(meshes(room.children[4] as THREE.Object3D).length > 10, 'built almost nothing in the room');
    });

    it('hide with the wall they hang on', () => {
      const { room, walls } = built(kit.id);
      for (const w of WALLS) {
        walls[w].visible = false;
        let showing = 0;
        room.traverseVisible((o) => {
          if ((o as THREE.Mesh).isMesh) showing++;
        });
        assert.equal(showing, meshes(room).length - meshes(walls[w]).length, `${w} wall`);
        walls[w].visible = true;
      }
    });

    it('leave nothing behind when the room is cleared', () => {
      const { room } = built(kit.id);
      room.clear();
      assert.equal(meshes(room).length, 0);
    });

    it('stand clear of the floor the workers walk on, in every skin', () => {
      for (const skin of SKINS) {
        const { room } = built(kit.id, { skin });
        room.updateMatrixWorld(true);
        const at = new THREE.Vector3();
        for (const mesh of meshes(room)) {
          mesh.getWorldPosition(at);
          assert.ok(at.y > 0.6, `something is lying on the floor at y ${at.y} in the ${skin} room`);
        }
      }
    });

    it('flicker no more than five materials, all their own rather than the room’s shared glow', () => {
      const { room, decor } = built(kit.id);
      const seen = new Map<THREE.MeshLambertMaterial, Set<number>>();
      for (const t of [0, 0.37, 1.1, 2.9, 5.3, 8.6]) {
        decor.tick(t, 0);
        room.traverse((o) => {
          const m = (o as THREE.Mesh).material as THREE.MeshLambertMaterial | undefined;
          if (m?.emissive) seen.set(m, (seen.get(m) ?? new Set()).add(m.emissiveIntensity));
        });
      }
      const flickering = [...seen].filter(([, levels]) => levels.size > 1).map(([m]) => m);
      assert.ok(flickering.length > 0, 'nothing flickers');
      assert.ok(flickering.length <= 5, `${flickering.length} materials flicker`);
      for (const m of flickering) assert.notEqual(m, mat(`#${m.color.getHexString()}`, true), 'a shared glow flickers');
    });
  });

  describe(`${kit.id}: a finished ticket`, () => {
    it('throws a burst that is gone again a moment later', () => {
      const { room, decor } = built(kit.id);
      const before = meshes(room).length;
      decor.pop(0, 2, 0);
      assert.ok(meshes(room).length > before, 'nothing was thrown');
      for (let i = 0; i < 240; i++) decor.tick(i / 60, 1 / 60);
      assert.equal(meshes(room).length, before, 'something was left in the room');
    });

    it('throws nothing where motion is turned down', () => {
      const { room, decor } = built(kit.id, { reduceMotion: true });
      const before = meshes(room).length;
      decor.pop(0, 2, 0);
      decor.cheer?.('2026-12-31');
      assert.equal(meshes(room).length, before);
    });

    it('drops the oldest burst rather than filling the room', () => {
      const { room, decor } = built(kit.id);
      for (let i = 0; i < BURST_MAX; i++) decor.pop(i, 2, 0);
      const full = meshes(room).length;
      for (let i = 0; i < 30; i++) decor.pop(i, 2, 0);
      assert.equal(meshes(room).length, full);
    });
  });

  describe(`${kit.id}: who wears what`, () => {
    it('puts Pam in the same costume wherever she is working', () => {
      assert.equal(layer.costumeFor('pam', true), kit.pam);
      assert.equal(layer.costumeFor('anything-else', true), kit.pam);
    });

    it('gives a worker the same costume every time, so it does not change under them', () => {
      assert.equal(layer.costumeFor('a-ada', false), layer.costumeFor('a-ada', false));
    });

    it('spreads the costumes around, rather than dressing the office the same', () => {
      const worn = new Set(Array.from({ length: 40 }, (_, i) => layer.costumeFor(`a-worker-${i}`, false)));
      assert.deepEqual(worn, new Set(kit.costumes));
    });

    it('does not hand out costumes by shirt colour', () => {
      const byShirt = new Map<number, Set<Costume>>();
      for (let i = 0; i < 200; i++) {
        const id = `a-worker-${i}`;
        const shirt = hashString(id) % SHIRTS.length;
        byShirt.set(shirt, (byShirt.get(shirt) ?? new Set()).add(layer.costumeFor(id, false)));
      }
      for (const [shirt, worn] of byShirt) assert.ok(worn.size > 1, `every worker in shirt ${shirt} wears the same costume`);
    });

    it('builds a figure in every costume, over its own clothes and over armour', () => {
      for (const costume of new Set([...kit.costumes, kit.pam])) {
        for (const uniform of [null, 'trooper', 'officer'] as const) {
          const plain = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', undefined, uniform);
          const dressed = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', undefined, uniform, costume);
          assert.ok(meshes(dressed.root).length > meshes(plain.root).length, `${costume} over ${uniform ?? 'own clothes'} adds nothing`);
        }
      }
    });
  });

  describe(`${kit.id}: Pam’s greeting`, () => {
    const days = daysOf(kit.id);

    it('is one of her lines, the same one all day', () => {
      for (const day of days) {
        assert.equal(kit.greetingFor(day), kit.greetingFor(day));
        if (!newyear.bigDay(day)) assert.ok(kit.greetings.includes(kit.greetingFor(day)), day);
      }
    });

    it('is not the same line every day', () => {
      assert.ok(new Set(days.map(kit.greetingFor)).size > 1);
    });

    it('is said on the first open of the day, and not again until the next', () => {
      const [first, second] = days;
      assert.ok(first && second);
      withStorage(() => {
        assert.equal(layer.takeGreeting(first), kit.greetingFor(first));
        assert.equal(layer.takeGreeting(first), null);
        assert.equal(layer.takeGreeting(second), kit.greetingFor(second));
      });
    });
  });

  describe(`${kit.id}: the light`, () => {
    it('shines from where the room’s own does, in every skin', () => {
      for (const skin of SKINS) assert.deepEqual(layer.lighting(skin).sunAt, LIGHTING[skin].sunAt, skin);
    });

    it('leaves the room’s own light untouched', () => {
      const before = structuredClone(LIGHTING);
      for (const skin of SKINS) layer.lighting(skin);
      assert.deepEqual(LIGHTING, before);
    });
  });
}

describe('one season’s greeting', () => {
  it('is kept under its own key, so one season having greeted never keeps the next one quiet', () => {
    withStorage(() => {
      assert.ok(SEASON_LAYERS.christmas.takeGreeting('2026-12-26'));
      assert.ok(SEASON_LAYERS.newyear.takeGreeting('2026-12-26'));
      assert.equal(SEASON_LAYERS.christmas.takeGreeting('2026-12-26'), null);
    });
  });

  it('is kept for Halloween where it always was, so nobody greeted today is greeted twice', () => {
    withStorage(() => {
      (g.localStorage as Storage).setItem('agent-office.halloween-greeted', '2026-10-20');
      assert.equal(SEASON_LAYERS.halloween.takeGreeting('2026-10-20'), null);
    });
  });
});

describe('the seasons’ hats', () => {
  const WIZARD = '7a4fd0';
  const BADGE = 'd4a63f';
  const colours = (root: THREE.Object3D): string[] => meshes(root).map((m) => (m.material as THREE.MeshLambertMaterial).color.getHexString());
  const HATS: Costume[] = ['pilgrim', 'turkey', 'santa', 'elf', 'antlers', 'tophat', 'partyhat', 'tiara'];

  it('go on in place of the worker’s own hat, and of an officer’s cap', () => {
    for (const costume of HATS) {
      const worker = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', { ...DEFAULT_LOOK, hat: 'wizard' }, null, costume);
      assert.ok(!colours(worker.head).includes(WIZARD), `a wizard’s hat under the ${costume}`);
      const officer = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', undefined, 'officer', costume);
      assert.ok(!colours(officer.head).includes(BADGE), `an officer’s cap under the ${costume}`);
    }
  });

  it('leave the face showing', () => {
    for (const costume of [...HATS, 'scarf', 'sweater'] as Costume[]) {
      const person = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', undefined, null, costume);
      assert.ok(meshes(person.head).every((m) => m.visible), `${costume} hid the face`);
    }
  });

  it('leave a worker’s own hat on under a scarf or a jumper, and under Halloween’s', () => {
    const HEADPHONES = 'f2a93b';
    for (const costume of ['scarf', 'sweater', 'witch', 'vampire'] as Costume[]) {
      const person = buildPerson('#4f7fe0', '#2a1d14', '#f1c7a0', { ...DEFAULT_LOOK, hat: 'headphones' }, null, costume);
      assert.ok(colours(person.head).includes(HEADPHONES), `${costume} took the headphones off`);
    }
  });
});

describe('Christmas snow', () => {
  it('lies on the windows a skin has, and on none in the garage, which has a door and a pegboard there', () => {
    const office = built('christmas', { skin: 'office' }).walls;
    const garage = built('christmas', { skin: 'garage' }).walls;
    assert.ok(meshes(office.left).length > meshes(garage.left).length);
    assert.ok(meshes(office.back).length > meshes(garage.back).length);
  });
});

describe('the New Year', () => {
  it('brings confetti down over the whole room on New Year’s Eve and New Year’s Day, and on no other', () => {
    const { room, decor } = built('newyear');
    const before = meshes(room).length;
    for (const day of ['2026-12-27', '2026-12-30', '2027-01-02']) {
      decor.cheer?.(day);
      assert.equal(meshes(room).length, before, day);
    }
    for (const day of ['2026-12-31', '2027-01-01']) {
      decor.cheer?.(day);
      assert.ok(meshes(room).length > before + 100, `no confetti on ${day}`);
      for (let i = 0; i < 11 * 60; i++) decor.tick(i / 60, 1 / 60);
      assert.equal(meshes(room).length, before, `confetti left lying about after ${day}`);
    }
  });

  it('gives Pam her own line on the night and the morning after', () => {
    assert.equal(newyear.greetingFor('2026-12-31'), newyear.EVE);
    assert.equal(newyear.greetingFor('2027-01-01'), newyear.NEW_YEARS_DAY);
    assert.ok(!newyear.GREETINGS.includes(newyear.EVE) && !newyear.GREETINGS.includes(newyear.NEW_YEARS_DAY));
  });

  it('wishes everyone the year that is coming in, either side of midnight', () => {
    assert.equal(newyear.bannerYear(new Date(2026, 11, 27)), 2027);
    assert.equal(newyear.bannerYear(new Date(2026, 11, 31, 23, 59)), 2027);
    assert.equal(newyear.bannerYear(new Date(2027, 0, 2)), 2027);
  });

  it('is brighter than the rest of the year, in every skin', () => {
    for (const skin of SKINS) {
      const own = LIGHTING[skin];
      const party = newyear.lighting(skin);
      assert.ok(party.ambientIntensity >= own.ambientIntensity && party.sunIntensity >= own.sunIntensity, skin);
    }
  });

  it('is the only season with a big moment', () => {
    for (const kit of KITS) assert.equal(built(kit.id).decor.cheer !== undefined, kit.id === 'newyear', kit.id);
  });
});

describe('the office pet', () => {
  const at = (year: number, month: number, day: number): Date => new Date(year, month - 1, day, 12);

  it('is the season’s own while it is on: Byte at Halloween, Gobbles, Ruby, then Midnight', () => {
    const days: [Date, string][] = [
      [at(2026, 10, 20), 'Byte'],
      [at(2026, 11, 18), 'Gobbles'],
      [at(2026, 12, 10), 'Ruby'],
      [at(2026, 12, 30), 'Midnight'],
      [at(2027, 1, 1), 'Midnight'],
    ];
    for (const [date, name] of days) assert.equal(PETS[petFor(seasonFor(date, false, true))].name, name, date.toDateString());
  });

  it('is Byte out of season, with seasonal decorations off, and in a generated office', () => {
    assert.equal(petFor(seasonFor(at(2026, 9, 1), false, true)), 'byte');
    for (const date of [at(2026, 11, 18), at(2026, 12, 10), at(2026, 12, 30)]) {
      assert.equal(petFor(seasonFor(date, false, false)), 'byte', `seasonal off, ${date.toDateString()}`);
      assert.equal(petFor(seasonFor(date, true, true)), 'byte', `generated, ${date.toDateString()}`);
    }
  });
});
