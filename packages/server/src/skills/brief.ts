/**
 * What a worker's brief says about the skills marked "Always for workers",
 * and a reviewer's about its repo's review skill.
 */

import { existsSync } from 'node:fs';
import { join, relative } from 'node:path';
import { alwaysSkillsFor, skillsFor, type RepoCheckout } from './sync.js';
import { selfReviewBrief } from './builtin/index.js';
import type { Skill } from './types.js';

/** Where a worker reads a skill's SKILL.md: a committed one in its own checkout, a library one in the library. */
function skillFile(skill: Skill, repo: RepoCheckout | null, workdir: string | null): string {
  return skill.fromRepo && repo
    ? join(workdir ?? repo.path, relative(repo.path, skill.path), 'SKILL.md')
    : join(skill.path, 'SKILL.md');
}

/**
 * The brief's section naming the skills to use on every task, or '' when none
 * are marked. `workdir` is where the worker reads the repo: its worktree once
 * it has one, else the checkout. A skill committed in the repo is pointed at
 * there; a library skill at its folder in the library. Pam, who hands work
 * on, gets the skills without the self-review checklist.
 */
export function alwaysSkillsBrief(repo: RepoCheckout | null, workdir: string | null, withSelfReview = true): string {
  const skills = alwaysSkillsFor(repo);
  const selfReview = withSelfReview ? selfReviewBrief() : '';
  const parts: string[] = [];

  if (skills.length) {
    const lines = skills.map((skill) => {
      const where = skillFile(skill, repo, workdir);
      const about = skill.description.replace(/\s+/g, ' ').trim();
      return `- \`${skill.id}\`${about ? `: ${about}` : ''} (${where})`;
    });
    parts.push([
      '## Skills for every task',
      '',
      'Use these skills on this task. Load each one with your skill tool before you start, or read its SKILL.md at the path shown.',
      '',
      ...lines,
    ].join('\n'));
  }

  // Always include self-review for workers (not for reviewers or Pam)
  if (selfReview) {
    parts.push(selfReview);
  }

  return parts.join('\n\n');
}

/**
 * The skill a repo's reviewer follows (issue #36), with its SKILL.md as the
 * reviewer finds it in `workdir`, the worktree it shares with the worker.
 * Null when the skill is gone, or not in that checkout.
 */
export function reviewSkill(repo: RepoCheckout, workdir: string | null, id: string): { skill: Skill; file: string } | null {
  const skill = skillsFor(repo).find((s) => s.id === id);
  if (!skill) return null;
  const file = skillFile(skill, repo, workdir);
  return existsSync(file) ? { skill, file } : null;
}

/** The reviewer brief's section for a repo's review skill, read at `file`. */
export function reviewGuideBrief(file: string): string {
  return [
    '## Review guide',
    '',
    `Follow the skill at \`${file}\` for this review. Report what it flags as findings, and its required checks as lines in the requirements checklist.`,
  ].join('\n');
}
