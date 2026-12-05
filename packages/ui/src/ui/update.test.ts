import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

(globalThis as { window?: unknown }).window ??= {};
const { noteBlocks, releaseNotesUrl, updateLabel } = await import('./update.js');

const base = { current: '0.6.24', latest: '0.6.25', notes: '', progress: 0, error: null, canInstall: false };

describe('the update icon label', () => {
  it('offers a download when the update cannot install in place', () => {
    assert.equal(updateLabel({ ...base, status: 'available' }), 'Download 0.6.25');
  });

  it('offers an update when it can install in place', () => {
    assert.equal(updateLabel({ ...base, status: 'available', canInstall: true }), 'Update to 0.6.25');
  });

  it('shows the download progress as a whole percent', () => {
    assert.equal(updateLabel({ ...base, status: 'downloading', progress: 0.416 }), 'Downloading 0.6.25 · 42%');
  });

  it('says when it is installing', () => {
    assert.equal(updateLabel({ ...base, status: 'installing', canInstall: true }), 'Installing 0.6.25…');
  });
});

describe('the update notes', () => {
  const published = [
    '**New**',
    '',
    '- New DMG download.',
    '',
    '**Fixed**',
    '',
    '- Updates install without admin rights.',
    '- Old downloads are cleared.',
    '',
    'Read it on [theagentoffice.app/releases](https://theagentoffice.app/releases#0.6.35).',
    '',
    '### Install on a Mac (Apple Silicon)',
    '',
    'Download [The-Agent-Office-mac-arm64.dmg](https://theagentoffice.app/download/mac.dmg), open it and drag The Agent Office to Applications.',
  ].join('\n');

  it('shows grouped bullets and leaves out the site link and install section', () => {
    assert.deepEqual(noteBlocks(published), [
      { kind: 'heading', text: 'New' },
      { kind: 'list', items: ['New DMG download.'] },
      { kind: 'heading', text: 'Fixed' },
      { kind: 'list', items: ['Updates install without admin rights.', 'Old downloads are cleared.'] },
    ]);
  });

  it('keeps notes written as a paragraph, from releases before the notes files', () => {
    assert.deepEqual(noteBlocks('Hire cards use one repo list.\nThe PR watcher asks first.\n\n### Install on a Mac (Apple Silicon)\n\nDownload it.'), [
      { kind: 'p', text: 'Hire cards use one repo list. The PR watcher asks first.' },
    ]);
  });

  it('links the release on the What’s new page', () => {
    assert.equal(releaseNotesUrl('0.6.35'), 'https://theagentoffice.app/releases#0.6.35');
  });
});
