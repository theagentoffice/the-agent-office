import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { Onboarding, HintId } from '@shared';

/** Mock the shouldShowHint logic for testing. */
function shouldShowHint(onboarding: Pick<Onboarding, 'done' | 'skipped' | 'seenHints'>, hintId: HintId): boolean {
  // Don't show hints if still in onboarding (no quests completed)
  if (onboarding.done.length === 0 && onboarding.skipped.length === 0) {
    return false;
  }
  // Don't show if already seen
  return !onboarding.seenHints.includes(hintId);
}

describe('one-time hints', () => {
  it('does not show hints during onboarding (no quests done)', () => {
    const onboarding = { done: [], skipped: [], seenHints: [] };
    assert.equal(shouldShowHint(onboarding, 'at_mention'), false);
    assert.equal(shouldShowHint(onboarding, 'repo_agents'), false);
  });

  it('shows hints after at least one quest is done', () => {
    const onboarding = { done: ['power' as const], skipped: [], seenHints: [] };
    assert.equal(shouldShowHint(onboarding, 'at_mention'), true);
    assert.equal(shouldShowHint(onboarding, 'repo_agents'), true);
  });

  it('shows hints after quests are skipped', () => {
    const onboarding = { done: [], skipped: ['code' as const], seenHints: [] };
    assert.equal(shouldShowHint(onboarding, 'at_mention'), true);
  });

  it('does not show hints that have been seen', () => {
    const onboarding = { done: ['power' as const], skipped: [], seenHints: ['at_mention' as const] };
    assert.equal(shouldShowHint(onboarding, 'at_mention'), false);
    assert.equal(shouldShowHint(onboarding, 'repo_agents'), true);
  });

  it('handles multiple seen hints', () => {
    const onboarding = {
      done: ['power' as const],
      skipped: [],
      seenHints: ['at_mention' as const, 'repo_agents' as const],
    };
    assert.equal(shouldShowHint(onboarding, 'at_mention'), false);
    assert.equal(shouldShowHint(onboarding, 'repo_agents'), false);
    assert.equal(shouldShowHint(onboarding, 'first_reviewer'), true);
  });
});
