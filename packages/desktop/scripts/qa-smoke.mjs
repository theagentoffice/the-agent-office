#!/usr/bin/env node
/**
 * Automatic QA's whole-app smoke for the Mac and Linux app (issue #418): launches the
 * staged Electron app through Playwright's Electron driver, in a private
 * HOME, AGENT_OFFICE_HOME, Electron profile and port, and walks the first
 * journey a person takes: the sign-in screen.
 *
 *   node scripts/qa-smoke.mjs [--app <staged app dir>] [--plant] [--out <dir>]
 *     [--executable <packaged app>] [--mic] [--update-to <version> --feed <url> [--update-fails]]
 *
 * `--plant` hides the sign-in form before the check, a planted UI bug the
 * smoke must catch. `--executable` runs a packaged app instead, the way a
 * person starts it (the AppImage, or the installed .deb's binary), with no
 * flags of ours. `--mic` opens the microphone, as voice input does.
 * `--update-to` updates the app from the AO_UPDATE_FEED at `--feed` and
 * waits for that version to start; with `--update-fails`, where installing is
 * made to fail (the .deb's password prompt cancelled), it checks the office
 * stays open on this version with the error on the update screen. It prints one JSON result and exits 0 passed, 1 failed,
 * 2 blocked. A missing driver, display, build or capture is blocked, never
 * passed: nothing here claims the whole app works when it could not look.
 *
 * Never port 4317, never ~/.agent-office, never the user's own windows.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REAL_OFFICE_PORT = 4317;
const SECRET_ENV = /TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|SESSION|COOKIE|_KEY$/i;

const args = process.argv.slice(2);
const flag = (name) => args.includes(name);
const option = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};

const appDir = resolve(option('--app', join(HERE, '..', 'app')));
const plant = flag('--plant');
const executable = option('--executable', null);
const mic = flag('--mic');
const updateTo = option('--update-to', null);
const updateFails = flag('--update-fails');
const scratch = mkdtempSync(join(tmpdir(), 'ao-qa-smoke-'));
const outDir = resolve(option('--out', join(scratch, 'evidence')));
const result = {
  status: 'blocked',
  planted: plant,
  journeys: [],
  reason: null,
  evidence: [],
  runner: { node: process.version, platform: `${process.platform}-${process.arch}`, playwright: null, electron: null },
  isolation: { home: join(scratch, 'home'), officeHome: join(scratch, 'office'), port: null },
};

let finished = false;
/** Set while the app quits on its own to update, when the driver losing it is expected. */
let updating = false;
function finish(code) {
  if (finished) return;
  finished = true;
  console.log(JSON.stringify(result, null, 2));
  // The updated version, started by the old one after it exited: nothing the driver owns.
  if (updateTo && !updateFails) {
    try {
      execFileSync('pkill', ['-f', `--user-data-dir=${join(scratch, 'electron')}`]);
    } catch {
      // Not running.
    }
  }
  try {
    if (!flag('--keep')) rmSync(join(scratch, 'home'), { recursive: true, force: true });
  } catch {
    // A process still writing there; the temp folder goes with the OS's cleanup.
  }
  process.exit(code);
}

function blocked(reason) {
  result.status = 'blocked';
  result.reason = reason;
  finish(2);
}

async function freePort() {
  for (;;) {
    const port = await new Promise((done, fail) => {
      const srv = createServer();
      srv.once('error', fail);
      srv.listen(0, '127.0.0.1', () => {
        const { port: p } = srv.address();
        srv.close(() => done(p));
      });
    });
    if (port !== REAL_OFFICE_PORT) return port;
  }
}

// The driver can fail after launch() has returned control; that is still a run that could not look, never a failure of the app.
// Never hang a CI job: whatever the driver is stuck on, the run ends blocked and says where.
const WATCHDOG_MS = 12 * 60_000;
setTimeout(() => blocked(`Gave up after ${WATCHDOG_MS / 60_000} minutes${updating ? ' waiting on the update' : ''}. desktop.log ends:\n${logTail()}`), WATCHDOG_MS).unref();

