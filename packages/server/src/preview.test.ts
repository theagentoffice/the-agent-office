import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { EventBus } from './bus.js';
import { findLocalPort, findLocalUrl, freePort, hasWebApp, listApps, loopbackNames, nvmBin, packageManager, pickScript, previewPartition, PREVIEW_PROBE_AFTER_MS, Previews, webAddress, type PortOwner } from './preview.js';
import type { PreviewCall, PreviewState } from './protocol.js';

/**
 * Whether the app at `url` stops taking connections within 5 s. A plain
 * connect, since fetch to a server dying mid-request can throw where no
 * handler catches it (setTypeOfService EINVAL).
 */
async function refused(url: string): Promise<boolean> {
  const port = Number(new URL(url).port);
  for (let i = 0; i < 100; i++) {
    const open = await new Promise<boolean>((done) => {
      const socket = connect(port, '127.0.0.1');
      socket.once('connect', () => (socket.destroy(), done(true)));
      socket.once('error', () => done(false));
    });
    if (!open) return true;
    await new Promise((r) => setTimeout(r, 50));
  }
  return false;
}

describe('pickScript', () => {
  it('takes "dev" over "start"', () => {
    assert.equal(pickScript({ scripts: { start: 'node .', dev: 'vite' } }), 'dev');
  });
  it('falls back to "start"', () => {
    assert.equal(pickScript({ scripts: { build: 'tsc', start: 'node .' } }), 'start');
  });
  it('is null with neither, or no scripts at all', () => {
    assert.equal(pickScript({ scripts: { build: 'tsc' } }), null);
    assert.equal(pickScript({}), null);
    assert.equal(pickScript(null), null);
  });
});

describe('findLocalUrl', () => {
  it('finds Vite’s address through its colours', () => {
    const vite = '\u001b[32m  VITE v5.0.0\u001b[39m  ready\n\n  \u001b[32m➜\u001b[39m  \u001b[1mLocal\u001b[22m:   \u001b[36mhttp://localhost:\u001b[1m5173\u001b[22m/\u001b[39m\n';
    assert.equal(findLocalUrl(vite), 'http://localhost:5173/');
  });
  it('finds Next’s and plain 127.0.0.1 addresses', () => {
    assert.equal(findLocalUrl('   - Local:        http://localhost:3000\n'), 'http://localhost:3000');
    assert.equal(findLocalUrl('Listening on http://127.0.0.1:8080/app.'), 'http://127.0.0.1:8080/app');
  });
  it('opens an everywhere address as localhost', () => {
    assert.equal(findLocalUrl('Server at http://0.0.0.0:4000'), 'http://localhost:4000');
    assert.equal(findLocalUrl('Server at http://[::]:4000/'), 'http://localhost:4000/');
  });
  it('ignores addresses that are not this Mac’s', () => {
    assert.equal(findLocalUrl('Docs: https://vitejs.dev/guide\nstarting…'), null);
  });
  it('does not take a longer name that starts with localhost for localhost', () => {
    assert.equal(findLocalUrl('   - Local:        https://localhost.meltwater.net:4000\n'), null);
  });
  it('finds a name the hosts file points at this Mac', () => {
    const names = loopbackNames('##\n127.0.0.1\tlocalhost\n255.255.255.255 broadcasthost\n::1 localhost\n127.0.0.1 localhost.meltwater.net # dev\n10.0.0.5 nas.home\n');
    assert.deepEqual(names, ['localhost', 'localhost', 'localhost.meltwater.net']);
    assert.equal(findLocalUrl('   - Local:        https://localhost.meltwater.net:4000\n', names), 'https://localhost.meltwater.net:4000');
    assert.equal(findLocalUrl('Server at http://nas.home:80/', names), null);
  });
});

describe('nvmBin', () => {
  const home = mkdtempSync(join(tmpdir(), 'agent-office-nvm-home-'));
  const dir = mkdtempSync(join(tmpdir(), 'agent-office-nvm-app-'));
  const bin = join(home, '.nvm', 'versions', 'node', 'v24.22.1', 'bin');
  mkdirSync(bin, { recursive: true });
  after(() => {
    rmSync(home, { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  });

  it('is null when the folder asks for no version', () => {
    assert.equal(nvmBin(dir, home), null);
  });
  it('finds the installed version .nvmrc asks for, with or without its v', () => {
    writeFileSync(join(dir, '.nvmrc'), 'v24.22.1\n');
    assert.equal(nvmBin(dir, home), bin);
    writeFileSync(join(dir, '.nvmrc'), '24.22.1');
    assert.equal(nvmBin(dir, home), bin);
    rmSync(join(dir, '.nvmrc'));
  });
  it('reads .node-version too', () => {
    writeFileSync(join(dir, '.node-version'), '24.22.1\n');
    assert.equal(nvmBin(dir, home), bin);
    rmSync(join(dir, '.node-version'));
  });
  it('is null when nvm does not have that version', () => {
    writeFileSync(join(dir, '.nvmrc'), 'v20.0.0');
    assert.equal(nvmBin(dir, home), null);
    rmSync(join(dir, '.nvmrc'));
  });
});

describe('listApps', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-office-apps-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const app = (folder: string, scripts: Record<string, string>) => {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, 'package.json'), JSON.stringify({ scripts }));
  };

  it('finds the folder’s own app and those up to two levels down, skipping node_modules and hidden folders', () => {
    app('', { dev: 'vite', build: 'tsc' });
    app('apps/web', { dev: 'next dev', 'start:mock': 'next start' });
    app('apps/admin', { lint: 'eslint .' });
    app('packages/ui', {});
    app('apps/web/deep', { dev: 'x' });
    app('node_modules/vite', { dev: 'x' });
    app('.cache/thing', { dev: 'x' });
    assert.deepEqual(listApps(root), [
      { folder: '', scripts: ['dev', 'build'] },
      { folder: 'apps/admin', scripts: ['lint'] },
      { folder: 'apps/web', scripts: ['dev', 'start:mock'] },
    ]);
  });
});

