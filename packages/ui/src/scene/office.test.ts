import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { BUBBLE_COLLAPSE_SECONDS, BUBBLE_VISIBLE_SECONDS, bubbleIsCollapsed, bubbleIsVisible,bubbleText, cheersAgain, drawableSize, floorChange, homeDeskIndex, seasonFor, showsWorking, standingSlot } from './office.js';

describe('the size the office is drawn at', () => {
  it('is the stage’s own size while it is shown', () => {
    assert.deepEqual(drawableSize({ clientWidth: 1280, clientHeight: 657 }), { width: 1280, height: 657 });
  });

  it('is left alone while the stage is hidden behind Cards and measures nothing', () => {
    assert.equal(drawableSize({ clientWidth: 0, clientHeight: 0 }), null);
    assert.equal(drawableSize({ clientWidth: 1280, clientHeight: 0 }), null);
  });
});

describe('the desk a worker belongs at', () => {
  const ada = { id: 'a-ada', deskIndex: 4 };

  it('is its own', () => {
    assert.equal(homeDeskIndex(ada, [ada]), 4);
  });

  it('is the reviewed worker’s for a reviewer, who has none', () => {
    assert.equal(homeDeskIndex({ deskIndex: -1, reviewingId: 'a-ada' }, [ada]), 4);
  });

  it('is nowhere for a reviewer whose worker has left', () => {
    assert.equal(homeDeskIndex({ deskIndex: -1, reviewingId: 'a-gone' }, [ada]), null);
  });

  it('is the lead’s for a helper, who has none', () => {
    assert.equal(homeDeskIndex({ deskIndex: -1, helpingId: 'a-ada' }, [ada]), 4);
    assert.equal(homeDeskIndex({ deskIndex: -1, helpingId: 'a-gone' }, [ada]), null);
  });
});

describe('where a reviewer or helper stands at the desk', () => {
  const rex = { id: 'r-rex', reviewingId: 'a-ada' };
  const hal = { id: 'h-hal', helpingId: 'a-ada' };
  const ivy = { id: 'h-ivy', helpingId: 'a-ada' };
  const kit = { id: 'h-kit', helpingId: 'a-ada' };
  const bo = { id: 'h-bo', helpingId: 'a-bob' };
  const everyone = [rex, hal, bo, ivy, kit];

  it('keeps the reviewer’s spot, and gives helpers the next ones in the order they were hired', () => {
    assert.deepEqual([rex, hal, ivy, kit].map((a) => standingSlot(a, everyone)), [0, 1, 2, 3]);
  });

  it('counts only the helpers of the same lead', () => {
    assert.equal(standingSlot(bo, everyone), 1);
  });

  it('closes up when an earlier helper goes home', () => {
    assert.equal(standingSlot(ivy, [rex, ivy, kit]), 1);
  });
});

describe('a working helper’s bubble', () => {
  it('stays up while it works, as it has no screen of its own', () => {
    assert.equal(showsWorking(true, 'working'), true);
    assert.equal(showsWorking(true, 'idle'), false);
    assert.equal(showsWorking(false, 'working'), false);
  });
});

describe('a switch to another space', () => {
  const floor = [{ id: 'pam', builtInPam: true }, { id: 'a-ada', builtInPam: false }, { id: 'r-lu', builtInPam: false }];

  it('takes everyone but Pam off on the spot and seats the new crew, so nobody walks out of the door', () => {
    assert.deepEqual(floorChange(floor, true, false), { drop: ['a-ada', 'r-lu'], seated: true });
  });

  it('is not a hire or a firing: then nobody is taken off, and a newcomer walks in', () => {
    assert.deepEqual(floorChange(floor, false, false), { drop: [], seated: false });
    assert.deepEqual(floorChange([], false, true), { drop: [], seated: true });
  });
});

describe('the season a room is dressed in', () => {
  const at = (year: number, month: number, day: number, hour = 12): Date => new Date(year, month - 1, day, hour);

  it('is Christmas on Boxing Day and the New Year the day after, so the room changes at midnight', () => {
    assert.equal(seasonFor(at(2026, 12, 26, 23), false, true), 'christmas');
    assert.equal(seasonFor(at(2026, 12, 27, 0), false, true), 'newyear');
    assert.equal(seasonFor(at(2027, 1, 1, 0), false, true), 'newyear');
    assert.equal(seasonFor(at(2027, 1, 3, 0), false, true), null);
  });

  it('is each season in its window', () => {
    assert.equal(seasonFor(at(2026, 10, 20), false, true), 'halloween');
    assert.equal(seasonFor(at(2026, 11, 26), false, true), 'thanksgiving');
    assert.equal(seasonFor(at(2026, 12, 25), false, true), 'christmas');
  });

  it('is none in a generated office, which only its manifest dresses', () => {
    for (const d of [at(2026, 10, 20), at(2026, 11, 26), at(2026, 12, 26), at(2026, 12, 27)]) assert.equal(seasonFor(d, true, true), null);
  });

  it('is none with seasons turned off in Settings', () => {
    assert.equal(seasonFor(at(2026, 12, 25), false, false), null);
  });
});

