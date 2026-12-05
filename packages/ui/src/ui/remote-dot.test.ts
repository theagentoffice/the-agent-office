import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RemoteSettings } from '@shared';
import { phoneDot } from './remote-dot.js';

const phone = { id: 'phone-1', name: 'iPhone', code: 'ABCD', approvedAt: '2026-11-08T00:00:00Z', lastSeen: null };
const remote = (patch: Partial<RemoteSettings>): RemoteSettings => ({ enabled: true, link: 'online', devices: [phone], pending: [], ...patch });

describe('the phone dot', () => {
  it('is green when the remote control is on, linked, and a phone is approved', () => {
    assert.deepEqual(phoneDot(remote({})), { on: true, label: 'Remote control: on, 1 phone approved' });
    assert.deepEqual(phoneDot(remote({ link: 'polling', devices: [phone, { ...phone, id: 'phone-2' }] })), { on: true, label: 'Remote control: on, 2 phones approved' });
  });

  it('is grey, and says why, otherwise', () => {
    assert.deepEqual(phoneDot(remote({ enabled: false, link: 'off' })), { on: false, label: 'Remote control is off' });
    assert.deepEqual(phoneDot(remote({ link: 'signed_out' })), { on: false, label: 'Remote control: waiting for sign-in' });
    assert.deepEqual(phoneDot(remote({ link: 'conflict' })), { on: false, label: 'Remote control: another Mac is linked to this account' });
    assert.deepEqual(phoneDot(remote({ link: 'connecting' })), { on: false, label: 'Remote control: connecting to the relay' });
    assert.deepEqual(phoneDot(remote({ devices: [] })), { on: false, label: 'Remote control: no phone approved yet' });
  });
});
