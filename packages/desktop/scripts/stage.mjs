import { execFileSync } from 'node:child_process';
import { chmodSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const desktop = join(dirname(fileURLToPath(import.meta.url)), '..');
const packages = join(desktop, '..');
const app = join(desktop, 'app');

const server = JSON.parse(readFileSync(join(packages, 'server', 'package.json'), 'utf8'));
const own = JSON.parse(readFileSync(join(desktop, 'package.json'), 'utf8'));

rmSync(join(app, 'server'), { recursive: true, force: true });
rmSync(join(app, 'ui'), { recursive: true, force: true });
rmSync(join(app, 'icons'), { recursive: true, force: true });
mkdirSync(app, { recursive: true });

// The server's build without its tests, which the app never runs and which hold made-up and real names alike.
cpSync(join(packages, 'server', 'dist'), join(app, 'server', 'dist'), {
  recursive: true,
  filter: (src) => !/\.test\.js(\.map)?$/.test(src),
});
cpSync(join(packages, 'ui', 'dist'), join(app, 'ui', 'dist'), { recursive: true });
// Every compiled module main.js may import (links.js, timelapse.js, …), but not the tests.
for (const file of readdirSync(join(desktop, 'dist'))) {
  if (file.endsWith('.js') && !file.endsWith('.test.js')) cpSync(join(desktop, 'dist', file), join(app, file));
}
cpSync(join(desktop, 'src', 'preload.cjs'), join(app, 'preload.cjs'));
cpSync(join(desktop, 'src', 'export-preload.cjs'), join(app, 'export-preload.cjs'));
cpSync(join(desktop, 'src', 'preview-preload.cjs'), join(app, 'preview-preload.cjs'));
// The normal icon and each season's (src/season-icon.ts), which the app shows while it runs.
// electron-builder only reads build/icon.png for the bundle's own icon and packs nothing else from build/.
mkdirSync(join(app, 'icons'));
for (const file of readdirSync(join(desktop, 'build'))) {
  if (/^icon(-[a-z]+)?\.png$/.test(file)) cpSync(join(desktop, 'build', file), join(app, 'icons', file));
}

// Office Memory's embedding model ships with the app, so lessons are matched by
// meaning even where huggingface.co is blocked. A release must have it; a local
// stage on such a network goes on without it, and memory falls back to keywords.
try {
  execFileSync('node', [join(packages, 'server', 'scripts', 'fetch-model.mjs')], { stdio: 'inherit' });
} catch (err) {
  if (process.env.CI) throw err;
  console.warn("Couldn't fetch the embedding model; staging without it.");
}
const models = join(packages, 'server', 'models');
if (existsSync(models)) cpSync(models, join(app, 'server', 'models'), { recursive: true });

// The timelapse's stage and its export page, built from video/ into the UI's
// folder, which the office already serves. video/ lives in the private repo,
// so builds from this repo skip it (below).
const video = join(packages, '..', 'video');
if (existsSync(video)) {
  // video/ isn't one of the root's workspaces, so a fresh clone hasn't installed
  // it. Without its scripts: the stage needs neither Chrome nor ffmpeg.
  if (!existsSync(join(video, 'node_modules'))) {
    console.log("Installing the video's dependencies…");
    execFileSync('npm', ['ci', '--prefix', video, '--ignore-scripts'], { stdio: 'inherit', shell: process.platform === 'win32' });
  }
  const { build } = await import(pathToFileURL(join(video, 'node_modules', 'vite', 'dist', 'node', 'index.js')).href);
  await build({
    root: video,
    configFile: join(video, 'vite.config.ts'),
    base: './',
    logLevel: 'warn',
    build: { outDir: join(app, 'ui', 'dist', 'video'), emptyOutDir: true },
    plugins: [
      {
        name: 'office-timelapse',
        // The stage and the export page; the preview stays behind. Merging would keep its input, so this replaces them.
        config(config) {
          config.build ??= {};
          config.build.rollupOptions ??= {};
          config.build.rollupOptions.input = { stage: join(video, 'stage.html'), export: join(video, 'export.html') };
        },
      },
    ],
  });
} else if (process.env.AGENT_OFFICE_REQUIRE_VIDEO) {
  throw new Error(`The timelapse needs ${video}, which this checkout doesn't have.`);
} else {
  // The open-source repo has no video/: the app runs, and only the timelapse export is missing.
  console.warn('No video/ folder: staging without the timelapse export.');
}

writeFileSync(
  join(app, 'package.json'),
  JSON.stringify(
    {
      name: 'agent-office',
      version: own.version,
      description: own.description,
      productName: 'The Agent Office',
      author: 'The Agent Office',
      // The .deb's required Homepage field.
      homepage: 'https://theagentoffice.app',
      type: 'module',
      main: 'main.js',
      // electron-updater updates the Linux app (installLinuxUpdate in src/main.ts). The Mac app has its own updater, and leaving it out keeps the Mac's modules component unchanged.
      dependencies: process.platform === 'linux' ? { ...server.dependencies, 'electron-updater': own.dependencies['electron-updater'] } : server.dependencies,
    },
    null,
    2,
  ) + '\n',
);

// The repo's lockfile decides what gets installed. Without it npm takes the
// newest version every range allows, so a release shipped whatever had been
// published since the last one (a new @github/copilot, a new fast-uri) that
// nobody had tested, and the modules component changed on every update for
// nothing the app's own code did. `npm ci` can't use a workspace lockfile for
// this one package, so it's `npm install`, which keeps every locked version.
const lockfile = join(packages, '..', 'package-lock.json');
cpSync(lockfile, join(app, 'package-lock.json'));
execFileSync('npm', ['install', '--omit=dev', '--no-audit', '--no-fund', '--workspaces=false'], {
  cwd: app,
  stdio: 'inherit',
  // On Linux x64, onnxruntime-node's install script would otherwise download its CUDA and TensorRT libraries (~400 MB), which the embedder never uses.
  env: { ...process.env, ONNXRUNTIME_NODE_INSTALL: 'skip' },
});

// npm install quietly moves a package off its locked version when a range in
// the server's package.json no longer allows it. A release must ship what the
// lockfile says, so fail here instead: run `npm install` at the root and commit
// the lockfile.
const locked = JSON.parse(readFileSync(lockfile, 'utf8')).packages;
const installed = JSON.parse(readFileSync(join(app, 'node_modules', '.package-lock.json'), 'utf8')).packages;
const drifted = Object.entries(installed)
  .filter(([path]) => path.startsWith('node_modules/'))
  .filter(([path, { version }]) => locked[path]?.version !== version)
  .map(([path, { version }]) => `${path} ${locked[path]?.version ?? 'not in the lockfile'} -> ${version}`);
if (drifted.length > 0) {
  throw new Error(`The staged app's dependencies differ from package-lock.json:\n  ${drifted.join('\n  ')}\nRun \`npm install\` at the repo root and commit the lockfile.`);
}

// npm records this app's version in node_modules/.package-lock.json. That file
// sits inside the modules component, which is hashed as one tree, so a version
// bump would make every update re-download the dependencies. Nothing in the
// running app reads it.
rmSync(join(app, 'node_modules', '.package-lock.json'), { force: true });

// @huggingface/transformers (Office Memory's embedder) brings onnxruntime for
// every platform and architecture. Its Node build loads the native runtime
// from onnxruntime-node/bin/napi-v6/<platform>/<arch>, so only the one this
// app is built for stays; the others are dead weight (~200 MB).
const onnx = join(app, 'node_modules', 'onnxruntime-node', 'bin', 'napi-v6');
for (const platform of readdirSync(onnx)) {
  if (platform !== process.platform) rmSync(join(onnx, platform), { recursive: true, force: true });
}
for (const arch of readdirSync(join(onnx, process.platform))) {
  if (arch !== process.arch) rmSync(join(onnx, process.platform, arch), { recursive: true, force: true });
}
if (!existsSync(join(onnx, process.platform, process.arch, 'onnxruntime_binding.node'))) {
  throw new Error(`onnxruntime-node has no runtime for ${process.platform}-${process.arch}.`);
}
// onnxruntime-web/dist is the browser (WASM/WebGPU) build, ~135 MB. Under Node,
// transformers.node.mjs carries its own copy of the bits it needs inline and
// uses onnxruntime-node, so nothing reads this folder.
rmSync(join(app, 'node_modules', 'onnxruntime-web', 'dist'), { recursive: true, force: true });

const electron = JSON.parse(readFileSync(createRequire(import.meta.url).resolve('electron/package.json'), 'utf8'));
execFileSync(
  join(app, 'node_modules', '.bin', 'prebuild-install'),
  ['--runtime', 'electron', '--target', electron.version, '--platform', process.platform, '--arch', process.arch],
  { cwd: join(app, 'node_modules', 'better-sqlite3'), stdio: 'inherit' },
);

// Office Memory's vector search loads sqlite-vec's extension from the package
// npm installs for this platform only (an optional dependency, so a miss is silent).
const vec = `sqlite-vec-${process.platform}-${process.arch}`;
if (!existsSync(join(app, 'node_modules', vec))) {
  throw new Error(`${vec} was not installed, so Office Memory's vector search would fail. Check the lockfile has it.`);
}

// A worker's terminal panel runs its shell through node-pty. Its native part
// is Node-API, so one build runs in Node and Electron alike. It comes prebuilt
// for macOS and Windows, where only this platform's stays, and its
// spawn-helper needs the execute bit the package leaves off. Linux has no
// prebuild, so it is built here.
const pty = join(app, 'node_modules', 'node-pty');
const ptyTarget = `${process.platform}-${process.arch}`;
if (existsSync(join(pty, 'prebuilds', ptyTarget))) {
  for (const target of readdirSync(join(pty, 'prebuilds'))) {
    if (target !== ptyTarget) rmSync(join(pty, 'prebuilds', target), { recursive: true, force: true });
  }
  const helper = join(pty, 'prebuilds', ptyTarget, 'spawn-helper');
  if (existsSync(helper)) chmodSync(helper, 0o755);
} else {
  rmSync(join(pty, 'prebuilds'), { recursive: true, force: true });
  if (!existsSync(join(pty, 'build', 'Release', 'pty.node'))) {
    execFileSync('npx', ['--yes', 'node-gyp@12', 'rebuild'], { cwd: pty, stdio: 'inherit', shell: process.platform === 'win32' });
  }
  if (!existsSync(join(pty, 'build', 'Release', 'pty.node'))) {
    throw new Error(`node-pty has no native part for ${ptyTarget}, so the terminal panel would not start.`);
  }
}

console.log(`Staged ${app}`);
