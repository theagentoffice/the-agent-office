import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { SkillImportFound, SkillImportScan } from '@shared';
import type { Store } from '../state/store.js';
import { canImport, importLine, importNote, libraryShows, mcpHelp, mcpHelpHidden, mcpSetupSteps, mountLibrary, newImportForm, openLibraryItem, openLibraryTab, scanImportInto, setImportUrl } from './library.js';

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

const found = (id: string, more: Partial<SkillImportFound> = {}): SkillImportFound =>
  ({ id, description: `Does ${id}.`, path: `skills/${id}`, exists: false, problem: null, ...more });
const scanOf = (...skills: SkillImportFound[]): SkillImportScan => ({ source: 'acme/skills', skills });

/** A scan answered when the test says so. */
function later() {
  let answer!: (scan: SkillImportScan) => void;
  let refuse!: (err: Error) => void;
  const promise = new Promise<SkillImportScan>((resolve, reject) => { answer = resolve; refuse = reject; });
  return { promise, answer, refuse };
}

describe('importing skills from GitHub', () => {
  it('asks for a link before looking', async () => {
    const form = newImportForm(null);
    await scanImportInto(form, () => assert.fail('no scan without a link'));
    assert.equal(form.error, 'Paste a link to a GitHub repo, or to a folder in one.');
    assert.equal(form.scans, 0);
  });

  it('ticks the new skills, leaving one already there and one that cannot go there', async () => {
    const form = newImportForm('/work/app');
    form.url = '  https://github.com/acme/skills  ';
    const asked: Array<[string, string | null]> = [];
    await scanImportInto(form, async (url, repoPath) => {
      asked.push([url, repoPath]);
      return scanOf(found('create-pr'), found('deploy', { exists: true }), found('Bad_Name', { problem: 'Its folder name can\'t be a skill name.' }));
    });
    assert.deepEqual(asked, [['https://github.com/acme/skills', '/work/app']]);
    assert.deepEqual(form.chosen, ['create-pr']);
    assert.deepEqual(form.scanned, { url: 'https://github.com/acme/skills', repoPath: '/work/app' });
    assert.equal(form.scanning, false);
    assert.equal(canImport(form), true);
  });

  it('says why a link could not be read, and offers nothing to import', async () => {
    const form = newImportForm(null);
    form.url = 'acme/missing';
    await scanImportInto(form, async () => { throw new Error('Could not clone acme/missing.'); });
    assert.equal(form.error, 'Could not clone acme/missing.');
    assert.equal(form.found, null);
    assert.equal(form.scanned, null);
    assert.equal(canImport(form), false);
  });

  it('offers no Import when nothing at the link can be imported', async () => {
    const form = newImportForm(null);
    form.url = 'acme/skills';
    await scanImportInto(form, async () => scanOf());
    assert.equal(canImport(form), false);
    await scanImportInto(form, async () => scanOf(found('Bad_Name', { problem: 'No.' })));
    assert.equal(canImport(form), false);
  });

  it("keeps the latest place's answer when an earlier scan answers last", async () => {
    const form = newImportForm('/work/a/app');
    form.url = 'acme/skills';
    const forA = later();
    const forB = later();
    const first = scanImportInto(form, () => forA.promise);
    form.repoPath = '/work/b/app';
    const second = scanImportInto(form, () => forB.promise);

    // B already has deploy; A does not.
    forB.answer(scanOf(found('deploy', { exists: true })));
    await second;
    assert.equal(form.scanning, false);
    forA.answer(scanOf(found('deploy')));
    await first;

    assert.equal(form.found?.skills[0]?.exists, true);
    assert.deepEqual(form.chosen, [], 'deploy is not ticked to replace B\'s by surprise');
    assert.deepEqual(form.scanned, { url: 'acme/skills', repoPath: '/work/b/app' });
  });

  it('stays busy until the latest scan answers, and drops an earlier failure', async () => {
    const form = newImportForm(null);
    form.url = 'acme/skills';
    const early = later();
    const late = later();
    const first = scanImportInto(form, () => early.promise);
    const second = scanImportInto(form, () => late.promise);
    early.refuse(new Error('Could not reach the server.'));
    await first;
    assert.equal(form.scanning, true);
    assert.equal(form.error, null);
    late.answer(scanOf(found('create-pr')));
    await second;
    assert.equal(form.scanning, false);
    assert.deepEqual(form.chosen, ['create-pr']);
  });

  it('says what each found skill is, and warns before replacing', () => {
    assert.equal(importLine(found('create-pr'), true, 'General skills'), 'Does create-pr.');
    assert.equal(importLine(found('deploy', { exists: true }), false, 'app'), 'Does deploy.');
    assert.equal(importLine(found('deploy', { exists: true }), true, 'app'), 'Replaces the deploy in app.');
    assert.equal(importLine(found('x', { problem: 'Its SKILL.md gives no name.' }), false, 'app'), 'Its SKILL.md gives no name.');
  });

  it('notes what was added and what was replaced', () => {
    assert.equal(importNote({ added: ['docx', 'xlsx'], replaced: [] }, 'acme/skills'), 'Imported docx, xlsx from acme/skills.');
    assert.equal(importNote({ added: ['docx'], replaced: ['pdf'] }, 'acme/skills'), 'Imported docx from acme/skills. Replaced pdf with the copy from acme/skills.');
    assert.equal(importNote({ added: [], replaced: ['pdf'] }, 'acme/skills'), 'Replaced pdf with the copy from acme/skills.');
  });

  it('drops the list once the link is changed, so Import never takes skills from another link', async () => {
    const form = newImportForm(null);
    form.url = 'acme/repo-a';
    await scanImportInto(form, async () => scanOf(found('create-pr')));
    assert.equal(canImport(form), true);

    assert.equal(setImportUrl(form, 'acme/repo-a '), false, 'spaces around it are the same link');
    assert.equal(canImport(form), true);
    assert.equal(setImportUrl(form, 'acme/repo-b'), true);
    assert.equal(form.found, null);
    assert.equal(form.scanned, null);
    assert.deepEqual(form.chosen, []);
    assert.equal(canImport(form), false);
    assert.equal(setImportUrl(form, 'acme/repo-bc'), false, 'nothing left to drop');
  });

  it('drops a scan still out for a link since changed', async () => {
    const form = newImportForm(null);
    form.url = 'acme/repo-a';
    const forA = later();
    const scanning = scanImportInto(form, () => forA.promise);
    assert.equal(setImportUrl(form, 'acme/repo-b'), true);
    assert.equal(form.scanning, false);
    forA.answer(scanOf(found('create-pr')));
    await scanning;
    assert.equal(form.found, null);
    assert.equal(canImport(form), false);
  });

  it("drops an error about the old link once the link is changed", async () => {
    const form = newImportForm(null);
    form.url = 'acme/missing-a';
    await scanImportInto(form, async () => { throw new Error('Could not clone acme/missing-a.'); });
    assert.equal(form.error, 'Could not clone acme/missing-a.');
    assert.equal(setImportUrl(form, 'acme/missing-a  '), false, 'the same link');
    assert.equal(form.error, 'Could not clone acme/missing-a.');
    assert.equal(setImportUrl(form, 'acme/repo-b'), true);
    assert.equal(form.error, null);
  });
});

