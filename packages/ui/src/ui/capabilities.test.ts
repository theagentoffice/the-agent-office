import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { CAPABILITIES, findCapabilities, whatsNew } from '@shared';

/** Element ids set in settings.ts and the card modules it imports. The test DOM is fake, so this reads the source. */
function settingsCardIds(): Set<string> {
  const read = (name: string): string => readFileSync(new URL(name, import.meta.url), 'utf8');
  const settings = read('./settings.ts');
  const modules = [...settings.matchAll(/from '\.\/([\w-]+)\.js'/g)].map((m) => `./${m[1]}.ts`);
  const ids = new Set<string>();
  for (const source of [settings, ...modules.map(read)]) {
    for (const m of source.matchAll(/\.id = '(\w+)'/g)) ids.add(m[1]!);
  }
  return ids;
}

describe('capabilities', () => {
  it('has unique ids', () => {
    const ids = CAPABILITIES.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length);
  });

  it('points every card at one Settings really draws', () => {
    const ids = settingsCardIds();
    const missing = CAPABILITIES.filter((c) => c.cardId && !ids.has(c.cardId)).map((c) => `${c.id} → ${c.cardId}`);
    assert.deepEqual(missing, []);
  });

  it('has an entry for every card Settings draws', () => {
    const listed = new Set(CAPABILITIES.map((c) => c.cardId));
    const missing = [...settingsCardIds()].filter((id) => id.endsWith('Card') && !listed.has(id));
    assert.deepEqual(missing, []);
  });

  it('lets Pam change only settings', () => {
    const odd = CAPABILITIES.filter((c) => c.change && c.kind !== 'setting').map((c) => c.id);
    assert.deepEqual(odd, []);
  });

  it('dates entries with whole versions', () => {
    const odd = CAPABILITIES.filter((c) => c.since !== undefined && !/^\d+\.\d+\.\d+$/.test(c.since)).map((c) => c.id);
    assert.deepEqual(odd, []);
  });

  it("says what's new from the last three releases that brought something, newest first", () => {
    const releases = [...new Set(CAPABILITIES.flatMap((c) => (c.since ? [c.since] : [])))]
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))
      .slice(0, 3);
    const found = whatsNew();
    assert.ok(found.length > 0);
    assert.deepEqual([...new Set(found.map((c) => c.since))], releases);
    assert.deepEqual(found.map((c) => c.id).sort(), CAPABILITIES.filter((c) => releases.includes(c.since ?? '')).map((c) => c.id).sort());
  });

  it("says what's new after a version given, comparing versions as numbers", () => {
    const after = whatsNew('0.14.0');
    assert.ok(after.some((c) => c.id === 'saved-logins'));
    assert.ok(after.every((c) => c.since!.localeCompare('0.14.0', 'en', { numeric: true }) > 0));
    // 0.12.0 is newer than 0.9.0, though not as text.
    assert.ok(whatsNew('0.9.0').some((c) => c.since === '0.12.0'));
    assert.deepEqual(whatsNew('99.0.0'), []);
  });

  it('finds the ticket-source card for connecting Linear', () => {
    assert.equal(findCapabilities('where do I connect Linear?')[0]?.id, 'ticket-source');
  });

  it('finds Add server for adding an MCP server by hand, and the MCPs list for the servers', () => {
    assert.equal(findCapabilities('add MCP server')[0]?.id, 'add-mcp-server');
    assert.equal(findCapabilities('how do I add a remote MCP with an API key header?')[0]?.id, 'add-mcp-server');
    assert.equal(findCapabilities('which MCP servers do my workers have?')[0]?.id, 'mcps');
  });

  it('finds the permissions card for auto-approve', () => {
    assert.equal(findCapabilities('turn on auto-approve')[0]?.id, 'auto-approve');
  });

  it('opens Worker instructions in the Instructions section', () => {
    assert.deepEqual(
      CAPABILITIES.filter((c) => c.cardId === 'workerInstructionsCard').map((c) => [c.id, c.tab]),
      [['worker-instructions', 'instructions']],
    );
    assert.equal(findCapabilities('change the house rules')[0]?.id, 'worker-instructions');
  });

  it('finds Saved logins for a question about saved passwords', () => {
    assert.equal(findCapabilities('where are my saved passwords?')[0]?.id, 'saved-logins');
    assert.equal(findCapabilities('delete a preview login')[0]?.id, 'saved-logins');
  });

  it('finds voice input, and nothing for a question about nothing in the app', () => {
    assert.equal(findCapabilities('turn on voice')[0]?.id, 'voice');
    assert.deepEqual(findCapabilities('how do I'), []);
    assert.deepEqual(findCapabilities('bake a cake'), []);
  });

  it('gives at most five', () => {
    assert.ok(findCapabilities('settings for workers repos tickets sound voice figma profile').length <= 5);
  });
});
