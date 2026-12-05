import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import type { ChildProcess } from 'node:child_process';
import { describe, it } from 'node:test';
import { editorLaunches, launchEditor } from './open-editor.js';

/** A launcher that errors, exits with a code, or keeps running, as each command is told to. */
function fakeSpawn(outcomes: Record<string, { error?: string; exit?: number } | 'runs'>) {
  const calls: Array<{ command: string; args: string[] }> = [];
  const spawn = (command: string, args: string[]) => {
    calls.push({ command, args });
    const child = Object.assign(new EventEmitter(), { unref: () => undefined }) as unknown as ChildProcess;
    const outcome = outcomes[command] ?? 'runs';
    setImmediate(() => {
      if (outcome === 'runs') return;
      if (outcome.error) child.emit('error', Object.assign(new Error(`spawn ${command} ${outcome.error}`), { code: outcome.error }));
      else child.emit('exit', outcome.exit ?? 0, null);
    });
    return child;
  };
  return { spawn, calls };
}

const PATH = '/tmp/worktrees/ask-1';

/** A Linux home with only `installed` on disk. */
const linuxDisk = (...installed: string[]) => ({ home: '/home/me', exists: (path: string) => installed.includes(path) });

describe('the ways to open an editor', () => {
  it('try its shell command, then the macOS app', () => {
    assert.deepEqual(editorLaunches('cursor', 'cursor', PATH, 'darwin'), [
      { command: 'cursor', args: [PATH] },
      { command: '/usr/bin/open', args: ['-a', 'Cursor', PATH] },
    ]);
    assert.deepEqual(editorLaunches('vscode', 'code', PATH, 'darwin')[1], { command: '/usr/bin/open', args: ['-a', 'Visual Studio Code', PATH] });
    assert.deepEqual(editorLaunches('jetbrains', 'webstorm', PATH, 'darwin'), [
      { command: 'webstorm', args: [PATH] },
      { command: '/usr/bin/open', args: ['-a', 'WebStorm', PATH] },
    ]);
    assert.deepEqual(editorLaunches('jetbrains', '/Users/me/.local/bin/pycharm', PATH, 'darwin')[1], { command: '/usr/bin/open', args: ['-a', 'PyCharm', PATH] });
    assert.deepEqual(editorLaunches('cursor', 'cursor', PATH, 'linux', linuxDisk()), [{ command: 'cursor', args: [PATH] }]);
  });

  it('on Linux, try its shell command, then each launcher installed in the usual places', () => {
    assert.deepEqual(editorLaunches('vscode', 'code', PATH, 'linux', linuxDisk('/snap/bin/code', '/home/me/.local/share/flatpak/exports/bin/com.visualstudio.code')), [
      { command: 'code', args: [PATH] },
      { command: '/snap/bin/code', args: [PATH] },
      { command: '/home/me/.local/share/flatpak/exports/bin/com.visualstudio.code', args: [PATH] },
    ]);
    assert.deepEqual(editorLaunches('cursor', 'cursor', PATH, 'linux', linuxDisk('/usr/share/cursor/bin/cursor'))[1], { command: '/usr/share/cursor/bin/cursor', args: [PATH] });
    // Set in config.json to the launcher itself: not tried twice.
    assert.equal(editorLaunches('vscode', '/snap/bin/code', PATH, 'linux', linuxDisk('/snap/bin/code')).length, 1);
  });

  it("on Linux, find a JetBrains IDE in Toolbox's scripts, Snap or Flatpak: any for `idea`, only that one for its own launcher", () => {
    const disk = linuxDisk('/home/me/.local/share/JetBrains/Toolbox/scripts/webstorm', '/snap/bin/pycharm-community', '/var/lib/flatpak/exports/bin/com.jetbrains.GoLand');
    assert.deepEqual(editorLaunches('jetbrains', 'idea', PATH, 'linux', disk).map((l) => l.command), [
      'idea',
      '/home/me/.local/share/JetBrains/Toolbox/scripts/webstorm',
      '/snap/bin/pycharm-community',
      '/var/lib/flatpak/exports/bin/com.jetbrains.GoLand',
    ]);
    assert.deepEqual(editorLaunches('jetbrains', 'pycharm', PATH, 'linux', disk).map((l) => l.command), ['pycharm', '/snap/bin/pycharm-community']);
  });
});

