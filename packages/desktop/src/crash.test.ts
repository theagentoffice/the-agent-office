import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { crashChoice } from './crash.js';

describe('the dialog when the office server fails', () => {
  it('only offers Quit when the app is up to date', () => {
    assert.deepEqual(crashChoice({ status: 'current', latest: '0.7.0', canInstall: false }, false), { action: 'quit', buttons: ['Quit'] });
  });

  it('offers to update and restart when the app can install the update itself', () => {
    assert.deepEqual(crashChoice({ status: 'available', latest: '0.7.1', canInstall: true }, true), {
      action: 'install',
      buttons: ['Update to 0.7.1 and restart', 'Quit'],
    });
  });

  it("offers the download when the app can't replace itself", () => {
    assert.deepEqual(crashChoice({ status: 'available', latest: '0.7.1', canInstall: false }, true), {
      action: 'download',
      buttons: ['Download 0.7.1', 'Quit'],
    });
  });

  it("only offers Quit when the update can't be installed and has no page", () => {
    assert.deepEqual(crashChoice({ status: 'available', latest: '0.7.1', canInstall: false }, false), { action: 'quit', buttons: ['Quit'] });
  });

  it('waits for an update the office already started, rather than quitting under it', () => {
    assert.deepEqual(crashChoice({ status: 'downloading', latest: '0.7.1', canInstall: true }, true), { action: 'wait', buttons: [] });
    assert.deepEqual(crashChoice({ status: 'installing', latest: '0.7.1', canInstall: true }, true), { action: 'wait', buttons: [] });
  });

  it('only offers Quit when the update check failed', () => {
    assert.deepEqual(crashChoice({ status: 'error', latest: null, canInstall: false }, false), { action: 'quit', buttons: ['Quit'] });
  });
});
