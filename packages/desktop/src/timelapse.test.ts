import assert from 'node:assert/strict';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it, mock } from 'node:test';

// No Electron here: the render queue is tested with the window left out.
mock.module('electron', {
  namedExports: {
    BrowserWindow: class {},
    ipcMain: { handle: () => undefined, on: () => undefined },
    powerMonitor: { isOnBatteryPower: () => true },
  },
});
const { Timelapse, cleanJob, clipName, toFrame } = await import('./timelapse.js');

type Job = Parameters<InstanceType<typeof Timelapse>['render']>[0];
const job = (aspect: 'tall' | 'land', background: boolean): Job => ({ date: '2026-10-14', aspect, theme: 'office', titles: false, account: 'local', query: '', background });

/** A Timelapse whose renders wait for `release`, recording the jobs as they start. */
function queue(): { t: InstanceType<typeof Timelapse>; jobs: Map<string, Job>; release: () => void } {
  const t = new Timelapse(mkdtempSync(join(tmpdir(), 'timelapse-')), () => 'http://127.0.0.1:1', async () => 0, 'preload.cjs');
  const jobs = new Map<string, Job>();
  let release!: () => void;
  const gate = new Promise<void>((r) => (release = r));
  (t as unknown as { make: (j: Job) => Promise<unknown> }).make = async (j: Job) => {
    jobs.set(j.aspect, j);
    await gate;
    return { name: j.aspect, cached: false };
  };
  return { t, jobs, release };
}

describe('a clip’s name', () => {
  const t = new Timelapse(mkdtempSync(join(tmpdir(), 'timelapse-')), () => null, async () => 0, 'preload.cjs');

  it('changes with what the clip shows, so a day whose counts changed is rendered again', () => {
    const before = clipName({ ...job('land', false), query: 'tickets=3&prs=0' });
    const after = clipName({ ...job('land', false), query: 'tickets=3&prs=2' });
    assert.match(before, /^2026-10-14-land-office-[0-9a-f]{8}\.mp4$/);
    assert.notEqual(before, after);
    assert.equal(clipName({ ...job('land', true), query: 'tickets=3&prs=0' }), before);
  });

  it('is one the cache will hand out, as are names saved before they had a hash', () => {
    assert.ok(t.fileOf('local', clipName(job('tall', false))));
    assert.ok(t.fileOf('local', '2026-10-14-tall-office-titles.mp4'));
    assert.equal(t.fileOf('local', '../2026-10-14-tall-office.mp4'), null);
  });
});

describe('the render queue', () => {
  it('turns a pre-render into one somebody is waiting for when the same clip is clicked', async () => {
    const { t, jobs, release } = queue();
    const pre = t.render(job('tall', true), () => undefined);
    await new Promise((r) => setImmediate(r));
    assert.equal(jobs.get('tall')?.background, true);
    const click = t.render(job('tall', false), () => undefined);
    assert.equal(click, pre);
    assert.equal(jobs.get('tall')?.background, false);
    release();
    await click;
  });

  it('does the same for a pre-render a click on the other frame would queue behind', async () => {
    const { t, jobs, release } = queue();
    const pre = t.render(job('tall', true), () => undefined);
    const queued = t.render(job('land', true), () => undefined);
    await new Promise((r) => setImmediate(r));
    const click = t.render(job('land', false), () => undefined);
    assert.equal(click, queued);
    assert.equal(jobs.get('tall')?.background, false);
    release();
    await Promise.all([pre, click]);
    assert.equal(jobs.get('land')?.background, false);
  });

  it('leaves pre-renders alone when nobody clicks', async () => {
    const { t, jobs, release } = queue();
    const pre = t.render(job('tall', true), () => undefined);
    await new Promise((r) => setImmediate(r));
    assert.equal(jobs.get('tall')?.background, true);
    release();
    await pre;
  });
});

describe('the office’s request', () => {
  const raw = { date: '2026-10-14', aspect: 'land', account: 'local', query: '' };

  it('keeps a built-in theme', () => {
    for (const theme of ['office', 'future', 'garage', 'scranton', 'imperial', 'cyberpunk']) assert.equal(cleanJob({ ...raw, theme })?.theme, theme);
  });

  it('renders an unknown theme, or none, on the office look rather than refusing the day', () => {
    for (const theme of ['cozy-loft', 'Office', '', 42, undefined]) assert.equal(cleanJob({ ...raw, theme })?.theme, 'office', String(theme));
  });

  it('still refuses a day that isn’t one', () => {
    assert.equal(cleanJob({ ...raw, theme: 'cozy-loft', date: 'today' }), null);
  });
});

describe('a captured frame', () => {
  /** A capture of `w`×`h`, recording what it was resized to. */
  const shot = (w: number, h: number) => {
    const resized: { width?: number; height?: number }[] = [];
    const image = (width: number, height: number) => ({
      getSize: () => ({ width, height }),
      toBitmap: () => Buffer.alloc(width * height * 4),
      resize: (to: { width?: number; height?: number }) => {
        resized.push(to);
        return image(to.width ?? width, to.height ?? height);
      },
    });
    return { image: image(w, h) as unknown as Parameters<typeof toFrame>[0], resized };
  };

  it('is scaled back to the frame on a 2× screen', () => {
    const { image, resized } = shot(2160, 3840);
    const f = toFrame(image, { w: 1080, h: 1920 });
    assert.deepEqual([f.width, f.height, f.data.length], [1080, 1920, 1080 * 1920 * 4]);
    assert.equal(resized.length, 1);
  });

  it('is passed through when it already is the frame', () => {
    const { image, resized } = shot(1080, 1920);
    const f = toFrame(image, { w: 1080, h: 1920 });
    assert.deepEqual([f.width, f.height], [1080, 1920]);
    assert.equal(resized.length, 0);
  });

  it('is scaled back on a 1.5× screen, landscape too', () => {
    const { image } = shot(2880, 1620);
    const f = toFrame(image, { w: 1920, h: 1080 });
    assert.deepEqual([f.width, f.height, f.data.length], [1920, 1080, 1920 * 1080 * 4]);
  });
});
