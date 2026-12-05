import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { PreviewState } from '@shared';
import { addressFrom, appOptions, backendChoices, backendLost, captureButtons, captureName, isApiCall, joinOnce, othersUsing, portFrom, portNote, PreviewStates, prLabel, servingText, tabsToKeep } from './preview.js';

describe('a pull request in Preview (ASK-275)', () => {
  it('names the pull request and its short commit', () => {
    const state: PreviewState = { status: 'running', url: 'http://localhost:5173/', command: 'npm run dev', error: null };
    assert.equal(prLabel(state), null);
    assert.equal(prLabel({ ...state, pr: { repo: 'acme/app', number: 12, sha: '0123456789abcdef' } }), 'acme/app#12 · 0123456');
  });
});

describe('the Port box (ASK-260)', () => {
  const state = (over: Partial<PreviewState>): PreviewState => ({ status: 'running', url: 'http://localhost:4200/', command: 'npm run start', error: null, ...over });

  it('says why the app got another port, or that Stop leaves an app started outside the office, only while it runs', () => {
    assert.equal(portNote(state({})), null);
    assert.equal(portNote(state({ note: 'Port 4200 is in use by node in /work/other, so the app runs on 51234 instead.' })), 'Port 4200 is in use by node in /work/other, so the app runs on 51234 instead.');
    assert.match(portNote(state({ outside: true })) ?? '', /started outside the office\. Stop leaves it running\.$/);
    assert.equal(portNote(state({ status: 'stopped', outside: true, note: 'x' })), null);
  });

  it('sends digits as a number, empty as none, and anything else as typed for the office to turn down', () => {
    assert.equal(portFrom(' 4200 '), 4200);
    assert.equal(portFrom(''), null);
    assert.equal(portFrom('42a'), '42a');
  });
});

const starting: PreviewState = { status: 'starting', url: null, command: 'npm run dev', error: null };
const running: PreviewState = { status: 'running', url: 'http://localhost:5173/', command: 'npm run dev', error: null };

describe('PreviewStates', () => {
  it('is stopped for a worker it has heard nothing about', () => {
    assert.equal(new PreviewStates().get('a').status, 'stopped');
  });

  it('says whether it has heard how the app is, so tabs handed back on it aren’t closed before it does (issue #697)', async () => {
    const states = new PreviewStates();
    assert.equal(states.known('a'), false);
    await states.ask('a', async () => running);
    assert.equal(states.known('a'), true);
    states.event('b', starting);
    assert.equal(states.known('b'), true);
  });

  it('keeps an event that came while Start was on its way, over Start’s older answer', async () => {
    const states = new PreviewStates();
    await states.ask('a', async () => {
      // The app printed its address before Start's answer arrived.
      states.event('a', running);
      return starting;
    });
    assert.deepEqual(states.get('a'), running);
  });

  it('takes the answer when no event came in the meantime', async () => {
    const states = new PreviewStates();
    states.event('a', running);
    await states.ask('a', async () => starting);
    assert.deepEqual(states.get('a'), starting);
  });

  it('counts only events for the same worker', async () => {
    const states = new PreviewStates();
    await states.ask('a', async () => {
      states.event('b', running);
      return starting;
    });
    assert.deepEqual(states.get('a'), starting);
  });
});

describe('addressFrom', () => {
  const current = 'https://localhost.meltwater.net:4000/a/home';
  it('takes a full address as typed', () => {
    assert.equal(addressFrom('  https://staging.meltwater.net/login ', current), 'https://staging.meltwater.net/login');
    assert.equal(addressFrom('HTTP://localhost:3000', current), 'HTTP://localhost:3000');
  });
  it('opens a path on the page’s own app', () => {
    assert.equal(addressFrom('/a/dashboards/dashboard?id=16494', current), 'https://localhost.meltwater.net:4000/a/dashboards/dashboard?id=16494');
  });
  it('adds http for this Mac and https for anything else', () => {
    assert.equal(addressFrom('localhost:3000/x', current), 'http://localhost:3000/x');
    assert.equal(addressFrom('127.0.0.1:8080', current), 'http://127.0.0.1:8080');
    assert.equal(addressFrom('localhost.meltwater.net:4000/a', current), 'https://localhost.meltwater.net:4000/a');
    assert.equal(addressFrom('example.com', current), 'https://example.com');
  });
  it('is nothing when nothing is typed', () => {
    assert.equal(addressFrom('   ', current), null);
  });
});

