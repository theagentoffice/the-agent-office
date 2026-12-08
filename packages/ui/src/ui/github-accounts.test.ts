import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { RepoGitHubAccounts } from '@shared';

/** Enough of a DOM for the rows: elements with text, classes, title and children, and text nodes. */
class FakeNode {
  className = '';
  textContent = '';
  innerHTML = '';
  title = '';
  type = '';
  disabled = false;
  hidden = false;
  checked = false;
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  private listeners: Array<{ type: string; fn: () => void }> = [];
  constructor(readonly tagName: string) {}
  addEventListener(type: string, fn: () => void): void {
    this.listeners.push({ type, fn });
  }
  click(): void {
    for (const l of this.listeners) if (l.type === 'click') l.fn();
  }
  tick(on: boolean): void {
    this.checked = on;
    for (const l of this.listeners) if (l.type === 'change') l.fn();
  }
  appendChild(child: FakeNode): FakeNode {
    this.children.push(child);
    return child;
  }
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  /** Everything a person would read, icons left out. */
  text(): string {
    return [this.textContent, ...this.children.map((c) => c.text())].filter(Boolean).join(' ');
  }
}
(globalThis as { document?: unknown }).document = {
  createElement: (tag: string) => new FakeNode(tag.toUpperCase()),
  createTextNode: (text: string) => Object.assign(new FakeNode('#text'), { textContent: text }),
};

const { githubAccountRows, repoSelection, suggestedLogin } = await import('./github-accounts.js');

const repos: RepoGitHubAccounts[] = [
  {
    name: 'app', path: '/code/app', github: 'acme/app',
    workers: { login: 'ari-home', access: true, via: 'ssh', alias: 'github.com-personal' },
    watcher: { login: 'ari-home', access: true, via: 'gh' },
  },
  {
    name: 'audit-2', path: '/code/audit-2', github: 'corp/audit',
    workers: { login: 'ari-corp', access: true, via: 'gh', alias: null },
    watcher: { login: 'ari-corp', access: false, via: 'gh' },
  },
  {
    name: 'docs', path: '/code/docs', github: 'corp/docs',
    workers: { login: 'ari-corp', access: true, via: 'gh', alias: null },
    watcher: { login: 'ari-work', access: true, via: 'connected' },
  },
  {
    name: 'lonely', path: '/code/lonely', github: 'acme/lonely',
    workers: { login: null, access: false, via: 'ssh', alias: null },
    watcher: null,
  },
  { name: 'scratch', path: '/code/scratch', github: null, workers: null, watcher: null },
];
const clicked: string[] = [];
const actions = {
  connect: (r: RepoGitHubAccounts) => void clicked.push(`connect ${r.github}`),
  disconnect: (login: string) => void clicked.push(`disconnect ${login}`),
  remove: (r: RepoGitHubAccounts) => void clicked.push(`remove ${r.path}`),
  selected: new Set(['/code/docs']),
  select: (path: string, on: boolean) => void clicked.push(`${on ? 'select' : 'unselect'} ${path}`),
};
const rows = (list = repos) => githubAccountRows(list, actions) as unknown as FakeNode[];
const button = (row: FakeNode, text: string) => row.children.find((c) => c.tagName === 'BUTTON' && c.textContent === text);
const removeButton = (row: FakeNode) => row.children.find((c) => c.tagName === 'BUTTON' && c.attrs.get('aria-label')?.startsWith('Remove '));
const checkbox = (row: FakeNode) => row.children.find((c) => c.tagName === 'INPUT');
const warningOf = (row: FakeNode) => row.children.find((c) => c.className === 'gh-account-warning');

