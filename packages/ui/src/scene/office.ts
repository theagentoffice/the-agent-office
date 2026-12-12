import * as THREE from 'three';
import { BUILT_IN_PAM_ID, DEFAULT_LOOK, PAM_NOTE_BUBBLE, displayKey, goalTag, lastSaid, parentOf, type Activity, type Agent, type AgentStatus, type Message } from '@shared';
import { hashString } from '../state/look.js';
import { loadEnabledPerks, onPerksChange } from '../state/perks.js';
import { onPetsChange, petsEnabled } from '../state/pets.js';
import { activeSeason, dayKey, onSeasonChange, seasonalEnabled, type SeasonId } from '../state/season.js';
import { loadTurn, saveTurn, type Store } from '../state/store.js';
import { mountBugBlaster } from '../ui/bugblaster.js';
import { $, el as makeEl, iconSvg, iconText, setRichText, TEXT_ICONS } from '../ui/dom.js';
import { STATUS_LABELS } from '../ui/worker.js';
import { dragWorker } from '../ui/spaces.js';
import { HAIRS, SHIRTS, SKINS, disposeRoom, pick, rand } from './boxkit.js';
import { DESK_TOPS, SPOTS, besidePlace, buildDesks, buildReception, route, seatPlace, setScreen, type Desk, type LampShade, type Place, type Spot } from './desks.js';
import { buildPerson, pose, type Costume, type Person, type Pose, type Uniform } from './person.js';
import { petLayer, petRoom, type PetKind, type PetRoom } from './pets.js';
import { ink } from './ink.js';
import { manga } from './manga.js';
import type { Pass } from './pass.js';
import { MONO_LOOK, buildRoom, type RoomFixtures } from './room.js';
import { SEASON_LAYERS, petFor, type SeasonDecor, type SeasonLayer } from './seasons.js';
import { onRenderStylePicked, pickedRenderStyle, shadedAs, type RenderStyle } from './shading.js';
import { LIGHTING, MONO_LIGHTING, drawnAs, type Skin } from './skin.js';
import { shelter, softenSun } from './smooth.js';
import { lookFor } from './looks.js';
import { roomStyle, type RoomStyle } from './style.js';
import { cachedManifest, officeManifest } from '../state/offices.js';
import { baseRoom, userOfficeId, type RoomChoice } from '../state/store.js';
import type { OfficeManifest } from '@shared';
import { QUEST_SPOTS, agentReady, firstDayShown, nextQuest } from './quests.js';
import { FRAME, ROOM_CENTER, WALLS, azimuth, camOffset, farWalls, mirrored, panAxes, viewHeight } from './view.js';

/** What the rest of the page may ask of the room. */
export const officeView = {
  /** Where a point in the room is on screen, in pixels within the stage, or null while the room is hidden. */
  project: (_x: number, _y: number, _z: number): { x: number; y: number } | null => null,
};

/** How bright the room is before the agent CLI powers it up, as a share of its full light. */
const DARK = 0.22;
/** Seconds between one desk lamp coming on and the next, when the office powers up. */
const LAMP_STAGGER = 0.35;
/** Seconds the view takes to turn a quarter of the way round the room. */
const TURN_SECONDS = 0.35;

/**
 * The 3D office.
 *
 * The server owns all state. This module owns only where a worker is standing
 * and which way it is facing: everything a worker *is* comes from the store,
 * and every frame reconciles the floor against it.
 *
 * Replaces the M1 roster stand-in. The store contract is unchanged, so the
 * panels and HUD are untouched.
 */

/** How a status reads on the floor, separate from how it reads in the panel. */
type Look = 'working' | 'needs' | 'review' | 'quiet';

function lookOf(status: AgentStatus): Look {
  switch (status) {
    case 'needs_you':
      return 'needs';
    case 'review':
    case 'pr_merged':
    case 'awaiting_review':
    case 'in_review':
      return 'review';
    case 'working':
    case 'starting':
    case 'fixing_findings':
    case 'reviewing':
      return 'working';
    default:
      return 'quiet';
  }
}

type Where = 'desk' | Spot;

/**
 * Where each kind of work is done, so the floor shows what an agent is doing:
 * git and cloud at the server rack, tickets at the board, research at the
 * bookshelves. Thinking and typing are desk work.
 */
const WORK_PLACE: Record<Activity, Where> = {
  idle: 'desk',
  thinking: 'desk',
  typing: 'desk',
  git: 'rack',
  cloud: 'rack',
  tickets: 'board',
  research: 'books',
};

/**
 * Only an idle worker takes one. A raised hand or a finished PR stays put,
 * since the user has to be able to find them, and a worker mid-turn is working.
 */
const BREAKS: Spot[] = ['coffee', 'game', 'vending', 'sofa', 'pinball'];
const isBreak = (where: Where): boolean => (BREAKS as Where[]).includes(where);

/** How long an idle worker stays somewhere before getting up again. */
const STAY: Partial<Record<Where, [number, number]>> = {
  desk: [12, 30],
  coffee: [6, 10],
  game: [18, 36],
  vending: [4, 8],
  sofa: [15, 30],
  pinball: [15, 30],
};

/** In place of the agent's bubble, where that would say nothing about why it is there. */
const SPOT_TEXT: Partial<Record<Where, string>> = {
  coffee: 'Grabbing a coffee',
  game: 'Playing Bug Blaster',
  trophy: 'Posting a win',
  door: 'Heading home',
  vending: 'Getting a snack',
  sofa: 'Taking a break',
  pinball: 'Playing pinball',
};

/**
 * The hire desk a worker belongs at: its own, or for a reviewer or helper,
 * who has none, the desk of its worker. Null when that worker is not in the office.
 */
export function homeDeskIndex(
  agent: { deskIndex: number; reviewingId?: string | null; helpingId?: string | null },
  agents: ReadonlyArray<{ id: string; deskIndex: number }>,
): number | null {
  const parent = parentOf(agent);
  if (!parent) return agent.deskIndex;
  return agents.find((a) => a.id === parent)?.deskIndex ?? null;
}

/**
 * Where at its worker's desk a reviewer or helper stands (see besidePlace):
 * a reviewer at 0, helpers from 1 in the order they were hired.
 */
export function standingSlot(
  agent: { id: string; helpingId?: string | null },
  agents: ReadonlyArray<{ id: string; helpingId?: string | null }>,
): number {
  if (!agent.helpingId) return 0;
  return 1 + Math.max(0, agents.filter((a) => a.helpingId === agent.helpingId).findIndex((a) => a.id === agent.id));
}

/** A helper standing at its lead's desk has no screen of its own to light, so while it works a small bubble says so. */
export function showsWorking(helping: boolean, status: AgentStatus): boolean {
  return helping && status === 'working';
}

/**
 * What a sync does with the people on the floor. On a switch to another
 * space everyone but Pam is taken off on the spot, rather than walking out
 * of the door as a fired worker does, and the new crew is seated at once, as
 * on first paint; otherwise a new hire walks in.
 */
export function floorChange(
  onFloor: ReadonlyArray<{ id: string; builtInPam: boolean }>,
  switched: boolean,
  firstPaint: boolean,
): { drop: string[]; seated: boolean } {
  return { drop: switched ? onFloor.filter((w) => !w.builtInPam).map((w) => w.id) : [], seated: firstPaint || switched };
}

/** How long a routine update stays over a worker before the room quiets down. */
export const BUBBLE_VISIBLE_SECONDS = 8;

/** Requests that still need a person stay visible until their status changes. */
export function bubbleIsVisible(status: AgentStatus, shownAt: number, now: number, hovered = false): boolean {
  return hovered || status === 'needs_you' || status === 'review' || status === 'error' || now - shownAt < BUBBLE_VISIBLE_SECONDS;
}

