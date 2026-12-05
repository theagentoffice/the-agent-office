import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { canShareSkill, skillSharePayload } from './library.js';

const skill = {
  id: 'code-review',
  name: 'Code review',
  description: 'Reviews a diff',
  files: ['checklist.md'],
};

describe('sharing a skill', () => {
  it('sends its id, name, description, instructions and file names', () => {
    assert.deepEqual(skillSharePayload(skill, '# Review\nLook closely.'), {
      type: 'skill',
      skill: {
        id: 'code-review',
        name: 'Code review',
        description: 'Reviews a diff',
        instructions: '# Review\nLook closely.',
        files: ['checklist.md'],
      },
    });
  });

  it('sends empty instructions when the skill has none', () => {
    assert.equal(skillSharePayload(skill, null).skill.instructions, '');
  });

  it('is offered for library skills but not for skills from a repo', () => {
    assert.equal(canShareSkill({ fromRepo: false }), true);
    assert.equal(canShareSkill({ fromRepo: true }), false);
  });
});
