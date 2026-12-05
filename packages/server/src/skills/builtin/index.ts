/**
 * Built-in skills that ship with The Agent Office.
 *
 * They live in the server package and never go through the Skills Library:
 * nothing here is synced or linked into ~/.claude. Each is put into a brief
 * by the code that needs it, not by listing them: `self-review` goes into
 * every worker's brief (see `selfReviewBrief`), with a one-line pointer to
 * `diagnose` for bugs (issue #514), and `office-designer` only into the brief
 * of a worker generating an office (issue #157).
 */

import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Skill, SkillFrontmatter } from '../types.js';
import { parseFrontmatter } from '../library.js';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** IDs of all built-in skills. */
export const BUILTIN_SKILL_IDS = ['self-review', 'diagnose', 'office-designer'] as const;
export type BuiltinSkillId = (typeof BUILTIN_SKILL_IDS)[number];

/** The folder a built-in skill's files are read from: beside this module in src, or in dist once built. */
export function builtinSkillDir(id: BuiltinSkillId): string {
  return join(__dirname, id);
}

/** A built-in skill's SKILL.md without its front matter, for putting straight into a brief. */
export function builtinSkillBody(id: BuiltinSkillId): string {
  const content = readFileSync(join(builtinSkillDir(id), 'SKILL.md'), 'utf8');
  return parseFrontmatter(content).body.trim();
}

/** Loads a built-in skill by ID. */
export function loadBuiltinSkill(id: BuiltinSkillId): Skill | null {
  const skillPath = builtinSkillDir(id);
  const skillMdPath = join(skillPath, 'SKILL.md');

  if (!existsSync(skillMdPath)) {
    console.error(`[builtin-skills] Missing ${id}/SKILL.md`);
    return null;
  }

  try {
    const content = readFileSync(skillMdPath, 'utf8');
    const { frontmatter, body } = parseFrontmatter(content);

    return {
      id,
      name: frontmatter.name,
      description: frontmatter.description,
      scope: 'global',
      repo: null,
      path: skillPath,
      content,
      frontmatter,
      files: [],
      fromRepo: false,
      // Built-in skills are always required
      required: true,
      onlyWhenAsked: false,
      modifiedAt: new Date().toISOString(),
    };
  } catch (err) {
    console.error(`[builtin-skills] Failed to load ${id}:`, (err as Error).message);
    return null;
  }
}

/** Returns all built-in skills. */
export function listBuiltinSkills(): Skill[] {
  return BUILTIN_SKILL_IDS.map(loadBuiltinSkill).filter((s): s is Skill => s !== null);
}

/** Returns the self-review skill. */
export function getSelfReviewSkill(): Skill | null {
  return loadBuiltinSkill('self-review');
}

/**
 * The self-review brief section, instructing the worker to run the skill
 * before finishing, with the line pointing a bug at `diagnose`. Returns empty
 * string if the skill can't be loaded.
 */
export function selfReviewBrief(): string {
  const skill = getSelfReviewSkill();
  if (!skill) return '';

  return [
    `For a bug or a failing test, read the diagnose skill at ${join(builtinSkillDir('diagnose'), 'SKILL.md')} first.`,
    '',
    '## Before you finish',
    '',
    `Run through the self-review checklist (in full at ${join(skill.path, 'SKILL.md')}):`,
    '',
    '1. Re-read your diff and remove any leftover debug code',
    '2. Check every caller of a signature or behavior you changed',
    '3. Verify tests were added or updated for your changes',
    '4. Name a concrete failing case for each concern, or drop it',
    '5. Save at most 3 lessons about this repo with `remember` (`recall` first, `update_id` over duplicates)',
    '6. Write a summary of what changed, what was tested, and anything you\'re unsure about, ending with a `Not checked:` line',
    '',
    'Include the summary in your final message.',
  ].join('\n');
}