/** How long a PR-ready or error bubble stays open before it shrinks to an icon. */
export const BUBBLE_COLLAPSE_SECONDS = 30;

/**
 * A finished or failed worker's bubble has said its piece once it has been up
 * a while, so it shrinks to an icon, and opens again while hovered or selected.
 */
export function bubbleIsCollapsed(status: AgentStatus, shownAt: number, now: number, hovered = false, selected = false): boolean {
  return (status === 'review' || status === 'error') && !hovered && !selected && now - shownAt >= BUBBLE_COLLAPSE_SECONDS;
}

/** Break activity explains why an idle worker is away; their last reply is for their desk. */
export function bubbleText(status: AgentStatus, sitting: boolean, where: Where, lastSaid: string, bubble: string, fallback: string): string {
  const spot = !sitting ? SPOT_TEXT[where] : '';
  // A note Pam left stays up over what she last said, until her chat is opened.
  const said = status === 'idle' && bubble !== PAM_NOTE_BUBBLE ? lastSaid : '';
  return spot || said || bubble || fallback;
}

export function drawableSize(el: { clientWidth: number; clientHeight: number }): { width: number; height: number } | null {
  return el.clientWidth > 0 && el.clientHeight > 0 ? { width: el.clientWidth, height: el.clientHeight } : null;
}

/**
 * The season a room is dressed in on `date`: the one on that day, unless
 * seasons are turned off in Settings, and none in a generated office, which
 * its manifest dresses and nothing else.
 */
export function seasonFor(date: Date, generated: boolean, enabled = seasonalEnabled()): SeasonId | null {
  return generated ? null : (activeSeason(date, enabled)?.id ?? null);
}

/**
 * Whether a room built while Pam is still greeting the day throws the day's
 * big moment again: clearing the old room took it away, and the office is
 * built again moments after opening, once the repos have loaded.
 */
export function cheersAgain(greeting: { until: number } | null, now: number): boolean {
  return greeting !== null && now < greeting.until;
}

// Shared with the server, which works out the phone's rows the same way.
export { lastSaid };

/** Seconds at a work spot before moving on, so a run of quick tool calls is not a dance. */
const DWELL = 2.5;
/**
 * Seconds of desk work before walking back to the desk from a work spot.
 * Agents think between one git command and the next, so thinking waits longer.
 */
const THINK_LINGER = 5;
const TYPE_LINGER = 1.2;

const SPEED = 1.7;

/** The k-th place once a spot is full: rows further out from the wall, towards its corridor. */
function crowdPlace(places: Place[], k: number): Place {
  const base = places[k % places.length] as Place;
  const out = Math.sign(base.lane - base.z) || 1;
  return { ...base, z: base.z + out * 0.7 * (1 + Math.floor(k / places.length)) };
}

interface Worker {
  id: string;
  name: string;
  /** The repo whose agent it was hired as, badged after its name. */
  personaRepo: string | null;
  /** "Goal: Dark mode · #2" for a worker on a goal's task (issue #72). */
  goalTag: string | null;
  ticketKey: string;
  status: AgentStatus;
  activity: Activity;
  bubble: string;
  model: string | null;
  lastSaid: string;
  adopted: boolean;
  builtInPam: boolean;
  deskIndex: number;
  /** For a reviewer or helper, its worker; its `desk` is that worker's, which it stands beside. */
  parentId: string | null;
  /** A helper, which says it is working with a bubble rather than a screen. */
  helping: boolean;
  /** Where at that desk it stands. */
  slot: number;
  desk: Desk;
  person: Person;
  /** The look and uniform the figure was built with, to notice when either changes. */
  dressed: string;
  el: HTMLButtonElement;
  mode: Pose;
  /** Where it is, or is walking to, and the exact place there. */
  where: Where;
  spot: Place;
  arrivedAt: number;
  /** Where its status and activity put it, and since when. */
  want: Where;
  wantSince: number;
  /** When an idle worker next gets up, for a break or back from one. */
  breakAt: number;
  path: THREE.Vector2[] | null;
  pi: number;
  t: number;
  /** Set when the agent is done or the server has dropped it, and it is walking out. */
  leaving: boolean;
  /** Whether it goes past the trophy cabinet on the way. */
  trophy: boolean;
  bubbleSize: { w: number; h: number };
  /** What last made the bubble resurface, and when it happened. */
  bubbleMoment: string;
  bubbleShownAt: number;
}

/** A bubble placed on screen: anchored by its bottom centre, so `y` is its bottom edge. */
interface Laid {
  w: Worker;
  x: number;
  y: number;
  depth: number;
}

/** Whether two bubbles overlap enough for the front one to hide the other's text. */
function covers(a: Laid, b: Laid): boolean {
  const sa = a.w.bubbleSize;
  const sb = b.w.bubbleSize;
  const across = (sa.w + sb.w) / 2 - Math.abs(a.x - b.x);
  const down = Math.min(a.y, b.y) - Math.max(a.y - sa.h, b.y - sb.h);
  return across > 0.3 * Math.min(sa.w, sb.w) && down > 0.4 * Math.min(sa.h, sb.h);
}