describe('hasWebApp', () => {
  const root = mkdtempSync(join(tmpdir(), 'agent-office-web-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const app = (folder: string, pkg: object) => {
    mkdirSync(join(root, folder), { recursive: true });
    writeFileSync(join(root, folder, 'package.json'), JSON.stringify(pkg));
  };

  it('is a dev or start script with a web framework or bundler, as the Preview tab can run', () => {
    app('api', { scripts: { dev: 'node server.js' }, dependencies: { fastify: '5' } });
    app('web', { scripts: { build: 'vite build' }, devDependencies: { vite: '7' } });
    assert.equal(hasWebApp(root), false, 'an API, and a web app with no dev or start script');
    app('site', { scripts: { start: 'next start' }, dependencies: { next: '16', react: '19' } });
    assert.equal(hasWebApp(root), true);
  });
});

describe('Previews', () => {
  const dir = mkdtempSync(join(tmpdir(), 'agent-office-preview-'));
  after(() => rmSync(dir, { recursive: true, force: true }));

  const latest = (bus: EventBus) => {
    const seen = new Map<string, PreviewState>();
    bus.subscribe((event) => {
      if (event.type === 'preview') seen.set(event.agentId, event.preview);
    });
    return seen;
  };
  const until = async (check: () => boolean) => {
    for (let i = 0; i < 200 && !check(); i++) await new Promise((r) => setTimeout(r, 50));
  };

  it('uses the lockfile’s package manager', () => {
    assert.equal(packageManager(dir), 'npm');
    writeFileSync(join(dir, 'pnpm-lock.yaml'), '');
    assert.equal(packageManager(dir), 'pnpm');
    rmSync(join(dir, 'pnpm-lock.yaml'));
  });

  it('says so when there is nothing to run', async () => {
    const empty = mkdtempSync(join(tmpdir(), 'agent-office-preview-empty-'));
    const previews = new Previews(new EventBus());
    assert.match((await previews.start('a1', empty)).error ?? '', /no package\.json/);
    writeFileSync(join(empty, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
    assert.match((await previews.start('a1', empty)).error ?? '', /no "dev" or "start" script/);
    rmSync(empty, { recursive: true, force: true });
  });

  it('offers a custom script when no app has a "dev" or "start" one', () => {
    const repo = mkdtempSync(join(tmpdir(), 'agent-office-preview-custom-'));
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', 'start:mock': 'vite' } }));
    const previews = new Previews(new EventBus());
    assert.deepEqual(previews.apps('a1', repo).chosen, { folder: '', script: 'start:mock' });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'tsc', serve: 'http-server' } }));
    assert.deepEqual(previews.apps('a1', repo).chosen, { folder: '', script: 'serve' });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
    assert.equal(previews.apps('a1', repo).chosen, null);
    rmSync(repo, { recursive: true, force: true });
  });

  it('runs the chosen script in the chosen folder, and offers it next time', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'agent-office-preview-mono-'));
    mkdirSync(join(repo, 'apps', 'web'), { recursive: true });
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { build: 'tsc' } }));
    writeFileSync(
      join(repo, 'apps', 'web', 'server.cjs'),
      "const s = require('http').createServer((q, r) => r.end(process.cwd())).listen(0, () => console.log('Local: http://localhost:' + s.address().port + '/'));",
    );
    writeFileSync(join(repo, 'apps', 'web', 'package.json'), JSON.stringify({ scripts: { dev: 'node nope.cjs', 'start:mock': 'node server.cjs' } }));
    const bus = new EventBus();
    const previews = new Previews(bus);

    assert.deepEqual(previews.apps('a1', repo).chosen, { folder: 'apps/web', script: 'dev' });
    assert.match((await previews.start('a1', repo, { folder: '..' })).error ?? '', /not inside/);
    assert.match((await previews.start('a1', repo, { folder: 'apps/web', script: 'test' })).error ?? '', /in apps\/web has no "test" script/);

    await previews.start('a1', repo, { folder: 'apps/web', script: 'start:mock' });
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    assert.equal(state.command, 'npm run start:mock (in apps/web)');
    assert.match(await (await fetch(state.url!)).text(), /apps\/web$/);
    assert.deepEqual(previews.apps('a1', repo).chosen, { folder: 'apps/web', script: 'start:mock' });

    previews.stop('a1');
    assert.deepEqual(previews.apps('a1', repo).chosen, { folder: 'apps/web', script: 'start:mock' });
    bus.emit({ type: 'agent.removed', agentId: 'a1' });
    assert.deepEqual(previews.apps('a1', repo).chosen, { folder: 'apps/web', script: 'dev' });
    rmSync(repo, { recursive: true, force: true });
  });

  it('runs the dev script, reports its address, and stops it when the worker leaves', async () => {
    // A plain server that prints where it is, the way a dev server does.
    writeFileSync(
      join(dir, 'server.cjs'),
      "const s = require('http').createServer((q, r) => r.end('ok')).listen(0, () => console.log('Local: http://localhost:' + s.address().port + '/'));",
    );
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.cjs' } }));
    const bus = new EventBus();
    const seen = latest(bus);
    const previews = new Previews(bus);

    assert.equal((await previews.start('a1', dir)).status, 'starting');
    await until(() => seen.get('a1')?.status === 'running');
    const state = seen.get('a1')!;
    assert.equal(state.command, 'npm run dev');
    assert.match(state.url ?? '', /^http:\/\/localhost:\d+\/$/);
    assert.equal(await (await fetch(state.url!)).text(), 'ok');

    bus.emit({ type: 'agent.removed', agentId: 'a1' });
    assert.equal(previews.state('a1').status, 'stopped');
    assert.ok(await refused(state.url!), 'the app is stopped');
  });
});

