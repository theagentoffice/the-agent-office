import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

const { OFFICE_MEMORY } = await import('./manager.js');

describe('office memory brief for workers', () => {
  it('tells workers to recall before asking the user how to do something', () => {
    assert.match(OFFICE_MEMORY, /always before you ask the user how to do something/);
  });

  it('tells workers to recall when a command or tool fails', () => {
    assert.match(OFFICE_MEMORY, /when a command or tool fails/);
  });
});
