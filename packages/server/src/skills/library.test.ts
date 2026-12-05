import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, afterEach, describe, it } from 'node:test';

// The tools' skill folders are in the home folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-skills-library-home-'));
process.env.HOME = home;
process.env.AGENT_OFFICE_HOME = join(home, '.agent-office');
const { adoptSkill, discoverToolSkills } = await import('./library.js');
const { checkSkillsHealth } = await import('./health.js');
const { computeSyncMatrix, syncAllSkillsToAllTools } = await import('./sync.js');
const { adoptSharedState, setActiveAccount } = await import('../config.js');
const { TOOL_PATHS } = await import('./types.js');

after(() => rmSync(home, { recursive: true, force: true }));
afterEach(() => {
  for (const dir of ['.claude', '.agents', '.cursor', '.copilot', '.agent-office']) rmSync(join(home, dir), { recursive: true, force: true });
});

const at = (path: string) => join(home, path);

/** Writes a skill folder at a path under the home folder. */
function writeSkill(path: string, body = 'Open a pull request.'): void {
  mkdirSync(at(path), { recursive: true });
  writeFileSync(at(join(path, 'SKILL.md')), `---\nname: create-pr\ndescription: Opens a PR\n---\n${body}\n`);
}

function adoptFromClaude() {
  const discovered = discoverToolSkills(TOOL_PATHS.claude!).find((d) => d.id === 'create-pr')!;
  return adoptSkill(discovered, 'global', null);
}

const linkTarget = (path: string) => readlinkSync(at(path));

describe('adopting a skill', () => {
  it("links the other tools' copies of the same skill, and leaves no conflict", () => {
    writeSkill('.claude/skills/create-pr');
    writeSkill('.agents/skills/create-pr'); // Codex: the same files
    mkdirSync(at('.cursor/skills'), { recursive: true });
    symlinkSync(at('.claude/skills/create-pr'), at('.cursor/skills/create-pr')); // Cursor: a link to Claude's

    const skill = adoptFromClaude();

    for (const path of ['.claude/skills/create-pr', '.agents/skills/create-pr', '.cursor/skills/create-pr']) {
      assert.equal(linkTarget(path), skill.path, path);
    }
    assert.ok(!existsSync(at('.agents/skills/create-pr-backup')), 'no second create-pr for Codex');
    assert.deepEqual(discoverToolSkills(TOOL_PATHS.codex!), []);
    assert.deepEqual(checkSkillsHealth().conflicts, []);
  });

  it("leaves a different copy where it is, as a conflict that says where it is", () => {
    writeSkill('.claude/skills/create-pr');
    writeSkill('.agents/skills/create-pr', 'Open a draft pull request.');

    const skill = adoptFromClaude();

    assert.equal(linkTarget('.claude/skills/create-pr'), skill.path);
    assert.ok(!lstatSync(at('.agents/skills/create-pr')).isSymbolicLink());
    assert.match(readFileSync(at('.agents/skills/create-pr/SKILL.md'), 'utf8'), /draft/);
    assert.ok(!existsSync(at('.agents/skills/create-pr-backup')));

    const codex = computeSyncMatrix().status['create-pr']!.codex!;
    assert.equal(codex.status, 'conflict');
    assert.equal(codex.targetPath, at('.agents/skills/create-pr'));
    assert.deepEqual(checkSkillsHealth().conflicts, [{ skillId: 'create-pr', toolId: 'codex', existingPath: at('.agents/skills/create-pr') }]);
  });
});

describe('another account on the same Mac', () => {
  afterEach(() => setActiveAccount(null));

  it("takes back the tool folders from the last account's library, and leaves the user's own skills", () => {
    adoptSharedState('user-a');
    writeSkill('.agent-office/skills/global/create-pr');
    writeSkill('.agent-office/skills/global/only-a');
    writeSkill('.agent-office/accounts/user-b/skills/global/create-pr');
    writeSkill('own/elsewhere');
    writeSkill('.agents/skills/own-folder');
    for (const dir of ['.claude/skills', '.agents/skills', '.cursor/skills', '.copilot/skills']) {
      mkdirSync(at(dir), { recursive: true });
      symlinkSync(at('.agent-office/skills/global/create-pr'), at(`${dir}/create-pr`));
    }
    symlinkSync(at('.agent-office/skills/global/only-a'), at('.agents/skills/only-a'));
    symlinkSync(at('own/elsewhere'), at('.agents/skills/own-link'));

    setActiveAccount('user-b');
    syncAllSkillsToAllTools();

    for (const dir of ['.claude/skills', '.agents/skills', '.cursor/skills', '.copilot/skills']) {
      assert.equal(linkTarget(`${dir}/create-pr`), at('.agent-office/accounts/user-b/skills/global/create-pr'), dir);
    }
    assert.equal(lstatSync(at('.agents/skills/only-a'), { throwIfNoEntry: false }), undefined);
    assert.equal(linkTarget('.agents/skills/own-link'), at('own/elsewhere'));
    assert.ok(existsSync(at('.agents/skills/own-folder/SKILL.md')));
    assert.deepEqual(checkSkillsHealth().conflicts, []);
    assert.deepEqual(discoverToolSkills(TOOL_PATHS.codex!).map((d) => d.id).sort(), ['own-folder', 'own-link']);
  });
});
