import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DIFF_CHIPS_CAP,
  DiffChips,
  chipLabel,
  chipsProblem,
  fileChip,
  fileLinesChip,
  lineEnd,
  patchRows,
  selectionChip,
  serializeChips,
  splitPatch,
  terminalChip,
  wholeFileChip,
  withChips,
  type DiffChip,
} from './diff-chips.js';

const PATCH = `diff --git a/src/foo.ts b/src/foo.ts
index 1111111..2222222 100644
--- a/src/foo.ts
+++ b/src/foo.ts
@@ -10,5 +10,5 @@ function foo() {
 const a = 1;
-const b = 2;
-const c = 3;
+const b = 20;
 const d = 4;
+const e = 5;
 const f = 6;
diff --git a/new file.md b/new file.md
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/new file.md\t
@@ -0,0 +1,2 @@
+# Hi
+there
`;

const chip = (over: Partial<DiffChip> = {}): DiffChip => ({
  id: 1, path: 'src/foo.ts', status: 'modified', lines: 'L11–L12', old: false, text: '-const b = 2;\n+const b = 20;', ...over,
});

describe('splitPatch', () => {
  it("cuts a patch into each file's, even a path with a space", () => {
    const files = splitPatch(PATCH);
    assert.deepEqual([...files.keys()], ['src/foo.ts', 'new file.md']);
    assert.match(files.get('new file.md')!, /^diff --git a\/new file.md/);
    assert.doesNotMatch(files.get('src/foo.ts')!, /# Hi/);
  });
});

describe('selectionChip', () => {
  const rows = patchRows(splitPatch(PATCH).get('src/foo.ts')!);

  it('numbers the rows from the hunk header', () => {
    assert.deepEqual(
      rows.map((r) => [r.kind, r.old, r.new]),
      [[' ', 10, 10], ['-', 11, null], ['-', 12, null], ['+', null, 11], [' ', 13, 12], ['+', null, 13], [' ', 14, 14]],
    );
  });

  it('takes the lines between the ends, in patch order, named by new-file lines', () => {
    const picked = selectionChip('src/foo.ts', 'modified', rows, { start: 12, side: 'additions', end: 10, endSide: 'additions' });
    assert.deepEqual(picked, {
      path: 'src/foo.ts',
      status: 'modified',
      lines: 'L10–L12',
      old: false,
      text: ' const a = 1;\n-const b = 2;\n-const c = 3;\n+const b = 20;\n const d = 4;',
    });
  });

  it('names a selection of deleted lines only by the old file', () => {
    const picked = selectionChip('src/foo.ts', 'modified', rows, { start: 11, side: 'deletions', end: 12, endSide: 'deletions' });
    assert.equal(picked?.lines, 'L11–L12');
    assert.equal(picked?.old, true);
    assert.equal(picked?.text, '-const b = 2;\n-const c = 3;');
    assert.equal(chipLabel(picked!), 'src/foo.ts L11–L12 (old)');
  });

  it("names a pick made on the old side by the old file, context lines and all", () => {
    const picked = selectionChip('src/foo.ts', 'modified', rows, { start: 10, side: 'deletions', end: 11, endSide: 'deletions' });
    assert.equal(chipLabel(picked!), 'src/foo.ts L10–L11 (old)');
    assert.equal(picked?.text, ' const a = 1;\n-const b = 2;');
  });

  it('gives one line as L13, and nothing for a line not in the patch', () => {
    assert.equal(selectionChip('src/foo.ts', 'modified', rows, { start: 13, side: 'additions', end: 13 })?.lines, 'L13');
    assert.equal(selectionChip('src/foo.ts', 'modified', rows, { start: 90, side: 'additions', end: 91 }), null);
  });
});

describe('lineEnd', () => {
  it('numbers deleted lines and the split view\'s old column by the old file, the rest by the new', () => {
    assert.deepEqual(lineEnd({ line: '2', lineType: 'change-deletion' }, false), { line: 2, side: 'deletions' });
    assert.deepEqual(lineEnd({ line: '4', lineType: 'context' }, true), { line: 4, side: 'deletions' });
    assert.deepEqual(lineEnd({ line: '5', lineType: 'context' }, false), { line: 5, side: 'additions' });
    assert.deepEqual(lineEnd({ columnNumber: '3', lineType: 'change-addition' }, false), { line: 3, side: 'additions' });
    assert.equal(lineEnd({}, false), null);
  });
});

describe('fileChip', () => {
  it("is every hunk of the file's patch, without the git headers", () => {
    const whole = fileChip('new file.md', 'added', splitPatch(PATCH).get('new file.md')!);
    assert.deepEqual(whole, { path: 'new file.md', status: 'added', lines: null, old: false, text: '@@ -0,0 +1,2 @@\n+# Hi\n+there' });
    assert.equal(chipLabel(whole), 'new file.md');
  });
});

describe('fileLinesChip', () => {
  it("is the picked lines of a file as they stand, in either order, with no diff status", () => {
    const lines = ['{', '  "a": 1,', '  "b": 2', '}'];
    const picked = fileLinesChip('config.json', lines, { start: 3, end: 2 });
    assert.deepEqual(picked, { path: 'config.json', status: null, lines: 'L2–L3', old: false, text: '  "a": 1,\n  "b": 2' });
    assert.equal(chipLabel(picked!), 'config.json L2–L3');
    assert.equal(fileLinesChip('config.json', lines, { start: 4, end: 4 })?.lines, 'L4');
    assert.equal(fileLinesChip('config.json', lines, { start: 5, end: 6 }), null);
  });
});

describe('wholeFileChip', () => {
  it('is the whole file as it stands, named by its path alone, with no diff status', () => {
    const whole = wholeFileChip('config.json', '{\n  "a": 1\n}\n');
    assert.deepEqual(whole, { path: 'config.json', status: null, lines: null, old: false, text: '{\n  "a": 1\n}' });
    assert.equal(chipLabel(whole), 'config.json');
    assert.equal(serializeChips([{ ...whole, id: 1 }]), '`config.json`:\n```\n{\n  "a": 1\n}\n```');
  });
});

describe('serializeChips', () => {
  it('writes a chip of file lines as a plain fenced block', () => {
    assert.equal(serializeChips([chip({ path: 'a.json', status: null, lines: 'L2', text: '"a": 1' })]), '`a.json` L2:\n```\n"a": 1\n```');
  });

  it('writes each chip as its path and lines over a fenced diff block, before the question', () => {
    const chips = [chip(), chip({ id: 2, path: 'a.md', status: 'added', lines: null, text: '+hi' }), chip({ id: 3, lines: 'L5', old: true, text: '-gone' })];
    assert.equal(
      withChips(chips, 'Why this?'),
      [
        '`src/foo.ts` L11–L12 (modified):\n```diff\n-const b = 2;\n+const b = 20;\n```',
        '`a.md` (added):\n```diff\n+hi\n```',
        '`src/foo.ts` L5 (old, modified):\n```diff\n-gone\n```',
        'Why this?',
      ].join('\n\n'),
    );
  });

  it('fences past any backticks in the lines', () => {
    assert.equal(serializeChips([chip({ text: '+```js' })]), '`src/foo.ts` L11–L12 (modified):\n````diff\n+```js\n````');
  });

  it('leaves a message with no chips as typed, and sends chips with nothing typed', () => {
    assert.equal(withChips([], 'hello'), 'hello');
    assert.equal(withChips([chip()], ''), serializeChips([chip()]));
  });
});

describe('chipsProblem', () => {
  it('says so over the cap, rather than cutting the chips short', () => {
    assert.equal(chipsProblem([chip()]), null);
    const big = chip({ text: '+'.repeat(DIFF_CHIPS_CAP) });
    assert.match(chipsProblem([big]) ?? '', /41 KB, and 40 KB is the most/);
  });
});

describe('DiffChips', () => {
  it("keeps each worker's chips apart, and drops just the ones sent", () => {
    const chips = new DiffChips();
    let changes = 0;
    chips.onChange(() => changes++);
    chips.add('ada', fileChip('a', 'added', '@@ -0,0 +1 @@\n+a'));
    chips.add('ada', fileChip('b', 'added', '@@ -0,0 +1 @@\n+b'));
    chips.add('bea', fileChip('c', 'added', '@@ -0,0 +1 @@\n+c'));
    assert.deepEqual(chips.get('ada').map((c) => c.path), ['a', 'b']);
    chips.remove('ada', chips.get('ada')[0]!.id);
    assert.deepEqual(chips.get('ada').map((c) => c.path), ['b']);
    const sent = chips.get('ada').map((c) => c.id);
    // Added while the send was in flight, so it waits for the next message.
    chips.add('ada', fileChip('d', 'added', '@@ -0,0 +1 @@\n+d'));
    chips.drop('ada', sent);
    assert.deepEqual(chips.get('ada').map((c) => c.path), ['d']);
    assert.deepEqual(chips.get('bea').map((c) => c.path), ['c']);
    assert.equal(changes, 6);
  });

  it('keeps one chip for the same pick, and lets lines take the place of their whole file', () => {
    const chips = new DiffChips();
    const lines = (path: string, at: string): Omit<DiffChip, 'id'> => ({ path, status: 'modified', lines: at, old: false, text: '+x' });
    chips.add('ada', fileChip('a.js', 'modified', '@@ -1 +1 @@\n-a\n+A'));
    chips.add('ada', fileChip('a.js', 'modified', '@@ -1 +1 @@\n-a\n+A'));
    chips.add('ada', fileChip('b.js', 'added', '@@ -0,0 +1 @@\n+b'));
    assert.deepEqual(chips.get('ada').map(chipLabel), ['a.js', 'b.js']);
    chips.add('ada', lines('a.js', 'L2'));
    chips.add('ada', lines('a.js', 'L2'));
    chips.add('ada', lines('a.js', 'L5–L6'));
    assert.deepEqual(chips.get('ada').map(chipLabel), ['b.js', 'a.js L2', 'a.js L5–L6']);
    // The whole file again, after its lines, is a pick of its own.
    chips.add('ada', fileChip('a.js', 'modified', '@@ -1 +1 @@\n-a\n+A'));
    assert.deepEqual(chips.get('ada').map(chipLabel), ['b.js', 'a.js L2', 'a.js L5–L6', 'a.js']);
  });
});

describe('terminalChip', () => {
  it('is the picked output, labelled by its line count, and goes out as a plain block', () => {
    const chip = terminalChip('$ npm test\n✖ 1 failing');
    assert.equal(chipLabel(chip), 'Terminal output · 2 lines');
    assert.equal(chipLabel(terminalChip('ok')), 'Terminal output · 1 line');
    assert.equal(withChips([{ ...chip, id: 1 }], 'Why?'), 'Terminal output, run in your folder:\n```\n$ npm test\n✖ 1 failing\n```\n\nWhy?');
  });

  it('keeps two picks of as many lines apart, but the same output twice as one', () => {
    const chips = new DiffChips();
    chips.add('a', terminalChip('one'));
    chips.add('a', terminalChip('two'));
    chips.add('a', terminalChip('one'));
    assert.deepEqual(chips.get('a').map((c) => c.text), ['one', 'two']);
  });
});
