import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { assessRisk, matchesPattern, parsePolicy, POLICY_FILE, type ChangedFile } from './risk.js';

const POLICY = parsePolicy(`# Approval policy

Some words about it, mentioning \`code\` that is not a pattern.

## Never auto-merge

- \`supabase/migrations/\` (the database)
- \`packages/relay/\`

## High risk

- \`*auth*\`
- \`legal.ts\`
* \`packages/server/src/http/**\`

## Size

Low risk is at most 200 changed lines.
`);

const files = (...entries: Array<[string, number]>): ChangedFile[] => entries.map(([path, lines]) => ({ path, lines }));

describe('parsePolicy', () => {
  it('reads the patterns under each heading and the size', () => {
    assert.deepEqual(POLICY, {
      never: ['supabase/migrations/', 'packages/relay/'],
      high: ['*auth*', 'legal.ts', 'packages/server/src/http/**'],
      maxLines: 200,
    });
  });

  it('keeps 300 lines when the policy says no size, and has no patterns when it has no lists', () => {
    assert.deepEqual(parsePolicy('# Rules\n\nBe careful.\n'), { never: [], high: [], maxLines: 300 });
  });

  it("reads this repo's own policy", () => {
    const policy = parsePolicy(readFileSync(new URL(`../../../../${POLICY_FILE}`, import.meta.url), 'utf8'));
    assert.ok(policy.never.includes('.github/'));
    assert.ok(policy.never.includes('packages/desktop/scripts/'));
    assert.ok(policy.high.includes('legal.ts'));
  });
});

describe('matchesPattern', () => {
  it('takes a trailing slash as a folder, no slash as a file name anywhere, and globs', () => {
    assert.ok(matchesPattern('packages/relay/', 'packages/relay/src/index.ts'));
    assert.ok(!matchesPattern('packages/relay/', 'packages/relay-old/index.ts'));
    assert.ok(matchesPattern('legal.ts', 'packages/site/build/legal.ts'));
    assert.ok(!matchesPattern('legal.ts', 'packages/site/build/illegal.ts'));
    assert.ok(matchesPattern('*auth*', 'packages/server/src/automation/authority.ts'));
    assert.ok(matchesPattern('packages/server/src/http/**', 'packages/server/src/http/routes/a.ts'));
    assert.ok(!matchesPattern('packages/*/a.ts', 'packages/x/y/a.ts'));
  });
});

describe('assessRisk', () => {
  it('calls docs and copy low risk, and says why', () => {
    assert.deepEqual(assessRisk(POLICY, files(['README.md', 12], ['docs/setup.md', 3])), { level: 'low', reasons: ['2 files, 15 lines, no code'] });
  });

  it('calls a small code change with its test low risk', () => {
    assert.deepEqual(assessRisk(POLICY, files(['packages/ui/src/cards.ts', 20], ['packages/ui/src/cards.test.ts', 30])), {
      level: 'low',
      reasons: ['2 files, 50 lines, with tests'],
    });
  });

  it('never merges a migration, a relay change or a change to the policy itself, whatever else it is', () => {
    for (const path of ['supabase/migrations/20261126120000_x.sql', 'packages/relay/src/index.ts', POLICY_FILE]) {
      const risk = assessRisk(POLICY, files(['README.md', 1], [path, 1]));
      assert.equal(risk.level, 'never', path);
      assert.match(risk.reasons[0]!, new RegExp(`${path.replace(/\./g, '\\.')}, which is never merged without a person`));
    }
  });

  it('gives every reason a change is high risk', () => {
    const risk = assessRisk(POLICY, files(['packages/site/build/legal.ts', 150], ['packages/ui/src/oauth.ts', 100]));
    assert.deepEqual(risk, {
      level: 'high',
      reasons: [
        'it changes packages/site/build/legal.ts, packages/ui/src/oauth.ts, which is high risk',
        '250 lines changed, over the 200 for low risk',
        'code changed in packages/site, packages/ui with no test changed there',
      ],
    });
  });

  it('counts e2e and tests folders as tests, and names only three files', () => {
    assert.equal(assessRisk(POLICY, files(['packages/site/src/a.ts', 5], ['packages/site/e2e/a.spec.ts', 5])).level, 'low');
    const risk = assessRisk(POLICY, files(['a/auth1.ts', 1], ['a/auth2.ts', 1], ['a/auth3.ts', 1], ['a/auth4.ts', 1], ['a/auth.test.ts', 1]));
    assert.equal(risk.reasons[0], 'it changes a/auth1.ts, a/auth2.ts, a/auth3.ts and 2 more, which is high risk');
  });

  it("counts a test only for code in its own package, and the rest of the repo as one", () => {
    const risk = assessRisk(POLICY, files(['packages/server/src/agents/manager.ts', 10], ['packages/ui/src/cards.test.ts', 10]));
    assert.deepEqual(risk.reasons, ['code changed in packages/server with no test changed there']);
    assert.equal(assessRisk(POLICY, files(['src/login.ts', 5], ['test/login.test.ts', 5])).level, 'low');
    assert.deepEqual(assessRisk(POLICY, files(['src/login.ts', 5])).reasons, ['code changed with no test changed']);
  });

  it('needs a person when no changed files were found', () => {
    assert.deepEqual(assessRisk(POLICY, []), { level: 'high', reasons: ['no changed files were found'] });
  });
});