describe('the how-to-add-an-MCP-server box', () => {
  const stored = new Map<string, string>();
  const keep = (g: { localStorage?: unknown }) => {
    g.localStorage = { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => void stored.set(k, v) };
  };

  it('shows by default, and words the first step for General or for a repo', () => {
    keep(globalThis);
    assert.equal(mcpHelpHidden(), false);
    assert.match(mcpSetupSteps(null)[0]!, /tool's own settings/);
    const inRepo = mcpSetupSteps('acme/app');
    assert.equal(inRepo.length, 3);
    assert.match(inRepo[0]!, /acme\/app's own settings: \.mcp\.json, \.cursor\/mcp\.json, \.codex\/config\.toml or \.github\/mcp\.json/);
  });

  it('stays hidden once hidden, for every view', () => {
    keep(globalThis);
    stored.set('agent-office.mcp-help-hidden', 'true');
    assert.equal(mcpHelpHidden(), true);
    stored.set('agent-office.mcp-help-hidden', 'false');
    assert.equal(mcpHelpHidden(), false);
  });

  it('shows when storage is blocked', () => {
    (globalThis as { localStorage?: unknown }).localStorage = { getItem() { throw new Error('blocked'); } };
    assert.equal(mcpHelpHidden(), false);
  });
});

/** Just enough of an element for the panel: its classes, text, children and its events. */
class FakeNode {
  className = '';
  textContent = '';
  type = '';
  open = false;
  innerHTML = '';
  readonly children: FakeNode[] = [];
  private readonly attributes = new Map<string, string>();
  readonly listeners = new Map<string, () => void>();
  setAttribute(name: string, value: string): void { this.attributes.set(name, value); }
  getAttribute(name: string): string | undefined { return this.attributes.get(name); }
  addEventListener(type: string, fn: () => void): void { this.listeners.set(type, fn); }
  append(...nodes: FakeNode[]): void { this.children.push(...nodes); }
  appendChild(node: FakeNode): FakeNode { this.children.push(node); return node; }
  click(): void { this.listeners.get('click')?.(); }
  text(): string { return [this.textContent, ...this.children.map((c) => c.text())].join(' '); }
}

describe('folding the how-to-add-an-MCP-server panel', () => {
  const stored = new Map<string, string>();
  const reach = (blocked: boolean) => {
    (globalThis as { document?: unknown }).document = { createElement: () => new FakeNode() };
    (globalThis as { localStorage?: unknown }).localStorage = {
      getItem: (k: string) => stored.get(k) ?? null,
      setItem: (k: string, v: string) => { if (blocked) throw new Error('blocked'); stored.set(k, v); },
    };
  };
  const node = (n: unknown) => n as FakeNode;
  /** What the browser does when the summary is pressed: flips open, then fires toggle. */
  const press = (box: FakeNode) => { box.open = !box.open; box.listeners.get('toggle')?.(); };

  // Runs first: once a fold is chosen in this page, it outranks what storage holds.
  it('starts folded for anyone who hid the old box', () => {
    reach(false);
    stored.set('agent-office.mcp-help-hidden', 'true');
    assert.equal(node(mcpHelp(null)).open, false);
  });

  it('starts open with the steps, and folding it is kept for the next one', () => {
    reach(false);
    stored.clear();
    const box = node(mcpHelp('acme/app'));
    assert.equal(box.className, 'library-mcp-help');
    assert.equal(box.open, true);
    assert.match(box.text(), /How to add an MCP server/);
    assert.match(box.text(), /\.codex\/config\.toml/);
    press(box);
    assert.equal(stored.get('agent-office.mcp-help-hidden'), 'true');
    const folded = node(mcpHelp(null));
    assert.equal(folded.open, false);
    press(folded);
    assert.equal(stored.get('agent-office.mcp-help-hidden'), 'false');
    assert.equal(node(mcpHelp(null)).open, true);
  });

  it('still folds for the session when storage is blocked', () => {
    reach(true);
    stored.clear();
    press(node(mcpHelp(null)));
    assert.equal(node(mcpHelp(null)).open, false);
    press(node(mcpHelp(null)));
    assert.equal(node(mcpHelp(null)).open, true);
  });
});