describe('opening an editor', () => {
  it('uses the shell command when it hands the folder over', async () => {
    const { spawn, calls } = fakeSpawn({ cursor: { exit: 0 } });
    assert.deepEqual(await launchEditor('cursor', 'cursor', PATH, { spawn, platform: 'darwin', settleMs: 50 }), { command: 'cursor', args: [PATH] });
    assert.equal(calls.length, 1);
  });

  it('counts a command still running as started', async () => {
    const { spawn } = fakeSpawn({ cursor: 'runs' });
    assert.equal((await launchEditor('cursor', 'cursor', PATH, { spawn, platform: 'darwin', settleMs: 20 })).command, 'cursor');
  });

  it('opens the app when the command is not on PATH, as from the desktop app', async () => {
    const { spawn, calls } = fakeSpawn({ cursor: { error: 'ENOENT' }, '/usr/bin/open': { exit: 0 } });
    const launch = await launchEditor('cursor', 'cursor', PATH, { spawn, platform: 'darwin', settleMs: 50 });
    assert.deepEqual(launch, { command: '/usr/bin/open', args: ['-a', 'Cursor', PATH] });
    assert.deepEqual(calls.map((c) => c.command), ['cursor', '/usr/bin/open']);
  });

  it('opens the app when the command runs but fails, as the Cursor Agent CLI shim does with no IDE on PATH', async () => {
    const { spawn } = fakeSpawn({ cursor: { exit: 1 }, '/usr/bin/open': { exit: 0 } });
    assert.equal((await launchEditor('cursor', 'cursor', PATH, { spawn, platform: 'darwin', settleMs: 50 })).command, '/usr/bin/open');
  });

  it('says what each way did when none works, instead of claiming it opened', async () => {
    const { spawn } = fakeSpawn({ code: { error: 'ENOENT' }, '/usr/bin/open': { exit: 1 } });
    await assert.rejects(
      launchEditor('vscode', 'code', PATH, { spawn, platform: 'darwin', settleMs: 50 }),
      { message: "Could not open VS Code: `code` not found; `open -a Visual Studio Code` exited with 1. Install VS Code's shell command from its command palette, or set editors.vscode in config.json." },
    );
  });

  it('opens whichever JetBrains app is installed when picked in Settings, which runs `idea`', async () => {
    const launches = editorLaunches('jetbrains', 'idea', PATH, 'darwin');
    assert.deepEqual(launches[0], { command: 'idea', args: [PATH] });
    assert.deepEqual(launches.slice(1, 3).map((l) => l.args[1]), ['IntelliJ IDEA', 'WebStorm']);

    // Only WebStorm is installed.
    const missing = fakeSpawn({ idea: { error: 'ENOENT' }, '/usr/bin/open': { exit: 1 } });
    const installed = fakeSpawn({ '/usr/bin/open': { exit: 0 } });
    const spawn = (command: string, args: string[]) => (args[1] === 'WebStorm' ? installed : missing).spawn(command, args);
    assert.deepEqual(await launchEditor('jetbrains', 'idea', PATH, { spawn, platform: 'darwin', settleMs: 50 }), { command: '/usr/bin/open', args: ['-a', 'WebStorm', PATH] });
    assert.deepEqual(missing.calls.map((c) => c.command), ['idea', '/usr/bin/open']);
  });

  it('points JetBrains users at Toolbox for the shell command, naming every app it looked for once', async () => {
    const { spawn } = fakeSpawn({ idea: { error: 'ENOENT' }, webstorm: { error: 'ENOENT' }, '/usr/bin/open': { exit: 1 } });
    await assert.rejects(
      launchEditor('jetbrains', 'idea', PATH, { spawn, platform: 'darwin', settleMs: 50 }),
      { message: 'Could not open JetBrains: `idea` not found; `open -a` found none of IntelliJ IDEA, WebStorm, PyCharm, GoLand, PhpStorm, RubyMine, Rider, CLion, RustRover, DataGrip, Android Studio. Turn on shell scripts in JetBrains Toolbox settings, or set editors.jetbrains in config.json.' },
    );
    await assert.rejects(
      launchEditor('jetbrains', 'webstorm', PATH, { spawn, platform: 'darwin', settleMs: 50 }),
      { message: 'Could not open JetBrains: `webstorm` not found; `open -a WebStorm` exited with 1. Turn on shell scripts in JetBrains Toolbox settings, or set editors.jetbrains in config.json.' },
    );
  });

  it('on Linux, opens the Snap when `code` is not on PATH, as from a desktop launcher', async () => {
    const { spawn, calls } = fakeSpawn({ code: { error: 'ENOENT' }, '/snap/bin/code': { exit: 0 } });
    const launch = await launchEditor('vscode', 'code', PATH, { spawn, platform: 'linux', settleMs: 50, disk: linuxDisk('/snap/bin/code') });
    assert.deepEqual(launch, { command: '/snap/bin/code', args: [PATH] });
    assert.deepEqual(calls.map((c) => c.command), ['code', '/snap/bin/code']);
  });

  it('on Linux, says where it looked and how to put the command on PATH when nothing is installed', async () => {
    const { spawn } = fakeSpawn({ code: { error: 'ENOENT' }, cursor: { error: 'ENOENT' }, idea: { error: 'ENOENT' } });
    await assert.rejects(
      launchEditor('vscode', 'code', PATH, { spawn, platform: 'linux', settleMs: 50, disk: linuxDisk() }),
      { message: 'Could not open VS Code: `code` not found; found no VS Code in /usr/share/code, Snap or Flatpak. Install VS Code from its .deb, .rpm, Snap or Flatpak, which puts `code` on PATH, or set editors.vscode in config.json.' },
    );
    await assert.rejects(
      launchEditor('cursor', 'cursor', PATH, { spawn, platform: 'linux', settleMs: 50, disk: linuxDisk() }),
      { message: 'Could not open Cursor: `cursor` not found; found no Cursor in /usr/share/cursor. Install Cursor from its .deb or .rpm, which puts `cursor` on PATH, or set editors.cursor in config.json.' },
    );
    await assert.rejects(
      launchEditor('jetbrains', 'idea', PATH, { spawn, platform: 'linux', settleMs: 50, disk: linuxDisk() }),
      { message: "Could not open JetBrains: `idea` not found; found no JetBrains IDE in Toolbox's scripts, Snap or Flatpak. Turn on shell scripts in JetBrains Toolbox settings, or set editors.jetbrains in config.json." },
    );
  });

  it('on Linux, names each installed launcher that failed', async () => {
    const { spawn } = fakeSpawn({ code: { error: 'ENOENT' }, '/snap/bin/code': { exit: 1 } });
    await assert.rejects(
      launchEditor('vscode', 'code', PATH, { spawn, platform: 'linux', settleMs: 50, disk: linuxDisk('/snap/bin/code') }),
      { message: 'Could not open VS Code: `code` not found; `/snap/bin/code` exited with 1. Install VS Code from its .deb, .rpm, Snap or Flatpak, which puts `code` on PATH, or set editors.vscode in config.json.' },
    );
  });

  it('runs a real command and reads its exit code', async () => {
    await assert.rejects(launchEditor('cursor', '/usr/bin/false', PATH, { platform: 'linux', disk: linuxDisk() }), /`\/usr\/bin\/false` exited with 1/);
    assert.equal((await launchEditor('cursor', '/usr/bin/true', PATH, { platform: 'linux', disk: linuxDisk() })).command, '/usr/bin/true');
  });
});