describe('appOptions', () => {
  it('starts the only script there is, even when it is not dev or start', () => {
    const found = { apps: [{ folder: '', scripts: ['start:mock'] }], chosen: null };
    assert.deepEqual(appOptions(found), { options: [{ folder: '', script: 'start:mock' }], selected: 0 });
    assert.deepEqual(found.chosen, { folder: '', script: 'start:mock' });
  });
  it('keeps the office’s choice, and falls back to the first when it is gone', () => {
    const apps = [{ folder: '', scripts: ['build'] }, { folder: 'apps/web', scripts: ['dev', 'start:mock'] }];
    assert.equal(appOptions({ apps, chosen: { folder: 'apps/web', script: 'start:mock' } }).selected, 2);
    const stale = { apps, chosen: { folder: 'apps/old', script: 'dev' } };
    assert.equal(appOptions(stale).selected, 0);
    assert.deepEqual(stale.chosen, { folder: '', script: 'build' });
  });
  it('is empty without apps', () => {
    assert.deepEqual(appOptions(undefined), { options: [], selected: -1 });
  });
});

describe('backendChoices', () => {
  const worker = (id: string, spaceId: string, more: object = {}) => ({ id, name: id.toUpperCase(), builtInPam: false, branch: `feat/${id}`, repoPath: `/code/${id}-repo`, spaceId, reviewingId: null, ...more });
  const spaces = [{ id: 'main', name: 'Main' }, { id: 'api', name: 'API team' }, { id: 'empty', name: 'Empty' }];

  it('lists the other workers with a folder, by space, with their repo', () => {
    const agents = [
      worker('fe', 'main'),
      worker('be', 'api'),
      worker('ui', 'main'),
      worker('pam', 'main', { builtInPam: true, branch: null, repoPath: null }),
      worker('research', 'api', { branch: null }),
    ];
    assert.deepEqual(backendChoices(agents, spaces, 'fe'), [
      { space: 'Main', workers: [{ id: 'ui', label: 'UI · ui-repo' }] },
      { space: 'API team', workers: [{ id: 'be', label: 'BE · be-repo' }] },
    ]);
  });

  it('is empty when no one else has a folder', () => {
    assert.deepEqual(backendChoices([worker('fe', 'main')], spaces, 'fe'), []);
  });
});

describe('isApiCall', () => {
  const backend = 'http://localhost:4000/';
  it('is a call to the backend’s origin, whatever the path', () => {
    assert.equal(isApiCall('http://localhost:4000/api/items?x=1', backend), true);
    assert.equal(isApiCall('http://localhost:5173/api/items', backend), false);
    assert.equal(isApiCall('http://127.0.0.1:4000/api/items', backend), false);
  });
  it('is never one without a backend address', () => {
    assert.equal(isApiCall('http://localhost:4000/api', undefined), false);
    assert.equal(isApiCall('http://localhost:4000/api', null), false);
  });
});

describe('backendLost', () => {
  const paired = (status: PreviewState['status']): PreviewState => ({ ...running, backend: { agentId: 'be', url: null, status, error: null } });
  it('is the frontend running on after the backend it started with stopped, failed or left', () => {
    assert.equal(backendLost(paired('stopped'), true), true);
    assert.equal(backendLost(paired('error'), true), true);
    assert.equal(backendLost(running, true), true);
  });
  it('is not while the backend runs, nor for an app that never had one', () => {
    assert.equal(backendLost(paired('running'), true), false);
    assert.equal(backendLost(paired('starting'), true), false);
    assert.equal(backendLost(running, false), false);
    assert.equal(backendLost({ ...paired('stopped'), status: 'stopped' }, true), false);
  });
});

describe('servingText', () => {
  const names: Record<string, string> = { fe: 'Ann', web: 'Cat' };
  it('names the workers whose apps run against this one', () => {
    assert.equal(servingText({ ...running, servingFor: ['fe', 'web'] }, (id) => names[id]!), 'Serving Ann, Cat');
  });
  it('is nothing for an app no one runs against', () => {
    assert.equal(servingText(running, (id) => names[id]!), null);
    assert.equal(servingText({ ...running, servingFor: [] }, (id) => names[id]!), null);
  });
});

