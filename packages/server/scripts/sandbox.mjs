/**
 * A second, throwaway office beside the real one, for trying a feature out
 * without restarting the desktop app. It has its own port and its own state
 * folder (config, database, session token), so it never sees the user's workers.
 *
 *   npm run sandbox                      build, then serve on 4318
 *   npm run sandbox -- --no-build        serve what is already built
 *   npm run sandbox -- --fresh           start from an empty state folder
 *
 * AGENT_OFFICE_PORT and AGENT_OFFICE_HOME pick another port or folder.
 */
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const server = join(dirname(fileURLToPath(import.meta.url)), '..');
const repo = join(server, '..', '..');
const args = process.argv.slice(2);

const port = process.env.AGENT_OFFICE_PORT ?? '4318';
const home = resolve((process.env.AGENT_OFFICE_HOME ?? join(tmpdir(), 'agent-office-sandbox')).replace(/^~(?=\/|$)/, homedir()));
if (port === '4317' || home === join(homedir(), '.agent-office')) {
  console.error('That is the real office. Pick another AGENT_OFFICE_PORT and AGENT_OFFICE_HOME.');
  process.exit(1);
}

if (args.includes('--fresh')) rmSync(home, { recursive: true, force: true });
mkdirSync(home, { recursive: true, mode: 0o700 });
const configFile = join(home, 'config.json');
if (!existsSync(configFile)) {
  // The real office's runner, which is the one signed in, and nothing else of
  // its config: no ticket sources, and none of its worktrees picked up as workers.
  const real = join(homedir(), '.agent-office', 'config.json');
  const realAgents = existsSync(real) ? (JSON.parse(readFileSync(real, 'utf8')).agents ?? {}) : {};
  const runner = Object.fromEntries(
    ['runnerMode', 'model', 'effort'].filter((k) => k in realAgents).map((k) => [k, realAgents[k]]),
  );
  const config = {
    worktrees: { root: join(home, 'worktrees') },
    agents: { ...runner, adoptExistingWorktrees: false },
  };
  writeFileSync(configFile, JSON.stringify(config, null, 2) + '\n');
}

if (!args.includes('--no-build')) execFileSync('npm', ['run', 'build'], { cwd: repo, stdio: 'inherit' });

// No desktop app to lock check_api's secrets, so the sandbox keeps them in memory, unlocked (issue #599).
const env = { ...process.env, AGENT_OFFICE_PORT: port, AGENT_OFFICE_HOME: home, AGENT_OFFICE_SANDBOX_SECRETS: '1' };
const office = spawn(process.execPath, [join(server, 'dist', 'index.js')], { env, stdio: 'inherit' });

const tokenFile = join(home, 'session-token');
const announce = setInterval(() => {
  if (!existsSync(tokenFile)) return;
  clearInterval(announce);
  const token = readFileSync(tokenFile, 'utf8').trim();
  console.log(`\nSandbox office: http://localhost:${port}`);
  console.log(`State folder:   ${home}`);
  console.log(`API:            curl -H 'x-agent-office-token: ${token}' http://127.0.0.1:${port}/api/state\n`);
}, 200);

for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => office.kill(signal));
office.on('exit', (code) => {
  clearInterval(announce);
  process.exit(code ?? 0);
});
