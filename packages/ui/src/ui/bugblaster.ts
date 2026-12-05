import { $ } from './dom.js';
import { playArcade, setMusicDucked, type ArcadeSfx } from './sound.js';

export const BUG_FRAMES = [
  ['..#..#..', '...##...', '..####..', '.##..##.', '########', '#.#..#.#'],
  ['..#..#..', '#..##..#', '#.####.#', '###..###', '########', '.#....#.'],
];
export const BUG_COLORS = ['#ff4fa3', '#3ad1ff', '#7dff6a'];

export const W = 168;
export const H = 120;
export const BUG_W = 8;
export const BUG_H = 6;
export const SHIP_W = 9;
export const SHIP_Y = H - 10;
const COLS = 8;
const SHIP_SPEED = 80;
const SHOT_SPEED = 150;
const BOMB_SPEED = 55;
const STEP_X = 2;
const DROP_Y = 4;
const ROW_POINTS = [30, 20, 10, 10];
const HIT_GRACE = 1.5;
const FLASH = 0.08;
const ANNOUNCE = 1.6;
const MAX_HP = 3;
export const BOSS_SPRITE = [
  '....#.....#....',
  '.....#...#.....',
  '....#######....',
  '...##.###.##...',
  '..###########..',
  '..#.#######.#..',
  '..#.#.....#.#..',
  '.....##.##.....',
];
export const BOSS_SCALE = 2;
export const BOSS_W = 15 * BOSS_SCALE;
export const BOSS_H = 8 * BOSS_SCALE;
const BOSS_Y = 14;
const BEST_KEY = 'bugBlasterBest';
const SOUND_KEY = 'bugBlasterSound';

export type Phase = 'ready' | 'play' | 'paused' | 'over';

export interface Bug {
  x: number;
  y: number;
  row: number;
  hp: number;
  maxHp: number;
  flash: number;
  alive: boolean;
}

export interface Boss {
  x: number;
  y: number;
  hp: number;
  maxHp: number;
  dir: 1 | -1;
  speed: number;
  fireClock: number;
  fireEvery: number;
  flash: number;
}

export interface Shot {
  x: number;
  y: number;
  vx?: number;
}

export interface Game {
  phase: Phase;
  ship: number;
  lives: number;
  score: number;
  wave: number;
  bugs: Bug[];
  boss: Boss | null;
  dir: 1 | -1;
  marchClock: number;
  frame: number;
  shot: Shot | null;
  bombs: Shot[];
  grace: number;
  announce: number;
}

export interface Input {
  left: boolean;
  right: boolean;
  fire: boolean;
}

export type GameEvent = Exclude<ArcadeSfx, 'start'>;

export function isBossWave(wave: number): boolean {
  return wave % 3 === 0;
}

export function rowsFor(wave: number): number {
  return Math.min(4 + Math.floor((wave - 1) / 2), 6);
}

export function hpFor(row: number, wave: number): number {
  return Math.min(MAX_HP, 1 + Math.max(0, Math.floor((wave - row) / 2)));
}

export function spawnBugs(wave: number): Bug[] {
  const boss = isBossWave(wave);
  const top = boss ? BOSS_Y + BOSS_H + 8 : 10 + Math.min(wave - 1, 4) * 3;
  const rows = boss ? 1 + Math.floor(wave / 6) : rowsFor(wave);
  const bugs: Bug[] = [];
  for (let row = 0; row < rows; row++) {
    const hp = boss ? 1 : hpFor(row, wave);
    for (let col = 0; col < COLS; col++) bugs.push({ x: 10 + col * 13, y: top + row * 10, row, hp, maxHp: hp, flash: 0, alive: true });
  }
  return bugs;
}

export function spawnBoss(wave: number): Boss | null {
  if (!isBossWave(wave)) return null;
  const level = wave / 3;
  const hp = 15 + 10 * (level - 1);
  return {
    x: (W - BOSS_W) / 2,
    y: BOSS_Y,
    hp,
    maxHp: hp,
    dir: 1,
    speed: 22 + 6 * level,
    fireClock: 0,
    fireEvery: Math.max(0.45, 1.4 - 0.2 * (level - 1)),
    flash: 0,
  };
}

export function newGame(): Game {
  return {
    phase: 'ready',
    ship: (W - SHIP_W) / 2,
    lives: 3,
    score: 0,
    wave: 1,
    bugs: spawnBugs(1),
    boss: null,
    dir: 1,
    marchClock: 0,
    frame: 0,
    shot: null,
    bombs: [],
    grace: 0,
    announce: 0,
  };
}

