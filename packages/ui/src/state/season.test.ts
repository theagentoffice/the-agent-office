import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { SEASONS, activeSeason, dayKey, inWindow, lineFor, listedSeasons, nextSeason, seasonIconSender, seasonOn, shouldGreet, startsOn, type Season, type SeasonId } from './season.js';

const halloween = SEASONS.find((s) => s.id === 'halloween') as Season;
const seasonOf = (id: SeasonId): Season => SEASONS.find((s) => s.id === id) as Season;

/** A local date, which is what the window is read in. */
const on = (year: number, month: number, day: number): Date => new Date(year, month - 1, day, 12);

/** Every day of a year, at noon. */
function everyDayOf(year: number): Date[] {
  const days: Date[] = [];
  for (let d = on(year, 1, 1); d.getFullYear() === year; d = new Date(d.getFullYear(), d.getMonth(), d.getDate() + 1, 12)) days.push(d);
  return days;
}

describe('the Halloween window', () => {
  it('is on from the 10th of October to the 31st, both included', () => {
    assert.equal(inWindow(halloween, on(2026, 10, 10)), true);
    assert.equal(inWindow(halloween, on(2026, 10, 24)), true);
    assert.equal(inWindow(halloween, on(2026, 10, 31)), true);
  });

  it('is off either side of it, and switches itself off on the 1st of November', () => {
    assert.equal(inWindow(halloween, on(2026, 10, 9)), false);
    assert.equal(inWindow(halloween, on(2026, 11, 1)), false);
    assert.equal(inWindow(halloween, on(2026, 6, 15)), false);
    assert.equal(inWindow(halloween, on(2027, 1, 31)), false);
  });

  it('comes back the next year without anything being changed', () => {
    assert.equal(inWindow(halloween, on(2027, 10, 20)), true);
  });

  it('is the season the office finds on a day inside it', () => {
    assert.equal(seasonOn(on(2026, 10, 20))?.id, 'halloween');
    assert.equal(seasonOn(on(2026, 11, 3)), null);
  });
});

describe('the Thanksgiving window', () => {
  const thanksgiving = seasonOf('thanksgiving');

  it('is on from the 8th of November to the 28th, both included', () => {
    assert.equal(inWindow(thanksgiving, on(2026, 11, 7)), false);
    assert.equal(inWindow(thanksgiving, on(2026, 11, 8)), true);
    assert.equal(inWindow(thanksgiving, on(2026, 11, 28)), true);
    assert.equal(inWindow(thanksgiving, on(2026, 11, 29)), false);
  });

  it('always has the fourth Thursday of November in it, which is Thanksgiving', () => {
    for (let year = 2026; year <= 2035; year++) {
      const thursdays = everyDayOf(year).filter((d) => d.getMonth() === 10 && d.getDay() === 4);
      const day = thursdays[3] as Date;
      assert.ok(inWindow(thanksgiving, day), `Thanksgiving ${year} is the ${day.getDate()}th`);
    }
    assert.equal(seasonOn(on(2026, 11, 26))?.id, 'thanksgiving');
  });
});

describe('the Christmas window', () => {
  const christmas = seasonOf('christmas');

  it('is on from the 1st of December to Boxing Day, both included', () => {
    assert.equal(inWindow(christmas, on(2026, 11, 30)), false);
    assert.equal(inWindow(christmas, on(2026, 12, 1)), true);
    assert.equal(inWindow(christmas, on(2026, 12, 25)), true);
    assert.equal(inWindow(christmas, on(2026, 12, 26)), true);
    assert.equal(inWindow(christmas, on(2026, 12, 27)), false);
  });
});

describe('the New Year window', () => {
  const newyear = seasonOf('newyear');

  it('is on from the 27th of December over the turn of the year to the 2nd of January', () => {
    assert.equal(inWindow(newyear, on(2026, 12, 26)), false);
    assert.equal(inWindow(newyear, on(2026, 12, 27)), true);
    assert.equal(inWindow(newyear, on(2026, 12, 31)), true);
    assert.equal(inWindow(newyear, on(2027, 1, 1)), true);
    assert.equal(inWindow(newyear, on(2027, 1, 2)), true);
    assert.equal(inWindow(newyear, on(2027, 1, 3)), false);
  });

  it('is the season either side of midnight on New Year’s Eve, and Christmas gives way to it on the 27th', () => {
    assert.equal(seasonOn(on(2026, 12, 26))?.id, 'christmas');
    assert.equal(seasonOn(on(2026, 12, 27))?.id, 'newyear');
    assert.equal(seasonOn(new Date(2026, 11, 31, 23, 59))?.id, 'newyear');
    assert.equal(seasonOn(new Date(2027, 0, 1, 0, 0))?.id, 'newyear');
  });
});

describe('the seasons together', () => {
  it('never share a day, in an ordinary year or a leap year', () => {
    for (const year of [2026, 2028]) {
      for (const day of everyDayOf(year)) {
        const seasons = SEASONS.filter((s) => inWindow(s, day)).map((s) => s.id);
        assert.ok(seasons.length <= 1, `${dayKey(day)} is in ${seasons.join(' and ')}`);
      }
    }
  });

  it('are in the order they come round in', () => {
    assert.deepEqual(SEASONS.map((s) => s.id), ['halloween', 'thanksgiving', 'christmas', 'newyear']);
  });
});