describe('webAddress', () => {
  it('takes http and https addresses with no user name or password, and nothing else', () => {
    assert.equal(webAddress(' https://staging.example.com/orders '), 'https://staging.example.com/orders');
    assert.equal(webAddress('http://localhost:5173'), 'http://localhost:5173/');
    for (const text of ['file:///etc/passwd', 'javascript:alert(1)', 'staging.example.com', '', 'https://qa:s3cret@staging.example.com/', 'https://token@staging.example.com/']) assert.equal(webAddress(text), null, text);
  });
});

describe('previewPartition', () => {
  it('shares one partition between the workers on a repo, and gives each repo its own', () => {
    const web = previewPartition('a-ada', '/code/web', false);
    assert.match(web, /^persist:preview-repo-[0-9a-f]{16}$/);
    assert.equal(previewPartition('a-bo', '/code/web', false), web);
    assert.notEqual(previewPartition('a-ada', '/code/api', false), web);
  });

  it('keeps one office account’s shared partition apart from another’s on the same repo', () => {
    assert.notEqual(previewPartition('a-ada', '/code/web', false, '/home/.agent-office/accounts/u1'), previewPartition('a-bo', '/code/web', false, '/home/.agent-office/accounts/u2'));
    assert.equal(previewPartition('a-ada', '/code/web', false, '/home/.agent-office/accounts/u1'), previewPartition('a-bo', '/code/web', false, '/home/.agent-office/accounts/u1'));
  });

  it('keeps the worker’s own partition for a fresh session or a worker with no repo', () => {
    assert.equal(previewPartition('a-ada', '/code/web', true), 'persist:preview-a-ada');
    assert.equal(previewPartition('a-ada', null, false), 'persist:preview-a-ada');
  });
});

describe('Previews sign-in session', () => {
  const repoOf: Record<string, string> = { 'a-ada': '/code/web', 'a-bo': '/code/web' };
  const workers = { dir: () => null, name: (id: string) => id, repo: (id: string) => repoOf[id] ?? null };

  it('puts the repo’s shared partition in the state, and the worker’s own once it asks for a fresh one, until it leaves', () => {
    const bus = new EventBus();
    const told: Array<string | undefined> = [];
    bus.subscribe((event) => {
      if (event.type === 'preview') told.push(event.preview.partition);
    });
    const previews = new Previews(bus, workers);
    const shared = previews.state('a-ada').partition;
    assert.equal(previews.state('a-bo').partition, shared);
    assert.equal(previews.state('a-cy').partition, 'persist:preview-a-cy');

    previews.useFresh('a-ada', true);
    assert.equal(previews.state('a-ada').partition, 'persist:preview-a-ada');
    assert.equal(previews.state('a-bo').partition, shared);
    previews.useFresh('a-ada', true);
    assert.deepEqual(told, ['persist:preview-a-ada'], 'told once, and not again when unchanged');

    bus.emit({ type: 'agent.removed', agentId: 'a-ada' });
    assert.equal(previews.state('a-ada').partition, shared);
  });

  it('gives a worker of another office account its own shared partition, read when asked, as the account can switch', () => {
    let account = '/home/.agent-office';
    const previews = new Previews(new EventBus(), { ...workers, account: () => account });
    const first = previews.state('a-ada').partition;
    assert.equal(previews.state('a-bo').partition, first);
    account = '/home/.agent-office/accounts/u2';
    assert.notEqual(previews.state('a-ada').partition, first);
    assert.equal(previews.state('a-ada').partition, previews.state('a-bo').partition);
  });

  it('keeps a fresh session across a restart of the office and an account switch, read from the store each time, until the worker leaves', () => {
    const stores: Record<string, string | null> = { one: null, two: null };
    let account: 'one' | 'two' = 'one';
    const savedFresh = { get: () => stores[account] ?? null, set: (json: string) => void (stores[account] = json) };
    const first = new Previews(new EventBus(), { ...workers, savedFresh });
    first.useFresh('a-ada', true);
    assert.equal(stores.one, '["a-ada"]');

    const bus = new EventBus();
    const again = new Previews(bus, { ...workers, savedFresh });
    assert.equal(again.state('a-ada').partition, 'persist:preview-a-ada', 'left out after a restart, still fresh');
    account = 'two';
    assert.equal(again.state('a-ada').partition, again.state('a-bo').partition, 'another account’s store says nothing of it');
    account = 'one';
    bus.emit({ type: 'agent.ended', agent: { id: 'a-ada' } as never });
    assert.equal(stores.one, '[]');
    stores.one = 'not json';
    assert.equal(again.state('a-ada').partition, again.state('a-bo').partition, 'a broken store is no fresh sessions');
  });

  it('stops a page open in the old session when the session changes', () => {
    const previews = new Previews(new EventBus(), workers);
    previews.open('a-ada', 'https://staging.example.com/');
    previews.useFresh('a-ada', true);
    assert.equal(previews.state('a-ada').status, 'stopped');
    previews.open('a-ada', 'https://staging.example.com/');
    previews.useFresh('a-ada', false);
    assert.equal(previews.state('a-ada').status, 'stopped');
    assert.equal(previews.state('a-ada').partition, previews.state('a-bo').partition);
  });
});