describe('Settings → Repos GitHub accounts', () => {
  it('shows both accounts and how each is picked, with nothing to do when the watcher can read', () => {
    const [ok] = rows();
    assert.equal(ok!.text(), 'app Workers: ari-home (SSH key via github.com-personal) PR watcher: ari-home (gh)');
    assert.equal(warningOf(ok!), undefined);
    assert.equal(button(ok!, 'Connect to GitHub'), undefined);
    assert.equal(button(ok!, 'Disconnect'), undefined);
  });

  it("offers Connect to GitHub, in amber, where the watcher's account can't read the repo", () => {
    clicked.length = 0;
    const amber = rows()[1]!;
    assert.match(amber.text(), /^audit-2 corp\/audit Workers: ari-corp \(local gh\) PR watcher: ari-corp \(gh\)/);
    assert.equal(warningOf(amber)?.text(), "The PR watcher can't read this repo as ari-corp, so PR comments, checks and conflicts won't reach workers. Connect to GitHub as an account that can.");
    const connect = button(amber, 'Connect to GitHub')!;
    assert.match(connect.title, /as ari-corp unless you pick another/);
    connect.click();
    assert.deepEqual(clicked, ['connect corp/audit']);
  });

  it('offers Disconnect on a connected account, for every repo that uses it', () => {
    clicked.length = 0;
    const docs = rows()[2]!;
    assert.match(docs.text(), /PR watcher: ari-work \(connected\)/);
    assert.equal(button(docs, 'Connect to GitHub'), undefined);
    button(docs, 'Disconnect')!.click();
    assert.deepEqual(clicked, ['disconnect ari-work']);
  });

  it('says when no account here can read the repo at all, and offers Connect', () => {
    const lonely = rows()[3]!;
    assert.match(lonely.text(), /PR watcher: no account/);
    assert.match(warningOf(lonely)!.text(), /^No GitHub account here can read this repo's PRs/);
    assert.ok(button(lonely, 'Connect to GitHub'));
  });

  it("says when the repo's organisation blocks The Agent Office, and which account reads it instead", () => {
    const orgBlocked = { org: 'ey-org', login: 'ari-corp' };
    const instead: RepoGitHubAccounts = { ...repos[1]!, watcher: { login: 'ari-corp', access: true, via: 'gh', orgBlocked } };
    const [row] = rows([instead]);
    assert.match(row!.text(), /PR watcher: ari-corp \(gh\)/);
    assert.equal(
      warningOf(row!)?.text(),
      "ey-org hasn't approved The Agent Office, so ari-corp's Connect to GitHub sign-in can't read this repo. The PR watcher reads it as ari-corp through gh meanwhile. Once an owner of ey-org approves the office, Connect to GitHub again.",
    );
    assert.equal(button(row!, 'Connect to GitHub'), undefined);

    const stuck: RepoGitHubAccounts = { ...repos[1]!, watcher: { login: 'ari-corp', access: false, via: 'connected', orgBlocked } };
    const [none] = rows([stuck]);
    assert.match(warningOf(none!)!.text(), /No account gh is signed in as can either, so PR comments, checks and conflicts won't reach workers until an owner of ey-org approves it\.$/);
    assert.ok(button(none!, 'Connect to GitHub'));
  });

  it("suggests the workers' account to GitHub only when it can read the repo", () => {
    assert.equal(suggestedLogin(repos[1]!), 'ari-corp');
    const denied: RepoGitHubAccounts = { ...repos[1]!, workers: { ...repos[1]!.workers!, access: false } };
    assert.equal(suggestedLogin(denied), null);
    assert.equal(button(rows([denied])[0]!, 'Connect to GitHub')!.title, 'Opens GitHub to sign in as an account that can read this repo.');
  });

  it('says No GitHub remote, with the path on hover, for a repo without one', () => {
    const none = rows()[4]!;
    assert.equal(none.text(), 'scratch No GitHub remote');
    assert.equal(none.children[1]!.title, '/code/scratch');
  });

  it("shows an unanswered check as couldn't check, without the amber note or a button", () => {
    const flaky: RepoGitHubAccounts = { ...repos[0]!, watcher: { login: 'ari-home', access: null, via: 'gh' } };
    const [row] = rows([flaky]);
    assert.match(row!.text(), /PR watcher: ari-home \(gh, couldn't check\)$/);
    assert.ok(row!.children.some((c) => c.className === 'gh-account unknown'));
    assert.equal(warningOf(row!), undefined);
    assert.equal(button(row!, 'Connect to GitHub'), undefined);
  });

  it('offers to remove every repo from the office, with or without a GitHub remote', () => {
    clicked.length = 0;
    const all = rows();
    for (const row of all) assert.ok(removeButton(row), row.text());
    assert.equal(removeButton(all[4]!)!.attrs.get('aria-label'), 'Remove scratch from the office');
    removeButton(all[4]!)!.click();
    removeButton(all[0]!)!.click();
    assert.deepEqual(clicked, ['remove /code/scratch', 'remove /code/app']);
  });

  it('puts a checkbox on every repo, ticked if already selected', () => {
    clicked.length = 0;
    const all = rows();
    for (const row of all) assert.equal(checkbox(row)?.type, 'checkbox', row.text());
    assert.equal(checkbox(all[0]!)!.attrs.get('aria-label'), 'Select app');
    assert.deepEqual(all.map((row) => checkbox(row)!.checked), [false, false, true, false, false]);
    checkbox(all[0]!)!.tick(true);
    checkbox(all[2]!)!.tick(false);
    assert.deepEqual(clicked, ['select /code/app', 'unselect /code/docs']);
  });

  it('shows Delete selected with a count once a repo is ticked, and removes the ticked ones in one go', () => {
    const removed: string[][] = [];
    const selection = repoSelection((paths) => void removed.push(paths));
    const del = selection.button as unknown as FakeNode;
    assert.equal(del.hidden, true);
    selection.select('/code/app', true);
    selection.select('/code/docs', true);
    assert.equal(del.hidden, false);
    assert.equal(del.textContent, 'Delete selected (2)');
    selection.select('/code/app', false);
    assert.equal(del.textContent, 'Delete selected (1)');
    selection.select('/code/app', true);
    del.click();
    assert.deepEqual(removed, [['/code/docs', '/code/app']]);
    selection.keep(['/code/app']);
    assert.deepEqual([...selection.selected], ['/code/app']);
    selection.select('/code/app', false);
    assert.equal(del.hidden, true);
  });

  it('says so when there are no repos', () => {
    assert.equal(rows([])[0]!.text(), 'No repos found yet.');
  });
});
