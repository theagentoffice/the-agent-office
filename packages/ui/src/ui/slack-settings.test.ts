import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { NO_SLACK, type SlackScope } from '@shared';

class FakeNode {
  className = '';
  textContent = '';
  type = '';
  checked = false;
  attrs = new Map<string, string>();
  children: FakeNode[] = [];
  private changes: Array<() => void> = [];
  constructor(readonly tagName: string) {}
  append(...children: FakeNode[]): void {
    this.children.push(...children);
  }
  setAttribute(name: string, value: string): void {
    this.attrs.set(name, value);
  }
  addEventListener(type: string, fn: () => void): void {
    if (type === 'change') this.changes.push(fn);
  }
  change(): void {
    for (const fn of this.changes) fn();
  }
}
(globalThis as { document?: unknown }).document = { createElement: (tag: string) => new FakeNode(tag.toUpperCase()) };

const { autoPrSwitch, repoToggle } = await import('./slack-settings.js');

const slack = (scope: SlackScope) => ({
  workspaces: [
    { id: 'T1', team: 'Acme', name: 'The user', needsRelink: false, scope },
    { id: 'T2', team: 'Globex', name: 'The user', needsRelink: false, scope: 'picked' as const },
  ],
  defaultId: 'T1',
  repos: [
    { repoPath: '/code/web', workspaceId: 'T1' },
    { repoPath: '/code/billing', workspaceId: 'T2' },
    { repoPath: '/code/secret', workspaceId: NO_SLACK },
  ],
});

describe('repoToggle', () => {
  it('ticks only picked repos, and says where the others are', () => {
    const s = slack('picked');
    assert.deepEqual(repoToggle(s, 'T1', '/code/web'), { checked: true, tick: 'T1', untick: null, note: null });
    assert.deepEqual(repoToggle(s, 'T1', '/code/billing'), { checked: false, tick: 'T1', untick: null, note: 'in Globex' });
    assert.deepEqual(repoToggle(s, 'T1', '/code/secret'), { checked: false, tick: 'T1', untick: null, note: 'No Slack' });
    assert.deepEqual(repoToggle(s, 'T1', '/code/other'), { checked: false, tick: 'T1', untick: null, note: null });
  });

  it('ticks every repo not picked elsewhere for a default covering all, and unticks to No Slack', () => {
    const s = slack('all');
    assert.deepEqual(repoToggle(s, 'T1', '/code/other'), { checked: true, tick: null, untick: NO_SLACK, note: null });
    assert.deepEqual(repoToggle(s, 'T1', '/code/secret'), { checked: false, tick: null, untick: NO_SLACK, note: 'No Slack' });
    assert.deepEqual(repoToggle(s, 'T1', '/code/billing'), { checked: false, tick: null, untick: NO_SLACK, note: 'in Globex' });
    assert.deepEqual(repoToggle(s, 'T2', '/code/billing'), { checked: true, tick: 'T2', untick: null, note: null });
  });
});

describe('the Create PR automatically switch', () => {
  it('shows the saved value and reports each flip', () => {
    const flips: boolean[] = [];
    const toggle = autoPrSwitch(true, (on) => flips.push(on)) as unknown as FakeNode;
    assert.equal(toggle.className, 'perk-toggle');
    const input = toggle.children[0]!;
    assert.equal(input.type, 'checkbox');
    assert.equal(input.checked, true);
    assert.equal(input.attrs.get('aria-label'), 'Create PR automatically');
    input.checked = false;
    input.change();
    input.checked = true;
    input.change();
    assert.deepEqual(flips, [false, true]);
  });
});
