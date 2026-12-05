import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { describe, it } from 'node:test';
import { CLI_SHAPES, commandsUnder, describeCommand, descendantsOf, killTree, parsePs, runningCommands } from './process-tree.js';

// A CLI in the middle of a push, as `ps` listed it: the pre-push hook doing
// the real work three levels down, and an MCP server the CLI keeps up beside it.
const LISTING = `
98790     1    01:12:09   0.4 /Users/me/.local/bin/agent acp
99181 98790    01:12:01   0.0 node /Users/me/Development/some-mcp/src/server.js
 8889 98790       00:52   0.0 /bin/zsh -c builtin export PATH=/usr/bin; snap=$(command cat <&3)
 8901  8889       00:52   0.0 /Library/Developer/CommandLineTools/usr/bin/git push origin HEAD
 8930  8901       00:50   0.0 make pre-push
 8944  8930       00:41   0.1 uv run --extra dev pyright app tests
 8950  8944       00:40  87.3 node /Users/me/repo/.venv/bin/pyright-langserver
12000     1  2-03:04:05   1.0 /sbin/launchd
`;

describe('what a CLI is running', () => {
  it('is its shell commands, with everything under each one counted', () => {
    assert.deepEqual(commandsUnder(parsePs(LISTING), 98790), [{ command: 'git push origin HEAD', seconds: 52, cpu: 87 }]);
  });

  // Each runner as `ps` showed it, a `sleep` running in the middle of a turn.
  it("is the shells of the CLI behind Claude Code's adapter", () => {
    const listing = `
 5000     1    10:00   0.1 node claude-agent-acp/dist/index.js
 5001  5000    09:59   0.3 /Users/me/node_modules/@anthropic-ai/claude-agent-sdk-darwin-arm64/claude --output-format stream-json
 5002  5001    00:40   0.0 /bin/zsh -c -l setopt NO_EXTENDED_GLOB 2>/dev/null || true && eval 'sleep 120'
 5003  5002    00:40   0.0 sleep 120
`;
    assert.deepEqual(commandsUnder(parsePs(listing), 5000), []);
    assert.deepEqual(commandsUnder(parsePs(listing), 5000, CLI_SHAPES.claude), [{ command: 'sleep 120', seconds: 40, cpu: 0 }]);
  });

  it("is what Copilot's binary runs itself, its shell having handed over to the command", () => {
    const listing = `
 6000     1    05:00   0.1 node /Users/me/node_modules/@github/copilot/npm-loader.js --acp
 6001  6000    04:59   0.4 /Users/me/node_modules/@github/copilot-darwin-arm64/copilot --acp
 6002  6001    04:58   0.0 node /Users/me/mcp/notes-server.js
 6003  6001    00:15   0.0 sleep 120
 6004  6001    00:01   0.0 (zsh)
`;
    assert.deepEqual(commandsUnder(parsePs(listing), 6000, CLI_SHAPES.copilot), [{ command: 'sleep 120', seconds: 15, cpu: 0 }]);
  });

  it("is the shells of the codex binary, two levels below Codex's adapter", () => {
    const listing = `
 7000     1    05:00   0.1 node /Users/me/node_modules/@agentclientprotocol/codex-acp/dist/index.js
 7001  7000    04:59   0.0 node /Users/me/node_modules/@openai/codex/bin/codex.js app-server
 7002  7001    04:59   0.6 /Users/me/node_modules/@openai/codex-darwin-arm64/vendor/aarch64-apple-darwin/bin/codex app-server
 7003  7002    00:30   0.0 /bin/zsh -lc 'npm test && npm run lint'
 7004  7003    00:30  42.0 npm test
 7005  7002    00:12   0.0 sleep 120
`;
    assert.deepEqual(commandsUnder(parsePs(listing), 7000, CLI_SHAPES.codex), [
      { command: 'npm test', seconds: 30, cpu: 42 },
      { command: 'sleep 120', seconds: 12, cpu: 0 },
    ]);
  });

  it("falls back to the shells of the office's own process when the CLI is not below it", () => {
    assert.deepEqual(commandsUnder(parsePs(LISTING), 98790, CLI_SHAPES.copilot), [{ command: 'git push origin HEAD', seconds: 52, cpu: 87 }]);
  });

  it('reads every form of elapsed time ps prints', () => {
    const seconds = new Map(parsePs(LISTING).map((row) => [row.pid, row.seconds]));
    assert.equal(seconds.get(8889), 52);
    assert.equal(seconds.get(98790), 3600 + 12 * 60 + 9);
    assert.equal(seconds.get(12000), 2 * 86_400 + 3 * 3600 + 4 * 60 + 5);
  });

  it('says whether a command is doing anything', () => {
    assert.equal(
      describeCommand({ command: 'git push origin HEAD', seconds: 52, cpu: 87 }),
      '`git push origin HEAD` has been running for 52s and is busy (87% CPU)',
    );
    assert.match(describeCommand({ command: 'git push', seconds: 190, cpu: 0 }), /for 3m 10s and is using no CPU/);
  });

  it('finds a command running under this process, from the real ps', async () => {
    // Its own process group, so the sleep goes with the shell.
    const child = spawn('/bin/sh', ['-c', 'sleep 30; true'], { stdio: 'ignore', detached: true });
    try {
      let running: Awaited<ReturnType<typeof runningCommands>> = [];
      for (let i = 0; i < 20 && !running.some((c) => c.command === 'sleep 30'); i++) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        running = await runningCommands(process.pid);
      }
      assert.ok(
        running.some((c) => c.command === 'sleep 30'),
        JSON.stringify(running),
      );
    } finally {
      if (child.pid) process.kill(-child.pid, 'SIGKILL');
    }
  });
});

describe('killing a process tree, for automation\'s Stop now', () => {
  it('lists every process below one, deepest first', () => {
    assert.deepEqual(descendantsOf(parsePs(LISTING), 8889), [8950, 8944, 8930, 8901]);
  });

  it('signals nothing when the pid no longer runs the command it was seen running', async () => {
    const child = spawn('/bin/sh', ['-c', 'sleep 60'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 300));
    assert.deepEqual(await killTree(child.pid!, 'SIGTERM', 'some other program'), []);
    assert.doesNotThrow(() => process.kill(child.pid!, 0));
    child.kill('SIGKILL');
  });

  it('kills a command and what it started', async () => {
    const child = spawn('/bin/sh', ['-c', 'sleep 60 & sleep 60; wait'], { stdio: 'ignore' });
    await new Promise((r) => setTimeout(r, 300));
    const killed = await killTree(child.pid!);
    assert.ok(killed.length >= 3, `signalled ${killed.join(', ')}`);
    await new Promise((r) => setTimeout(r, 300));
    for (const pid of killed) {
      assert.throws(() => process.kill(pid, 0), `pid ${pid} is still alive`);
    }
  });
});
