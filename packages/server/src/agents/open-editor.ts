import { spawn as nodeSpawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, join } from 'node:path';
import type { Editor } from '../protocol.js';

export const EDITOR_NAMES: Record<Editor, string> = { cursor: 'Cursor', vscode: 'VS Code', jetbrains: 'JetBrains' };

/** The app macOS knows each editor by, for `open -a`. */
const MAC_APPS: Record<Exclude<Editor, 'jetbrains'>, string> = { cursor: 'Cursor', vscode: 'Visual Studio Code' };

/** Each JetBrains IDE's Toolbox launcher and its macOS app, IntelliJ first. */
const JETBRAINS_APPS: Record<string, string> = {
  idea: 'IntelliJ IDEA',
  webstorm: 'WebStorm',
  pycharm: 'PyCharm',
  goland: 'GoLand',
  phpstorm: 'PhpStorm',
  rubymine: 'RubyMine',
  rider: 'Rider',
  clion: 'CLion',
  rustrover: 'RustRover',
  datagrip: 'DataGrip',
  studio: 'Android Studio',
};

/**
 * The apps to try with `open -a`. A JetBrains launcher like `webstorm` opens
 * its own app; the default `idea`, or one this doesn't know, tries every
 * JetBrains app, so picking JetBrains finds whichever one is installed.
 */
function macApps(editor: Editor, command: string): string[] {
  if (editor !== 'jetbrains') return [MAC_APPS[editor]];
  const launcher = basename(command);
  return launcher !== 'idea' && JETBRAINS_APPS[launcher] ? [JETBRAINS_APPS[launcher]] : Object.values(JETBRAINS_APPS);
}

/** Each JetBrains IDE's Snap and Flatpak names on Linux, by its Toolbox launcher, IntelliJ first. */
const JETBRAINS_LINUX: Record<string, { snaps: string[]; flatpaks: string[] }> = {
  idea: {
    snaps: ['intellij-idea-ultimate', 'intellij-idea-community'],
    flatpaks: ['com.jetbrains.IntelliJ-IDEA-Ultimate', 'com.jetbrains.IntelliJ-IDEA-Community'],
  },
  webstorm: { snaps: ['webstorm'], flatpaks: ['com.jetbrains.WebStorm'] },
  pycharm: { snaps: ['pycharm-professional', 'pycharm-community'], flatpaks: ['com.jetbrains.PyCharm-Professional', 'com.jetbrains.PyCharm-Community'] },
  goland: { snaps: ['goland'], flatpaks: ['com.jetbrains.GoLand'] },
  phpstorm: { snaps: ['phpstorm'], flatpaks: ['com.jetbrains.PhpStorm'] },
  rubymine: { snaps: ['rubymine'], flatpaks: ['com.jetbrains.RubyMine'] },
  rider: { snaps: ['rider'], flatpaks: ['com.jetbrains.Rider'] },
  clion: { snaps: ['clion'], flatpaks: ['com.jetbrains.CLion'] },
  rustrover: { snaps: ['rustrover'], flatpaks: ['com.jetbrains.RustRover'] },
  datagrip: { snaps: ['datagrip'], flatpaks: ['com.jetbrains.DataGrip'] },
  studio: { snaps: ['android-studio'], flatpaks: ['com.google.AndroidStudio'] },
};

/**
 * Where Linux installs put each editor's launcher, for when its command
 * isn't on PATH: the .deb's own folder, Snap, Flatpak (system-wide and the
 * user's) and JetBrains Toolbox's scripts. Like `macApps`, the default `idea`
 * looks for every JetBrains IDE.
 */
function linuxLaunchers(editor: Editor, command: string, home: string): string[] {
  const flatpak = (id: string) => ['/var/lib/flatpak/exports/bin', join(home, '.local/share/flatpak/exports/bin')].map((dir) => join(dir, id));
  if (editor === 'vscode') return ['/usr/share/code/bin/code', '/snap/bin/code', ...flatpak('com.visualstudio.code')];
  if (editor === 'cursor') return ['/usr/share/cursor/bin/cursor'];
  const launcher = basename(command);
  const launchers = launcher !== 'idea' && JETBRAINS_LINUX[launcher] ? [launcher] : Object.keys(JETBRAINS_LINUX);
  return launchers.flatMap((name) => {
    const { snaps, flatpaks } = JETBRAINS_LINUX[name]!;
    return [join(home, '.local/share/JetBrains/Toolbox/scripts', name), ...snaps.map((snap) => `/snap/bin/${snap}`), ...flatpaks.flatMap(flatpak)];
  });
}

/** What `linuxLaunchers` looked through, for the message when it found nothing. */
const LINUX_SEARCHED: Record<Editor, string> = {
  cursor: 'Cursor in /usr/share/cursor',
  vscode: 'VS Code in /usr/share/code, Snap or Flatpak',
  jetbrains: "JetBrains IDE in Toolbox's scripts, Snap or Flatpak",
};