describe('a room built again while Pam greets the day', () => {
  it('throws the day’s big moment again, which clearing the old room took with it', () => {
    // The office is built again moments after opening, once the repos load.
    assert.equal(cheersAgain({ until: 12 }, 1.5), true);
  });

  it('does not throw it again once she has had her say, or on a day she has not greeted', () => {
    assert.equal(cheersAgain({ until: 12 }, 12), false);
    assert.equal(cheersAgain(null, 1.5), false);
  });
});

describe('office bubble visibility', () => {
  it('lets an ordinary update disappear after its display window', () => {
    assert.equal(bubbleIsVisible('working', 10, 10 + BUBBLE_VISIBLE_SECONDS - 0.01), true);
    assert.equal(bubbleIsVisible('working', 10, 10 + BUBBLE_VISIBLE_SECONDS), false);
  });

  it('restores an expired bubble while its worker is hovered', () => {
    assert.equal(bubbleIsVisible('idle', 0, BUBBLE_VISIBLE_SECONDS + 20), false);
    assert.equal(bubbleIsVisible('idle', 0, BUBBLE_VISIBLE_SECONDS + 20, true), true);
  });

  it('gives a later activity, such as a coffee break, a fresh window', () => {
    const laterActivityAt = BUBBLE_VISIBLE_SECONDS + 20;
    assert.equal(bubbleIsVisible('idle', laterActivityAt, laterActivityAt + 1), true);
    assert.equal(bubbleIsVisible('idle', laterActivityAt, laterActivityAt + BUBBLE_VISIBLE_SECONDS), false);
  });

  it('keeps every actionable status visible', () => {
    for (const status of ['needs_you', 'review', 'error'] as const) {
      assert.equal(bubbleIsVisible(status, 0, BUBBLE_VISIBLE_SECONDS * 100), true, status);
    }
  });
});

describe('office bubble shrinking', () => {
  it('shrinks a PR-ready or error bubble to its icon once it has been up a while', () => {
    for (const status of ['review', 'error'] as const) {
      assert.equal(bubbleIsCollapsed(status, 10, 10 + BUBBLE_COLLAPSE_SECONDS - 0.01), false, status);
      assert.equal(bubbleIsCollapsed(status, 10, 10 + BUBBLE_COLLAPSE_SECONDS), true, status);
    }
  });

  it('never shrinks a request for the user or ordinary work', () => {
    for (const status of ['needs_you', 'working', 'idle'] as const) {
      assert.equal(bubbleIsCollapsed(status, 0, BUBBLE_COLLAPSE_SECONDS * 10), false, status);
    }
  });

  it('opens again while hovered or selected', () => {
    assert.equal(bubbleIsCollapsed('review', 0, BUBBLE_COLLAPSE_SECONDS * 2, true), false);
    assert.equal(bubbleIsCollapsed('error', 0, BUBBLE_COLLAPSE_SECONDS * 2, false, true), false);
  });

  it('starts the wait again for a new moment', () => {
    const newMomentAt = BUBBLE_COLLAPSE_SECONDS + 20;
    assert.equal(bubbleIsCollapsed('review', newMomentAt, newMomentAt + 1), false);
    assert.equal(bubbleIsCollapsed('review', newMomentAt, newMomentAt + BUBBLE_COLLAPSE_SECONDS), true);
  });
});

describe('office bubble text', () => {
  it('shows an idle worker playing instead of their last message', () => {
    assert.equal(bubbleText('idle', false, 'game', 'I finished that change.', 'Waiting', 'Idle'), 'Playing Bug Blaster');
  });

  it('restores the last message when the idle worker sits at their desk', () => {
    assert.equal(bubbleText('idle', true, 'desk', 'I finished that change.', 'Waiting', 'Idle'), 'I finished that change.');
  });

  it("keeps Pam's note up over her last message until her chat is opened (issue #602)", () => {
    assert.equal(bubbleText('idle', true, 'desk', "Hi, I'm Pam, the office secretary.", 'Left you a note', 'Idle'), 'Left you a note');
  });
});
