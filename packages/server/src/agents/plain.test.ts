import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { fileName, plainStep, shellSentence } from './plain.js';

const shell = (command: string) => plainStep('execute', { command });

describe('Plain mode', () => {
  it('says what a shell line does, from the commands the workers actually ran', () => {
    assert.equal(
      shell(`sed -i '/\\[AnalyticNames.twitterShares\\]: {},/d' apps/api/src/app/get-chart-data/get-chart-data.service.spec.ts && grep -rn "REDDIT_SHARES\\|getTwitterSharesObject" apps/api/src | grep -v spec | head`),
      'Removing a line from the chart data logic tests, then searching the API for "reddit shares" and "twitter shares object"',
    );
    assert.equal(shell('pnpm install --frozen-lockfile 2>&1 | tail -15'), 'Installing what the project needs');
    assert.equal(shell('export PATH="$HOME/.nvm/versions/node/v24/bin:$PATH" && pnpm exec next dev --experimental-https -p 4010 > /tmp/dev.log 2>&1 &'), 'Starting the app');
    assert.equal(shell('for i in $(seq 1 40); do grep -q "Ready" /tmp/dev.log && break; sleep 3; done'), 'Waiting for the app to be ready');
    assert.equal(shell("gh pr create --base main --title 'fix(reputation): rename'"), 'Opening a pull request');
    assert.equal(shell('git add -A && git commit -m "fix copy"'), 'Getting changes ready to save, then saving progress: "fix copy"');
    assert.equal(shell('git push origin HEAD'), 'Uploading the changes to GitHub');
    assert.equal(shell('git -C /Users/me/agent-office log --oneline -3'), 'Checking the history of changes');
    assert.equal(shell('git -c core.pager=cat --no-pager diff'), 'Comparing what has changed');
    assert.equal(shell('cat > apps/api/src/aggregate-social-echo.spec.ts <<\'EOF\''), 'Writing the aggregate social echo tests');
    assert.equal(shell('npm test -- reputation'), 'Running the tests for reputation');
    assert.equal(shell('R="apps/root/src" && grep -rn "Lens" "$R" | grep -v node_modules'), 'Searching the code for "lens"');
    assert.equal(shell('cd /repo && git status && git diff && git log -3'), 'Checking what has changed, then comparing what has changed, and more');
  });

  it('names files the way a reader would', () => {
    assert.equal(fileName('libs/builder/report-settings/report-settings.component.ts'), 'the report settings screen');
    assert.equal(fileName('apps/root/CLAUDE.md'), 'the instructions for AI agents');
    assert.equal(fileName('libs/shared/ui/index.ts'), 'the ui module');
    assert.equal(fileName('.env.local'), 'a settings file');
  });

  it('covers file tools, searches and connected tools', () => {
    assert.equal(plainStep('read', { file_path: '/repo/src/ReputationLanding.tsx' }), 'Reading the reputation landing');
    assert.equal(plainStep('edit', { file_path: '/repo/src/get-chart-data.service.ts' }), 'Editing the chart data logic');
    assert.equal(plainStep('search', { pattern: 'twitterShares|REDDIT' }), 'Searching the code for "twitter shares" and "reddit"');
    assert.equal(plainStep('other', { issueIdOrKey: 'RPT-8278' }, 'mcp__jira__getJiraIssue'), 'Reading Jira ticket RPT-8278');
    assert.equal(plainStep('other', {}, 'mcp__jira__createJiraIssue'), 'Creating a Jira ticket');
    assert.equal(plainStep('other', { id: 'ENG-12' }, 'mcp__linear__get_issue'), 'Reading Linear issue ENG-12');
    assert.equal(plainStep('other', { title: 'x', team: 'ENG' }, 'mcp__linear__save_issue'), 'Creating a Linear issue');
    assert.equal(plainStep('other', { issueId: 'ENG-12', body: 'PR' }, 'mcp__linear__save_comment'), 'Commenting on Linear issue ENG-12');
    assert.equal(plainStep('execute', {}, '`git log --oneline -5`'), 'Checking the history of changes');
  });

  it('reads sed as a file reader only when it names a file', () => {
    assert.equal(shellSentence("sed -n '1,40p' src/api.php"), 'Reading part of the api');
    assert.equal(shellSentence("sed -i 's/a/b/' src/api.php"), 'Changing text in the api');
    // In a pipe sed reshapes text and names no file: its script is not one.
    const piped = `for f in *.php tools/*.php; do grep -ohE "require(_once)?" $f | sed -E "s/.*\\/?([^']+)'/\\1/" | tr '\\n' ' '; done`;
    assert.doesNotMatch(shellSentence(piped), /\\1/);
    assert.equal(shellSentence("cat notes.txt | sed 's/x/y/'"), 'Reading the notes');
  });

  it('falls back to something true when it cannot tell', () => {
    assert.equal(shellSentence('frobnicate --hard'), 'Working in the code');
    assert.equal(plainStep('mystery', {}), 'Working in the code');
  });
});
