import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { validateReferral } from './referral.js';

describe('referral onboarding answer', () => {
  it('accepts every preset without storing stray free text', () => {
    for (const source of ['friend_colleague', 'social_media', 'news_article', 'google', 'claude', 'chatgpt']) {
      assert.deepEqual(validateReferral(source, 'ignored'), {
        valid: true,
        answer: { source, otherText: null },
      });
    }
  });

  it('requires and trims an Other answer', () => {
    assert.deepEqual(validateReferral('other', '  Podcast  '), {
      valid: true,
      answer: { source: 'other', otherText: 'Podcast' },
    });
    assert.deepEqual(validateReferral('other', '   '), {
      valid: false,
      message: 'Tell us where you heard about us.',
    });
  });

  it('rejects missing, unknown, and overlong answers', () => {
    assert.equal(validateReferral('', '').valid, false);
    assert.equal(validateReferral('billboard', '').valid, false);
    assert.equal(validateReferral('other', 'x'.repeat(201)).valid, false);
  });
});
