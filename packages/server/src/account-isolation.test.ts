import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

// The state folder is read once on import, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-accounts-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { adoptSharedState, authDir, loadConfig, reloadConfig, rememberRepo, saveConfigFields, setActiveAccount } = await import(
  './config.js'
);
const { FileOAuthProvider } = await import('./sources/oauth-store.js');
const { GitHubAuth } = await import('./sources/github/oauth.js');

after(() => {
  setActiveAccount(null);
  rmSync(home, { recursive: true, force: true });
});

/** What index.ts does on a user switch, as far as config and tokens go. */
function signIn(cfg: ReturnType<typeof loadConfig>, userId: string): void {
  setActiveAccount(userId);
  adoptSharedState(userId);
  reloadConfig(cfg);
}

describe('two people signed in on the same computer', () => {
  // One object for the life of the office, as every service holds it.
  const cfg = loadConfig();
  const jiraMcp = 'https://mcp.atlassian.com/v1/mcp';
  // Made once, before anyone signs in, as McpClient makes it.
  const jiraAuth = new FileOAuthProvider(jiraMcp, 'http://127.0.0.1:4317/auth/jira/callback');
  const github = new GitHubAuth(cfg);

  it("each see only their own repos and Jira projects", () => {
    signIn(cfg, 'user-a');
    rememberRepo({ path: '/work/a-app', baseBranch: 'main' });
    const projects = [{ key: 'AAA', repo: { path: '/work/a-app', baseBranch: 'main' } }];
    saveConfigFields('jira', { cloudId: 'cloud-a', projects });
    reloadConfig(cfg);
    assert.deepEqual(cfg.repos.known.map((r) => r.path), ['/work/a-app']);
    assert.deepEqual(cfg.jira.projects.map((p) => p.key), ['AAA']);

    signIn(cfg, 'user-b');
    assert.equal(cfg.repos.known.length, 0);
    assert.equal(cfg.jira.projects.length, 0);
    assert.equal(cfg.jira.cloudId, null);
    saveConfigFields('jira', { projects: [{ key: 'BBB', repo: null }] });

    signIn(cfg, 'user-a');
    assert.deepEqual(cfg.repos.known.map((r) => r.path), ['/work/a-app']);
    assert.deepEqual(cfg.jira.projects.map((p) => p.key), ['AAA']);
    assert.equal(cfg.jira.cloudId, 'cloud-a');
  });

  it("never sees the other's Jira or GitHub sign-in", () => {
    signIn(cfg, 'user-a');
    jiraAuth.saveTokens({ access_token: 'jira-a', token_type: 'Bearer' });
    // Where GitHubAuth.finish keeps the token GitHub sent back.
    mkdirSync(join(authDir(), 'github'), { recursive: true });
    writeFileSync(join(authDir(), 'github', 'token.json'), JSON.stringify({ accessToken: 'github-a', scope: 'repo' }));

    signIn(cfg, 'user-b');
    assert.equal(jiraAuth.hasTokens(), false);
    assert.equal(github.token(), null);

    signIn(cfg, 'user-a');
    assert.equal(jiraAuth.tokens()?.access_token, 'jira-a');
    assert.equal(github.token(), 'github-a');
  });

  it('keeps the port the office is already listening on', () => {
    cfg.port = 4999;
    signIn(cfg, 'user-b');
    assert.equal(cfg.port, 4999);
  });
});
