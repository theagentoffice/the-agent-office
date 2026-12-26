import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';
import { CLAUDE_MODEL_MENU, nearestModel, PERSONA_NAME_MAX, type ModelMenu } from '../protocol.js';

// The office keeps its state under the home folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-agents-home-'));
process.env.HOME = home;
const {
  agentToolStatus,
  codexCopy,
  copilotCopy,
  findRepoPersona,
  listRepoAgents,
  parseAgentFile,
  personaFromRepoAgent,
  readRepoAgents,
  repoAgentsOutOfDate,
  repoPersonas,
  setRepoAgentHidden,
  shortPersonaName,
  syncRepoAgents,
} = await import('./agents.js');
const { setLibraryRepos } = await import('./library.js');

after(() => rmSync(home, { recursive: true, force: true }));

const REVIEWER = `---
name: terraform-reviewer
description: Reviews infra changes. Use for any Terraform diff.
tools: Read, Grep, Glob
model: opus
color: blue
---

You review Terraform changes for drift and security.
`;

const ENGINEER = `---
name: api-engineer
description: "Builds Engage APIs"
tools:
  - Read
  - Edit
  - Bash
  - mcp__github__create_pull_request
permissionMode: acceptEdits
---
Build the API.
`;

function makeRepo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'agent-office-agents-repo-'));
  mkdirSync(join(root, '.git', 'info'), { recursive: true });
  for (const [file, text] of Object.entries(files)) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), text);
  }
  return root;
}

