import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, it } from 'node:test';
import { alwaysSkillsBrief } from '../brief.js';
import { BUILTIN_SKILL_IDS, builtinSkillBody, builtinSkillDir, loadBuiltinSkill, selfReviewBrief } from './index.js';

const server = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

describe('built-in skills', () => {
  it('each load, with a name and a description', () => {
    for (const id of BUILTIN_SKILL_IDS) {
      const skill = loadBuiltinSkill(id);
      assert.ok(skill, id);
      assert.ok(skill.name, id);
      assert.ok(skill.description, id);
    }
  });

  it('put the self-review checklist in every worker brief', () => {
    const brief = selfReviewBrief();
    assert.match(brief, /## Before you finish/);
    assert.ok(brief.includes(`(in full at ${join(builtinSkillDir('self-review'), 'SKILL.md')})`));
    assert.match(brief, /Check every caller/);
    assert.match(brief, /concrete failing case/);
    assert.match(brief, /at most 3 lessons about this repo with `remember` \(`recall` first, `update_id`/);
    assert.match(brief, /`Not checked:` line/);
    assert.match(alwaysSkillsBrief(null, null), /## Before you finish/);
  });

  // Issues #510 and #513: correctness and callers over lint, capped lessons.
  it('keep self-review short and about correctness', () => {
    const body = builtinSkillBody('self-review');
    assert.ok(body.split('\n').length < 60, `${body.split('\n').length} lines`);
    assert.match(body, /search for every\ncaller/);
    assert.match(body, /name the input or situation/);
    assert.match(body, /`\[diagnose\]`/);
    assert.match(body, /at most 3 lessons/);
    assert.match(body, /`update_id`/);
    assert.match(body, /goes in the summary, not in memory/);
    assert.match(body, /^Not checked:/m);
    assert.doesNotMatch(body, /whitespace|sorted|unused/i);
  });

  // Issue #514: a bug's worker is pointed at diagnose in one line; nobody gets its body.
  it('point a worker at diagnose in one line, without its body', () => {
    const body = builtinSkillBody('diagnose');
    assert.match(body, /^# Diagnose/);
    for (const step of ['Reproduce first', 'Shrink it', 'Several theories', 'Tag debug output', 'Fix, then prove it', 'If you cannot reproduce it', 'Name the cause']) {
      assert.match(body, new RegExp(`## \\d\\. ${step}`), step);
    }
    assert.match(body, /`\[diagnose\]`/);
    assert.match(body, /request_user_input/);

    const brief = alwaysSkillsBrief(null, null);
    const path = join(builtinSkillDir('diagnose'), 'SKILL.md');
    assert.equal(brief.split('\n').filter((line) => /diagnose/i.test(line)).length, 1);
    assert.ok(brief.includes(`For a bug or a failing test, read the diagnose skill at ${path} first.`));
    assert.ok(existsSync(path));
    assert.doesNotMatch(brief, /Reproduce first/);
    assert.doesNotMatch(alwaysSkillsBrief(null, null, false), /diagnose/);
  });

  // The designer skill is only for a worker generating an office (issue #157).
  it('keep the office designer out of ordinary worker briefs', () => {
    const body = builtinSkillBody('office-designer');
    assert.match(body, /^# Office designer/);
    assert.match(body, /Re-check the limits/);
    assert.doesNotMatch(body, /^---/m);
    const ordinary = alwaysSkillsBrief(null, null);
    assert.doesNotMatch(ordinary, /office-designer|Office designer|office\.json/);
    assert.ok(existsSync(join(builtinSkillDir('office-designer'), 'example.json')));
  });

  // They are read from disk next to the compiled code, which tsc does not copy.
  it('ship with the build', () => {
    const build = JSON.parse(readFileSync(join(server, 'package.json'), 'utf8')).scripts.build as string;
    assert.match(build, /node scripts\/copy-assets\.mjs/);

    const dist = mkdtempSync(join(tmpdir(), 'ao-dist-'));
    try {
      execFileSync(process.execPath, [join(server, 'scripts', 'copy-assets.mjs'), dist]);
      for (const id of BUILTIN_SKILL_IDS) {
        const shipped = join(dist, 'skills', 'builtin', id, 'SKILL.md');
        assert.equal(
          readFileSync(shipped, 'utf8'),
          readFileSync(join(server, 'src', 'skills', 'builtin', id, 'SKILL.md'), 'utf8'),
          id,
        );
      }
      assert.equal(existsSync(join(dist, 'skills', 'builtin', 'index.ts')), false);
    } finally {
      rmSync(dist, { recursive: true, force: true });
    }
  });
});
