import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { DEFAULT_LOOK, type Persona } from '../protocol.js';

// The files go into the home folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-general-agents-home-'));
process.env.HOME = home;
const { firstSentence, listGeneralAgents, personaDescription, setGeneralAgentTool, writeGeneralAgents } = await import('./general-agents.js');

after(() => rmSync(home, { recursive: true, force: true }));

function persona(over: Partial<Persona>): Persona {
  return {
    id: 'planner',
    name: 'Planner',
    permission: 'ask',
    model: 'opus',
    effort: 'high',
    look: DEFAULT_LOOK,
    instructions: 'Investigate before you change anything. Cite file paths.',
    ...over,
  };
}

const at = (file: string) => join(home, file);

describe('general agents', () => {
  it('describes a persona by its own description, else its first sentence', () => {
    assert.equal(firstSentence('Investigate first. Then write.'), 'Investigate first.');
    assert.equal(firstSentence('No full stop here'), 'No full stop here');
    assert.equal(personaDescription(persona({})), 'Investigate before you change anything.');
    assert.equal(personaDescription(persona({ description: 'Reads code before changing it.' })), 'Reads code before changing it.');
    assert.equal(personaDescription(persona({ instructions: '' })), 'Planner');
  });

  it("writes each persona into every tool's agents folder", () => {
    writeGeneralAgents([persona({}), persona({ id: 'qa', name: 'QA', model: 'gpt-5.5', instructions: 'You write tests.' })]);
    const claude = readFileSync(at('.claude/agents/planner.md'), 'utf8');
    assert.match(claude, /^---\n# Made by The Agent Office from your agent "Planner"/);
    assert.match(claude, /\nname: planner\ndescription: "Investigate before you change anything."\nmodel: opus\n---\nInvestigate before/);
    assert.doesNotMatch(readFileSync(at('.cursor/agents/planner.md'), 'utf8'), /model:/);
    assert.match(readFileSync(at('.codex/agents/planner.toml'), 'utf8'), /name = "planner"[\s\S]*developer_instructions = '''/);
    assert.match(readFileSync(at('.copilot/agents/planner.agent.md'), 'utf8'), /name: "planner"/);
    assert.match(readFileSync(at('.codex/agents/qa.toml'), 'utf8'), /model = "gpt-5.5"/);

    const [planner] = listGeneralAgents([persona({})]);
    assert.equal(planner!.agentName, 'planner');
    assert.deepEqual(planner!.tools.map((t) => t.status), ['written', 'written', 'written', 'written']);
    assert.equal(planner!.tools[0]!.file, '~/.claude/agents/planner.md');
    assert.deepEqual(planner!.tools.flatMap((t) => t.skipped), []);
  });

  it('removes the files of a renamed or deleted persona, and only its own', () => {
    writeFileSync(at('.claude/agents/mine.md'), '---\nname: mine\ndescription: x\n---\nMine.\n');
    writeGeneralAgents([persona({ name: 'Investigator' })]);
    assert.ok(!existsSync(at('.claude/agents/planner.md')));
    assert.ok(!existsSync(at('.codex/agents/qa.toml')));
    assert.ok(existsSync(at('.claude/agents/investigator.md')));
    assert.ok(existsSync(at('.claude/agents/mine.md')));
    writeGeneralAgents([]);
    assert.ok(!existsSync(at('.claude/agents/investigator.md')));
    assert.ok(existsSync(at('.claude/agents/mine.md')));
  });

  it('turns a tool off and on for one persona', () => {
    const personas = [persona({})];
    writeGeneralAgents(personas);
    setGeneralAgentTool(personas, 'planner', 'codex', false);
    assert.ok(!existsSync(at('.codex/agents/planner.toml')));
    assert.equal(listGeneralAgents(personas)[0]!.tools.find((t) => t.toolId === 'codex')!.status, 'off');
    setGeneralAgentTool(personas, 'planner', 'codex', true);
    assert.ok(existsSync(at('.codex/agents/planner.toml')));
  });

  it("leaves a file of the user's own with the same name alone", () => {
    mkdirSync(at('.cursor/agents'), { recursive: true });
    writeFileSync(at('.cursor/agents/reviewer.md'), '---\nname: reviewer\ndescription: mine\n---\nMine.\n');
    const personas = [persona({ id: 'reviewer', name: 'Reviewer' })];
    writeGeneralAgents(personas);
    assert.equal(readFileSync(at('.cursor/agents/reviewer.md'), 'utf8'), '---\nname: reviewer\ndescription: mine\n---\nMine.\n');
    assert.equal(listGeneralAgents(personas)[0]!.tools.find((t) => t.toolId === 'cursor')!.status, 'taken');
  });

  it('numbers personas whose names make the same file name', () => {
    const names = listGeneralAgents([persona({ id: 'a', name: 'Q.A' }), persona({ id: 'b', name: 'Q A' })]).map((a) => a.agentName);
    assert.deepEqual(names, ['q-a', 'q-a-2']);
  });
});
