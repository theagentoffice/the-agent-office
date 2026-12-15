import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { after, describe, it } from 'node:test';

// The configs and the office's state live under the home folder, so the tests get their own.
const home = mkdtempSync(join(tmpdir(), 'agent-office-mcp-home-'));
process.env.HOME = home;
const {
  addMcpServer,
  enabledMcpServers,
  guessAskFirst,
  kindOf,
  listMcpServers,
  maskArgs,
  maskUrl,
  MASK,
  mcpOutOfDate,
  readMcpScope,
  recordMcpError,
  removeMcpServer,
  scrubSecrets,
  setMcpServerSetting,
  syncMcpServers,
  updateMcpServer,
} = await import('./mcp.js');
const { setLibraryRepos } = await import('./library.js');

after(() => rmSync(home, { recursive: true, force: true }));

const repoPath = join(home, 'code', 'engage-commons');
const checkout = { name: 'engage-commons', path: repoPath };

function write(path: string, content: unknown): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, typeof content === 'string' ? content : JSON.stringify(content, null, 2));
}

write(join(home, '.claude.json'), {
  mcpServers: {
    sentry: { type: 'http', url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Bearer sk-live-123456' } },
    notion: { type: 'http', url: 'https://mcp.notion.com/mcp' },
    figma: { type: 'http', url: 'https://mcp.figma.com/mcp' },
    jira: { type: 'http', url: 'https://example.com/jira', headers: { Authorization: 'x' } },
  },
  projects: {
    [repoPath]: {
      mcpServers: {
        'postgres-dev': {
          command: 'npx',
          args: ['-y', '@mcp/postgres', 'postgres://app:hunter22@localhost/dev'],
          env: { PGPASSWORD: 'hunter22', PGHOST: '${PGHOST}' },
        },
      },
      disabledMcpjsonServers: ['shared-off'],
    },
  },
});
write(join(home, '.cursor/mcp.json'), {
  mcpServers: {
    sentry: { url: 'https://mcp.sentry.dev/mcp', headers: { Authorization: 'Bearer other' } },
    docs: { command: 'node', args: ['docs.js'] },
    'figma-remote': { url: 'https://mcp.figma.com/mcp' },
  },
});
write(join(home, '.codex/config.toml'), `
[mcp_servers.datadog]
url = "https://mcp.datadoghq.com/mcp"
bearer_token_env_var = "DD_TOKEN"

[mcp_servers.linear]
url = "https://mcp.linear.app/sse"
`);
write(join(home, '.copilot/mcp-config.json'), { mcpServers: { playwright: { type: 'local', command: 'npx', args: ['@playwright/mcp'] } } });
write(join(repoPath, '.mcp.json'), {
  mcpServers: {
    'shared-off': { command: 'shared' },
    docs: { command: 'node', args: ['repo-docs.js'] },
  },
});
write(join(repoPath, '.github/mcp.json'), { 'gh-tools': { type: 'local', command: 'gh-tools' } });
write(join(repoPath, '.codex/config.toml'), `
[mcp_servers.kube]
command = "kubectl-mcp"
env_vars = ["KUBECONFIG"]
enabled = false
`);

const byName = <T extends { name: string }>(list: T[], name: string): T => {
  const found = list.find((s) => s.name === name);
  assert.ok(found, `${name} should be there`);
  return found;
};

describe('reading MCP configs', () => {
  it("reads the user's general servers from every tool, leaving out the ones the office connects itself", () => {
    const servers = readMcpScope(null);
    assert.deepEqual(servers.map((s) => s.name), ['datadog', 'docs', 'notion', 'playwright', 'sentry']);
    const sentry = byName(servers, 'sentry');
    assert.equal(sentry.from, 'Claude Code');
    assert.deepEqual(sentry.alsoIn, ['Cursor']);
    assert.equal(sentry.kind, 'key');
    assert.equal(byName(servers, 'notion').kind, 'signin');
    assert.equal(byName(servers, 'docs').kind, 'local');
    assert.equal(byName(servers, 'playwright').from, 'Copilot');
    const datadog = byName(servers, 'datadog');
    assert.equal(datadog.from, 'Codex');
    assert.deepEqual(datadog.headers, { Authorization: 'Bearer ${DD_TOKEN}' });
    assert.equal(datadog.kind, 'key');
  });

  it("reads a repo's servers: Claude Code's local scope first, then the repo's files", () => {
    const servers = readMcpScope(checkout);
    assert.deepEqual(servers.map((s) => s.name), ['docs', 'gh-tools', 'kube', 'postgres-dev', 'shared-off']);
    const pg = byName(servers, 'postgres-dev');
    assert.equal(pg.from, 'Claude Code (local)');
    assert.equal(pg.file, '~/.claude.json');
    assert.equal(pg.key, 'engage-commons/postgres-dev');
    assert.equal(byName(servers, 'shared-off').note, 'Turned off in Claude Code');
    assert.equal(byName(servers, 'gh-tools').from, 'Copilot (project)');
    const kube = byName(servers, 'kube');
    assert.equal(kube.note, 'Turned off in Codex');
    assert.deepEqual(kube.env, { KUBECONFIG: '${KUBECONFIG}' });
  });

  it('tells a remote server with a key from one signed in inside its tool', () => {
    assert.equal(kindOf({ command: null, url: 'https://x.dev/mcp?api_key=abc', headers: {} }), 'key');
    assert.equal(kindOf({ command: null, url: 'https://x.dev/mcp', headers: {} }), 'signin');
  });

  it('starts database and deploy tools on Ask first', () => {
    assert.equal(guessAskFirst({ name: 'postgres-dev', command: 'npx', args: [], url: null }), true);
    assert.equal(guessAskFirst({ name: 'tools', command: 'npx', args: ['@vercel/mcp'], url: null }), true);
    assert.equal(guessAskFirst({ name: 'prod-db', command: 'x', args: [], url: null }), true);
    assert.equal(guessAskFirst({ name: 'docs', command: 'node', args: ['docs.js'], url: null }), false);
  });
});

describe('MCP Sync', () => {
  it('lists what it found, with new servers off', () => {
    setLibraryRepos([repoPath]);
    const summary = syncMcpServers([checkout]);
    assert.deepEqual(summary, [
      { name: null, total: 5, added: 5, updated: 0, removed: 0 },
      { name: 'engage-commons', total: 5, added: 5, updated: 0, removed: 0 },
    ]);
    assert.deepEqual(enabledMcpServers(repoPath), []);
    const listed = listMcpServers('engage-commons').servers;
    assert.ok(listed.every((s) => !s.on && s.updated));
    assert.equal(byName(listed, 'postgres-dev').askFirst, true);
    assert.equal(byName(listed.filter((s) => s.scope === 'repo'), 'docs').askFirst, false);
    assert.equal(mcpOutOfDate([checkout]), false);
  });

  it('masks secrets for the MCPs tab', () => {
    const listed = [...listMcpServers('engage-commons').servers, ...listMcpServers(null).servers];
    const pg = byName(listed, 'postgres-dev');
    assert.deepEqual(pg.env, [{ name: 'PGPASSWORD', value: MASK }, { name: 'PGHOST', value: '${PGHOST}' }]);
    assert.equal(pg.args[2], `postgres://app:${MASK}@localhost/dev`);
    assert.deepEqual(byName(listed, 'sentry').headers, [{ name: 'Authorization', value: MASK }]);
    assert.deepEqual(byName(listed, 'datadog').headers, [{ name: 'Authorization', value: 'Bearer ${DD_TOKEN}' }]);
    assert.ok(!JSON.stringify(listed).includes('hunter22'));
    assert.ok(!JSON.stringify(listed).includes('sk-live-123456'));
    assert.deepEqual(maskArgs(['--api-key', 'abc123', '--token=xyz789', 'plain']), ['--api-key', MASK, `--token=${MASK}`, 'plain']);
    assert.equal(maskUrl('https://x.dev/mcp?token=abc&region=us'), `https://x.dev/mcp?token=${MASK}&region=us`);
  });

  it("lists a repo's own servers only, marking one that replaces a general server", () => {
    const listed = listMcpServers('engage-commons').servers;
    assert.ok(listed.every((s) => s.scope === 'repo' && s.repo === 'engage-commons'), 'a repo lists only its own');
    assert.equal(listed.find((s) => s.name === 'docs')!.replacesGeneral, true);
    assert.ok(listMcpServers(null).servers.some((s) => s.name === 'docs'));
    assert.ok(listMcpServers(null).servers.every((s) => s.scope === 'global' && !s.replacesGeneral));
  });

  it("gives a worker the servers that are on in its repo, the repo's winning a name", () => {
    setMcpServerSetting('engage-commons/postgres-dev', { on: true });
    setMcpServerSetting('engage-commons/docs', { on: true });
    setMcpServerSetting('global/docs', { on: true });
    setMcpServerSetting('global/sentry', { on: true, askFirst: true });
    assert.throws(() => setMcpServerSetting('global/notion', { on: true }), /signs in inside Claude Code/);

    const inRepo = enabledMcpServers(repoPath);
    assert.deepEqual(inRepo.map((s) => s.key).sort(), ['engage-commons/docs', 'engage-commons/postgres-dev', 'global/sentry']);
    assert.equal(byName(inRepo, 'sentry').askFirst, true);
    assert.deepEqual(enabledMcpServers(null).map((s) => s.key).sort(), ['global/docs', 'global/sentry']);
    assert.deepEqual(enabledMcpServers(join(home, 'elsewhere')).map((s) => s.key).sort(), ['global/docs', 'global/sentry']);
  });

  it('keeps repo servers to repos in the library', () => {
    setLibraryRepos([]);
    assert.deepEqual(enabledMcpServers(repoPath).map((s) => s.key).sort(), ['global/docs', 'global/sentry']);
    setLibraryRepos([repoPath]);
  });

  it('notices a change, keeps the user’s choices, and forgets a server that is gone', () => {
    recordMcpError('engage-commons/postgres-dev', 'Connection closed');
    assert.equal(byName(listMcpServers('engage-commons').servers, 'postgres-dev').error?.message, 'Connection closed');

    write(join(repoPath, '.mcp.json'), { mcpServers: { docs: { command: 'node', args: ['repo-docs.js', '--v2'] } } });
    assert.equal(mcpOutOfDate([checkout]), true);
    const [, repo] = syncMcpServers([checkout]);
    assert.deepEqual(repo, { name: 'engage-commons', total: 4, added: 0, updated: 1, removed: 1 });
    const listed = listMcpServers('engage-commons').servers;
    const docs = listed.find((s) => s.key === 'engage-commons/docs')!;
    assert.equal(docs.on, true);
    assert.equal(docs.updated, true);
    assert.ok(!listed.some((s) => s.name === 'shared-off'));
    assert.equal(byName(listed, 'postgres-dev').error?.message, 'Connection closed');

    write(join(repoPath, '.mcp.json'), { mcpServers: { 'shared-off': { command: 'shared' }, docs: { command: 'node', args: ['repo-docs.js', '--v2'] } } });
    syncMcpServers([checkout]);
    assert.equal(byName(listMcpServers('engage-commons').servers, 'shared-off').on, false);
  });

  it('syncs one repo without touching the general servers', () => {
    rmSync(join(home, '.copilot/mcp-config.json'));
    const summary = syncMcpServers([checkout], { general: false });
    assert.deepEqual(summary.map((s) => s.name), ['engage-commons']);
    assert.ok(listMcpServers(null).servers.some((s) => s.name === 'playwright'));
    assert.equal(mcpOutOfDate([]), true);
  });

  it('takes secrets out of text such as an error', () => {
    const [pg] = readMcpScope(checkout).filter((s) => s.name === 'postgres-dev');
    const text = scrubSecrets('could not connect to postgres://app:hunter22@localhost/dev: password hunter22 rejected', pg!);
    assert.ok(!text.includes('hunter22'), text);
  });
});

describe('MCP servers added in the office', () => {
  it('adds a web server, off at first, with its header masked', () => {
    const key = addMcpServer({ name: ' acme ', url: 'https://mcp.acme.dev/mcp', headers: [{ name: 'X-Api-Key', value: 'acme-secret-1' }] });
    assert.equal(key, 'global/acme');
    const acme = byName(listMcpServers(null).servers, 'acme');
    assert.equal(acme.added, true);
    assert.equal(acme.on, false);
    assert.equal(acme.from, 'Added in the office');
    assert.deepEqual(acme.headers, [{ name: 'X-Api-Key', value: MASK }]);
    assert.ok(!JSON.stringify(listMcpServers(null)).includes('acme-secret-1'));
    assert.ok(listMcpServers(null).servers.filter((s) => s.name !== 'acme').every((s) => !s.added));
  });

  it('gives workers one once it is on, with or without headers', () => {
    addMcpServer({ name: 'open-docs', url: 'https://docs.example.com/mcp', headers: [] });
    setMcpServerSetting('global/acme', { on: true });
    setMcpServerSetting('global/open-docs', { on: true });
    const acme = byName(enabledMcpServers(null), 'acme');
    assert.equal(acme.url, 'https://mcp.acme.dev/mcp');
    assert.deepEqual(acme.headers, { 'X-Api-Key': 'acme-secret-1' });
    assert.ok(enabledMcpServers(null).some((s) => s.name === 'open-docs'));
    setMcpServerSetting('global/acme', { on: false });
    assert.ok(!enabledMcpServers(null).some((s) => s.name === 'acme'));
    setMcpServerSetting('global/acme', { on: true });
  });

  it('turns away a bad name, address or header', () => {
    const bad = (input: Record<string, unknown>, message: RegExp) => assert.throws(() => addMcpServer(input), message);
    bad({ name: '  ', url: 'https://x.dev/mcp' }, /Give the server a name/);
    bad({ name: 'acme', url: 'https://x.dev/mcp' }, /already a server called acme/);
    bad({ name: 'github', url: 'https://x.dev/mcp' }, /office uses for its own tools/);
    bad({ name: 'x', url: 'not a url' }, /web address/);
    bad({ name: 'x', url: 'ftp://x.dev/mcp' }, /https:\/\/ or http:\/\//);
    bad({ name: 'x', url: 'http://mcp.example.com', headers: [{ name: 'Authorization', value: 'Bearer t' }] }, /Use https:\/\//);
    bad({ name: 'x', url: 'https://ghp_secret@mcp.example.com/mcp' }, /Leave the key out of the address/);
    bad({ name: 'x', url: 'https://user:pass@mcp.example.com/mcp' }, /Leave the key out of the address/);
    assert.throws(() => updateMcpServer('global/acme', { url: 'https://ghp_secret@mcp.acme.dev/mcp' }), /Leave the key out of the address/);
    bad({ name: 'x', url: 'https://x.dev/mcp', headers: 'Authorization: x' }, /list of names and values/);
    bad({ name: 'x', url: 'https://x.dev/mcp', headers: [{ name: 'Bad Name', value: 'v' }] }, /not a header name/);
    bad({ name: 'x', url: 'https://x.dev/mcp', headers: [{ name: 'A', value: 'v\nB: w' }] }, /on one line/);
    bad({ name: 'x', url: 'https://x.dev/mcp', headers: [{ name: 'A', value: '1' }, { name: 'a', value: '2' }] }, /twice/);
    bad({ name: 'x', url: 'https://x.dev/mcp', headers: [{ name: 'A', value: MASK }] }, /Give A a value/);
    assert.ok(!listMcpServers(null).servers.some((s) => s.name === 'x'));

    // Both would reach workers as docs_prod, so the second would never be the one called.
    addMcpServer({ name: 'docs prod', url: 'https://docs.example.com/mcp', headers: [] });
    bad({ name: 'docs@prod', url: 'https://other.example.com/mcp' }, /mix docs@prod up with docs prod/);
    assert.throws(() => updateMcpServer('global/acme', { name: 'docs.prod' }), /mix docs\.prod up with docs prod/);
    // Its own name, given again on an edit, is no clash.
    updateMcpServer('global/docs prod', { name: 'docs prod', url: 'https://docs.example.com/v2' });
    removeMcpServer('global/docs prod');
  });

  it('edits one, keeping a header sent back masked and its On', () => {
    const key = updateMcpServer('global/acme', {
      name: 'acme-v2',
      url: 'https://mcp.acme.dev/v2',
      headers: [{ name: 'X-Api-Key', value: MASK }, { name: 'X-Team', value: 'web' }],
    });
    assert.equal(key, 'global/acme-v2');
    assert.ok(!listMcpServers(null).servers.some((s) => s.name === 'acme'));
    const acme = byName(enabledMcpServers(null), 'acme-v2');
    assert.equal(acme.url, 'https://mcp.acme.dev/v2');
    assert.deepEqual(acme.headers, { 'X-Api-Key': 'acme-secret-1', 'X-Team': 'web' });
    updateMcpServer('global/acme-v2', { headers: [] });
    assert.deepEqual(byName(enabledMcpServers(null), 'acme-v2').headers, {});
    assert.throws(() => updateMcpServer('global/sentry', { url: 'https://x.dev' }), /not one added in the office/);
    assert.throws(() => updateMcpServer('global/acme-v2', { name: 'open-docs' }), /already a server called open-docs/);
  });

  it('is left alone by Sync, and stands in for a synced server of its name until removed', () => {
    addMcpServer({ name: 'datadog', url: 'https://dd.internal/mcp', headers: [] });
    syncMcpServers([checkout]);
    assert.equal(mcpOutOfDate([checkout]), false);
    const general = listMcpServers(null).servers;
    assert.ok(general.some((s) => s.name === 'acme-v2' && s.on));
    const datadog = general.filter((s) => s.name === 'datadog');
    assert.equal(datadog.length, 1);
    assert.equal(datadog[0]!.added, true);
    assert.equal(datadog[0]!.url, 'https://dd.internal/mcp');

    removeMcpServer('global/datadog');
    assert.ok(!listMcpServers(null).servers.some((s) => s.name === 'datadog'));
    assert.throws(() => removeMcpServer('global/datadog'), /not one added in the office/);
    syncMcpServers([checkout]);
    assert.equal(byName(listMcpServers(null).servers, 'datadog').added, false);
  });
});