process.on('uncaughtException', (err) => updating || blocked(`The Electron driver failed: ${err.message}`));
process.on('unhandledRejection', (err) => updating || blocked(`The Electron driver failed: ${err instanceof Error ? err.message : String(err)}`));

if (process.platform !== 'darwin' && process.platform !== 'linux') blocked('The app can only be driven on macOS or Linux.');
if (executable && !existsSync(executable)) blocked(`No packaged app at ${executable}.`);
if (!executable && !existsSync(join(appDir, 'main.js'))) blocked(`No staged app at ${appDir}. Run \`npm run stage --workspace @agent-office/desktop\` first.`);

let electron;
try {
  ({ _electron: electron } = await import('playwright'));
  result.runner.playwright = (await import('playwright/package.json', { with: { type: 'json' } })).default.version;
} catch (err) {
  blocked(`Playwright's Electron driver is not installed: ${err.message}`);
}

const port = await freePort();
result.isolation.port = port;
for (const dir of ['home', 'office', 'electron']) mkdirSync(join(scratch, dir), { recursive: true });
mkdirSync(outDir, { recursive: true });

const env = {};
for (const [k, v] of Object.entries(process.env)) if (!SECRET_ENV.test(k)) env[k] = v;
// Inherited from an Electron parent (an editor, a terminal inside one), it would start the app as plain Node.
delete env.ELECTRON_RUN_AS_NODE;
Object.assign(env, {
  HOME: join(scratch, 'home'),
  AGENT_OFFICE_HOME: join(scratch, 'office'),
  AGENT_OFFICE_PORT: String(port),
  AO_UPDATE_FEED: option('--feed', 'http://127.0.0.1:9/never'),
});

let executablePath = executable && resolve(executable);
try {
  // This package's own Electron, the one the app ships with; Playwright alone looks for it from the repo root.
  executablePath ??= createRequire(import.meta.url)('electron');
} catch (err) {
  blocked(`Electron is not installed in packages/desktop: ${err.message}`);
}
// A packaged app starts as a person starts it; the staged one needs its folder, and on Linux CI no sandbox (npm can't make chrome-sandbox setuid).
const launchArgs = executable
  ? [`--user-data-dir=${join(scratch, 'electron')}`]
  : [appDir, `--user-data-dir=${join(scratch, 'electron')}`, ...(process.platform === 'linux' ? ['--no-sandbox'] : [])];

let app;
try {
  app = await electron.launch({
    executablePath,
    args: launchArgs,
    env,
    timeout: 60_000,
  });
} catch (err) {
  blocked(`The Electron driver could not start the app (no display, or the app would not launch): ${err.message}`);
}

try {
  result.runner.electron = await app.evaluate(() => process.versions.electron);
  const page = await app.firstWindow({ timeout: 60_000 });
  await page.waitForLoadState('domcontentloaded', { timeout: 60_000 });
  const url = new URL(page.url());
  if (url.port === String(REAL_OFFICE_PORT)) throw new Error(`The app opened the real office on ${url.port}.`);

  if (plant) await page.addStyleTag({ content: '#signInEmail { display: none !important; }' });

  // Journey: a new person sees the sign-in screen with somewhere to type their email.
  const journey = { feature: 'Sign in', screen: 'Sign-in gate', role: 'signed out', journey: 'email sign-in form shows', state: 'failing', detail: '' };
  let gate = false;
  try {
    await page.locator('#signIn').waitFor({ state: 'visible', timeout: 30_000 });
    gate = true;
  } catch (err) {
    journey.detail = `The sign-in gate never showed: ${err.message.split('\n')[0]}`;
  }
  // Evidence first, of the screen as the check sees it.
  const shot = join(outDir, `sign-in-${plant ? 'planted' : 'clean'}.png`);
  let captured = false;
  try {
    await page.screenshot({ path: shot });
    result.evidence.push(shot);
    captured = true;
  } catch (err) {
    journey.detail = `Screen capture failed: ${err.message.split('\n')[0]}`;
  }
  const form = gate && (await page.locator('#signInEmail input').first().isVisible().catch(() => false));
  // Without capture the journey's evidence is missing, so it can't count either way.
  journey.state = !captured ? 'blocked' : form ? 'covered' : 'failing';
  if (captured && gate && !form) journey.detail = 'The sign-in gate shows, but there is no email field to sign in with.';
  result.journeys.push(journey);
  result.isolation.url = `${url.protocol}//${url.host}`;

  if (mic) result.journeys.push(await micJourney(page));
  if (updateTo) result.journeys.push(await updateJourney(page));

  const failing = result.journeys.find((j) => j.state === 'failing');
  const stuck = result.journeys.find((j) => j.state === 'blocked');
  result.status = failing ? 'failed' : stuck ? 'blocked' : 'passed';
  result.reason = (failing ?? stuck)?.detail ?? null;
} catch (err) {
  result.status = 'blocked';
  result.reason = err.message;
} finally {
  // An app that quit to update is gone, and closing it can wait on its dead connection for ever.
  if (!updating) await app.close().catch(() => undefined);
}

