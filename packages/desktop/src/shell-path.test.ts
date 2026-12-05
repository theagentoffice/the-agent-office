import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { execFileSync } from 'node:child_process';
import { envMark, fallbackPath, loginShell, parseShellEnv, parseShellPath, PATH_MARK, shellEnvCommand } from './shell-path.js';

describe('the PATH the office server starts with', () => {
  it("is the login shell's, read from between the marks whatever the rc files print", () => {
    const out = `Welcome back!\n${PATH_MARK}/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin${PATH_MARK}\n`;
    assert.equal(parseShellPath(out), '/Users/me/.local/bin:/opt/homebrew/bin:/usr/bin');
    assert.equal(parseShellPath('no marks here'), null);
    assert.equal(parseShellPath(`${PATH_MARK}${PATH_MARK}`), null);
  });

  it("falls back on launchd's PATH with the usual install folders after it, so cursor and code are still found", () => {
    assert.equal(
      fallbackPath('/usr/bin:/bin:/usr/sbin:/sbin', '/Users/me', 'darwin'),
      '/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/Users/me/.local/bin',
    );
  });

  it('adds no folder twice, and works with no PATH at all', () => {
    assert.equal(fallbackPath('/usr/local/bin:/usr/bin', '/Users/me', 'darwin'), '/usr/local/bin:/usr/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/Users/me/.local/bin');
    assert.equal(fallbackPath(undefined, '/Users/me', 'darwin'), '/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/Users/me/.local/bin');
  });

  it("on Linux, adds the usual Linux folders, Snap's and JetBrains Toolbox's after the launcher's PATH", () => {
    assert.equal(
      fallbackPath('/usr/bin:/bin', '/home/me', 'linux'),
      '/usr/bin:/bin:/usr/local/bin:/snap/bin:/home/me/.local/bin:/home/me/bin:/home/me/.local/share/JetBrains/Toolbox/scripts',
    );
    assert.ok(!fallbackPath(undefined, '/home/me', 'linux').includes('homebrew'));
  });

  it("is read from the session's shell, else the account's own, else the system's", () => {
    assert.equal(loginShell('/usr/bin/fish', '/bin/bash', 'linux'), '/usr/bin/fish');
    assert.equal(loginShell(undefined, '/bin/bash', 'linux'), '/bin/bash');
    assert.equal(loginShell('', '', 'linux'), '/bin/sh');
    assert.equal(loginShell(undefined, null, 'darwin'), '/bin/zsh');
  });
});

describe('the certificate and proxy settings the office server starts with', () => {
  it("are the login shell's, read from between their marks whatever the rc files print", () => {
    const out = `Welcome back!\n${PATH_MARK}/usr/bin${PATH_MARK}${envMark('NODE_EXTRA_CA_CERTS')}/Users/me/certs/proxy.pem${envMark('NODE_EXTRA_CA_CERTS')}${envMark('HTTPS_PROXY')}http://proxy:8080${envMark('HTTPS_PROXY')}\nbye\n`;
    assert.deepEqual(parseShellEnv(out), { NODE_EXTRA_CA_CERTS: '/Users/me/certs/proxy.pem', HTTPS_PROXY: 'http://proxy:8080' });
  });

  it('leave out the ones the shell has no value for', () => {
    assert.deepEqual(parseShellEnv(`${envMark('NODE_EXTRA_CA_CERTS')}${envMark('NODE_EXTRA_CA_CERTS')}`), {});
    assert.deepEqual(parseShellEnv('no marks here'), {});
  });

  it('tell HTTPS_PROXY from HTTP_PROXY and from https_proxy', () => {
    const out = `${envMark('HTTP_PROXY')}http://a${envMark('HTTP_PROXY')}${envMark('https_proxy')}http://b${envMark('https_proxy')}`;
    assert.deepEqual(parseShellEnv(out), { HTTP_PROXY: 'http://a', https_proxy: 'http://b' });
  });

  it('are printed by the command a real shell runs', () => {
    const out = execFileSync('/bin/sh', ['-c', shellEnvCommand()], {
      encoding: 'utf8',
      env: { PATH: '/usr/bin:/bin', NODE_EXTRA_CA_CERTS: '/tmp/ca.pem', NO_PROXY: 'localhost' },
    });
    assert.equal(parseShellPath(out), '/usr/bin:/bin');
    assert.deepEqual(parseShellEnv(out), { NODE_EXTRA_CA_CERTS: '/tmp/ca.pem', NO_PROXY: 'localhost' });
  });
});