describe('the seasons Settings lists', () => {
  const listed = (d: Date): string[] => listedSeasons(d).map((s) => s.id);

  it('are the one on now and the next to come', () => {
    assert.deepEqual(listed(on(2026, 11, 9)), ['thanksgiving', 'christmas']);
    assert.deepEqual(listed(on(2026, 12, 26)), ['christmas', 'newyear']);
    assert.deepEqual(listed(on(2026, 12, 27)), ['newyear', 'halloween']);
    assert.deepEqual(listed(on(2027, 1, 2)), ['newyear', 'halloween']);
    assert.deepEqual(listed(on(2026, 10, 31)), ['halloween', 'thanksgiving']);
  });

  it('are only the next to come between seasons', () => {
    assert.deepEqual(listed(on(2026, 11, 3)), ['thanksgiving']);
    assert.deepEqual(listed(on(2027, 1, 3)), ['halloween']);
    assert.deepEqual(listed(on(2027, 6, 15)), ['halloween']);
    assert.deepEqual(listed(on(2027, 10, 9)), ['halloween']);
  });

  it('give the next season as the one after the season on now, even on its first day', () => {
    assert.equal(nextSeason(on(2026, 11, 8)).id, 'christmas');
    assert.equal(nextSeason(on(2026, 12, 1)).id, 'newyear');
  });

  it('say when the next one starts, as its window does', () => {
    assert.deepEqual(SEASONS.map(startsOn), ['Oct 10', 'Nov 8', 'Dec 1', 'Dec 27']);
    for (const s of SEASONS) assert.ok(s.window.startsWith(`${startsOn(s)} – `), s.id);
  });
});

describe('a window that wraps the new year', () => {
  const winter: Season = {
    id: 'halloween',
    name: 'Winter',
    from: [12, 15],
    to: [1, 6],
    window: 'Dec 15 – Jan 6',
    description: '',
  };

  it('is on either side of the turn and off in between', () => {
    assert.equal(inWindow(winter, on(2026, 12, 15)), true);
    assert.equal(inWindow(winter, on(2026, 12, 31)), true);
    assert.equal(inWindow(winter, on(2027, 1, 6)), true);
    assert.equal(inWindow(winter, on(2027, 1, 7)), false);
    assert.equal(inWindow(winter, on(2026, 12, 14)), false);
  });
});

describe('the seasonal setting', () => {
  it('leaves the office undecorated when it is turned off, inside the window or not', () => {
    assert.equal(activeSeason(on(2026, 10, 20), false), null);
    assert.equal(activeSeason(on(2026, 10, 20), true)?.id, 'halloween');
  });

  it('decorates nothing out of season even when it is on', () => {
    assert.equal(activeSeason(on(2026, 11, 3), true), null);
  });

  it('is one setting for every season', () => {
    for (const d of [on(2026, 10, 20), on(2026, 11, 20), on(2026, 12, 20), on(2027, 1, 1)]) {
      assert.equal(activeSeason(d, false), null);
      assert.ok(activeSeason(d, true));
    }
  });
});

describe('the day a once-a-day greeting is kept under', () => {
  it('is the viewer’s own date, zero padded', () => {
    assert.equal(dayKey(on(2026, 10, 9)), '2026-10-09');
    assert.equal(dayKey(on(2026, 10, 31)), '2026-10-31');
  });
});

describe('a season’s line for the day', () => {
  const lines = ['one', 'two', 'three', 'four', 'five'];

  it('is one of its lines, the same one all day', () => {
    assert.ok(lines.includes(lineFor(lines, '2026-12-03')));
    assert.equal(lineFor(lines, '2026-12-03'), lineFor(lines, '2026-12-03'));
  });

  it('is not the same line every day', () => {
    const week = ['2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08'];
    assert.ok(new Set(week.map((d) => lineFor(lines, d))).size > 1);
  });

  it('is owed once a day, and not again until tomorrow', () => {
    assert.equal(shouldGreet(null, '2026-10-31'), true);
    assert.equal(shouldGreet('2026-10-30', '2026-10-31'), true);
    assert.equal(shouldGreet('2026-10-31', '2026-10-31'), false);
  });
});

describe("the desktop app's icon", () => {
  /** A desktop app that notes each season it is told. */
  function app(): { told: Array<SeasonId | null>; setSeasonIcon: (id: SeasonId | null) => Promise<void> } {
    const told: Array<SeasonId | null> = [];
    return { told, setSeasonIcon: async (id) => void told.push(id) };
  }

  it('is Christmas from the 1st of December to Boxing Day, both included', () => {
    for (const day of [1, 26]) {
      const a = app();
      seasonIconSender(a)?.(on(2026, 12, day), true);
      assert.deepEqual(a.told, ['christmas']);
    }
  });

  it('is not Christmas either side of it: none the day before, and the New Year, which has no icon of its own, the day after', () => {
    const before = app();
    seasonIconSender(before)?.(on(2026, 11, 30), true);
    assert.deepEqual(before.told, [null]);
    const after = app();
    seasonIconSender(after)?.(on(2026, 12, 27), true);
    assert.deepEqual(after.told, ['newyear']);
  });

  it('is none with seasons turned off, and Christmas again once they are on', () => {
    const a = app();
    const send = seasonIconSender(a);
    send?.(on(2026, 12, 7), false);
    send?.(on(2026, 12, 7), true);
    assert.deepEqual(a.told, [null, 'christmas']);
  });

  it('is told only when it changes, as when Christmas ends overnight', () => {
    const a = app();
    const send = seasonIconSender(a);
    send?.(on(2026, 12, 26), true);
    send?.(on(2026, 12, 26), true);
    send?.(on(2026, 12, 27), true);
    assert.deepEqual(a.told, ['christmas', 'newyear']);
  });

  it('is never asked for in the browser, or by an app without the call', () => {
    assert.equal(seasonIconSender(undefined), null);
    assert.equal(seasonIconSender({}), null);
  });

  it("keeps going when the app can't swap it", () => {
    const send = seasonIconSender({ setSeasonIcon: () => Promise.reject(new Error('No handler registered')) });
    assert.doesNotThrow(() => send?.(on(2026, 12, 7), true));
  });
});