finish(result.status === 'passed' ? 0 : result.status === 'failed' ? 1 : 2);

/** Voice input's first step: the office's page opens the microphone and hears from it, through PipeWire or PulseAudio on Linux. */
async function micJourney(page) {
  const journey = { feature: 'Voice input', screen: 'Office', role: 'signed out', journey: 'microphone opens and records', state: 'failing', detail: '' };
  try {
    const heard = await page.evaluate(async () => {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const track = stream.getAudioTracks()[0];
      const recorder = new MediaRecorder(stream);
      const chunks = [];
      recorder.ondataavailable = (event) => chunks.push(event.data.size);
      recorder.start(100);
      await new Promise((done) => setTimeout(done, 1000));
      recorder.stop();
      await new Promise((done) => (recorder.onstop = done));
      stream.getTracks().forEach((t) => t.stop());
      return { label: track?.label ?? '', bytes: chunks.reduce((a, b) => a + b, 0) };
    });
    journey.state = heard.bytes > 0 ? 'covered' : 'failing';
    journey.detail = `${heard.bytes} bytes recorded from "${heard.label}"`;
  } catch (err) {
    journey.detail = `The microphone would not open: ${err.message.split('\n')[0]}`;
  }
  return journey;
}

/** Updates the app from the local feed, then waits for the new version to start once the old one has quit. */
async function updateJourney(page) {
  const journey = { feature: 'Updates', screen: 'Update', role: 'signed out', journey: `updates itself to ${updateTo} and starts again`, state: 'failing', detail: '' };
  const state = await page.evaluate(() => window.desktop.checkForUpdate());
  if (state?.latest !== updateTo || !state.canInstall) {
    journey.detail = `The update check found ${JSON.stringify(state)}.`;
    return journey;
  }
  if (updateFails) {
    journey.journey = `stays open on this version when installing ${updateTo} fails`;
    await page.evaluate(() => window.desktop.installUpdate()).catch(() => undefined);
    const after = await page.evaluate(() => window.desktop.updateState());
    const office = await page.evaluate(() => fetch('/', { cache: 'no-store' }).then((res) => res.status)).catch((err) => err.message);
    journey.state = after?.status === 'error' && office === 200 ? 'covered' : 'failing';
    journey.detail = `update screen: ${after?.status} (${after?.error}); office answered ${office}`;
    return journey;
  }
  updating = true;
  void page.evaluate(() => window.desktop.installUpdate()).catch(() => undefined);
  const log = join(scratch, 'office', 'logs', 'desktop.log');
  const started = () => existsSync(log) && readFileSync(log, 'utf8').includes(`The Agent Office ${updateTo} ---`);
  for (let waited = 0; waited < 300_000 && !started(); waited += 1000) await new Promise((done) => setTimeout(done, 1000));
  journey.state = started() ? 'covered' : 'failing';
  journey.detail = `${started() ? `${updateTo} started after the update` : `${updateTo} never started`}. desktop.log ends:\n${logTail()}`;
  return journey;
}

/** The end of the app's own log, which says what the updater did. */
function logTail() {
  const log = join(scratch, 'office', 'logs', 'desktop.log');
  return existsSync(log) ? readFileSync(log, 'utf8').split('\n').slice(-25).join('\n') : '(no desktop.log)';
}
