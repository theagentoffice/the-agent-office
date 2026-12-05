import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Store } from '../state/store.js';
import { libraryShows, mountLibrary, openLibraryItem, openLibraryTab } from './library.js';

describe('opening the Toolkit on a tab', () => {
  it('shows MCP servers, not the Agents tab it starts on', () => {
    assert.equal(libraryShows().tab, 'agents');
    openLibraryTab('mcps');
    assert.deepEqual(libraryShows(), { tab: 'mcps', form: null });
  });

  it('moves off an item opened in another tab', () => {
    openLibraryItem('skill', 'acme/review');
    assert.equal(libraryShows().tab, 'skills');
    openLibraryTab('mcps');
    assert.deepEqual(libraryShows(), { tab: 'mcps', form: null });
  });

  it('closes a form left open, since a form is drawn in place of the tab', () => {
    const persona = { id: 'p-ada', name: 'Ada', permission: 'standard', model: null, effort: null, look: {}, instructions: '' };
    mountLibrary({ state: { personas: [persona], repos: [] }, subscribe() {} } as unknown as Store);
    openLibraryItem('agent', 'p-ada');
    assert.deepEqual(libraryShows(), { tab: 'agents', form: 'persona' });
    openLibraryTab('mcps');
    assert.deepEqual(libraryShows(), { tab: 'mcps', form: null });
  });
});