export function marchInterval(alive: number, total: number, wave: number): number {
  return Math.max(0.05, (0.55 * alive) / Math.max(total, 1)) / (1 + 0.2 * (wave - 1));
}

export function bombSpeed(wave: number): number {
  return BOMB_SPEED * Math.min(2, 1 + 0.1 * (wave - 1));
}

function overlaps(ax: number, ay: number, aw: number, ah: number, bx: number, by: number, bw: number, bh: number): boolean {
  return ax < bx + bw && ax + aw > bx && ay < by + bh && ay + ah > by;
}

function march(g: Game, rand: () => number, events: GameEvent[]): void {
  const alive = g.bugs.filter((b) => b.alive);
  if (!alive.length) return;
  events.push('march');
  const min = Math.min(...alive.map((b) => b.x));
  const max = Math.max(...alive.map((b) => b.x)) + BUG_W;
  if ((g.dir === 1 && max + STEP_X > W - 2) || (g.dir === -1 && min - STEP_X < 2)) {
    for (const b of alive) b.y += DROP_Y;
    g.dir = g.dir === 1 ? -1 : 1;
  } else {
    for (const b of alive) b.x += STEP_X * g.dir;
  }
  g.frame++;

  const fronts = new Map<number, Bug>();
  for (const b of alive) {
    const col = Math.round(b.x);
    const front = fronts.get(col);
    if (!front || b.y > front.y) fronts.set(col, b);
  }
  const shooters = [...fronts.values()];
  if (g.bombs.length < Math.min(2 + g.wave, 8) && rand() < Math.min(0.35 + 0.05 * g.wave, 0.8)) {
    const s = shooters[Math.floor(rand() * shooters.length)];
    if (s) g.bombs.push({ x: s.x + BUG_W / 2, y: s.y + BUG_H });
  }
}

function moveBoss(g: Game, boss: Boss, dt: number): void {
  boss.x += boss.dir * boss.speed * dt;
  if (boss.x < 2) {
    boss.x = 2;
    boss.dir = 1;
  } else if (boss.x > W - BOSS_W - 2) {
    boss.x = W - BOSS_W - 2;
    boss.dir = -1;
  }
  boss.fireClock += dt;
  if (boss.fireClock >= boss.fireEvery) {
    boss.fireClock -= boss.fireEvery;
    const x = boss.x + BOSS_W / 2;
    const y = boss.y + BOSS_H;
    for (const vx of [-24, 0, 24]) g.bombs.push({ x, y, vx });
  }
}

function nextWave(g: Game, events: GameEvent[]): void {
  g.wave++;
  g.bugs = spawnBugs(g.wave);
  g.boss = spawnBoss(g.wave);
  g.dir = 1;
  g.shot = null;
  g.bombs = [];
  g.marchClock = 0;
  g.announce = ANNOUNCE;
  events.push(g.boss ? 'bossWave' : 'wave');
}