export function mountOffice(store: Store): void {
  const stageEl = $<HTMLElement>('stage');
  const bubblesEl = $<HTMLElement>('bubbles');
  const reduceMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  /* ---------- three setup ---------- */
  // Leave three's colour management at its default. Disabling it to mimic
  // r128 was tried and measurably washed the room out against the mock.
  const renderer = new THREE.WebGLRenderer({ antialias: true });
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.setClearColor(0x15111c);
  stageEl.appendChild(renderer.domElement);

  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 200);
  const target = new THREE.Vector3(ROOM_CENTER.x, FRAME.lookAt, ROOM_CENTER.z);
  let zoom = 1;
  /**
   * Quarter turns of the camera round the room: where it is headed, and where
   * it is while it eases there. Not wrapped, so a turn always goes the short way.
   */
  let turn = loadTurn();
  let shownTurn = turn;
  let turnFrom = turn;
  let turnStart = 0;

  const ambient = new THREE.AmbientLight(0xffd9a8, 0.38);
  const hemi = new THREE.HemisphereLight(0xffe6c0, 0x3a2a20, 0.35);
  scene.add(ambient, hemi);
  const sun = new THREE.DirectionalLight(0xffc27a, 0.95);
  sun.position.set(-16, 13, 3);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, { left: -16, right: 16, top: 16, bottom: -16, near: 1, far: 60 });
  sun.shadow.bias = -0.0008;
  softenSun(sun);
  sun.target.position.set(ROOM_CENTER.x, 0, ROOM_CENTER.z);
  scene.add(sun, sun.target);

  const world = new THREE.Group();
  scene.add(world);
  let skin: Skin | null = null;
  /**
   * What the room is drawn from: the built-in skin's name, or for a generated
   * office its id and when it was last changed, so an edit rebuilds the room.
   */
  let roomKey = '';
  /** The generated office's style while one is showing; null for a built-in room. */
  let userStyle: RoomStyle | null = null;
  /** Whether the shelves are stocked: the office has found the user's repos. */
  let stocked = true;
  /**
   * The season the room is dressed in, over whichever skin is showing: which
   * one, what it puts on, and its decorations as they were built. Null out of
   * season, with seasonal decorations turned off in Settings, or in a
   * generated office.
   */
  let season: { id: SeasonId; layer: SeasonLayer; decor: SeasonDecor } | null = null;
  /** The light the room is lit by: its own, or the season's shift on it. */
  let roomLight = LIGHTING.office;
  /** How the room is drawn: in the style picked for every room, or its base's own. */
  let render: RenderStyle = 'voxel';
  /** The last pass the room is drawn through for its style (ink and paper, or shelter), and the style it is for. */
  let finish: { style: RenderStyle | 'manga'; pass: Pass } | null = null;
  /** Byte the cat, or the season's pet in its place, unless pets are switched off in Settings. Built into the room, so a new room brings it back as it was. */
  const pets = petLayer({ on: petsEnabled(), reduceMotion });
  /** The desks someone is at, which the pet likes to keep company. */
  let taken = new Set<number>();

  /* ---------- the first day ---------- */

  // The office is dark until the agent CLI answers; then the light comes up
  // and the desk lamps come on one by one.
  let powered = true;
  let lightLevel = 1;
  let lampsOnAt = -Infinity;

  // A pulsing ring under the next quest's object. The camera stays where it is, so the whole office comes to life in view.
  const questRing = new THREE.Mesh(
    new THREE.RingGeometry(0.55, 0.78, 32),
    new THREE.MeshBasicMaterial({ color: 0xffcf4a, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }),
  );
  questRing.rotation.x = -Math.PI / 2;
  questRing.position.y = 0.03;
  questRing.visible = false;
  scene.add(questRing);
  let fixtures!: RoomFixtures;
  let desks: Desk[] = [];
  let lamps: THREE.PointLight[] = [];
  let shades: LampShade[] = [];
  let deskTargets: THREE.Mesh[] = [];
  let receptionDesk!: Desk;

  const ring = new THREE.Mesh(
    new THREE.RingGeometry(0.42, 0.56, 24),
    new THREE.MeshBasicMaterial({ color: 0xf2a93b, side: THREE.DoubleSide }),
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.02;
  ring.visible = false;
  scene.add(ring);

  const workers = new Map<string, Worker>();
  const pickables: THREE.Object3D[] = [];
  /** Scene seconds. They stop with the frames while the tab is hidden, so no break runs out unseen. */
  let now = 0;

  /* ---------- sync with the store ---------- */

  /**
   * Builds the room and desks in a skin, replacing whatever was there. The
   * layout is the same in every skin, so workers stay exactly where they are
   * and only their desk's monitor is swapped.
   */
  function furnish(choice: RoomChoice, nextStocked = stocked, date = new Date()): void {
    const want = roomWanted(choice);
    // A generated office still being fetched: the room stays as it is (or, on the very first build, is the office until it arrives).
    if (!want && skin) return;
    const next: Skin = want?.base ?? 'office';
    const key = want?.key ?? 'pending';
    const manifest = want?.manifest ?? null;
    // The season is the built-in rooms' own: a generated office is dressed by its manifest and nothing else.
    const dressed = seasonFor(date, manifest !== null);
    const mono = choice === 'mono';
    const { style, finish: look } = drawnAs(choice, pickedRenderStyle(), next);
    // By which season, so the night one gives way to the next the room changes with it.
    if (key === roomKey && nextStocked === stocked && dressed === (season?.id ?? null) && style === render) return;
    skin = next;
    roomKey = key;
    userStyle = manifest ? roomStyle(manifest, { reduceMotion }) : null;
    render = style;
    stocked = nextStocked;
    // A desk's screen shows one of its two materials, so the other is not in the scene to be found.
    const retiring = desks.flatMap((d) => [d.screenOn, d.screenOff]);
    if (receptionDesk) retiring.push(receptionDesk.screenOn, receptionDesk.screenOff);
    disposeRoom(world, retiring);
    world.clear();
    shadedAs(render, () => {
      fixtures = buildRoom(world, next, stocked, userStyle ?? undefined, mono ? MONO_LOOK : undefined);
      fixtures.setItemVisibility(loadEnabledPerks());
      // Built into the room's own group, so clearing the room takes the season
      // with it and nothing of it survives the window.
      if (dressed) {
        const layer = SEASON_LAYERS[dressed];
        season = { id: dressed, layer, decor: layer.build(world, fixtures.walls, { skin: next, reduceMotion, date }) };
        if (cheersAgain(greeting, now)) season.decor.cheer?.(greetedOn);
      } else season = null;
      faceView();
      ({ desks, lamps, shades, hitTargets: deskTargets } = buildDesks(world, next, userStyle ?? undefined));
      const reception = buildReception(world, next, BUILT_IN_PAM_ID, userStyle ?? undefined);
      receptionDesk = reception.desk;
      deskTargets.push(...reception.hitTargets);
      // In the room's own group and its style, so a new skin, style or season takes the pet with the room and brings back one: the season's own, or Byte.
      pets.build(world, petsRoom(next), petFor(dressed));
      for (const w of workers.values()) {
        w.desk = deskOf(w) ?? w.desk;
        if (w.builtInPam) {
          w.person.root.position.set(receptionDesk.x, 0, receptionDesk.z);
          w.person.root.rotation.y = receptionDesk.rot;
        }
        applyScreen(w);
      }
      fixtures.redrawBoard(counts);
      fixtures.redrawIdeas(ideaCounts);
      fixtures.drawTrophies(counts.done);
    });
    if (finish?.style !== look) {
      finish?.pass.dispose();
      const last = look === 'manga' ? manga(renderer) : look === 'storybook' ? ink(renderer) : look === 'smooth' ? shelter(renderer) : null;
      finish = last && { style: look, pass: last };
    }

    // Manga keeps its pale light in every season: the dark of a haunted office is what it isn't.
    roomLight = userStyle ? userStyle.lighting : mono ? MONO_LIGHTING : season ? season.layer.lighting(next) : LIGHTING[next];
    renderer.setClearColor(roomLight.clear);
    ambient.color.set(roomLight.ambient);
    hemi.color.set(roomLight.sky);
    hemi.groundColor.set(roomLight.ground);
    sun.color.set(roomLight.sun);
    // From where the skin says, moved with the middle of the floor so it shines the same way.
    const [sx, sy, sz] = roomLight.sunAt;
    sun.position.set(sx + ROOM_CENTER.x, sy, sz + ROOM_CENTER.z);
    // Intensities follow the power, every frame.
    redressAll();
  }

  /** What the room offers the pet: its base's floor and windows, the perks switched on, and the desks, unless a decoration takes them. */
  function petsRoom(base: Skin, perks = loadEnabledPerks()): PetRoom {
    const manifest = userStyle?.manifest;
    return petRoom(base, { minimal: userStyle?.minimal, perks, deskDecor: manifest?.decorations.some((d) => d.slot === 'desk') });
  }

  /**
   * What the choice is drawn as: a built-in skin (the office, for
   * Manga), or a generated office's base and manifest. Null while the
   * office's manifest is still on its way, which is fetched here and the room
   * built when it lands. A choice the list does not have, or a manifest that
   * fails the contract, is the plain office.
   */
  function roomWanted(choice: RoomChoice): { base: Skin; manifest: OfficeManifest | null; key: string } | null {
    const id = userOfficeId(choice);
    if (id === null) return { base: baseRoom(choice), manifest: null, key: choice };
    const summary = store.state.offices.find((o) => o.id === id);
    if (!summary) return store.state.officesLoaded ? { base: 'office', manifest: null, key: 'office' } : null;
    const m = cachedManifest(id, summary.updatedAt);
    if (m === undefined) {
      void officeManifest(id, summary.updatedAt).then(() => {
        if (store.state.view === 'office') furnish(store.state.room, store.state.repos.length > 0);
      });
      return null;
    }
    return m ? { base: m.base, manifest: m, key: `user:${id}@${summary.updatedAt}` } : { base: 'office', manifest: null, key: 'office' };
  }

  /** Dresses everyone again where what they wear has changed, as when a room, its uniforms or its looks do. */
  function redressAll(): void {
    for (const w of workers.values()) {
      const agent = store.state.agents.find((a) => a.id === w.id);
      if (agent && w.dressed !== dressKey(agent)) redress(w, agent);
    }
  }

  /**
   * Builds the room again where it stands, for a Settings toggle (the season
   * on or off, a style picked to draw it in): it and everyone in it change on
   * the spot rather than at whatever the next update from the server happens to be.
   */
  function refreshRoom(): void {
    if (!skin) return;
    furnish(store.state.room, stocked);
    redressAll();
  }
  onSeasonChange(refreshRoom);
  onRenderStylePicked(refreshRoom);
  // A season comes and goes at midnight, so a room left open across one changes with it, however quiet the office is.
  setInterval(() => {
    if (skin && seasonFor(new Date(), userStyle !== null) !== (season?.id ?? null)) refreshRoom();
  }, 60_000);

  /** Reception for Pam, its worker's desk for a reviewer or helper, otherwise its own. */
  function deskOf(a: { builtInPam: boolean; deskIndex: number; reviewingId?: string | null; helpingId?: string | null }): Desk | undefined {
    if (a.builtInPam) return receptionDesk;
    const index = homeDeskIndex(a, store.state.agents);
    return index === null ? undefined : desks[index % desks.length];
  }

  /** Where 'desk' means for a worker: its seat, or a reviewer's or helper's place behind the worker. */
  function homePlace(w: { parentId: string | null; slot: number; desk: Desk }): Place {
    return w.parentId ? besidePlace(w.desk, w.slot) : seatPlace(w.desk);
  }

  function addWorker(agent: Agent, fromDoor: boolean): void {
    const desk = deskOf(agent);
    if (!desk) return;
    const parentId = parentOf(agent);
    const slot = standingSlot(agent, store.state.agents);

    const person = dress(agent);

    const el = document.createElement('button');
    el.className = 'bubble';
    el.type = 'button';
    el.addEventListener('click', (e) => {
      e.stopPropagation();
      store.selectAgent(agent.id);
    });
    // Dropped on a space's tab, the worker moves there; sync says when there is another space to drop it on.
    el.addEventListener('dragstart', (e) => {
      const now = store.state.agents.find((a) => a.id === agent.id);
      if (now) dragWorker(e, now, store.state.agents);
    });
    el.addEventListener('pointerenter', () => { hoveredBubbleId = agent.id; });
    el.addEventListener('pointerleave', () => { if (hoveredBubbleId === agent.id) hoveredBubbleId = null; });
    el.addEventListener('focus', () => { hoveredBubbleId = agent.id; });
    el.addEventListener('blur', () => { if (hoveredBubbleId === agent.id) hoveredBubbleId = null; });
    bubblesEl.appendChild(el);

    const w: Worker = {
      id: agent.id,
      name: agent.name,
      personaRepo: agent.personaRepo ?? null,
      goalTag: goalTag(agent, store.state.goals),
      ticketKey: agent.ticketKey,
      status: agent.status,
      activity: agent.activity,
      bubble: bubbleOf(agent),
      model: agent.model,
      lastSaid: '',
      adopted: agent.adopted,
      builtInPam: agent.builtInPam,
      deskIndex: agent.deskIndex,
      parentId,
      helping: !!agent.helpingId,
      slot,
      desk,
      person,
      dressed: dressKey(agent),
      el,
      mode: parentId ? 'stand' : 'sit',
      where: 'desk',
      spot: homePlace({ parentId, slot, desk }),
      arrivedAt: now,
      want: 'desk',
      wantSince: now,
      breakAt: now + rand(4, 16),
      path: null,
      pi: 0,
      t: Math.random() * 10,
      leaving: false,
      trophy: false,
      bubbleSize: { w: 0, h: 0 },
      bubbleMoment: '',
      bubbleShownAt: now,
    };

    if (fromDoor && !agent.builtInPam) {
      const door = SPOTS.door[0] as Place;
      person.root.position.set(door.x, 0, door.z);
      w.where = 'door';
      w.spot = door;
      goTo(w, 'desk');
    } else {
      person.root.position.set(w.spot.x, 0, w.spot.z);
      person.root.rotation.y = w.spot.face;
    }

    workers.set(agent.id, w);
    applyScreen(w);
  }

  /** On the Imperial deck the workers are stormtroopers and Pam is an officer. */
  function uniformOf(agent: Agent): Uniform {
    if (skin !== 'imperial' || userStyle) return null;
    return agent.builtInPam ? 'officer' : 'trooper';
  }

  /** In season everyone is in costume, over their own clothes and over the deck's armour alike. */
  function costumeOf(agent: Agent): Costume {
    return season ? season.layer.costumeFor(agent.id, agent.builtInPam) : null;
  }

  /** What a figure is built from, so a new look, a uniform or a costume rebuilds it. */
  function dressKey(agent: Agent): string {
    // A generated office dresses everyone from its looks, which one by who they are, and rebuilds them when it changes.
    const custom = userStyle ? `${roomKey}/${lookFor(userStyle.manifest, agent.id, agent.builtInPam).index}` : '';
    return `${render}/${uniformOf(agent) ?? ''}${costumeOf(agent) ?? ''}${JSON.stringify(agent.look)}${custom}`;
  }

  /**
   * Builds the figure for a worker and makes it clickable. Colours are seeded
   * from the agent id, so a worker keeps its face across restarts; the look
   * on top is whatever was picked for it in the Workers list, under the
   * room's uniform if it has one.
   */
  function dress(agent: Agent): Person {
    const h = hashString(agent.id);
    const person = shadedAs(render, () =>
      buildPerson(
        agent.look.shirtColor ?? (SHIRTS[h % SHIRTS.length] as string),
        agent.look.hairColor ?? (HAIRS[(h >>> 3) % HAIRS.length] as string),
        SKINS[(h >>> 6) % SKINS.length] as string,
        agent.look,
        uniformOf(agent),
        costumeOf(agent),
        userStyle ? lookFor(userStyle.manifest, agent.id, agent.builtInPam).look : null,
      ),
    );
    person.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) {
        o.userData.agentId = agent.id;
        pickables.push(o);
      }
    });
    scene.add(person.root);
    return person;
  }

  /** Swaps in a newly dressed figure where the old one stood, mid-pose. */
  function redress(w: Worker, agent: Agent): void {
    const old = w.person;
    scene.remove(old.root);
    for (let i = pickables.length - 1; i >= 0; i--) {
      if (pickables[i]?.userData.agentId === w.id) pickables.splice(i, 1);
    }
    w.person = dress(agent);
    w.person.root.position.copy(old.root.position);
    w.person.root.rotation.copy(old.root.rotation);
    w.dressed = dressKey(agent);
  }

  function dropWorker(w: Worker): void {
    scene.remove(w.person.root);
    for (let i = pickables.length - 1; i >= 0; i--) {
      if (pickables[i]?.userData.agentId === w.id) pickables.splice(i, 1);
    }
    w.el.remove();
    if (!w.parentId) setScreen(w.desk, false);
    workers.delete(w.id);
  }

  /** The monitor glows only when someone is actually seated and working. A reviewer's or helper's is the worker's to light. */
  function applyScreen(w: Worker): void {
    if (w.parentId) return;
    setScreen(w.desk, w.mode === 'sit' && w.status === 'working');
  }

  function goTo(w: Worker, where: Where): void {
    const to = where === 'desk' ? homePlace(w) : placeAt(w, where);
    w.path = route(w.spot, to);
    w.pi = 0;
    w.mode = 'walk';
    w.where = where;
    w.spot = to;
    applyScreen(w);
  }

  /** The first free place at a spot, or else one in a row behind the others. */
  function placeAt(w: Worker, spot: Spot): Place {
    const places = SPOTS[spot];
    const taken = [...workers.values()].filter((o) => o !== w && o.where === spot).map((o) => o.spot);
    const free = places.find((p) => !taken.includes(p));
    if (free) return free;
    for (let k = 0; ; k++) {
      const p = crowdPlace(places, k);
      if (!taken.some((o) => o.x === p.x && o.z === p.z)) return p;
    }
  }

  function hasRoom(w: Worker, spot: Spot): boolean {
    return SPOTS[spot].some((p) => ![...workers.values()].some((o) => o !== w && o.spot === p));
  }

  /**
   * Pam's line for the first open of the day while the season is on, which
   * stands in for her usual bubble until it has had its moment over her head.
   */
  let greeting: { text: string; until: number } | null = null;
  /** The day she last asked after it: she asks once a day, in a page left open overnight as well. */
  let greetedOn = '';

  function armGreeting(): void {
    const today = dayKey();
    if (!season || greetedOn === today) return;
    greetedOn = today;
    const line = season.layer.takeGreeting(today);
    if (!line) return;
    greeting = { text: line, until: now + 12 };
    // The first open of the day is the moment for a season's big one, on the day it has one.
    season.decor.cheer?.(today);
  }

  /** What a worker's bubble says: Pam's seasonal greeting, while it is owed and she has left no note, or the agent's own. */
  function bubbleOf(agent: Agent): string {
    if (agent.builtInPam && agent.bubble !== PAM_NOTE_BUBBLE && greeting && now < greeting.until) return greeting.text;
    return store.bubbleOf(agent);
  }

  /**
   * Reconciles the floor against the store: the agents of the space on
   * screen, with Pam.
   *
   * A worker the server has dropped is not deleted on the spot: it collects
   * its trophy and walks out of the door, which is the only reason this scene
   * keeps workers the store no longer knows about. A switch to another space
   * is not that: see floorChange.
   */
  function sync(agents: Agent[], messages: Message[], firstPaint: boolean, switched: boolean): void {
    const seen = new Set<string>();
    const said = lastSaid(messages);
    const change = floorChange([...workers.values()], switched, firstPaint);
    for (const id of change.drop) dropWorker(workers.get(id)!);

    for (const agent of agents) {
      seen.add(agent.id);
      const existing = workers.get(agent.id);
      if (!existing) {
        // On first paint, and in a space just switched to, everyone is
        // already at their desk; otherwise a new hire walks in through the door.
        addWorker(agent, !change.seated);
        continue;
      }

      const statusChanged = existing.status !== agent.status;
      // A room switch runs just before this, so a uniform goes on or comes off on the same update.
      if (existing.dressed !== dressKey(agent)) redress(existing, agent);
      existing.name = agent.name;
      existing.personaRepo = agent.personaRepo ?? null;
      existing.goalTag = goalTag(agent, store.state.goals);
      existing.ticketKey = agent.ticketKey;
      existing.bubble = bubbleOf(agent);
      existing.model = agent.model;
      existing.lastSaid = said.get(agent.id) ?? '';
      existing.adopted = agent.adopted;
      existing.status = agent.status;
      existing.activity = agent.activity;
      // A helper hired earlier went home, so the ones after it close up.
      const slot = standingSlot(agent, store.state.agents);
      if (existing.parentId && slot !== existing.slot) {
        existing.slot = slot;
        if (existing.where === 'desk' && !existing.leaving) goTo(existing, 'desk');
      }
      if (statusChanged) {
        applyScreen(existing);
        // Someone who just stopped working gets up soon, not half a minute later.
        if (agent.status === 'idle') {
          existing.breakAt = now + (existing.where === 'desk' ? rand(3, 8) : rand(0.5, 2));
        }
        if (agent.status === 'done' && !existing.leaving) {
          existing.leaving = true;
          celebrate(existing);
        }
      }
    }

    for (const w of [...workers.values()]) {
      if (seen.has(w.id) || w.leaving) continue;
      // Moved to another space, not gone home: it is taken off as on a switch.
      if (store.state.agents.some((a) => a.id === w.id)) {
        dropWorker(w);
        continue;
      }
      // Gone from the server. Let it walk out rather than vanish.
      //
      // The lap past the trophy cabinet belongs to a worker who reached
      // 'done', and the status change above has already set it going. Anyone
      // else left for another reason — fired, mostly — and a victory lap
      // would have the office telling a story that did not happen. Either way
      // the walk happens in step(), which runs every frame; a sync does not.
      w.leaving = true;
      w.trophy = false;
      if (w.status === 'done') celebrate(w);
    }

    // A worker's bubble can be dragged on to another space's tab once there is one.
    const spaced = store.state.spaces.length > 1;
    for (const w of workers.values()) w.el.draggable = spaced && !w.builtInPam && !w.parentId && !w.leaving;
  }

  /**
   * How a finished ticket is marked: a lap past the trophy cabinet to post the
   * win, or, while a season is on, its burst (sweets, leaves, snow or
   * confetti) over the worker's head where it stands and then straight out of
   * the door.
   */
  function celebrate(w: Worker): void {
    if (!season) {
      w.trophy = true;
      return;
    }
    w.trophy = false;
    const at = w.person.root.position;
    season.decor.pop(at.x, w.mode === 'sit' ? 1.95 : 2.15, at.z);
  }

  /* ---------- per-frame movement ---------- */

  /** Where the worker's status and activity say it should be. */
  function wanted(w: Worker): Where {
    if (w.builtInPam) return 'desk';
    switch (w.status) {
      case 'working':
        return WORK_PLACE[w.activity];
      case 'needs_you':
        // A request mid-turn is answered where the work is. A question at the
        // end of a turn is asked from the desk, and nobody asks from the arcade.
        return w.activity === 'idle' || isBreak(w.where) ? 'desk' : w.where;
      default:
        return 'desk';
    }
  }

  /** Picks where a worker goes next. Only runs while it is not walking. */
  function decide(w: Worker): void {
    if (w.builtInPam) return;
    if (w.leaving) {
      if (!w.trophy) goTo(w, 'door');
      else if (w.where !== 'trophy') goTo(w, 'trophy');
      else if (now - w.arrivedAt >= 2.6) {
        w.trophy = false;
        goTo(w, 'door');
      }
      return;
    }

    // With the server gone we no longer know what anyone is doing, so nobody
    // sets off anywhere new. Walkers still finish their current trip rather
    // than stopping mid-stride.
    if (!connected) return;

    // A reviewer or helper stays at the worker's desk until it leaves, waiting or not.
    if (w.parentId) {
      if (w.where !== 'desk') goTo(w, 'desk');
      return;
    }

    if (w.status === 'idle') {
      takeBreak(w);
      return;
    }

    if (w.want === w.where) return;
    if (now - w.arrivedAt < (isBreak(w.where) ? 0.5 : DWELL)) return;
    if (w.want === 'desk' && w.status === 'working' && !isBreak(w.where)) {
      const linger = w.activity === 'typing' ? TYPE_LINGER : THINK_LINGER;
      if (now - w.wantSince < linger) return;
    }
    goTo(w, w.want);
  }

  /** An idle worker goes back and forth between its desk and a break. */
  function takeBreak(w: Worker): void {
    if (now < w.breakAt) return;
    if (isBreak(w.where)) {
      goTo(w, 'desk');
      return;
    }
    const open = BREAKS.filter((b) => hasRoom(w, b));
    if (open.length) goTo(w, pick(open));
    else if (w.where !== 'desk') goTo(w, 'desk');
    else w.breakAt = now + rand(5, 10);
  }

  function arrive(w: Worker): void {
    w.path = null;
    w.arrivedAt = now;
    if (w.where === 'door') {
      dropWorker(w);
      return;
    }
    if (w.where === 'desk') {
      w.mode = w.parentId ? 'stand' : 'sit';
      w.person.root.position.set(w.spot.x, 0, w.spot.z);
      w.person.root.rotation.y = w.spot.face;
    } else {
      w.mode = 'stand';
    }
    const [lo, hi] = STAY[w.where] ?? [2, 5];
    w.breakAt = now + rand(lo, hi);
    applyScreen(w);
  }

  function step(w: Worker, dt: number): void {
    w.t += dt;

    if (w.builtInPam) {
      w.mode = 'sit';
      w.where = 'desk';
      w.person.root.position.set(w.desk.x, 0, w.desk.z);
      w.person.root.rotation.y = w.desk.rot;
      pose(w.person, {
        mode: 'sit', t: w.t, look: lookOf(w.status), place: null,
        thinking: w.status === 'working', mirror: false, reduceMotion,
      });
      return;
    }

    const want = wanted(w);
    if (want !== w.want) {
      w.want = want;
      w.wantSince = now;
    }

    if (w.mode === 'walk' && w.path) {
      const pos = w.person.root.position;
      let remain = SPEED * dt;
      while (remain > 0 && w.path) {
        const tp = w.path[w.pi];
        if (!tp) {
          arrive(w);
          break;
        }
        const dx = tp.x - pos.x;
        const dz = tp.y - pos.z;
        const d = Math.hypot(dx, dz);
        if (d < 1e-4) {
          if (++w.pi >= w.path.length) {
            arrive(w);
            break;
          }
          continue;
        }
        const mv = Math.min(d, remain);
        pos.x += (dx / d) * mv;
        pos.z += (dz / d) * mv;
        remain -= mv;
        turnTo(w, Math.atan2(dx, dz), dt * 12);
        if (mv >= d && ++w.pi >= w.path.length) {
          arrive(w);
          break;
        }
      }
    } else {
      decide(w);
      if (w.mode === 'stand') turnTo(w, w.spot.face, dt * 10);
    }

    const ry = w.person.root.rotation.y;
    pose(w.person, {
      mode: w.mode,
      t: w.t,
      look: lookOf(w.status),
      place: w.mode === 'stand' && w.where !== 'desk' ? w.where : null,
      // Mid-turn with nothing reported yet is thinking too.
      thinking: w.activity === 'thinking' || w.activity === 'idle',
      // Whether its right side faces away from the camera, wherever that is round the room.
      mirror: mirrored(ry, azimuth(shownTurn)),
      reduceMotion,
    });
  }

  function turnTo(w: Worker, heading: number, rate: number): void {
    let diff = heading - w.person.root.rotation.y;
    diff = Math.atan2(Math.sin(diff), Math.cos(diff));
    w.person.root.rotation.y += diff * Math.min(1, rate);
  }

  /* ---------- bubbles ---------- */

  const v3 = new THREE.Vector3();
  let selectedId: string | null = null;
  let hoveredId: string | null = null;
  let hoveredBubbleId: string | null = null;
  let connected = false;

  function updateBubbles(): void {
    const W = stageEl.clientWidth;
    const H = stageEl.clientHeight;
    const laid: Laid[] = [];

    for (const w of workers.values()) {
      const pos = w.person.root.position;
      const sitting = w.mode === 'sit';
      v3.set(pos.x, sitting ? 1.95 : 2.15, pos.z).project(cam);

      const status = STATUS_LABELS[w.status];
      const text = bubbleText(w.status, sitting, w.where, w.lastSaid, w.bubble, status.label);
      // A new update or a change of scene (walking to coffee, returning to the
      // desk, and so on) gets its own full display window.
      const moment = `${w.status}|${w.activity}|${w.mode}|${w.where}|${text}`;
      if (w.bubbleMoment !== moment) {
        w.bubbleMoment = moment;
        w.bubbleShownAt = now;
      }
      const hovered = hoveredId === w.id || hoveredBubbleId === w.id;
      const visible = bubbleIsVisible(w.status, w.bubbleShownAt, now, hovered);
      // Once its update has had its moment, a working helper's bubble stays up as a small icon.
      const working = showsWorking(w.helping, w.status) && !visible;
      const shown = visible || working;
      w.el.hidden = !shown;
      if (!shown) continue;
      laid.push({ w, x: ((v3.x + 1) / 2) * W, y: ((1 - v3.y) / 2) * H, depth: v3.z });
      const compact = working || bubbleIsCollapsed(w.status, w.bubbleShownAt, now, hovered, selectedId === w.id);
      const cls =
        'bubble' +
        (compact ? ' compact' : '') +
        (w.status === 'needs_you' ? ' needs' : '') +
        (w.status === 'review' && !w.leaving ? ' review' : '') +
        (w.status === 'error' ? ' error' : '') +
        (w.adopted && sitting && w.status === 'idle' ? ' adopted' : '') +
        (selectedId === w.id ? ' sel' : '');
      // Shrinking or opening changes the bubble's size, which the lifting below relies on.
      let resized = false;
      if (w.el.className !== cls) {
        resized = w.el.classList.contains('compact') !== compact;
        w.el.className = cls;
      }

      const label = `${status.label}|${w.model}|${text}|${w.name}|${w.personaRepo}|${w.ticketKey}|${w.goalTag}`;
      if (w.el.dataset.l !== label) {
        w.el.dataset.l = label;
        w.el.textContent = '';
        const small = document.createElement('small');
        small.className = 'bubble-head';
        const name = makeEl('span', 'bubble-name', `${w.name}, ${displayKey(w.ticketKey)}`);
        if (w.personaRepo) {
          const badge = makeEl('span', 'repo-badge', w.personaRepo);
          badge.title = `An agent from ${w.personaRepo}`;
          name.appendChild(badge);
        }
        small.appendChild(name);
        const head = makeEl('span', 'st', status.label);
        head.style.setProperty('--st', status.color);
        // Manga draws each status as a shape instead of its colour.
        head.dataset.status = w.status;
        if (w.model) head.appendChild(makeEl('span', 'md', w.model));
        w.el.appendChild(small);
        small.appendChild(head);
        // Its goal and task on a line of their own, under the name (issue #72).
        if (w.goalTag) w.el.appendChild(makeEl('span', 'goal-tag', w.goalTag));
        // A bubble is one line over a worker's head, so the command inside it
        // is set in mono but without a box around it — the backticks showing
        // as characters was the thing to be rid of.
        if (text !== status.label) {
          const line = makeEl('span', 'tx');
          setRichText(line, text);
          w.el.appendChild(line);
        }
        // All a shrunk bubble shows; the label below still reads out in full.
        if (w.status === 'review' || w.status === 'error' || showsWorking(w.helping, w.status)) {
          const icon = makeEl('span', 'bubble-icon', w.status === 'error' ? '!' : null);
          if (w.status === 'review') icon.innerHTML = iconSvg(TEXT_ICONS.check, 'bubble-check');
          else if (w.status === 'working') icon.innerHTML = iconSvg(TEXT_ICONS.working, 'bubble-dots');
          icon.setAttribute('aria-hidden', 'true');
          icon.style.setProperty('--st', status.color);
          w.el.appendChild(icon);
        }
        w.el.setAttribute('aria-label', `${w.name}, ${displayKey(w.ticketKey)}${w.goalTag ? `, ${w.goalTag}` : ''}, ${status.label}${w.model ? `, ${w.model}` : ''}: ${text}`);
        resized = true;
      }
      // Measured here, when the size changes, so the frame loop never forces a layout.
      if (resized) w.bubbleSize = { w: w.el.offsetWidth, h: w.el.offsetHeight };
    }

    // Workers side by side at a spot would hide each other's bubbles, so the
    // one further back moves up above the one in front. Neighbouring desks
    // overlap only at the edges, and stay where they are.
    laid.sort((a, b) => a.depth - b.depth);
    laid.forEach((a, i) => {
      for (let lifts = 0; lifts < i; lifts++) {
        const front = laid.slice(0, i).find((b) => covers(a, b));
        if (!front) break;
        a.y = front.y - front.w.bubbleSize.h - 4;
      }
      a.w.el.style.left = `${a.x}px`;
      a.w.el.style.top = `${a.y}px`;
      a.w.el.style.zIndex = String(Math.round(1000 - a.depth * 500));
    });

    const sel = selectedId ? workers.get(selectedId) : null;
    ring.visible = !!sel;
    if (sel) {
      ring.position.x = sel.person.root.position.x;
      ring.position.z = sel.person.root.position.z;
    }
  }

  /* ---------- the cat's bubble ---------- */

  /** Seconds a click on a pet shows its name. */
  const PET_BUBBLE_SECONDS = 3.5;
  const petBubble = makeEl('div', 'bubble pet');
  petBubble.hidden = true;
  petBubble.setAttribute('role', 'status');
  bubblesEl.appendChild(petBubble);
  let petShown: { kind: PetKind; until: number } | null = null;

  /** Says a pet's name over its head for a few seconds: never the worker panel. */
  function showPet(kind: PetKind): void {
    petShown = { kind, until: now + PET_BUBBLE_SECONDS };
  }

  function updatePetBubble(): void {
    const label = petShown && now < petShown.until ? pets.label(petShown.kind) : null;
    petBubble.hidden = !label;
    if (!label) return;
    const said = `${label.name}|${label.asleep}`;
    if (petBubble.dataset.l !== said) {
      petBubble.dataset.l = said;
      iconText(petBubble, label.asleep ? TEXT_ICONS.asleep : TEXT_ICONS.awake, label.name);
      // The icon says how it is; a screen reader, which skips the icon, hears it in words.
      petBubble.append(makeEl('span', 'sr', label.asleep ? ', asleep' : ', awake'));
    }
    v3.set(label.x, label.y, label.z).project(cam);
    petBubble.style.left = `${((v3.x + 1) / 2) * stageEl.clientWidth}px`;
    petBubble.style.top = `${((1 - v3.y) / 2) * stageEl.clientHeight}px`;
    petBubble.style.zIndex = String(Math.round(1000 - v3.z * 500) + 1);
  }

  /* ---------- camera & input ---------- */

  function updateCam(): void {
    const W = stageEl.clientWidth || 1;
    const H = stageEl.clientHeight || 1;
    const a = W / H;
    const h = viewHeight(a, zoom);
    cam.left = (-h * a) / 2;
    cam.right = (h * a) / 2;
    cam.top = h / 2;
    cam.bottom = -h / 2;
    const off = camOffset(shownTurn);
    cam.position.set(target.x + off.x, target.y + off.y, target.z + off.z);
    cam.lookAt(target);
    cam.updateProjectionMatrix();
  }

  /**
   * Shows the two walls on the far side of the room and hides the two between
   * the camera and the workers, along with what is mounted on them, and turns
   * whatever else has to keep facing the camera.
   */
  function faceView(): void {
    const far = farWalls(shownTurn);
    for (const w of WALLS) fixtures.walls[w].visible = far.includes(w);
    const az = azimuth(shownTurn);
    if (fixtures.backdrop) fixtures.backdrop.rotation.y = az;
    season?.decor.face?.(az);
  }

  /** A quarter turn of the view round the room: +1 one way, −1 the other. */
  function turnView(by: number): void {
    turn += by;
    saveTurn(turn);
    turnFrom = shownTurn;
    turnStart = now;
    if (reduceMotion) shownTurn = turn;
    updateCam();
    faceView();
  }

  /** Eases the view towards its turn, a frame at a time. */
  function stepTurn(): void {
    if (shownTurn === turn) return;
    const k = Math.min(1, (now - turnStart) / TURN_SECONDS);
    const eased = k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2;
    shownTurn = k >= 1 ? turn : turnFrom + (turn - turnFrom) * eased;
    updateCam();
    faceView();
  }

  function resize(): void {
    const size = drawableSize(stageEl);
    if (!size) return;
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    renderer.setSize(size.width, size.height, false);
    finish?.pass.resize();
    updateCam();
  }
  window.addEventListener('resize', resize);
  new ResizeObserver(resize).observe(stageEl);

  function setZoom(z: number): void {
    zoom = Math.max(0.85, Math.min(3.8, z));
    updateCam();
  }

  const bugBlaster = mountBugBlaster();
  const ray = new THREE.Raycaster();
  const ndc = new THREE.Vector2();
  let drag: { x: number; y: number; sx: number; sy: number; moved: boolean } | null = null;

  function workerAt(cx: number, cy: number): string | null {
    const r = stageEl.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, cam);
    // Not the cat: hovering a worker it walks in front of still shows that worker's bubble.
    return (ray.intersectObjects(pickables, false)[0]?.object.userData.agentId as string | undefined) ?? null;
  }

  stageEl.addEventListener('pointerdown', (e) => {
    drag = { x: e.clientX, y: e.clientY, sx: e.clientX, sy: e.clientY, moved: false };
    stageEl.setPointerCapture(e.pointerId);
  });
  stageEl.addEventListener('pointermove', (e) => {
    if (e.pointerType !== 'touch') hoveredId = workerAt(e.clientX, e.clientY);
    if (!drag) return;
    const dx = e.clientX - drag.x;
    const dy = e.clientY - drag.y;
    if (Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) > 5) {
      drag.moved = true;
      stageEl.classList.add('dragging');
    }
    if (drag.moved) {
      const u = (cam.top - cam.bottom) / stageEl.clientHeight;
      const { right, forward } = panAxes(shownTurn);
      target.x += right.x * -dx * u + forward.x * dy * u * 1.35;
      target.z += right.z * -dx * u + forward.z * dy * u * 1.35;
      target.x = Math.max(-9, Math.min(9, target.x));
      target.z = Math.max(-7, Math.min(11, target.z));
      updateCam();
    }
    drag.x = e.clientX;
    drag.y = e.clientY;
  });
  stageEl.addEventListener('pointerleave', () => { hoveredId = null; });
  stageEl.addEventListener('pointerup', (e) => {
    stageEl.classList.remove('dragging');
    if (drag && !drag.moved) clickAt(e.clientX, e.clientY);
    drag = null;
  });
  stageEl.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      setZoom(zoom * (e.deltaY < 0 ? 1.1 : 0.9));
    },
    { passive: false },
  );

  document.getElementById('zin')?.addEventListener('click', () => setZoom(zoom * 1.2));
  document.getElementById('zout')?.addEventListener('click', () => setZoom(zoom / 1.2));
  document.getElementById('turnLeft')?.addEventListener('click', () => turnView(-1));
  document.getElementById('turnRight')?.addEventListener('click', () => turnView(1));

  /** Whether an object is showing: a hidden wall still catches rays, so what is on it must not take clicks. */
  function shown(o: THREE.Object3D | null): boolean {
    for (; o; o = o.parent) if (!o.visible) return false;
    return true;
  }

  function clickAt(cx: number, cy: number): void {
    const r = stageEl.getBoundingClientRect();
    ndc.set(((cx - r.left) / r.width) * 2 - 1, -((cy - r.top) / r.height) * 2 + 1);
    ray.setFromCamera(ndc, cam);
    const hits = ray.intersectObjects([...pets.targets(), ...pickables, ...fixtures.hitTargets.filter(shown), ...deskTargets], false);
    if (!hits.length) {
      store.patch({ selectedAgentId: null });
      return;
    }
    const u = hits[0]?.object.userData ?? {};
    if (u.pet) showPet(u.pet as PetKind);
    else if (u.agentId) store.selectAgent(u.agentId);
    else if (u.kind === 'board') store.patch({ ticketPanelOpen: true, settingsOpen: false, workersOpen: false, goalsOpen: false, ideasOpen: false, memoryOpen: false });
    else if (u.kind === 'ideas') store.patch({ ideasOpen: true, ticketPanelOpen: false, settingsOpen: false, workersOpen: false, goalsOpen: false, memoryOpen: false });
    else if (u.kind === 'arcade') bugBlaster.open();
    else if (u.kind === 'hire') {
      store.patch({ ticketPanelOpen: true, settingsOpen: false, workersOpen: false, goalsOpen: false, ideasOpen: false, memoryOpen: false });
    }
    else if (u.kind === 'desk') {
      const occupant = store.spaceAgents().find((a) => !a.builtInPam && a.deskIndex % desks.length === u.deskIndex);
      if (occupant) store.selectAgent(occupant.id);
      else store.patch({ ticketPanelOpen: true, settingsOpen: false, workersOpen: false, goalsOpen: false, ideasOpen: false, memoryOpen: false });
    }
  }

  /* ---------- store wiring ---------- */

  let firstPaint = true;
  /** The space the floor shows, so a switch to another is told from a hire or a firing. */
  let shownSpace: string | null = null;
  let lastCounts = '';
  let counts = { todo: 0, doing: 0, done: 0 };
  let ideaCounts = { inbox: 0, shaping: 0, ready: 0, ticket: 0 };
  let lastIdeaCounts = '';

  let visible = true;

  store.subscribe((state) => {
    visible = state.view === 'office';
    const o = state.onboarding;
    const nowPowered = agentReady(o, state.health.runners[state.runner].status);
    if (nowPowered && !powered) lampsOnAt = now;
    powered = nowPowered;
    if (state.view === 'office') furnish(state.room, state.repos.length > 0);

    // Pam stays at reception; while the first-day card is up, the ring marks
    // the ticket board once picking a first task is what is left. The other
    // steps are done from the card itself.
    const touring = firstDayShown(o) && nextQuest(o) === 'hire';
    questRing.visible = touring;
    if (touring) {
      const spot = QUEST_SPOTS.hire;
      questRing.position.x = spot.x;
      questRing.position.z = spot.z + 0.9;
    }
    if (state.loaded) armGreeting();
    const crew = store.spaceAgents();
    const switched = shownSpace !== null && shownSpace !== state.currentSpaceId;
    shownSpace = state.currentSpaceId;
    sync(crew, state.messages, firstPaint, switched);
    if (state.agents.length || state.tickets.length) firstPaint = false;
    taken = new Set(crew.filter((a) => !a.builtInPam && a.deskIndex >= 0).map((a) => a.deskIndex % DESK_TOPS.length));
    selectedId = state.selectedAgentId;

    connected = state.connected;
    stageEl.classList.toggle('offline', !connected);
    $<HTMLElement>('offline').hidden = connected;

    counts = { todo: state.tickets.length, doing: state.agents.filter((a) => !a.builtInPam).length, done: state.done.length };
    const key = `${counts.todo}/${counts.doing}/${counts.done}`;
    if (key !== lastCounts) {
      lastCounts = key;
      fixtures.redrawBoard(counts);
      fixtures.drawTrophies(state.done.length);
    }

    ideaCounts = { inbox: 0, shaping: 0, ready: 0, ticket: 0 };
    for (const idea of state.ideas) if (!idea.archived) ideaCounts[idea.lane]++;
    const ideaKey = Object.values(ideaCounts).join('/');
    if (ideaKey !== lastIdeaCounts) {
      lastIdeaCounts = ideaKey;
      fixtures.redrawIdeas(ideaCounts);
    }
  });

  // Update item visibility when perks change in Settings
  onPerksChange((perks) => {
    fixtures.setItemVisibility(perks);
    if (skin) pets.setRoom(petsRoom(skin, perks));
  });
  // The pet comes and goes at once, in the style the room was built in.
  onPetsChange((on) => pets.set(on));

  /* ---------- loop ---------- */

  const clock = new THREE.Clock();
  function frame(): void {
    const dt = Math.min(clock.getDelta(), 0.05);
    now += dt;
    stepTurn();
    for (const w of [...workers.values()]) step(w, dt);

    // The door stands open while anyone is within a couple of steps of it,
    // coming in or going out.
    const doorSpot = SPOTS.door[0] as Place;
    const busy = {
      rack: false,
      game: false,
      coffee: false,
      pinball: false,
      door: [...workers.values()].some(
        (w) => Math.hypot(w.person.root.position.x - doorSpot.x, w.person.root.position.z - doorSpot.z) < 1.9,
      ),
    };
    for (const w of workers.values()) {
      if (w.mode !== 'stand') continue;
      if (w.where === 'rack') busy.rack = true;
      if (w.where === 'game') busy.game = true;
      if (w.where === 'coffee') busy.coffee = true;
      if (w.where === 'pinball') busy.pinball = true;
    }
    fixtures.tick(reduceMotion ? 0 : now, busy, reduceMotion ? 0 : dt);
    season?.decor.tick(reduceMotion ? 0 : now, reduceMotion ? 0 : dt);
    pets.tick(dt, taken);

    // Dark until powered; then the light comes up over a couple of seconds and the lamps come on in turn.
    const wantLight = powered ? 1 : DARK;
    lightLevel = reduceMotion ? wantLight : lightLevel + (wantLight - lightLevel) * Math.min(1, dt * 1.6);
    if (skin) {
      ambient.intensity = roomLight.ambientIntensity * lightLevel;
      hemi.intensity = 0.35 * lightLevel;
      sun.intensity = roomLight.sunIntensity * lightLevel;
    }
    lamps.forEach((l, i) => {
      const on = powered && (reduceMotion || now - lampsOnAt >= i * LAMP_STAGGER);
      l.intensity = on ? (0.68 + (reduceMotion ? 0 : Math.sin(now * 2 + i) * 0.03)) * (season ? season.layer.lamps : 1) : 0;
      const shade = shades[i];
      if (shade) shade.mesh.material = on ? shade.on : shade.off;
    });

    if (questRing.visible) {
      const pulse = reduceMotion ? 1 : 1 + Math.sin(now * 3) * 0.12;
      questRing.scale.set(pulse, pulse, pulse);
      (questRing.material as THREE.MeshBasicMaterial).opacity = reduceMotion ? 0.8 : 0.55 + Math.sin(now * 3) * 0.25;
    }
    if (visible) {
      if (finish) finish.pass.render(scene, cam, passReach());
      else renderer.render(scene, cam);
      updateBubbles();
      updatePetBubble();
    }
    requestAnimationFrame(frame);
  }

  const middle = new THREE.Vector3(ROOM_CENTER.x, 0, ROOM_CENTER.z);
  const facing = new THREE.Vector3();
  const toMiddle = new THREE.Vector3();
  /** How far from the camera the last pass looks: past the room's far corner, short of space or a skyline out beyond it. */
  function passReach(): number {
    cam.getWorldDirection(facing);
    return toMiddle.subVectors(middle, cam.position).dot(facing) + 16;
  }

  // Where a point in the room lands on screen, for things drawn over it.
  const projected = new THREE.Vector3();
  officeView.project = (x, y, z) => {
    if (!visible) return null;
    projected.set(x, y, z).project(cam);
    return { x: ((projected.x + 1) / 2) * stageEl.clientWidth, y: ((1 - projected.y) / 2) * stageEl.clientHeight };
  };

  powered = agentReady(store.state.onboarding, store.state.health.runners[store.state.runner].status);
  lightLevel = powered ? 1 : DARK;
  furnish(store.state.room, store.state.repos.length > 0);
  resize();
  frame();

  // The board is drawn with the display font; redraw once it has loaded. The
  // bubbles were measured in the fallback font, so they are measured again.
  void document.fonts?.ready.then(() => {
    fixtures.redrawBoard(counts);
    fixtures.redrawIdeas(ideaCounts);
    for (const w of workers.values()) delete w.el.dataset.l;
  });
}
