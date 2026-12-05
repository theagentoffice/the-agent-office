import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, describe, it } from 'node:test';

// config.json is in the office's state folder, which is read once on import, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-stepping-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { loadConfig } = await import('./config.js');
const { EventBus } = await import('./bus.js');
const { setSteppingAway, tellDesktopSteppingAway } = await import('./stepping-away.js');

const file = join(home, 'config.json');
const onDisk = () => JSON.parse(readFileSync(file, 'utf8')) as { steppingAway?: unknown };

after(() => rmSync(home, { recursive: true, force: true }));
beforeEach(() => writeFileSync(file, '{}'));

/** The events a window would hear. */
function listen(bus: InstanceType<typeof EventBus>): Array<string | null> {
  const heard: Array<string | null> = [];
  bus.subscribe((event) => event.type === 'steppingAway' && heard.push(event.since));
  return heard;
}

describe('Stepping away', () => {
  it('starts off', () => {
    assert.equal(loadConfig().steppingAway, null);
  });

  it('saves when it was turned on, and tells every window', () => {
    const cfg = loadConfig();
    const bus = new EventBus();
    const heard = listen(bus);
    const since = setSteppingAway(cfg, bus, true);
    assert.ok(since && !Number.isNaN(Date.parse(since)));
    assert.equal(cfg.steppingAway, since);
    assert.equal(onDisk().steppingAway, since);
    assert.deepEqual(heard, [since]);
  });

  it('keeps the first start when turned on again, and says nothing new', () => {
    const cfg = loadConfig();
    const bus = new EventBus();
    const since = setSteppingAway(cfg, bus, true);
    const heard = listen(bus);
    assert.equal(setSteppingAway(cfg, bus, true), since);
    assert.deepEqual(heard, []);
  });

  it('is still on, from the same start, after a restart', () => {
    const since = setSteppingAway(loadConfig(), new EventBus(), true);
    assert.equal(loadConfig().steppingAway, since);
  });

  it('turns off, and says so', () => {
    const cfg = loadConfig();
    const bus = new EventBus();
    setSteppingAway(cfg, bus, true);
    const heard = listen(bus);
    assert.equal(setSteppingAway(cfg, bus, false), null);
    assert.equal(onDisk().steppingAway, null);
    assert.equal(loadConfig().steppingAway, null);
    assert.deepEqual(heard, [null]);
  });

  it('reads a hand-edited start that is not a time as off', () => {
    for (const steppingAway of ['soon', true, 42]) {
      writeFileSync(file, JSON.stringify({ steppingAway }));
      assert.equal(loadConfig().steppingAway, null);
    }
  });
});

describe('telling the desktop app', () => {
  it('says whether to keep the Mac awake now, and whenever it changes', () => {
    const cfg = loadConfig();
    const bus = new EventBus();
    const sent: unknown[] = [];
    tellDesktopSteppingAway(cfg, bus, { send: (message) => sent.push(message) > 0 });
    setSteppingAway(cfg, bus, true);
    setSteppingAway(cfg, bus, false);
    assert.deepEqual(sent, [
      { type: 'stepping.away', on: false },
      { type: 'stepping.away', on: true },
      { type: 'stepping.away', on: false },
    ]);
  });

  it('sends nothing with no desktop app, or once it has gone', () => {
    const cfg = loadConfig();
    const bus = new EventBus();
    const sent: unknown[] = [];
    tellDesktopSteppingAway(cfg, bus, {});
    tellDesktopSteppingAway(cfg, bus, { send: (message) => sent.push(message) > 0, connected: false });
    setSteppingAway(cfg, bus, true);
    assert.deepEqual(sent, []);
  });
});