describe('repo agent files', () => {
  it('reads name, description, tools in either form, model and the body', () => {
    const reviewer = parseAgentFile(REVIEWER, 'terraform-reviewer', '.claude/agents/terraform-reviewer.md')!;
    assert.equal(reviewer.name, 'terraform-reviewer');
    assert.equal(reviewer.title, 'Terraform Reviewer');
    assert.equal(reviewer.description, 'Reviews infra changes. Use for any Terraform diff.');
    assert.deepEqual(reviewer.tools, ['Read', 'Grep', 'Glob']);
    assert.equal(reviewer.model, 'opus');
    assert.equal(reviewer.instructions, 'You review Terraform changes for drift and security.');
    assert.deepEqual(reviewer.otherKeys, []);

    const engineer = parseAgentFile(ENGINEER, 'api-engineer', '.claude/agents/api-engineer.md')!;
    assert.deepEqual(engineer.tools, ['Read', 'Edit', 'Bash', 'mcp__github__create_pull_request']);
    assert.equal(engineer.description, 'Builds Engage APIs');
    assert.deepEqual(engineer.otherKeys, ['permissionMode']);
  });

  it('falls back to the file name and skips an empty file', () => {
    assert.equal(parseAgentFile('Just do the thing.', 'helper', 'x')!.name, 'helper');
    assert.equal(parseAgentFile('---\nname: x\n---\n', 'x', 'x'), null);
  });

  it('reads folders within .claude/agents, once per id', () => {
    const root = makeRepo({
      '.claude/agents/terraform-reviewer.md': REVIEWER,
      '.claude/agents/backend/api-engineer.md': ENGINEER,
      '.claude/agents/notes.txt': 'not an agent',
    });
    try {
      assert.deepEqual(readRepoAgents(root).map((a) => a.id), ['api-engineer', 'terraform-reviewer']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('cuts a long title to fit a persona name at a word', () => {
    assert.equal(shortPersonaName('Terraform Reviewer'), 'Terraform');
    assert.equal(shortPersonaName('API Engineer'), 'API Engineer');
    assert.ok(shortPersonaName('Supercalifragilisticexpialidocious').length <= PERSONA_NAME_MAX);
  });
});

describe('copies for Codex and Copilot', () => {
  const reviewer = parseAgentFile(REVIEWER, 'terraform-reviewer', '.claude/agents/terraform-reviewer.md')!;
  const engineer = parseAgentFile(ENGINEER, 'api-engineer', '.claude/agents/api-engineer.md')!;

  it('gives Codex a read-only sandbox for a read-only agent, and says what it left out', () => {
    const copy = codexCopy(reviewer);
    assert.equal(copy.file, '.codex/agents/terraform-reviewer.toml');
    assert.match(copy.text, /^name = "terraform-reviewer"$/m);
    assert.match(copy.text, /^sandbox_mode = "read-only"$/m);
    assert.match(copy.text, /developer_instructions = '''\nYou review Terraform/);
    assert.doesNotMatch(copy.text, /^model =/m);
    assert.deepEqual(copy.skipped, ['model "opus" (uses Codex\'s model)']);

    const write = codexCopy(engineer);
    assert.doesNotMatch(write.text, /sandbox_mode/);
    assert.ok(write.skipped.some((s) => s.startsWith('tool limits')));
    assert.ok(write.skipped.includes('permissionMode'));
  });

  it("maps Claude Code's tools to Copilot's aliases", () => {
    const copy = copilotCopy(engineer);
    assert.equal(copy.file, '.github/agents/api-engineer.agent.md');
    assert.match(copy.text, /^tools: \["read","edit","execute","github\/create_pull_request"\]$/m);
    assert.match(copy.text, /---\nBuild the API\.\n$/);
  });
});

describe('Sync', () => {
  it('reads new, changed and removed agents, writes the copies and keeps them out of git', () => {
    const root = makeRepo({
      '.claude/agents/terraform-reviewer.md': REVIEWER,
      '.claude/agents/api-engineer.md': ENGINEER,
      '.github/agents/api-engineer.agent.md': '---\ndescription: The repo’s own\n---\nMine.\n',
    });
    const checkout = { name: 'engage-commons', path: root };
    try {
      setLibraryRepos([root]);
      assert.equal(repoAgentsOutOfDate(checkout), true);
      assert.deepEqual(syncRepoAgents([checkout]), [{ name: 'engage-commons', total: 2, added: 2, updated: 0, removed: 0 }]);
      assert.equal(repoAgentsOutOfDate(checkout), false);

      assert.ok(existsSync(join(root, '.codex/agents/terraform-reviewer.toml')));
      assert.ok(existsSync(join(root, '.github/agents/terraform-reviewer.agent.md')));
      // The repo's own Copilot agent is left as it is.
      assert.equal(readFileSync(join(root, '.github/agents/api-engineer.agent.md'), 'utf8'), '---\ndescription: The repo’s own\n---\nMine.\n');
      const exclude = readFileSync(join(root, '.git/info/exclude'), 'utf8');
      assert.match(exclude, /^\.codex\/agents\/terraform-reviewer\.toml$/m);
      assert.doesNotMatch(exclude, /api-engineer\.agent\.md/);

      const listed = listRepoAgents(checkout).agents;
      const engineer = listed.find((a) => a.id === 'api-engineer')!;
      assert.deepEqual(engineer.tools.map((t) => [t.toolId, t.status]), [
        ['claude', 'native'], ['cursor', 'native'], ['codex', 'converted'], ['copilot', 'from_repo'],
      ]);
      assert.ok(listed.every((a) => a.updated));

      writeFileSync(join(root, '.claude/agents/terraform-reviewer.md'), REVIEWER.replace('drift', 'cost'));
      rmSync(join(root, '.claude/agents/api-engineer.md'));
      assert.equal(repoAgentsOutOfDate(checkout), true);
      // The repo's own Copilot file for it is read now.
      assert.deepEqual(syncRepoAgents([checkout]), [{ name: 'engage-commons', total: 2, added: 0, updated: 2, removed: 0 }]);
      assert.equal(listRepoAgents(checkout).agents.find((a) => a.id === 'api-engineer')!.file, '.github/agents/api-engineer.agent.md');
      assert.match(readFileSync(join(root, '.claude/agents/api-engineer.md'), 'utf8'), /Made by The Agent Office from \.github\/agents[\s\S]*Mine\./);
      assert.match(readFileSync(join(root, '.codex/agents/terraform-reviewer.toml'), 'utf8'), /for cost and security/);

      rmSync(join(root, '.github/agents/api-engineer.agent.md'));
      assert.deepEqual(syncRepoAgents([checkout]), [{ name: 'engage-commons', total: 1, added: 0, updated: 0, removed: 1 }]);
      assert.equal(existsSync(join(root, '.codex/agents/api-engineer.toml')), false);
      assert.equal(existsSync(join(root, '.claude/agents/api-engineer.md')), false);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('shows a copy as not synced until Sync writes it', () => {
    const root = makeRepo({});
    try {
      const agent = parseAgentFile(REVIEWER, 'terraform-reviewer', '.claude/agents/terraform-reviewer.md')!;
      assert.equal(agentToolStatus(root, agent).find((t) => t.toolId === 'codex')!.status, 'not_synced');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe("agents in other tools' folders", () => {
  const CURSOR = '---\nname: docs-writer\ndescription: Writes the docs\nmodel: fast\nreadonly: true\nis_background: true\n---\nWrite the docs.\n';
  const CODEX = [
    'name = "migrator"',
    'description = "Runs schema migrations"',
    'model = "gpt-5.5"',
    'model_reasoning_effort = "high"',
    'developer_instructions = """',
    'Migrate the schema.',
    '"""',
  ].join('\n');
  const COPILOT = '---\ndescription: Triages issues\ntools: ["read", "search", "github/*", "custom-thing"]\ntarget: vscode\n---\nTriage the issue.\n';

  it("reads Cursor's, Codex's and Copilot's formats into the same shape", () => {
    const cursor = parseAgentFile(CURSOR, 'docs-writer', '.cursor/agents/docs-writer.md')!;
    assert.equal(cursor.model, 'fast');
    assert.ok(cursor.disallowedTools?.includes('Write'));
    assert.deepEqual(cursor.otherKeys, ['is_background']);

    const codex = parseAgentFile(CODEX, 'migrator', '.codex/agents/migrator.toml')!;
    assert.equal(codex.name, 'migrator');
    assert.equal(codex.instructions, 'Migrate the schema.');
    assert.equal(codex.model, 'gpt-5.5');
    assert.equal(codex.disallowedTools, null);
    assert.deepEqual(codex.otherKeys, ['model_reasoning_effort']);
    assert.ok(parseAgentFile('sandbox_mode = "read-only"\ndescription = "x"', 'r', '.codex/agents/r.toml')!.disallowedTools?.includes('Bash'));
    assert.equal(parseAgentFile('not = [toml', 'bad', '.codex/agents/bad.toml'), null);

    const copilot = parseAgentFile(COPILOT, 'triage', '.github/agents/triage.agent.md')!;
    assert.deepEqual(copilot.tools, ['Read', 'Grep', 'Glob', 'mcp__github']);
    assert.deepEqual(copilot.otherKeys, ['target', 'tool custom-thing']);
  });

  it('gives each tool that does not read an agent a copy, and does not read the copies back', () => {
    const root = makeRepo({
      '.cursor/agents/docs-writer.md': CURSOR,
      '.codex/agents/migrator.toml': CODEX,
      '.github/agents/triage.agent.md': COPILOT,
      '.github/agents/README.md': '# Our agents\n\nSee the files here.\n',
    });
    const checkout = { name: 'engage', path: root };
    try {
      assert.deepEqual(syncRepoAgents([checkout]), [{ name: 'engage', total: 3, added: 3, updated: 0, removed: 0 }]);
      assert.equal(repoAgentsOutOfDate(checkout), false);
      assert.deepEqual(syncRepoAgents([checkout]), [{ name: 'engage', total: 3, added: 0, updated: 0, removed: 0 }]);

      const status = (id: string) => listRepoAgents(checkout).agents.find((a) => a.id === id)!.tools.map((t) => [t.toolId, t.status, t.file]);
      assert.deepEqual(status('migrator'), [
        ['claude', 'converted', '.claude/agents/migrator.md'],
        ['cursor', 'converted', '.claude/agents/migrator.md'],
        ['codex', 'native', '.codex/agents/migrator.toml'],
        ['copilot', 'converted', '.github/agents/migrator.agent.md'],
      ]);
      assert.deepEqual(status('docs-writer').slice(0, 2), [
        ['claude', 'converted', '.claude/agents/docs-writer.md'],
        ['cursor', 'native', '.cursor/agents/docs-writer.md'],
      ]);

      const claude = readFileSync(join(root, '.claude/agents/docs-writer.md'), 'utf8');
      assert.match(claude, /^disallowedTools: Write, Edit/m);
      assert.doesNotMatch(claude, /^model:/m);
      assert.match(readFileSync(join(root, '.codex/agents/docs-writer.toml'), 'utf8'), /^sandbox_mode = "read-only"$/m);
      assert.match(readFileSync(join(root, '.github/agents/docs-writer.agent.md'), 'utf8'), /^tools: \["read","search","web"\]$/m);
      assert.match(readFileSync(join(root, '.github/agents/migrator.agent.md'), 'utf8'), /^model: "gpt-5.5"$/m);
      assert.match(readFileSync(join(root, '.git/info/exclude'), 'utf8'), /^\.claude\/agents\/triage\.md$/m);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it("hires the first folder's agent and notes the others", () => {
    const root = makeRepo({
      '.claude/agents/reviewer.md': '---\ndescription: Claude one\n---\nReview.\n',
      '.codex/agents/reviewer.toml': 'description = "Codex one"\ndeveloper_instructions = "Review."',
    });
    const checkout = { name: 'engage', path: root };
    try {
      syncRepoAgents([checkout]);
      const [reviewer] = listRepoAgents(checkout).agents;
      assert.equal(reviewer!.description, 'Claude one');
      assert.deepEqual(reviewer!.alsoIn, ['.codex/agents/reviewer.toml']);
      assert.deepEqual(reviewer!.tools.find((t) => t.toolId === 'codex'), {
        toolId: 'codex', status: 'from_repo', file: '.codex/agents/reviewer.toml', skipped: [],
      });
      assert.equal(readFileSync(join(root, '.codex/agents/reviewer.toml'), 'utf8'), 'description = "Codex one"\ndeveloper_instructions = "Review."');
      assert.equal(repoAgentsOutOfDate(checkout), false);
      writeFileSync(join(root, '.codex/agents/reviewer.toml'), 'description = "Codex two"\ndeveloper_instructions = "Review."');
      assert.equal(repoAgentsOutOfDate(checkout), true);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('repo personas', () => {
  const defaults = { permission: 'standard' as const, model: null, effort: null };

  it("offers a library repo's agents, less the hidden ones, on the runner's nearest model", () => {
    const root = makeRepo({ '.claude/agents/terraform-reviewer.md': REVIEWER, '.claude/agents/api-engineer.md': ENGINEER });
    try {
      setLibraryRepos([root]);
      syncRepoAgents([{ name: 'engage', path: root }]);
      const personas = repoPersonas(defaults, CLAUDE_MODEL_MENU);
      const reviewer = personas.find((p) => p.title === 'Terraform Reviewer')!;
      assert.equal(reviewer.id, 'repo:engage/terraform-reviewer');
      assert.equal(reviewer.name, 'Terraform');
      assert.equal(reviewer.model, 'opus');
      assert.equal(reviewer.repoPath, root);

      setRepoAgentHidden('engage', 'terraform-reviewer', true);
      assert.ok(!repoPersonas(defaults, CLAUDE_MODEL_MENU).some((p) => p.id === reviewer.id));
      // Hidden from the Hire panel only: it can still be found, and copied.
      assert.ok(findRepoPersona(reviewer.id, defaults, CLAUDE_MODEL_MENU));

      setLibraryRepos([]);
      assert.deepEqual(repoPersonas(defaults, CLAUDE_MODEL_MENU), []);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('copies into a persona of its own with a name that does not clash', () => {
    const root = makeRepo({ '.claude/agents/api-engineer.md': ENGINEER });
    try {
      syncRepoAgents([{ name: 'engage', path: root }]);
      const found = findRepoPersona('repo:engage/api-engineer', defaults, CLAUDE_MODEL_MENU)!;
      const own = personaFromRepoAgent(found, [{ ...found, id: 'api-engineer' }]);
      assert.equal(own.name, 'Api Engineer 2');
      assert.equal(own.instructions, 'Build the API.');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('nearestModel', () => {
  const cursor: ModelMenu = {
    models: [
      { value: null, label: 'Default' },
      { value: 'gpt-5.4', label: 'GPT-5.4' },
      { value: 'claude-4.5-sonnet', label: 'Sonnet 4.5' },
      { value: 'claude-4.5-opus-high', label: 'Opus 4.5' },
    ],
    efforts: [],
  };

  it('finds the same model, then the same family, then the runner default', () => {
    assert.equal(nearestModel('sonnet', CLAUDE_MODEL_MENU), 'sonnet');
    // An older Opus lands on Opus 5.5, never on the newest Opus by itself (ASK-386).
    assert.equal(nearestModel('claude-opus-4-5-20251101', CLAUDE_MODEL_MENU), 'claude-opus-5-5');
    assert.equal(nearestModel('opus', CLAUDE_MODEL_MENU), 'opus');
    assert.equal(nearestModel('opus', cursor), 'claude-4.5-opus-high');
    assert.equal(nearestModel('gpt-5.4', cursor), 'gpt-5.4');
    assert.equal(nearestModel('haiku', cursor), null);
    assert.equal(nearestModel('inherit', cursor), null);
    assert.equal(nearestModel(null, cursor), null);
  });
});
