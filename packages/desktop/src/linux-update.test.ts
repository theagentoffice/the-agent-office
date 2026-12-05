import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { linuxFeed, linuxInstall, replaceAppImage, startAfterExit } from './linux-update.js';

describe('where the Linux updater downloads from', () => {
  it("is the folder of the release's latest-linux.yml", () => {
    const assets = new Map([
      ['The-Agent-Office-linux-x64.AppImage', { url: 'https://github.com/theagentoffice/the-agent-office/releases/download/v0.8.0/The-Agent-Office-linux-x64.AppImage' }],
      ['latest-linux.yml', { url: 'https://github.com/theagentoffice/the-agent-office/releases/download/v0.8.0/latest-linux.yml' }],
    ]);
    assert.equal(linuxFeed(assets), 'https://github.com/theagentoffice/the-agent-office/releases/download/v0.8.0/');
  });

  it("is a local feed's folder when AO_UPDATE_FEED serves one", () => {
    assert.equal(linuxFeed(new Map([['latest-linux.yml', { url: 'http://127.0.0.1:8123/latest-linux.yml' }]])), 'http://127.0.0.1:8123/');
  });

  it('is nothing for a release with no Linux build', () => {
    assert.equal(linuxFeed(new Map([['The-Agent-Office-mac-arm64.zip', { url: 'https://example.com/a.zip' }]])), null);
  });
});

describe('whether a Linux install can update itself', () => {
  const root = mkdtempSync(join(tmpdir(), 'ao-linux-update-'));
  after(() => rmSync(root, { recursive: true, force: true }));
  const resources = join(root, 'resources');
  mkdirSync(resources);

  it('an AppImage in a folder this account can write to can, with no password', () => {
    assert.equal(linuxInstall({ APPIMAGE: join(root, 'The-Agent-Office-linux-x64.AppImage') }, resources), 'appimage');
  });

  it('an AppImage in a read-only folder cannot, so the update is a download', () => {
    const locked = join(root, 'locked');
    mkdirSync(locked);
    chmodSync(locked, 0o555);
    try {
      assert.equal(linuxInstall({ APPIMAGE: join(locked, 'The-Agent-Office-linux-x64.AppImage') }, resources), null);
    } finally {
      chmodSync(locked, 0o755);
    }
  });

  it('the .deb can, through dpkg', () => {
    const deb = join(root, 'deb');
    mkdirSync(deb);
    writeFileSync(join(deb, 'package-type'), 'deb\n');
    assert.equal(linuxInstall({}, deb), 'deb');
  });

  it('a copy from anywhere else cannot', () => {
    assert.equal(linuxInstall({}, resources), null);
    const rpm = join(root, 'rpm');
    mkdirSync(rpm);
    writeFileSync(join(rpm, 'package-type'), 'rpm');
    assert.equal(linuxInstall({}, rpm), null);
  });
});

describe('putting the new AppImage in place', () => {
  it('replaces the old file with the download, ready to run', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ao-replace-'));
    try {
      const appImage = join(dir, 'The-Agent-Office-linux-x64.AppImage');
      const download = join(dir, 'download');
      writeFileSync(appImage, 'old');
      writeFileSync(download, 'new');
      replaceAppImage(download, appImage);
      assert.equal(readFileSync(appImage, 'utf8'), 'new');
      assert.equal(statSync(appImage).mode & 0o777, 0o755);
      assert.deepEqual(readdirSync(dir).sort(), ['The-Agent-Office-linux-x64.AppImage', 'download']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('leaves the old file, and nothing else, when it fails', () => {
    const dir = mkdtempSync(join(tmpdir(), 'ao-replace-'));
    try {
      const appImage = join(dir, 'The-Agent-Office-linux-x64.AppImage');
      writeFileSync(appImage, 'old');
      assert.throws(() => replaceAppImage(join(dir, 'missing-download'), appImage));
      assert.equal(readFileSync(appImage, 'utf8'), 'old');
      assert.deepEqual(readdirSync(dir), ['The-Agent-Office-linux-x64.AppImage']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('starting the updated AppImage', () => {
  it('waits for this process to exit, so the new one gets the single-instance lock', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ao-after-exit-'));
    try {
      const marker = join(dir, 'started');
      const old = spawn('sleep', ['30'], { stdio: 'ignore' });
      startAfterExit('/bin/sh', ['-c', 'printf "%s" "$*" > "$0"', marker, 'with', 'its args'], old.pid!);
      await new Promise((resolve) => setTimeout(resolve, 600));
      assert.ok(!existsSync(marker), 'started while the old process was still running');
      old.kill();
      for (let i = 0; i < 50 && !existsSync(marker); i++) await new Promise((resolve) => setTimeout(resolve, 100));
      assert.equal(readFileSync(marker, 'utf8'), 'with its args');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
