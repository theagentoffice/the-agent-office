import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { closedNote, terminalAddress, terminalWorker } from './terminal.js';

describe('terminalWorker', () => {
  it('opens a terminal only for a worker in the office with a folder of its own', () => {
    assert.equal(terminalWorker({ id: 'a', branch: 'feat/a' }, []), 'a');
    // Pam and a notes-folder job have no branch, so no folder of their own.
    assert.equal(terminalWorker({ id: 'pam', branch: null }, []), null);
    assert.equal(terminalWorker({ id: 'a', branch: 'feat/a' }, [{ id: 'a' }]), null, 'a worker who has left');
    assert.equal(terminalWorker(null, []), null);
  });
});

describe('terminalAddress', () => {
  it("is the socket on the page's own server, apart from /ws", () => {
    assert.equal(terminalAddress({ protocol: 'http:', host: '127.0.0.1:4317' }, 'a b'), 'ws://127.0.0.1:4317/terminal?agent=a%20b');
    assert.equal(terminalAddress({ protocol: 'https:', host: 'office.test' }, 'a'), 'wss://office.test/terminal?agent=a');
  });
});

describe('closedNote', () => {
  it('says nothing for a close on purpose, and why otherwise', () => {
    assert.equal(closedNote(1000, ''), null);
    assert.match(closedNote(4404, '')!, /no folder of its own/);
    assert.equal(closedNote(4500, 'posix_spawnp failed.'), 'The terminal would not start: posix_spawnp failed.');
    assert.equal(closedNote(1006, ''), 'Lost the connection to the terminal.');
  });
});
