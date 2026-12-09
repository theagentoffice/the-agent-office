import { existsSync } from 'node:fs';
import { delimiter, join } from 'node:path';

/**
 * Whether this is the Linux app running under WSL on Windows: WSL's kernel
 * names Microsoft in its version text ("5.15.0-microsoft-standard-WSL2", or
 * "4.4.0-19041-Microsoft" on WSL 1), and WSL registers its WSLInterop handler
 * for running Windows programs (`interop`). Not WSL_DISTRO_NAME, which a
 * shell profile copied to a Linux machine can carry along.
 */
export function isWsl(osRelease: string, interop: boolean): boolean {
  return /microsoft/i.test(osRelease) || interop;
}

/**
 * Whether this copy takes agent-office:// links: the packaged Mac app and the
 * .deb, whose desktop entry claims the scheme. An AppImage has no desktop
 * entry the browser could hand the link to, and under WSL the browser is
 * Windows', which can't reach one, so both sign in the way dev does: through
 * the loopback address, which WSL passes through from Windows.
 */
export function takesLinks(packaged: boolean, env: NodeJS.ProcessEnv, wsl: boolean): boolean {
  return packaged && !env.APPIMAGE && !wsl;
}

/**
 * The Chromium graphics switches for this machine: under WSL there's no real
 * GPU for the window to draw with, so it hangs, and SwiftShader (software
 * drawing, through ANGLE) is what opens it. None anywhere else.
 */
export function graphicsSwitches(wsl: boolean): Array<[string, string]> {
  return wsl ? [['use-gl', 'angle'], ['use-angle', 'swiftshader']] : [];
}

/** Windows' own rundll32, where WSL mounts C: by default, for when Windows' folders aren't on PATH. */
export const WINDOWS_RUNDLL32 = '/mnt/c/Windows/System32/rundll32.exe';

/**
 * How a web link opens under WSL: wslview (from wslu, on Ubuntu's WSL image)
 * when it's on PATH, else straight in Windows' default browser through
 * rundll32, on PATH or at C:'s usual mount. rundll32 takes the link as one
 * argument, where cmd's `start` would split it at `&`. Null when neither is
 * there, for the Linux browser to have a go.
 */
export function wslOpener(url: string, path = '', exists: (file: string) => boolean = existsSync): [string, string[]] | null {
  const onPath = (name: string): string | undefined => path.split(delimiter).find((dir) => dir && exists(join(dir, name)));
  if (onPath('wslview')) return ['wslview', [url]];
  const rundll32 = onPath('rundll32.exe') ? 'rundll32.exe' : exists(WINDOWS_RUNDLL32) ? WINDOWS_RUNDLL32 : null;
  return rundll32 ? [rundll32, ['url.dll,FileProtocolHandler', url]] : null;
}