/** Where each editor installs its shell command from. */
const SHELL_COMMAND_HINTS: Record<Editor, string> = {
  cursor: "Install Cursor's shell command from its command palette",
  vscode: "Install VS Code's shell command from its command palette",
  jetbrains: 'Turn on shell scripts in JetBrains Toolbox settings',
};

/** The same on Linux, where the packages put the command on PATH themselves. */
const LINUX_SHELL_COMMAND_HINTS: Record<Editor, string> = {
  cursor: 'Install Cursor from its .deb or .rpm, which puts `cursor` on PATH',
  vscode: 'Install VS Code from its .deb, .rpm, Snap or Flatpak, which puts `code` on PATH',
  jetbrains: 'Turn on shell scripts in JetBrains Toolbox settings',
};

/**
 * How long a launcher has to fail before it counts as started. `cursor` and
 * `code` hand the folder to the app and exit 0 well within this; a shim that
 * finds no editor, like the Cursor Agent CLI's `~/.local/bin/cursor`, exits 1
 * straight away.
 */
const SETTLE_MS = 1_500;

export interface Launch {
  command: string;
  args: string[];
}

/** The home folder, and how to tell whether a file is there: real ones, or a test's. */
export interface Disk {
  home: string;
  exists: (path: string) => boolean;
}

const REAL_DISK: Disk = { home: homedir(), exists: existsSync };

/**
 * The ways to open a folder in an editor, in the order to try them: its shell
 * command first, then, on macOS, the app itself, and on Linux each launcher
 * installed in the usual places. Both work whatever PATH the office was
 * started with.
 */
export function editorLaunches(editor: Editor, command: string, path: string, platform: NodeJS.Platform = process.platform, disk: Disk = REAL_DISK): Launch[] {
  const launches: Launch[] = [{ command, args: [path] }];
  if (platform === 'darwin') {
    for (const app of macApps(editor, command)) launches.push({ command: '/usr/bin/open', args: ['-a', app, path] });
  }
  if (platform === 'linux') {
    for (const launcher of linuxLaunchers(editor, command, disk.home)) {
      if (launcher !== command && disk.exists(launcher)) launches.push({ command: launcher, args: [path] });
    }
  }
  return launches;
}

type Spawn = (command: string, args: string[], opts: { detached: true; stdio: 'ignore' }) => ChildProcess;

/** Starts one launcher, resolving null once it is under way, or why it failed. */
function tryLaunch(launch: Launch, spawn: Spawn, settleMs: number): Promise<string | null> {
  return new Promise((resolve) => {
    let child: ChildProcess;
    try {
      // Detached: the editor outlives the request.
      child = spawn(launch.command, launch.args, { detached: true, stdio: 'ignore' });
    } catch (err) {
      resolve((err as Error).message);
      return;
    }
    const timer = setTimeout(() => {
      child.unref();
      resolve(null);
    }, settleMs);
    child.once('error', (err) => {
      clearTimeout(timer);
      resolve((err as NodeJS.ErrnoException).code === 'ENOENT' ? 'not found' : err.message);
    });
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolve(code === 0 ? null : `exited with ${code ?? signal}`);
    });
  });
}

/** Opens `path` in the editor by the first launcher that works; throws with what each one did when none does. */
export async function launchEditor(
  editor: Editor,
  command: string,
  path: string,
  deps: { spawn?: Spawn; platform?: NodeJS.Platform; settleMs?: number; disk?: Disk } = {},
): Promise<Launch> {
  const spawn = deps.spawn ?? (nodeSpawn as Spawn);
  const platform = deps.platform ?? process.platform;
  const failures: string[] = [];
  const apps = macApps(editor, command);
  const launches = editorLaunches(editor, command, path, platform, deps.disk);
  for (const launch of launches) {
    const failed = await tryLaunch(launch, spawn, deps.settleMs ?? SETTLE_MS);
    if (!failed) return launch;
    // Every JetBrains app tried gets one line between them, not one each.
    if (launch.command !== '/usr/bin/open') failures.push(`\`${launch.command}\` ${failed}`);
    else if (apps.length === 1) failures.push(`\`open -a ${apps[0]}\` ${failed}`);
  }
  if (platform === 'darwin' && apps.length > 1) {
    failures.push(`\`open -a\` found none of ${apps.join(', ')}`);
  }
  if (platform === 'linux' && launches.length === 1) failures.push(`found no ${LINUX_SEARCHED[editor]}`);
  throw new Error(
    `Could not open ${EDITOR_NAMES[editor]}: ${failures.join('; ')}. ` +
      `${(platform === 'linux' ? LINUX_SHELL_COMMAND_HINTS : SHELL_COMMAND_HINTS)[editor]}, or set editors.${editor} in config.json.`,
  );
}