export function step(g: Game, input: Input, dt: number, rand: () => number = Math.random): GameEvent[] {
  const events: GameEvent[] = [];
  if (g.phase !== 'play') return events;

  g.ship = Math.max(1, Math.min(W - SHIP_W - 1, g.ship + ((input.right ? 1 : 0) - (input.left ? 1 : 0)) * SHIP_SPEED * dt));
  g.grace = Math.max(0, g.grace - dt);
  for (const b of g.bugs) b.flash = Math.max(0, b.flash - dt);
  if (g.boss) g.boss.flash = Math.max(0, g.boss.flash - dt);
  if (g.announce > 0) {
    g.announce = Math.max(0, g.announce - dt);
    return events;
  }

  if (input.fire && !g.shot) {
    g.shot = { x: g.ship + Math.floor(SHIP_W / 2), y: SHIP_Y - 4 };
    events.push('shoot');
  }

  if (g.shot) {
    g.shot.y -= SHOT_SPEED * dt;
    const shot = g.shot;
    const boss = g.boss;
    const hit = g.bugs.find((b) => b.alive && overlaps(shot.x, shot.y, 1, 3, b.x, b.y, BUG_W, BUG_H));
    if (hit) {
      g.shot = null;
      hit.hp--;
      hit.flash = FLASH;
      if (hit.hp <= 0) {
        hit.alive = false;
        g.score += (ROW_POINTS[hit.row] ?? 10) * hit.maxHp * g.wave;
        events.push('kill');
      } else {
        events.push('clink');
      }
    } else if (boss && overlaps(shot.x, shot.y, 1, 3, boss.x, boss.y, BOSS_W, BOSS_H)) {
      g.shot = null;
      boss.hp--;
      boss.flash = FLASH;
      if (boss.hp <= 0) {
        g.boss = null;
        g.score += 500 * (g.wave / 3);
        events.push('boss');
      } else {
        events.push('clink');
      }
    } else if (shot.y < -3) {
      g.shot = null;
    }
  }

  const fall = bombSpeed(g.wave);
  for (const b of g.bombs) {
    b.y += fall * dt;
    b.x += (b.vx ?? 0) * dt;
  }
  g.bombs = g.bombs.filter((b) => b.y < H && b.x > -2 && b.x < W + 2);
  if (g.grace === 0 && g.bombs.some((b) => overlaps(b.x, b.y, 1, 3, g.ship, SHIP_Y - 2, SHIP_W, 5))) {
    g.lives--;
    g.bombs = [];
    g.grace = HIT_GRACE;
    events.push('hit');
    if (g.lives <= 0) {
      g.phase = 'over';
      events.push('over');
      return events;
    }
  }

  const alive = g.bugs.filter((b) => b.alive).length;
  if (alive === 0 && !g.boss) {
    nextWave(g, events);
    return events;
  }

  if (g.boss) moveBoss(g, g.boss, dt);
  g.marchClock += dt;
  const every = marchInterval(alive, g.bugs.length, g.wave);
  while (g.marchClock >= every) {
    g.marchClock -= every;
    march(g, rand, events);
  }
  if (g.bugs.some((b) => b.alive && b.y + BUG_H >= SHIP_Y - 2)) {
    g.phase = 'over';
    events.push('over');
  }
  return events;
}

function readBest(): number {
  try {
    return Number(localStorage.getItem(BEST_KEY)) || 0;
  } catch {
    return 0;
  }
}

function writeBest(score: number): void {
  try {
    localStorage.setItem(BEST_KEY, String(score));
  } catch {
    return;
  }
}

function readMuted(): boolean {
  try {
    return localStorage.getItem(SOUND_KEY) === 'off';
  } catch {
    return false;
  }
}

function writeMuted(muted: boolean): void {
  try {
    localStorage.setItem(SOUND_KEY, muted ? 'off' : 'on');
  } catch {
    return;
  }
}

function sprite(g: CanvasRenderingContext2D, rows: string[], x: number, y: number): void {
  rows.forEach((row, ry) => {
    for (let rx = 0; rx < row.length; rx++) if (row[rx] === '#') g.fillRect(x + rx, y + ry, 1, 1);
  });
}

const GLYPHS: Record<string, string[]> = {
  A: ['.#.', '#.#', '###', '#.#', '#.#'],
  B: ['##.', '#.#', '##.', '#.#', '##.'],
  C: ['.##', '#..', '#..', '#..', '.##'],
  D: ['##.', '#.#', '#.#', '#.#', '##.'],
  E: ['###', '#..', '##.', '#..', '###'],
  F: ['###', '#..', '##.', '#..', '#..'],
  G: ['.##', '#..', '#.#', '#.#', '.##'],
  H: ['#.#', '#.#', '###', '#.#', '#.#'],
  I: ['###', '.#.', '.#.', '.#.', '###'],
  J: ['..#', '..#', '..#', '#.#', '.#.'],
  K: ['#.#', '#.#', '##.', '#.#', '#.#'],
  L: ['#..', '#..', '#..', '#..', '###'],
  M: ['#...#', '##.##', '#.#.#', '#...#', '#...#'],
  N: ['#..#', '##.#', '#.##', '#..#', '#..#'],
  O: ['.#.', '#.#', '#.#', '#.#', '.#.'],
  P: ['##.', '#.#', '##.', '#..', '#..'],
  Q: ['.#.', '#.#', '#.#', '##.', '.##'],
  R: ['##.', '#.#', '##.', '#.#', '#.#'],
  S: ['.##', '#..', '.#.', '..#', '##.'],
  T: ['###', '.#.', '.#.', '.#.', '.#.'],
  U: ['#.#', '#.#', '#.#', '#.#', '###'],
  V: ['#.#', '#.#', '#.#', '#.#', '.#.'],
  W: ['#...#', '#...#', '#.#.#', '##.##', '#...#'],
  X: ['#.#', '#.#', '.#.', '#.#', '#.#'],
  Y: ['#.#', '#.#', '.#.', '.#.', '.#.'],
  Z: ['###', '..#', '.#.', '#..', '###'],
  '0': ['###', '#.#', '#.#', '#.#', '###'],
  '1': ['.#.', '##.', '.#.', '.#.', '###'],
  '2': ['##.', '..#', '.#.', '#..', '###'],
  '3': ['##.', '..#', '.#.', '..#', '##.'],
  '4': ['#.#', '#.#', '###', '..#', '..#'],
  '5': ['###', '#..', '##.', '..#', '##.'],
  '6': ['.##', '#..', '###', '#.#', '###'],
  '7': ['###', '..#', '.#.', '.#.', '.#.'],
  '8': ['###', '#.#', '###', '#.#', '###'],
  '9': ['###', '#.#', '###', '..#', '##.'],
  '♥': ['.#.#.', '#####', '#####', '.###.', '..#..'],
  ' ': ['..', '..', '..', '..', '..'],
};

