import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { OfficeBrief } from '../protocol.js';
import { designerBrief } from './brief.js';

const brief: OfficeBrief = {
  prompt: 'A pirate ship below deck',
  details: { theme: 'Pirates', scene: '', people: '', decor: '', notes: '', style: 'playful' },
};

describe('designerBrief', () => {
  it('tells the designer not to run commands, which would stop it on a permission nobody answers', () => {
    const text = designerBrief({ brief, workdir: '/tmp/designer' });
    assert.match(text, /Do not run scripts or shell commands/);
    assert.match(text, /Write \/tmp\/designer\/office\.json \(and nothing else\)/);
  });
});
