import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { graphicsSwitches, isWsl, takesLinks, WINDOWS_RUNDLL32, wslOpener } from './wsl.js';

describe('WSL on Windows', () => {
  it("is told by the kernel's version text or WSL's handler for Windows programs", () => {
    assert.ok(isWsl('5.15.167.4-microsoft-standard-WSL2\n', false));
    assert.ok(isWsl('4.4.0-19041-Microsoft', false));
    assert.ok(isWsl('6.6.36-custom\n', true), 'a custom WSL kernel');
    assert.ok(!isWsl('6.8.0-45-generic\n', false));
    assert.ok(!isWsl('', false));
  });

  it('signs in through the loopback address, not agent-office://, as an AppImage or in dev does', () => {
    assert.ok(takesLinks(true, {}, false), 'the packaged Mac app or .deb');
    assert.ok(!takesLinks(true, {}, true), 'the .deb under WSL');
    assert.ok(!takesLinks(true, { APPIMAGE: '/home/me/office.AppImage' }, false));
    assert.ok(!takesLinks(false, {}, false), 'dev');
  });

  it('opens links with wslview when it is on PATH, else in the Windows browser, the link as one argument', () => {
    const url = 'https://theagentoffice.app/pricing?a=1&b=2';
    assert.deepEqual(
      wslOpener(url, '/usr/local/bin:/usr/bin', (file) => file === '/usr/bin/wslview'),
      ['wslview', [url]],
    );
    assert.deepEqual(
      wslOpener(url, '/usr/bin:/mnt/c/WINDOWS/system32', (file) => file === '/mnt/c/WINDOWS/system32/rundll32.exe'),
      ['rundll32.exe', ['url.dll,FileProtocolHandler', url]],
    );
  });

  it("finds Windows' rundll32 on C: when Windows' folders aren't on PATH, and gives up when it isn't there either", () => {
    const url = 'https://theagentoffice.app/';
    assert.deepEqual(wslOpener(url, '/usr/bin', (file) => file === WINDOWS_RUNDLL32), [WINDOWS_RUNDLL32, ['url.dll,FileProtocolHandler', url]]);
    assert.equal(wslOpener(url, '/usr/bin', () => false), null);
    assert.equal(wslOpener(url, '', () => false), null);
  });

  it('draws in software under WSL, and leaves the graphics alone elsewhere', () => {
    assert.deepEqual(graphicsSwitches(true), [['use-gl', 'angle'], ['use-angle', 'swiftshader']]);
    assert.deepEqual(graphicsSwitches(false), []);
  });
});