export function textWidth(s: string, scale = 1): number {
  let w = 0;
  for (const ch of s) w += ((GLYPHS[ch]?.[0]?.length ?? 3) + 1) * scale;
  return Math.max(0, w - scale);
}

function text(g: CanvasRenderingContext2D, s: string, x: number, y: number, color: string, scale = 1, align: 'left' | 'center' | 'right' = 'left'): void {
  const w = textWidth(s, scale);
  let cx = Math.round(align === 'center' ? x - w / 2 : align === 'right' ? x - w : x);
  g.fillStyle = color;
  for (const ch of s) {
    const rows = GLYPHS[ch] ?? (GLYPHS[' '] as string[]);
    rows.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) if (row[rx] === '#') g.fillRect(cx + rx * scale, y + ry * scale, scale, scale);
    });
    cx += ((rows[0]?.length ?? 3) + 1) * scale;
  }
}

export function draw(g: CanvasRenderingContext2D, game: Game, best: number, t: number): void {
  g.fillStyle = '#07051a';
  g.fillRect(0, 0, W, H);
  for (const b of game.bugs) {
    if (!b.alive) continue;
    g.fillStyle = b.flash > 0 ? '#ffffff' : b.hp >= 3 ? '#c9c9e8' : b.hp === 2 ? '#ffa53a' : (BUG_COLORS[b.row % 3] as string);
    sprite(g, BUG_FRAMES[game.frame % 2] as string[], Math.round(b.x), Math.round(b.y));
  }

  const boss = game.boss;
  if (boss) {
    g.fillStyle = boss.flash > 0 ? '#ffffff' : '#b06bff';
    BOSS_SPRITE.forEach((row, ry) => {
      for (let rx = 0; rx < row.length; rx++) {
        if (row[rx] === '#') g.fillRect(Math.round(boss.x) + rx * BOSS_SCALE, boss.y + ry * BOSS_SCALE, BOSS_SCALE, BOSS_SCALE);
      }
    });
    g.fillStyle = '#ff4a3a';
    g.fillRect(Math.round(boss.x) + 10, boss.y + 6, 2, 2);
    g.fillRect(Math.round(boss.x) + 18, boss.y + 6, 2, 2);
    const barW = W - 68;
    g.fillStyle = '#3b2f6b';
    g.fillRect(34, 9, barW, 2);
    g.fillStyle = '#ff4a3a';
    g.fillRect(34, 9, Math.ceil((barW * boss.hp) / boss.maxHp), 2);
  }

  const blink = game.grace > 0 && Math.floor(t * 10) % 2 === 0;
  if (!blink) {
    const x = Math.round(game.ship);
    g.fillStyle = '#e8e8ff';
    g.fillRect(x, SHIP_Y, SHIP_W, 3);
    g.fillRect(x + 3, SHIP_Y - 2, 3, 2);
    g.fillRect(x + 4, SHIP_Y - 3, 1, 1);
  }
  g.fillStyle = '#fff6a0';
  if (game.shot) g.fillRect(Math.round(game.shot.x), Math.round(game.shot.y), 1, 3);
  g.fillStyle = '#ff6a4a';
  for (const b of game.bombs) g.fillRect(Math.round(b.x), Math.round(b.y), 1, 3);

  g.fillStyle = '#3b2f6b';
  g.fillRect(0, H - 4, W, 1);
  text(g, String(game.score).padStart(5, '0'), 2, 2, '#ffcf4a');
  text(g, `HI ${String(Math.max(best, game.score)).padStart(5, '0')}`, W / 2, 2, '#3ad1ff', 1, 'center');
  text(g, `W${game.wave} ${'♥'.repeat(Math.max(0, game.lives))}`, W - 2, 2, '#ff4fa3', 1, 'right');

  const banner = (title: string, hint: string, color: string): void => {
    g.fillStyle = 'rgba(7,5,26,0.75)';
    g.fillRect(0, 44, W, 34);
    text(g, title, W / 2, 50, color, 2, 'center');
    if (Math.floor(t * 2) % 2 === 0) text(g, hint, W / 2, 66, '#ffcf4a', 1, 'center');
  };
  if (game.announce > 0 && game.phase === 'play') {
    text(g, game.boss ? 'BOSS WAVE' : `WAVE ${game.wave}`, W / 2, 66, game.boss ? '#ff4a3a' : '#7dff6a', 2, 'center');
  }
  if (game.phase === 'ready') banner('BUG BLASTER', 'PRESS SPACE TO START', '#ff4fa3');
  else if (game.phase === 'paused') banner('PAUSED', 'P TO RESUME', '#3ad1ff');
  else if (game.phase === 'over') banner('GAME OVER', 'ENTER TO PLAY AGAIN', '#ff4fa3');
}

