import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Store } from '../state/store.js';
import { loadSoundPrefs, mountAlertSounds, saveSoundPrefs } from './sound.js';

const memory = () => {
  const data = new Map<string, string>();
  return { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
};

test('sound defaults to music and alerts on', () => {
  assert.deepEqual(loadSoundPrefs(memory()), { music: true, alerts: true });
});

test('sound prefs round-trip through storage', () => {
  const storage = memory();
  saveSoundPrefs({ music: false, alerts: true }, storage);
  assert.deepEqual(loadSoundPrefs(storage), { music: false, alerts: true });
});

test('sound prefs ignore junk', () => {
  const storage = memory();
  storage.setItem('agent-office.sound', '{"music":"no"');
  assert.deepEqual(loadSoundPrefs(storage), { music: true, alerts: true });
  storage.setItem('agent-office.sound', '{"music":0,"alerts":false}');
  assert.deepEqual(loadSoundPrefs(storage), { music: true, alerts: false });
});

test('only genuine calls for attention chime', () => {
  const store = new Store();
  let chimes = 0;
  let fanfares = 0;
  mountAlertSounds(store, {
    chime: () => chimes++,
    fanfare: () => fanfares++,
  });

  // An ordinary reply from a worker at a background desk stays quiet.
  store.apply({
    type: 'agent.message',
    seq: 1,
    message: { id: 1, agentId: 'background-worker', conversationId: 1, role: 'agent', text: 'All done.', createdAt: '' },
  });
  assert.equal(chimes, 0);

  // Questions and approval requests both arrive as needs-you alerts.
  store.apply({ type: 'toast', seq: 2, toast: { id: 'question', text: 'Ada has a question', kind: 'needs_you', agentId: 'ada' } });
  store.apply({ type: 'toast', seq: 3, toast: { id: 'approval', text: 'Grace needs you', kind: 'needs_you', agentId: 'grace' } });
  assert.equal(chimes, 2);

  store.apply({ type: 'toast', seq: 4, toast: { id: 'done', text: 'Done', kind: 'done', agentId: 'ada' } });
  assert.equal(chimes, 2);
  assert.equal(fanfares, 0);

  store.apply({ type: 'toast', seq: 5, toast: { id: 'level', text: 'Level up', kind: 'levelup', agentId: null } });
  assert.equal(fanfares, 1);
});
