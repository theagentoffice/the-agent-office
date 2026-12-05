import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RepoChoice } from '@shared';
import { hireKind, NO_REPO, OTHER_REPO, pickedRepos, rememberedPick, repoPatch, startingPick, stillPicked, tickRepo, type RepoPick } from './repo-field.js';

const empty: RepoPick = { primary: null, extras: [], none: false, other: false };
const repos = [
  { path: '/code/api', name: 'api', isDefault: false },
  { path: '/code/sample-app', name: 'sample-app', isDefault: true },
  { path: '/code/jobs', name: 'jobs', isDefault: false },
] as RepoChoice[];

describe('repo picker ticks', () => {
  it('makes the first repo ticked the one worked in, and the rest read', () => {
    const pick = tickRepo(tickRepo(tickRepo(empty, '/code/sample-app', true), '/code/api', true), '/code/jobs', true);
    assert.deepEqual(pickedRepos(pick, ''), { primary: '/code/sample-app', extras: ['/code/api', '/code/jobs'] });
  });

  it('promotes the next repo when the one worked in is unticked', () => {
    const pick = tickRepo({ ...empty, primary: '/code/sample-app', extras: ['/code/api', '/code/jobs'] }, '/code/sample-app', false);
    assert.deepEqual(pickedRepos(pick, ''), { primary: '/code/api', extras: ['/code/jobs'] });
  });

  it('drops a read repo without touching the one worked in', () => {
    const pick = tickRepo({ ...empty, primary: '/code/sample-app', extras: ['/code/api'] }, '/code/api', false);
    assert.deepEqual(pickedRepos(pick, ''), { primary: '/code/sample-app', extras: [] });
  });

  it('unticks every repo for "no repo", and "no repo" for a repo', () => {
    const none = tickRepo({ ...empty, primary: '/code/sample-app', extras: ['/code/api'], other: true }, NO_REPO, true);
    assert.deepEqual(none, { ...empty, none: true });
    assert.deepEqual(pickedRepos(none, '~/code/typed'), { primary: null, extras: [] });

    const back = tickRepo(none, '/code/api', true);
    assert.equal(back.none, false);
    assert.deepEqual(pickedRepos(back, ''), { primary: '/code/api', extras: [] });
    assert.equal(tickRepo(none, OTHER_REPO, true).none, false);
  });

  it('works in a typed path, reading the ticked repos beside it', () => {
    const pick = tickRepo({ ...empty, primary: '/code/sample-app', extras: ['/code/api'] }, OTHER_REPO, true);
    assert.deepEqual(pickedRepos(pick, '  ~/code/mine '), { primary: '~/code/mine', extras: ['/code/sample-app', '/code/api'] });
    // Nothing typed yet: the ticked repos stand.
    assert.deepEqual(pickedRepos(pick, ''), { primary: '/code/sample-app', extras: ['/code/api'] });
  });
});

describe('repo picker start', () => {
  it('ticks the default repo', () => {
    assert.equal(startingPick(repos, null, false).primary, '/code/sample-app');
  });

  it("ticks a ticket's own repo over the default", () => {
    assert.equal(startingPick(repos, '/code/jobs', false).primary, '/code/jobs');
  });

  it('ticks nothing when a repo must be chosen', () => {
    assert.equal(startingPick(repos, null, true).primary, null);
  });

  it('falls back to the first repo with no default', () => {
    assert.equal(startingPick(repos.map((r) => ({ ...r, isDefault: false })), null, false).primary, '/code/api');
  });
});

describe('repo picker hire kind', () => {
  it('works in the repo picked', () => {
    assert.equal(hireKind({ ...empty, primary: '/code/api' }, '/code/api'), 'ask');
  });

  it('researches only when "no repo" is ticked on purpose', () => {
    assert.equal(hireKind(tickRepo(empty, NO_REPO, true), null), 'research');
  });

  it('hires nothing when every repo is unticked', () => {
    const pick = tickRepo({ ...empty, primary: '/code/api' }, '/code/api', false);
    assert.equal(hireKind(pick, pickedRepos(pick, '').primary), null);
  });

  it('hires nothing for "another repo" with no path typed', () => {
    const pick = tickRepo(empty, OTHER_REPO, true);
    assert.equal(hireKind(pick, pickedRepos(pick, '  ').primary), null);
  });
});

describe('the repo a space remembers', () => {
  it('starts the picker on the repo last hired in, with the ones read beside it', () => {
    assert.deepEqual(rememberedPick(repos, { repo: '/code/jobs', extraRepos: ['/code/api'] }), { primary: '/code/jobs', extras: ['/code/api'], none: false, other: false });
  });

  it('leaves the default for a space with none, or a repo no longer on this Mac, and drops read-beside repos that are gone', () => {
    assert.equal(rememberedPick(repos, {}), null);
    assert.equal(rememberedPick(repos, { repo: '/code/gone', extraRepos: ['/code/api'] }), null);
    assert.deepEqual(rememberedPick(repos, { repo: '/code/api', extraRepos: ['/code/gone', '/code/api'] })?.extras, []);
  });

  it('is saved from what is ticked, and not from "no repo" or nothing ticked', () => {
    assert.deepEqual(repoPatch({ primary: '/code/api', extras: ['/code/jobs'], none: false, other: false }), { repo: '/code/api', extraRepos: ['/code/jobs'] });
    assert.deepEqual(repoPatch({ primary: '/code/api', extras: [], none: false, other: true }), { repo: '/code/api', extraRepos: null });
    assert.equal(repoPatch({ ...empty, none: true }), null);
    assert.equal(repoPatch(empty), null);
  });
});

describe('a ticket card’s earlier repo pick', () => {
  const jobs = { pick: { primary: '/code/jobs', extras: [], none: false, other: false }, typed: '' };

  it('stays while it is still the space’s repo', () => {
    assert.equal(stillPicked(jobs, { repo: '/code/jobs' }), jobs);
  });

  it('gives way once the space’s repo has changed elsewhere, so hiring does not write the old one back', () => {
    assert.equal(stillPicked(jobs, { repo: '/code/lib' }), undefined);
    assert.equal(stillPicked(undefined, { repo: '/code/lib' }), undefined);
  });

  it('keeps every repo unticked, which has nothing to write back, rather than snapping back to the space’s', () => {
    const unticked = { pick: empty, typed: '' };
    assert.equal(stillPicked(unticked, { repo: '/code/lib' }), unticked);
  });

  it('keeps a path still being typed', () => {
    const typing = { pick: { ...empty, other: true }, typed: '~/code/new' };
    assert.equal(stillPicked(typing, { repo: '/code/lib' }), typing);
  });

  it('gives way with "Another repo" ticked but nothing typed', () => {
    const blank = { pick: { primary: '/code/jobs', extras: [], none: false, other: true }, typed: '  ' };
    assert.equal(stillPicked(blank, { repo: '/code/lib' }), undefined);
    assert.equal(stillPicked(blank, { repo: '/code/jobs' }), blank);
  });

  it('gives way once the repos read beside it have changed, though the repo is the same', () => {
    const withLib = { pick: { primary: '/code/app', extras: ['/code/lib'], none: false, other: false }, typed: '' };
    assert.equal(stillPicked(withLib, { repo: '/code/app' }), undefined);
    assert.equal(stillPicked(withLib, { repo: '/code/app', extraRepos: ['/code/jobs'] }), undefined);
    assert.equal(stillPicked(withLib, { repo: '/code/app', extraRepos: ['/code/lib'] }), withLib);
    assert.equal(stillPicked(jobs, { repo: '/code/jobs', extraRepos: [] }), jobs);
  });
});