export function mountBugBlaster(): { open: () => void } {
  const dialog = $<HTMLDialogElement>('arcadeDialog');
  const canvas = $<HTMLCanvasElement>('arcadeScreen');
  const g = canvas.getContext('2d');
  canvas.width = W;
  canvas.height = H;

  const hint = $<HTMLElement>('arcadeHint');
  let game = newGame();
  let best = readBest();
  let muted = readMuted();
  const sfx = (kind: ArcadeSfx): void => {
    if (!muted) playArcade(kind);
  };
  const showHint = (): void => {
    hint.textContent = `← → or A D to move · Space to fire · P to pause · M to ${muted ? 'unmute' : 'mute'} · Esc to leave`;
  };
  showHint();
  const held = { left: false, right: false };
  let fire = false;
  let raf = 0;
  let last = 0;

  const loop = (now: number): void => {
    const dt = Math.min((now - last) / 1000, 0.05);
    last = now;
    for (const e of step(game, { ...held, fire }, dt)) sfx(e);
    fire = false;
    if (game.score > best && game.phase === 'over') {
      best = game.score;
      writeBest(best);
    }
    if (g) draw(g, game, best, now / 1000);
    raf = requestAnimationFrame(loop);
  };

  const keys: Record<string, 'left' | 'right'> = { ArrowLeft: 'left', a: 'left', A: 'left', ArrowRight: 'right', d: 'right', D: 'right' };

  dialog.addEventListener('keydown', (e) => {
    e.stopPropagation();
    if (e.key === 'Escape') return;
    const dir = keys[e.key];
    if (dir) held[dir] = true;
    else if (e.key === ' ') {
      if (game.phase === 'ready') {
        game.phase = 'play';
        sfx('start');
      } else fire = true;
    } else if (e.key === 'p' || e.key === 'P') {
      if (game.phase === 'play') game.phase = 'paused';
      else if (game.phase === 'paused') game.phase = 'play';
    } else if (e.key === 'Enter') {
      if (game.phase === 'over') {
        game = newGame();
        game.phase = 'play';
        sfx('start');
      }
    } else if (e.key === 'm' || e.key === 'M') {
      muted = !muted;
      writeMuted(muted);
      showHint();
    } else return;
    e.preventDefault();
  });
  dialog.addEventListener('keyup', (e) => {
    const dir = keys[e.key];
    if (dir) held[dir] = false;
  });
  dialog.addEventListener('close', () => {
    cancelAnimationFrame(raf);
    held.left = held.right = false;
    if (game.phase === 'play') game.phase = 'paused';
    setMusicDucked(false);
  });
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  $('closeArcade').addEventListener('click', () => dialog.close());

  return {
    open: () => {
      if (dialog.open) return;
      dialog.showModal();
      canvas.focus();
      setMusicDucked(true);
      last = performance.now();
      raf = requestAnimationFrame(loop);
    },
  };
}