describe('othersUsing', () => {
  it('is the other workers whose apps run against the backend now', () => {
    const states: Record<string, PreviewState> = { ann: running, cat: running, dan: { ...running, status: 'stopped', url: null } };
    const backend: PreviewState = { ...running, servingFor: ['ann', 'cat', 'dan'] };
    assert.deepEqual(othersUsing(backend, 'ann', (id) => states[id]!), ['cat']);
    assert.deepEqual(othersUsing(running, 'ann', (id) => states[id]!), []);
  });
});

describe('captureButtons', () => {
  const off = { showsPage: false, page: false, shooting: false, recording: false, saving: false };
  it('keeps Screenshot and Record off until the app runs and its page is ready', () => {
    assert.deepEqual(captureButtons(off), { shot: false, record: false });
    assert.deepEqual(captureButtons({ ...off, showsPage: true }), { shot: false, record: false }, 'the page is still loading');
    assert.deepEqual(captureButtons({ ...off, showsPage: true, page: true }), { shot: true, record: true });
  });

  it('turns Screenshot off while one is taken, and leaves Stop recording on whatever happens to the page', () => {
    assert.equal(captureButtons({ ...off, showsPage: true, page: true, shooting: true }).shot, false);
    assert.equal(captureButtons({ ...off, recording: true }).record, true);
  });

  it('keeps Record off from Stop until the Save window closes, so a second click starts nothing', () => {
    assert.deepEqual(captureButtons({ ...off, showsPage: true, page: true, saving: true }), { shot: true, record: false });
  });
});

describe('joinOnce (issue #697)', () => {
  it('puts what the office had before the pop-out opened with what came since, each once', () => {
    const key = (c: { id: string }) => c.id;
    // Calls, newest first: those since, then the office's earlier ones.
    assert.deepEqual(joinOnce([{ id: 'c3' }, { id: 'c2' }], [{ id: 'c2' }, { id: 'c1' }], key).map(key), ['c3', 'c2', 'c1']);
    // Console lines, oldest first: the office's, then those since.
    assert.deepEqual(joinOnce([{ id: 'l1' }], [{ id: 'l1' }, { id: 'l2' }], key).map(key), ['l1', 'l2']);
    assert.deepEqual(joinOnce([], [{ id: 'x' }], key).map(key), ['x']);
  });
});

describe('captureName', () => {
  const at = new Date(2026, 10, 23, 14, 5);
  it('suggests the worker’s ticket and the local time', () => {
    assert.equal(captureName('ASK-263', 'png', at), 'preview-ASK-263-2026-11-23-14.05.png');
    assert.equal(captureName('ASK-263', 'mp4', at), 'preview-ASK-263-2026-11-23-14.05.mp4');
  });

  it('keeps a ticket to letters, digits and dashes, and leaves out one there isn’t', () => {
    assert.equal(captureName('ari-home/agent-office#693', 'png', at), 'preview-ari-home-agent-office-693-2026-11-23-14.05.png');
    assert.equal(captureName('', 'png', at), 'preview-2026-11-23-14.05.png');
    assert.equal(captureName(undefined, 'mp4', at), 'preview-2026-11-23-14.05.mp4');
  });
});

describe('tabsToKeep (ASK-118)', () => {
  const a = { url: 'http://localhost:6006/' };
  const b = { url: 'http://localhost:6006/iframe.html' };
  const tabs = { agentId: 'rita', list: [a, b], current: b };

  it('keeps the pages and the tab in front of the worker being left, for another worker or for none', () => {
    assert.deepEqual(tabsToKeep(tabs, 'kai'), { agentId: 'rita', pages: { urls: [a.url, b.url], current: 1 } });
    assert.deepEqual(tabsToKeep(tabs, null), { agentId: 'rita', pages: { urls: [a.url, b.url], current: 1 } });
  });

  it('keeps nothing while the same worker stays, or with no tabs', () => {
    assert.equal(tabsToKeep(tabs, 'rita'), null);
    assert.equal(tabsToKeep(null, 'kai'), null);
  });
});
