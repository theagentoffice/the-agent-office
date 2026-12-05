import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  BOSS_H,
  BOSS_W,
  BUG_H,
  BUG_W,
  SHIP_W,
  SHIP_Y,
  W,
  bombSpeed,
  isBossWave,
  marchInterval,
  newGame,
  rowsFor,
  spawnBoss,
  spawnBugs,
  step,
  textWidth,
  type Game,
} from './bugblaster.js';

const idle = { left: false, right: false, fire: false };
const never = () => 1;

function playing(): Game {
  const g = newGame();
  g.phase = 'play';
  return g;
}

describe('bug blaster', () => {
  it('does nothing until the game starts', () => {
    const g = newGame();
    const ship = g.ship;
    step(g, { left: true, right: false, fire: true }, 0.1, never);
    assert.equal(g.ship, ship);
    assert.equal(g.shot, null);
  });

  it('moves the ship and keeps it on screen', () => {
    const g = playing();
    const start = g.ship;
    step(g, { ...idle, left: true }, 0.05, never);
    assert.ok(g.ship < start);
    for (let i = 0; i < 100; i++) step(g, { ...idle, right: true }, 0.05, never);
    assert.ok(g.ship <= W - SHIP_W - 1);
  });

  it('allows one shot on screen at a time', () => {
    const g = playing();
    step(g, { ...idle, fire: true }, 0.01, never);
    const first = g.shot;
    assert.ok(first);
    step(g, { ...idle, fire: true }, 0.01, never);
    assert.equal(g.shot, first);
  });

  it('kills a bug the shot reaches and scores it', () => {
    const g = playing();
    const target = g.bugs.find((b) => b.row === 3);
    assert.ok(target);
    g.ship = target.x + BUG_W / 2 - Math.floor(SHIP_W / 2);
    step(g, { ...idle, fire: true }, 0.01, never);
    for (let i = 0; i < 60 && g.shot; i++) step(g, idle, 0.01, never);
    assert.equal(target.alive, false);
    assert.equal(g.score, 10);
  });

  it('loses a life to a bomb and ends at zero lives', () => {
    const g = playing();
    g.lives = 2;
    g.bombs = [{ x: g.ship + 4, y: SHIP_Y - 3 }];
    step(g, idle, 0.01, never);
    assert.equal(g.lives, 1);
    assert.equal(g.phase, 'play');
    g.grace = 0;
    g.bombs = [{ x: g.ship + 4, y: SHIP_Y - 3 }];
    step(g, idle, 0.01, never);
    assert.equal(g.phase, 'over');
  });

  it('ignores bombs during the grace period after a hit', () => {
    const g = playing();
    g.grace = 1;
    g.bombs = [{ x: g.ship + 4, y: SHIP_Y - 3 }];
    step(g, idle, 0.01, never);
    assert.equal(g.lives, 3);
  });

  it('starts the next wave when every bug is gone', () => {
    const g = playing();
    for (const b of g.bugs) b.alive = false;
    step(g, idle, 0.01, never);
    assert.equal(g.wave, 2);
    assert.ok(g.bugs.every((b) => b.alive));
  });

  it('ends the game when the bugs reach the ship', () => {
    const g = playing();
    for (const b of g.bugs) b.y += SHIP_Y - 20;
    step(g, idle, 1, never);
    assert.equal(g.phase, 'over');
  });

  it('marches faster as bugs die and as waves rise', () => {
    assert.ok(marchInterval(4, 32, 1) < marchInterval(32, 32, 1));
    assert.ok(marchInterval(32, 32, 3) < marchInterval(32, 32, 1));
  });

  it('makes each wave harder: more rows, tougher bugs, faster bombs', () => {
    assert.equal(rowsFor(1), 4);
    assert.ok(rowsFor(5) > rowsFor(1));
    assert.ok(rowsFor(99) <= 6);
    assert.ok(bombSpeed(4) > bombSpeed(1));
    assert.ok(bombSpeed(99) <= bombSpeed(1) * 2);
    const armour = (wave: number) => spawnBugs(wave).reduce((n, b) => n + b.hp, 0);
    assert.ok(spawnBugs(1).every((b) => b.hp === 1));
    assert.ok(armour(4) > armour(2));
    assert.ok(armour(2) > armour(1));
    assert.ok(spawnBugs(10).every((b) => b.hp <= 3));
  });

  it('takes more than one shot to kill an armoured bug', () => {
    const g = playing();
    g.wave = 2;
    g.bugs = spawnBugs(2);
    const target = g.bugs.find((b) => b.hp === 2);
    assert.ok(target);
    for (const b of g.bugs) if (b !== target) b.alive = false;
    const fireAt = (): string[] => {
      g.shot = { x: target.x + 3, y: target.y + BUG_H };
      return step(g, idle, 0.01, never);
    };
    assert.deepEqual(fireAt(), ['clink']);
    assert.equal(target.alive, true);
    assert.equal(target.hp, 1);
    assert.ok(fireAt().includes('kill'));
    assert.equal(target.alive, false);
  });

  it('brings a boss every third wave, with a banner pause', () => {
    assert.equal(isBossWave(3), true);
    assert.equal(isBossWave(4), false);
    const g = playing();
    g.wave = 2;
    for (const b of g.bugs) b.alive = false;
    assert.deepEqual(step(g, idle, 0.01, never), ['bossWave']);
    assert.equal(g.wave, 3);
    assert.ok(g.boss);
    assert.ok(g.announce > 0);
    const x = g.boss.x;
    step(g, idle, 0.5, never);
    assert.equal(g.boss.x, x);
  });

  it('boss soaks many hits, fires a spread, and the wave only ends when it dies', () => {
    const g = playing();
    g.wave = 3;
    g.bugs = spawnBugs(3);
    g.boss = spawnBoss(3);
    const boss = g.boss;
    assert.ok(boss);
    for (const b of g.bugs) b.alive = false;
    assert.deepEqual(step(g, idle, 0.01, never), []);
    assert.equal(g.wave, 3);
    step(g, idle, boss.fireEvery, never);
    assert.equal(g.bombs.length, 3);
    assert.deepEqual(g.bombs.map((b) => Math.sign(b.vx ?? 0)), [-1, 0, 1]);
    g.bombs = [];
    let hits = 0;
    let events: string[] = [];
    while (g.boss && hits < 100) {
      g.shot = { x: boss.x + BOSS_W / 2, y: boss.y + BOSS_H };
      g.bombs = [];
      events = step(g, idle, 0.001, never);
      hits++;
    }
    assert.equal(hits, boss.maxHp);
    assert.ok(boss.maxHp > 3);
    assert.deepEqual(events, ['boss', 'wave']);
    assert.equal(g.boss, null);
    assert.equal(g.wave, 4);
  });

  it('later bosses are tougher', () => {
    const first = spawnBoss(3);
    const second = spawnBoss(6);
    assert.ok(first && second);
    assert.ok(second.maxHp > first.maxHp);
    assert.ok(second.fireEvery < first.fireEvery);
    assert.equal(spawnBoss(4), null);
  });

  it('reports a shot, a kill and the march as events for sound', () => {
    const g = playing();
    const target = g.bugs.find((b) => b.row === 3);
    assert.ok(target);
    g.ship = target.x + BUG_W / 2 - Math.floor(SHIP_W / 2);
    const events = step(g, { ...idle, fire: true }, 0.01, never);
    assert.deepEqual(events, ['shoot']);
    const later: string[] = [];
    for (let i = 0; i < 60; i++) later.push(...step(g, idle, 0.01, never));
    assert.ok(later.includes('kill'));
    assert.ok(later.includes('march'));
  });

  it('reports a hit and then game over', () => {
    const g = playing();
    g.lives = 1;
    g.bombs = [{ x: g.ship + 4, y: SHIP_Y - 3 }];
    assert.deepEqual(step(g, idle, 0.01, never), ['hit', 'over']);
    assert.deepEqual(step(g, idle, 0.01, never), []);
  });

  it('reports a cleared wave', () => {
    const g = playing();
    for (const b of g.bugs) b.alive = false;
    assert.deepEqual(step(g, idle, 0.01, never), ['wave']);
  });

  it('measures pixel text so the HUD fits the screen', () => {
    assert.equal(textWidth('0'), 3);
    assert.equal(textWidth('00', 2), 14);
    assert.ok(textWidth('ENTER TO PLAY AGAIN') < W);
    assert.ok(textWidth('BUG BLASTER', 2) < W);
  });

  it('drops a row and turns around at the edge', () => {
    const g = playing();
    const y = g.bugs[0]?.y ?? 0;
    for (let i = 0; i < 400 && g.dir === 1; i++) step(g, idle, 0.05, never);
    assert.equal(g.dir, -1);
    assert.ok((g.bugs[0]?.y ?? 0) > y);
  });
});