describe('Previews of an address', () => {
  const call = (id: string): PreviewCall => ({ id, method: 'GET', url: 'https://staging.example.com/api/orders', status: 200, error: null, mime: 'application/json', ms: 5, requestBody: null, responseBody: '[]', responseSize: 2, binary: false });

  it('opens a page with nothing run, keeps its calls and console lines while open, and forgets them when stopped', () => {
    const bus = new EventBus();
    const opened: string[] = [];
    bus.subscribe((event) => {
      if (event.type === 'preview') opened.push(event.preview.status);
    });
    const previews = new Previews(bus);
    previews.record('a1', call('c0'));
    assert.equal(previews.recent('a1'), null, 'nothing kept before it opens');

    const state = previews.open('a1', 'https://staging.example.com/');
    assert.deepEqual(state, { status: 'running', url: 'https://staging.example.com/', command: null, error: null, partition: 'persist:preview-a1', address: true });
    previews.record('a1', call('c1'));
    previews.recordConsole('a1', { level: 'error', message: 'boom', source: 'app.js:1', at: 1 });
    assert.deepEqual(previews.recent('a1')?.map((c) => c.id), ['c1']);
    assert.equal(previews.recentConsole('a1')?.length, 1);

    previews.stop('a1');
    assert.equal(previews.state('a1').status, 'stopped');
    assert.equal(previews.recent('a1'), null);
    assert.deepEqual(opened, ['running', 'stopped']);
  });

  it('takes the place of a running app, which a start then takes back', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-office-preview-address-'));
    writeFileSync(join(dir, 'server.cjs'), "const s = require('http').createServer((q, r) => r.end('ok')).listen(0, () => console.log('Local: http://localhost:' + s.address().port + '/'));");
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.cjs' } }));
    const previews = new Previews(new EventBus());
    try {
      await previews.start('a1', dir);
      const app = await previews.settled('a1');
      assert.equal(app.status, 'running');
      previews.open('a1', 'https://example.com/');
      assert.ok(await refused(app.url!), 'the app is stopped');
      await previews.start('a1', dir);
      const again = await previews.settled('a1');
      assert.equal(again.command, 'npm run dev');
      assert.equal(again.address, undefined);
    } finally {
      previews.stopAll();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('findLocalPort', () => {
  it('finds the port on a line that says the app is listening', () => {
    assert.equal(findLocalPort('INFO  listening on port 4000.'), 4000);
    assert.equal(findLocalPort('Server started on PORT=8080'), 8080);
    assert.equal(findLocalPort('\u001b[32mlistening\u001b[0m on port: 5000'), 5000);
    assert.equal(findLocalPort('Listening on :8080'), 8080);
    assert.equal(findLocalPort('Listening on [::]:9000\n'), 9000);
    assert.equal(findLocalPort('API running at localhost:3001'), 3001);
  });
  it('skips npm’s echo of the script and ports that are not the app’s', () => {
    assert.equal(findLocalPort('\n> web@1.0.0 dev\n> vite --port 5173\n\n'), null);
    assert.equal(findLocalPort('connected to postgres on port 5432'), null);
    assert.equal(findLocalPort('connected to postgres on port 5432\nlistening on port 4000\n'), 4000);
    assert.equal(findLocalPort('connecting to db at 127.0.0.1:5432'), null);
    assert.equal(findLocalPort('[10:15:30] ready in 1.2s'), null);
    assert.equal(findLocalPort('Python 3.12.1 starting'), null);
    assert.equal(findLocalPort('support for 4000 users'), null);
  });
});

describe('Previews with a preview.json', () => {
  // Notes each start in starts.log, listens on its argument or $PORT after $WAIT ms, says $SAY with N as its port, and answers with what it was given.
  const SERVER =
    "require('fs').appendFileSync('starts.log', 'x'); const port = Number(process.argv[2]) || Number(process.env.PORT); setTimeout(() => require('http').createServer((q, r) => r.end(JSON.stringify({ port, path: q.url, cwd: process.cwd(), extra: process.env.EXTRA ?? null }))).listen(port, () => { if (process.env.SAY) console.log(process.env.SAY.replace('N', port)); }), Number(process.env.WAIT ?? 0));";
  const made: string[] = [];
  const running: Previews[] = [];
  after(() => {
    for (const previews of running) previews.stopAll();
    for (const repo of made) rmSync(repo, { recursive: true, force: true });
  });
  const repoWith = (settings: object | null, folder = '') => {
    const repo = mkdtempSync(join(tmpdir(), 'agent-office-preview-json-'));
    made.push(repo);
    mkdirSync(join(repo, folder), { recursive: true });
    writeFileSync(join(repo, folder, 'server.cjs'), SERVER);
    if (settings) {
      mkdirSync(join(repo, '.agent-office'));
      writeFileSync(join(repo, '.agent-office', 'preview.json'), JSON.stringify(settings));
    }
    return repo;
  };
  const previewsFor = () => {
    const previews = new Previews(new EventBus());
    running.push(previews);
    return previews;
  };
  const answer = async (url: string) => (await (await fetch(url)).json()) as { port: number; path: string; cwd: string; extra: string | null };

  it('gives the app a free port in PORT and the env it was asked to, with no settings file', async () => {
    const repo = repoWith(null);
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.cjs' } }));
    const previews = previewsFor();
    await previews.start('a1', repo, { env: { EXTRA: 'yes', SAY: 'Local: http://localhost:N/' } });
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    assert.equal(state.command, 'npm run dev');
    const got = await answer(state.url!);
    assert.equal(state.url, `http://localhost:${got.port}/`);
    assert.equal(got.extra, 'yes');
  });

  it('waits for the real address when npm echoes a script with --port in it', async () => {
    const repo = repoWith(null);
    writeFileSync(join(repo, 'package.json'), JSON.stringify({ scripts: { dev: 'node server.cjs --port 1234' } }));
    const previews = previewsFor();
    await previews.start('a1', repo, { env: { WAIT: '300', SAY: 'Local: http://localhost:N/' } });
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    const got = await answer(state.url!);
    assert.notEqual(got.port, 1234);
    assert.equal(state.url, `http://localhost:${got.port}/`);
  });

  it('starts one app for two asks at once, and none when stopped while it finds a port', async () => {
    const repo = repoWith({ command: 'node server.cjs' });
    const previews = previewsFor();
    const [one, two] = await Promise.all([previews.start('a1', repo, { env: { SAY: 'listening on port N' } }), previews.start('a1', repo)]);
    assert.deepEqual(one, two);
    assert.equal((await previews.settled('a1')).status, 'running');
    assert.equal(readFileSync(join(repo, 'starts.log'), 'utf8'), 'x');
    previews.stop('a1');

    const quiet = repoWith({ command: 'node server.cjs' });
    const asked = previews.start('a1', quiet);
    previews.stop('a1');
    assert.equal((await asked).status, 'stopped');
    assert.equal(previews.state('a1').status, 'stopped');
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(existsSync(join(quiet, 'starts.log')), false, 'nothing was started');
  });

  it('runs the command through the shell with $PORT filled in, in its cwd, with no package.json', async () => {
    const repo = repoWith({ command: 'node server.cjs $PORT', cwd: 'services/api', port: { env: 'API_PORT' } }, 'services/api');
    const previews = previewsFor();
    await previews.start('a1', repo, { env: { SAY: 'Local: http://localhost:N/' } });
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    const got = await answer(state.url!);
    assert.equal(state.command, `node server.cjs ${got.port} (in services/api)`);
    assert.match(got.cwd, /services\/api$/);
  });

  it('keeps each worker’s last 200 console lines while its app runs, newest first, and forgets them when it stops', async () => {
    const previews = previewsFor();
    const line = (n: number) => ({ level: 'error', message: `boom ${n}`, source: 'http://localhost:5173/src/App.tsx:1', at: n });
    previews.recordConsole('a1', line(0));
    assert.equal(previews.recentConsole('a1'), null, 'no app, no console');
    await previews.start('a1', repoWith({ command: 'node server.cjs' }), { env: { SAY: 'listening on port N' } });
    assert.equal((await previews.settled('a1')).status, 'running');
    for (let n = 1; n <= 205; n++) previews.recordConsole('a1', line(n));
    previews.recordConsole('a2', line(999));
    const kept = previews.recentConsole('a1')!;
    assert.equal(kept.length, 200);
    assert.deepEqual([kept[0]!.message, kept.at(-1)!.message], ['boom 205', 'boom 6']);
    assert.equal(previews.recentConsole('a2'), null, 'another worker’s app is its own');
    previews.stop('a1');
    assert.equal(previews.recentConsole('a1'), null);
  });

  it('is running once the app says only which port it listens on', async () => {
    const previews = previewsFor();
    await previews.start('a1', repoWith({ command: 'node server.cjs' }), { env: { SAY: 'listening on port N' } });
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    assert.equal(state.url, `http://localhost:${(await answer(state.url!)).port}/`);
  });

  it('knocks on the ready path straight away for a silent app', async () => {
    const previews = previewsFor();
    const began = Date.now();
    await previews.start('a1', repoWith({ command: 'node server.cjs', ready: { path: '/health' } }));
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    assert.ok(Date.now() - began < PREVIEW_PROBE_AFTER_MS, 'it did not wait for the quiet time');
    assert.equal((await answer(state.url!)).path, '/');
  });

  it('knocks on the port of an app that says nothing after a few seconds', async () => {
    const previews = previewsFor();
    const began = Date.now();
    await previews.start('a1', repoWith({ command: 'node server.cjs' }));
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    assert.ok(Date.now() - began >= PREVIEW_PROBE_AFTER_MS);
  });

  it('runs two previews of the same repo on different ports', async () => {
    const repo = repoWith({ command: 'node server.cjs' });
    const previews = previewsFor();
    await Promise.all(['a1', 'a2'].map((id) => previews.start(id, repo, { env: { SAY: 'listening on port N' } })));
    const [one, two] = await Promise.all([previews.settled('a1'), previews.settled('a2')]);
    assert.equal(one.status, 'running');
    assert.equal(two.status, 'running');
    assert.notEqual(one.url, two.url);
    assert.notEqual((await answer(one.url!)).port, (await answer(two.url!)).port);
  });

  it('stops everything a shell command started', async () => {
    // Two commands, so the shell stays as the parent rather than becoming node.
    const previews = previewsFor();
    await previews.start('a1', repoWith({ command: 'node server.cjs; true' }), { env: { SAY: 'listening on port N' } });
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    previews.stop('a1');
    assert.ok(await refused(state.url!), 'the app is stopped');
  });

  it('will not run a command outside the worker’s folder', async () => {
    const previews = previewsFor();
    const state = await previews.start('a1', repoWith({ command: 'node server.cjs', cwd: '../elsewhere' }));
    assert.equal(state.status, 'error');
    assert.match(state.error ?? '', /not inside/);
  });
});

describe('Previews paired with a backend', () => {
  // Listens on $PORT, says so, and answers with the backend addresses it was given.
  const SERVER =
    "const port = Number(process.env.PORT); require('http').createServer((q, r) => r.end(JSON.stringify({ api: process.env.VITE_API_URL ?? null, other: process.env.OTHER_API ?? null }))).listen(port, () => console.log('listening on port ' + port));";
  const made: string[] = [];
  const running: Previews[] = [];
  after(() => {
    for (const previews of running) previews.stopAll();
    for (const repo of made) rmSync(repo, { recursive: true, force: true });
  });
  const repoWith = (settings: object) => {
    const repo = mkdtempSync(join(tmpdir(), 'agent-office-preview-pair-'));
    made.push(repo);
    writeFileSync(join(repo, 'server.cjs'), SERVER);
    mkdirSync(join(repo, '.agent-office'));
    writeFileSync(join(repo, '.agent-office', 'preview.json'), JSON.stringify(settings));
    return repo;
  };
  const office = (dirs: Record<string, string>, saved = { json: null as string | null }) => {
    const bus = new EventBus();
    const seen: Array<{ agentId: string; preview: PreviewState }> = [];
    bus.subscribe((event) => {
      if (event.type === 'preview') seen.push({ agentId: event.agentId, preview: event.preview });
    });
    const names: Record<string, string> = { fe: 'Ann', be: 'Bob', other: 'Cat' };
    const previews = new Previews(bus, {
      dir: (id) => dirs[id] ?? null,
      name: (id) => names[id] ?? id,
      saved: { get: () => saved.json, set: (json) => (saved.json = json) },
    });
    running.push(previews);
    return { bus, previews, seen, saved };
  };

  it('starts the backend first, then the frontend with its address in each apiUrlEnv', async () => {
    const backend = repoWith({ command: 'node server.cjs' });
    const frontend = repoWith({ command: 'node server.cjs', apiUrlEnv: ['VITE_API_URL', 'OTHER_API'] });
    const { previews, seen } = office({ fe: frontend, be: backend });
    assert.equal(previews.pair('fe', 'be'), null);
    await previews.start('fe', frontend);
    const state = await previews.settled('fe');
    assert.equal(state.status, 'running');
    const api = previews.state('be').url!.replace(/\/$/, '');
    assert.deepEqual(await (await fetch(state.url!)).json(), { api, other: api });
    assert.deepEqual(state.backend, { agentId: 'be', url: `${api}/`, status: 'running', error: null });
    assert.deepEqual(previews.state('be').servingFor, ['fe']);
    const firstRunning = seen.find((e) => e.preview.status === 'running');
    assert.equal(firstRunning?.agentId, 'be', 'the backend was running before the frontend');
  });

  it('fails the frontend, naming the backend worker, when the backend does not start', async () => {
    const backend = repoWith({ command: 'node nope.cjs' });
    const frontend = repoWith({ command: 'node server.cjs' });
    const { previews } = office({ fe: frontend, be: backend });
    previews.pair('fe', 'be');
    await previews.start('fe', frontend);
    const state = await previews.settled('fe');
    assert.equal(state.status, 'error');
    assert.match(state.error ?? '', /^Bob’s app, the backend/);
    assert.match(state.error ?? '', /nope\.cjs/);
    assert.equal(state.backend?.status, 'error');
  });

  it('refuses itself, a backend with a backend, and a backend as a frontend', () => {
    const { previews } = office({});
    assert.match(previews.pair('fe', 'fe') ?? '', /its own backend/);
    assert.equal(previews.pair('be', 'other'), null);
    assert.match(previews.pair('fe', 'be') ?? '', /Bob runs against a backend of its own/);
    assert.match(previews.pair('other', 'fe') ?? '', /Cat is a backend/);
    assert.equal(previews.pair('be', null), null);
    assert.equal(previews.pair('fe', 'be'), null);
  });

  it('keeps the pairing across a restart of the office, and clears it when the backend leaves', () => {
    const first = office({});
    first.previews.pair('fe', 'be');
    assert.equal(first.saved.json, '{"fe":"be"}');
    const { bus, previews, seen, saved } = office({}, first.saved);
    assert.equal(previews.state('fe').backend?.agentId, 'be');
    bus.emit({ type: 'agent.removed', agentId: 'be' });
    assert.equal(previews.state('fe').backend, undefined);
    assert.equal(saved.json, '{}');
    assert.ok(seen.some((e) => e.agentId === 'fe' && !e.preview.backend), 'the frontend heard');
  });

  it('clears the pairing when the backend is stopped, and tells the frontend', async () => {
    const backend = repoWith({ command: 'node server.cjs' });
    const frontend = repoWith({ command: 'node server.cjs' });
    const { previews, seen, saved } = office({ fe: frontend, be: backend });
    previews.pair('fe', 'be');
    await previews.start('fe', frontend);
    const started = await previews.settled('fe');
    assert.equal(started.status, 'running', started.error ?? '');
    seen.length = 0;
    previews.stop('be');
    assert.equal(seen.filter((e) => e.agentId === 'fe').at(-1)?.preview.backend, undefined, 'the frontend heard');
    assert.equal(previews.state('fe').status, 'running');
    assert.equal(previews.state('be').servingFor, undefined);
    assert.equal(saved.json, '{}');
  });

  it('stops both when asked, and the next start runs the frontend on its own', async () => {
    const backend = repoWith({ command: 'node server.cjs' });
    const frontend = repoWith({ command: 'node server.cjs' });
    const { previews } = office({ fe: frontend, be: backend });
    previews.pair('fe', 'be');
    await previews.start('fe', frontend);
    await previews.settled('fe');
    previews.stop('fe', true);
    assert.equal(previews.state('be').status, 'stopped');
    assert.equal(previews.state('fe').backend, undefined);
    await previews.start('fe', frontend);
    assert.equal((await previews.settled('fe')).status, 'running');
    assert.equal(previews.state('be').status, 'stopped', 'the backend was not started again');
  });

  it('keeps the pairing when the office closes', async () => {
    const backend = repoWith({ command: 'node server.cjs' });
    const frontend = repoWith({ command: 'node server.cjs' });
    const { previews, saved } = office({ fe: frontend, be: backend });
    previews.pair('fe', 'be');
    await previews.start('fe', frontend);
    await previews.settled('fe');
    previews.stopAll();
    assert.equal(previews.state('fe').status, 'stopped');
    assert.equal(previews.state('be').status, 'stopped');
    assert.equal(saved.json, '{"fe":"be"}');
  });

  it('saves a new backend for the next start while the app runs', async () => {
    const backend = repoWith({ command: 'node server.cjs' });
    const frontend = repoWith({ command: 'node server.cjs' });
    const { previews, saved } = office({ fe: frontend, be: backend });
    await previews.start('fe', frontend);
    await previews.settled('fe');
    assert.equal(previews.pair('fe', 'be'), null);
    assert.equal(saved.json, '{"fe":"be"}');
    assert.equal(previews.state('be').status, 'stopped', 'nothing was started for it yet');
  });

  it('copies a call to the backend’s origin to the backend worker, and no other', async () => {
    const backend = repoWith({ command: 'node server.cjs' });
    const frontend = repoWith({ command: 'node server.cjs' });
    const { previews } = office({ fe: frontend, be: backend });
    previews.pair('fe', 'be');
    await previews.start('fe', frontend);
    const fe = await previews.settled('fe');
    const api = new URL(previews.state('be').url!).origin;
    const call = (id: string, url: string): PreviewCall => ({ id, method: 'GET', url, status: 200, error: null, mime: 'application/json', ms: 1, requestBody: null, responseBody: null, responseSize: 0, binary: false });
    previews.record('fe', call('1-1', `${api}/api/items`));
    previews.record('fe', call('1-2', `${new URL(fe.url!).origin}/api/proxied`));
    previews.record('fe', call('1-3', 'https://example.com/x'));
    assert.deepEqual(previews.recent('fe')?.map((c) => c.id), ['1-3', '1-2', '1-1']);
    assert.deepEqual(previews.recent('be')?.map((c) => c.id), ['1-1']);
  });
});

describe('Previews on a set port (ASK-260)', () => {
  // Listens on $PORT and answers with its port and folder.
  const SERVER = "const port = Number(process.env.PORT); require('http').createServer((q, r) => r.end(JSON.stringify({ port, cwd: process.cwd() }))).listen(port, () => console.log('listening on port ' + port));";
  const made: string[] = [];
  const children: ChildProcess[] = [];
  const running: Previews[] = [];
  after(() => {
    for (const previews of running) previews.stopAll();
    for (const child of children) child.kill();
    for (const repo of made) rmSync(repo, { recursive: true, force: true });
  });
  /** A worktree with an app in flow-ui, and preview.json when given. */
  const worktree = (settings: object | null = null) => {
    const repo = mkdtempSync(join(tmpdir(), 'agent-office-preview-port-'));
    made.push(repo);
    mkdirSync(join(repo, 'flow-ui'));
    writeFileSync(join(repo, 'flow-ui', 'server.cjs'), SERVER);
    writeFileSync(join(repo, 'flow-ui', 'package.json'), JSON.stringify({ scripts: { start: 'node server.cjs' } }));
    if (settings) {
      mkdirSync(join(repo, '.agent-office'));
      writeFileSync(join(repo, '.agent-office', 'preview.json'), JSON.stringify(settings));
    }
    return repo;
  };
  /** The app run by hand, outside the office, from `cwd`, until it listens. */
  const startedByHand = async (cwd: string, port: number) => {
    const child = spawn(process.execPath, ['server.cjs'], { cwd, env: { ...process.env, PORT: String(port) }, stdio: ['ignore', 'pipe', 'ignore'] });
    children.push(child);
    await new Promise((done) => child.stdout!.once('data', done));
    return child;
  };
  const previewsWith = (ports: Record<string, number> = {}, ownerOf?: (port: number) => Promise<PortOwner | null>) => {
    const previews = new Previews(new EventBus(), { dir: () => null, name: (id) => `Worker ${id}`, ports: () => ports }, ownerOf);
    running.push(previews);
    return previews;
  };
  const answer = async (url: string) => (await (await fetch(url)).json()) as { port: number; cwd: string };

  it('starts the app on preview.json’s port when it is free, and says which in apps', async () => {
    const port = await freePort();
    const repo = worktree({ port: { default: port } });
    const previews = previewsWith();
    assert.equal(previews.apps('a1', repo).defaultPort, port);
    await previews.start('a1', repo);
    const state = await previews.settled('a1');
    assert.deepEqual([state.status, state.url, state.note, state.outside], ['running', `http://localhost:${port}/`, undefined, undefined]);
    assert.equal((await answer(state.url!)).port, port);
  });

  it('puts the port set in the tab for the app’s folder before preview.json’s', async () => {
    const [set, file] = [await freePort(), await freePort()];
    const repo = worktree({ port: { default: file } });
    const previews = previewsWith({ 'flow-ui': set });
    assert.deepEqual(previews.apps('a1', repo).ports, { 'flow-ui': set });
    await previews.start('a1', repo);
    assert.equal((await previews.settled('a1')).url, `http://localhost:${set}/`);
  });

  it('uses this worktree’s own app already on the port, and Stop leaves it running', async () => {
    const port = await freePort();
    const repo = worktree();
    await startedByHand(join(repo, 'flow-ui'), port);
    const previews = previewsWith({ 'flow-ui': port });
    await previews.start('a1', repo);
    const state = await previews.settled('a1');
    assert.deepEqual([state.status, state.url, state.command, state.outside], ['running', `http://localhost:${port}/`, 'started outside the office', true]);
    assert.equal(previews.recent('a1')?.length, 0, 'its calls are kept as for any app');
    assert.equal(previews.stop('a1').status, 'stopped');
    assert.equal((await answer(`http://localhost:${port}/`)).port, port, 'the app started by hand still runs');
  });

  it('runs on a free port, naming who has it, when another folder’s app is on the port', async () => {
    const port = await freePort();
    const other = worktree();
    await startedByHand(join(other, 'flow-ui'), port);
    const repo = worktree();
    const previews = previewsWith({ 'flow-ui': port });
    await previews.start('a1', repo);
    const state = await previews.settled('a1');
    assert.equal(state.status, 'running');
    const got = await answer(state.url!);
    assert.notEqual(got.port, port);
    assert.match(got.cwd, new RegExp(`${repo.split('/').at(-1)}/flow-ui$`), 'this worktree’s copy runs');
    assert.match(state.note ?? '', new RegExp(`^Port ${port} is in use by node in .*${other.split('/').at(-1)}/flow-ui, so the app runs on ${got.port} instead\\.$`));
    assert.equal(state.outside, undefined);
  });

  it('says another program has the port when it can’t tell which, and another worker’s app when the office runs it', async () => {
    const port = await freePort();
    const first = previewsWith({ 'flow-ui': port }, async () => null);
    await first.start('a1', worktree());
    assert.equal((await first.settled('a1')).url, `http://localhost:${port}/`);
    await first.start('a2', worktree());
    assert.match((await first.settled('a2')).note ?? '', new RegExp(`^Port ${port} is in use by Worker a1’s app, so the app runs on \\d+ instead\\.$`));

    const second = previewsWith({ 'flow-ui': port }, async () => null);
    await second.start('a3', worktree());
    assert.match((await second.settled('a3')).note ?? '', new RegExp(`^Port ${port} is in use by another program, so`));
  });
});
