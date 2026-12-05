import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isPageLine, pageRuns } from './page-steps.js';

const tool = (text: string) => ({ role: 'tool' as const, text });
const agent = (text: string) => ({ role: 'agent' as const, text });

describe('page steps in the chat (issue #640)', () => {
  it("knows the office's step lines and the worker's page tool calls, in any runner's words", () => {
    for (const text of ['In Preview: Clicked Sign in', 'mcp__office__preview_click', 'mcp.office.preview_type', 'office-preview_snapshot: preview_snapshot', 'mcp__office__preview_click — full auto', 'mcp__office__preview_scroll', 'mcp__office__preview_press']) {
      assert.equal(isPageLine(tool(text)), true, text);
    }
    for (const m of [tool('mcp__office__preview_network'), tool('Read src/app.ts'), agent('In Preview: Clicked Sign in')]) assert.equal(isPageLine(m), false, m.text);
  });

  it('folds each run that took a step into its first line, and leaves a run that only read the page', () => {
    const messages = [
      agent('Checking the login.'),
      tool('mcp__office__preview_snapshot'),
      tool('mcp__office__preview_type'),
      tool('In Preview: Typed ${env:E2E_PASSWORD} into Password and pressed Enter'),
      tool('mcp__office__preview_click'),
      tool('In Preview: Clicked Sign in'),
      agent('Signed in.'),
      tool('mcp__office__preview_snapshot'),
      agent('Done.'),
    ];
    const runs = pageRuns(messages);
    assert.equal(runs.size, 1);
    const run = runs.get(messages[1]!)!;
    assert.deepEqual(run.steps, ['Typed ${env:E2E_PASSWORD} into Password and pressed Enter', 'Clicked Sign in']);
    assert.deepEqual([...run.members], messages.slice(1, 6));
  });
});
