import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { BUTTON_ICONS, TEXT_ICONS, attachButton, copyCode, fileRef, iconSvg, iconText, linkParts, richParts, searchClear, setLinkedText, setRichText } from './dom.js';

describe('copyCode', () => {
  it('writes the exact fenced code text to the clipboard', async () => {
    const writes: string[] = [];
    const clipboard = { writeText: async (text: string) => { writes.push(text); } };

    assert.equal(await copyCode('const x = 1;\n', clipboard), true);
    assert.deepEqual(writes, ['const x = 1;\n']);
  });

  it('reports when the clipboard refuses the write', async () => {
    const clipboard = { writeText: async (_text: string) => { throw new Error('denied'); } };

    assert.equal(await copyCode('secret', clipboard), false);
  });
});

describe('linkParts', () => {
  it('leaves plain text alone', () => {
    assert.deepEqual(linkParts('no links here'), ['no links here']);
  });

  it('links a bare URL and keeps the text around it', () => {
    assert.deepEqual(linkParts('PR: https://github.com/o/r/pull/12 is up'), [
      'PR: ',
      { text: 'https://github.com/o/r/pull/12', href: 'https://github.com/o/r/pull/12' },
      ' is up',
    ]);
  });

  it('leaves sentence punctuation and closing brackets out of the link', () => {
    assert.deepEqual(linkParts('See https://x.io/a. Or (https://x.io/b), done'), [
      'See ',
      { text: 'https://x.io/a', href: 'https://x.io/a' },
      '. Or (',
      { text: 'https://x.io/b', href: 'https://x.io/b' },
      '), done',
    ]);
  });

  it('keeps balanced parentheses inside a URL', () => {
    assert.deepEqual(linkParts('https://en.wikipedia.org/wiki/Foo_(bar)'), [
      { text: 'https://en.wikipedia.org/wiki/Foo_(bar)', href: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
    ]);
  });

  it('shows a markdown link by its label', () => {
    assert.deepEqual(linkParts('Opened [PR #12](https://github.com/o/r/pull/12).'), [
      'Opened ',
      { text: 'PR #12', href: 'https://github.com/o/r/pull/12' },
      '.',
    ]);
  });

  it('links an office://settings/ link to a setting the office opens itself', () => {
    assert.deepEqual(linkParts('Open [Tickets from](office://settings/ticket-source) or office://settings/voice.'), [
      'Open ',
      { text: 'Tickets from', href: 'office://settings/ticket-source', setting: 'ticket-source' },
      ' or ',
      { text: 'office://settings/voice', href: 'office://settings/voice', setting: 'voice' },
      '.',
    ]);
    // An https link is still an ordinary one, with no setting.
    assert.deepEqual(linkParts('[docs](https://x.io/settings/voice)'), [{ text: 'docs', href: 'https://x.io/settings/voice' }]);
  });

  it('never links any other office:// address', () => {
    assert.deepEqual(linkParts('[x](office://agents/a-1)'), ['[x](office://agents/a-1)']);
  });

  it('never links a non-http scheme', () => {
    assert.deepEqual(linkParts('[click](javascript:alert(1)) file:///etc/passwd'), [
      '[click](javascript:alert(1)) file:///etc/passwd',
    ]);
    assert.deepEqual(linkParts('[click](javascript:alert(1)) [x](office://agents/a-1)', true), [
      '[click](javascript:alert(1)) [x](office://agents/a-1)',
    ]);
  });

  it('links a markdown link to a file only when asked to', () => {
    assert.deepEqual(linkParts('See [a.ts](src/a.ts#L12) and [docs](https://x.io).', true), [
      'See ',
      { text: 'a.ts', href: 'src/a.ts#L12', file: { path: 'src/a.ts', line: 12 } },
      ' and ',
      { text: 'docs', href: 'https://x.io' },
      '.',
    ]);
    assert.deepEqual(linkParts('[Makefile](/Users/me/repo/Makefile:3)', true), [
      { text: 'Makefile', href: '/Users/me/repo/Makefile:3', file: { path: '/Users/me/repo/Makefile', line: 3 } },
    ]);
    assert.deepEqual(linkParts('[my notes](notes/my%20notes.md)', true), [
      { text: 'my notes', href: 'notes/my%20notes.md', file: { path: 'notes/my notes.md', line: null } },
    ]);
    assert.deepEqual(linkParts('See [a.ts](src/a.ts).'), ['See [a.ts](src/a.ts).']);
  });

  it('links a file in an angle-bracket destination, spaces and all, and a file with an accented name', () => {
    assert.deepEqual(linkParts('[report](</Users/me/My Project/report.json>)', true), [
      { text: 'report', href: '</Users/me/My Project/report.json>', file: { path: '/Users/me/My Project/report.json', line: null } },
    ]);
    assert.deepEqual(linkParts('[résumé](notes/r%C3%A9sum%C3%A9.json)', true), [
      { text: 'résumé', href: 'notes/r%C3%A9sum%C3%A9.json', file: { path: 'notes/résumé.json', line: null } },
    ]);
    assert.deepEqual(linkParts('[x](<https://x.io/a b>) [y](</a.ts>)'), ['[x](<https://x.io/a b>) [y](</a.ts>)']);
  });

  it('keeps balanced parentheses in a named address', () => {
    assert.deepEqual(linkParts('See [Foo](https://en.wikipedia.org/wiki/Foo_(bar)).'), [
      'See ',
      { text: 'Foo', href: 'https://en.wikipedia.org/wiki/Foo_(bar)' },
      '.',
    ]);
  });

  it('links only bare addresses when named links are off, keeping the markdown as written', () => {
    assert.deepEqual(linkParts('[docs](https://x.io/d) and [a.ts](src/a.ts)', true, false), [
      '[docs](',
      { text: 'https://x.io/d', href: 'https://x.io/d' },
      ') and [a.ts](src/a.ts)',
    ]);
  });

  it('leaves trailing punctuation out of a bare address', () => {
    assert.deepEqual(linkParts('curl https://x.io/a, then (https://x.io/b).', false, false), [
      'curl ',
      { text: 'https://x.io/a', href: 'https://x.io/a' },
      ', then (',
      { text: 'https://x.io/b', href: 'https://x.io/b' },
      ').',
    ]);
  });

  it('never links javascript: or file: when named links are off', () => {
    assert.deepEqual(linkParts('javascript:alert(1) file:///etc/passwd [x](javascript:alert(1))', true, false), [
      'javascript:alert(1) file:///etc/passwd [x](javascript:alert(1))',
    ]);
  });

  it('never links an address cut short with an ellipsis', () => {
    assert.deepEqual(linkParts('See https://x.io/very/lo…'), ['See https://x.io/very/lo…']);
  });
});

describe('setRichText file links', () => {
  type Fake = { tagName: string; className: string; title: string; type: string; text: string; children: Fake[]; listeners: Record<string, () => void> };
  const make = (tagName: string, text = ''): Fake => {
    const node: Fake = { tagName, className: '', title: '', type: '', text, children: [], listeners: {} };
    Object.defineProperty(node, 'textContent', {
      set(value: string) {
        node.text = value;
        node.children = [];
      },
    });
    return Object.assign(node, {
      appendChild: (child: Fake) => void node.children.push(child),
      append: (...kids: Fake[]) => void node.children.push(...kids),
      addEventListener: (type: string, fn: () => void) => void (node.listeners[type] = fn),
      setAttribute: () => {},
    });
  };
  const textOf = (node: Fake): string => node.text + node.children.map(textOf).join('');
  const links = (node: Fake): Fake[] => [...(node.className.includes('file-link') ? [node] : []), ...node.children.flatMap(links)];
  const anchors = (node: Fake): Array<Fake & { href?: string }> => [...(node.tagName === 'A' ? [node] : []), ...node.children.flatMap(anchors)];
  const parentOf = (root: Fake, child: Fake): Fake | undefined =>
    root.children.includes(child) ? root : root.children.map((c) => parentOf(c, child)).find(Boolean);
  const render = (text: string, fileLinks: boolean, draw: (root: HTMLElement) => void = (root) => setRichText(root, text, { fileLinks, copyFencedCode: true })): Fake => {
    const doc = globalThis as { document?: unknown };
    const before = doc.document;
    doc.document = { createElement: (tag: string) => make(tag.toUpperCase()), createTextNode: (t: string) => make('#text', t) };
    try {
      const root = make('DIV');
      draw(root as unknown as HTMLElement);
      return root;
    } finally {
      doc.document = before;
    }
  };

  it('draws a chat message naming files as links to each, with the words as written', () => {
    const root = render('See [report](</Users/me/My Project/report.json>), [résumé](notes/r%C3%A9sum%C3%A9.json) and `src/a.ts:7`, then run `npm test`.', true);
    assert.deepEqual(links(root).map((l) => [l.tagName, textOf(l), l.title]), [
      ['BUTTON', 'report', 'Open /Users/me/My Project/report.json'],
      ['BUTTON', 'résumé', 'Open notes/résumé.json'],
      ['BUTTON', 'src/a.ts:7', 'Open src/a.ts at line 7'],
    ]);
    assert.equal(textOf(root), 'See report, résumé and src/a.ts:7, then run npm test.');
  });

  it('leaves the same message unlinked where file links are off', () => {
    const root = render('See [report](</Users/me/My Project/report.json>) and `src/a.ts:7`.', false);
    assert.equal(links(root).length, 0);
    assert.equal(textOf(root), 'See [report](</Users/me/My Project/report.json>) and src/a.ts:7.');
  });

  it('links a web address written in code style, inside its code', () => {
    const root = render('Docs at `https://x.io/docs`, run `npm test` in `src/a.ts`.', true);
    const [a, ...rest] = anchors(root);
    assert.equal(rest.length, 0);
    assert.equal(a?.href, 'https://x.io/docs');
    assert.equal(parentOf(root, a!)?.tagName, 'CODE');
    assert.deepEqual(links(root).map(textOf), ['src/a.ts']);
    assert.equal(textOf(root), 'Docs at https://x.io/docs, run npm test in src/a.ts.');
  });

  it('links web addresses in a code block, word for word, and keeps its copy button', () => {
    const code = 'curl https://x.io/api.\n[docs](https://y.io/d)\n';
    const root = render('```sh\n' + code + '```\n', false);
    assert.deepEqual(anchors(root).map((a) => a.href), ['https://x.io/api', 'https://y.io/d']);
    const pre = root.children[0]!;
    assert.equal(textOf(pre.children[0]!), code);
    assert.ok(pre.children.some((c) => c.className === 'code-copy'));
  });

  it('never links javascript: or file: addresses written in code', () => {
    const root = render('`javascript:alert(1)` and\n```\nfile:///etc/passwd\n```\n', true);
    assert.equal(anchors(root).length, 0);
    assert.equal(links(root).length, 0);
  });

  it('draws plain text with its web addresses linked and nothing else changed', () => {
    const text = 'Ran `x` at **https://x.io/a** and [b](https://x.io/b).';
    const root = render(text, false, (node) => setLinkedText(node, text));
    assert.deepEqual(anchors(root).map((a) => a.href), ['https://x.io/a', 'https://x.io/b']);
    assert.equal(textOf(root), text);
  });
});

describe('fileRef', () => {
  it('takes code naming a file, with an optional line', () => {
    assert.deepEqual(fileRef('packages/ui/src/ui/dom.ts'), { path: 'packages/ui/src/ui/dom.ts', line: null });
    assert.deepEqual(fileRef('config.json:42'), { path: 'config.json', line: 42 });
    assert.deepEqual(fileRef('src/a.ts:12:5'), { path: 'src/a.ts', line: 12 });
    assert.deepEqual(fileRef('src/a.ts#L3-L9'), { path: 'src/a.ts', line: 3 });
    assert.deepEqual(fileRef('/Users/me/report.pdf'), { path: '/Users/me/report.pdf', line: null });
    assert.deepEqual(fileRef('~/notes/plan.md'), { path: '~/notes/plan.md', line: null });
    assert.deepEqual(fileRef('app/[id]/page.tsx'), { path: 'app/[id]/page.tsx', line: null });
    assert.deepEqual(fileRef('src/.env'), { path: 'src/.env', line: null });
    assert.deepEqual(fileRef('notes/résumé.json:2'), { path: 'notes/résumé.json', line: 2 });
  });

  it('leaves commands, code, branches, addresses and versions alone', () => {
    for (const text of [
      'npm test',
      'store.patch()',
      'process.env',
      'cfg.port',
      'origin/main',
      'feat/new-thing',
      '@agent-office/ui',
      'https://x.io/a.json',
      'localhost:4318',
      '127.0.0.1',
      '0.7.10',
      '/api/agents/:id/file',
      'packages/ui/',
      '..',
    ]) {
      assert.equal(fileRef(text), null, text);
    }
  });
});

describe('richParts', () => {
  const t = (text: string) => ({ kind: 'text', text });
  const code = (text: string) => ({ kind: 'code', text });

  it('leaves plain text alone', () => {
    assert.deepEqual(richParts('nothing to see'), [t('nothing to see')]);
  });

  it('bolds a list item lead-in and keeps the rest', () => {
    assert.deepEqual(richParts('4. **Verify:**\n   - Run the tests'), [
      t('4. '),
      { kind: 'strong', parts: [t('Verify:')] },
      t('\n   - Run the tests'),
    ]);
  });

  it('keeps code inside bold as code', () => {
    assert.deepEqual(richParts('**Change the copy** in `a.json`'), [
      { kind: 'strong', parts: [t('Change the copy')] },
      t(' in '),
      code('a.json'),
    ]);
    assert.deepEqual(richParts('**see `x`**'), [{ kind: 'strong', parts: [t('see '), code('x')] }]);
  });

  it('italicises single stars that hug their text', () => {
    assert.deepEqual(richParts('this is *really* it'), [t('this is '), { kind: 'em', parts: [t('really')] }, t(' it')]);
  });

  it('leaves arithmetic, globs in code and identifiers alone', () => {
    assert.deepEqual(richParts('a * b * c'), [t('a * b * c')]);
    assert.deepEqual(richParts('the `*Lens` icons'), [t('the '), code('*Lens'), t(' icons')]);
    assert.deepEqual(richParts('foo*bar*baz'), [t('foo*bar*baz')]);
  });

  it('shows a heading line bold without its hashes', () => {
    assert.deepEqual(richParts('## Plan\nSteps'), [{ kind: 'strong', parts: [t('Plan')] }, t('\nSteps')]);
    assert.deepEqual(richParts('issue #12 is open'), [t('issue #12 is open')]);
  });

  it('only takes a cut-off code span at the very end', () => {
    assert.deepEqual(richParts('run `npm te…'), [t('run '), code('npm te…')]);
    assert.deepEqual(richParts('`a…\nmore'), [t('`a…\nmore')]);
  });

  it('extracts a fenced code block with language tag', () => {
    const input = '```ts\nconst x = 1;\n```';
    assert.deepEqual(richParts(input), [{ kind: 'fenced', text: 'const x = 1;\n', lang: 'ts' }]);
  });

  it('extracts a fenced code block without language tag', () => {
    const input = '```\nplain code\n```';
    assert.deepEqual(richParts(input), [{ kind: 'fenced', text: 'plain code\n', lang: null }]);
  });

  it('handles mixed fenced blocks and inline formatting', () => {
    const input = 'See **this** code:\n```js\nfoo();\n```\nThen run `npm test`.';
    assert.deepEqual(richParts(input), [
      t('See '),
      { kind: 'strong', parts: [t('this')] },
      t(' code:\n'),
      { kind: 'fenced', text: 'foo();\n', lang: 'js' },
      t('Then run '),
      code('npm test'),
      t('.'),
    ]);
  });

  it('handles multiple fenced blocks', () => {
    const input = '```a\nfirst\n```\nmiddle\n```b\nsecond\n```';
    assert.deepEqual(richParts(input), [
      { kind: 'fenced', text: 'first\n', lang: 'a' },
      t('middle\n'),
      { kind: 'fenced', text: 'second\n', lang: 'b' },
    ]);
  });

  it('does not parse inline formatting inside fenced blocks', () => {
    const input = '```\n**bold** and `code`\n```';
    assert.deepEqual(richParts(input), [{ kind: 'fenced', text: '**bold** and `code`\n', lang: null }]);
  });

  it('treats HTML-like content as plain text (no script execution)', () => {
    const input = '<script>alert(1)</script>';
    assert.deepEqual(richParts(input), [t('<script>alert(1)</script>')]);
  });

  it('treats HTML tags inside fenced blocks as plain text', () => {
    const input = '```html\n<div onclick="evil()">click</div>\n```';
    assert.deepEqual(richParts(input), [{ kind: 'fenced', text: '<div onclick="evil()">click</div>\n', lang: 'html' }]);
  });

  it('does not allow injection via language tag', () => {
    const input = '```"><script>alert(1)</script>\ncode\n```';
    // Still a code block, but a tag that is not a plain language name is dropped.
    assert.deepEqual(richParts(input), [{ kind: 'fenced', text: 'code\n', lang: null }]);
  });

  it('takes a language tag with a dash, a plus or words after it', () => {
    assert.deepEqual(richParts('```shell-session\n$ npm test\n```'), [{ kind: 'fenced', text: '$ npm test\n', lang: 'shell-session' }]);
    assert.deepEqual(richParts('```c++\nint x;\n```'), [{ kind: 'fenced', text: 'int x;\n', lang: 'c++' }]);
    assert.deepEqual(richParts('```ts title="a.ts"\nconst a = 1;\n```'), [{ kind: 'fenced', text: 'const a = 1;\n', lang: 'ts' }]);
  });

  it('takes a code block indented under a list item, dedented', () => {
    assert.deepEqual(richParts('1. Run:\n   ```sh\n   npm test\n     --watch\n   ```\n2. Done'), [
      t('1. Run:\n'),
      { kind: 'fenced', text: 'npm test\n  --watch\n', lang: 'sh' },
      t('2. Done'),
    ]);
  });

  it('closes a block on a longer fence or one with spaces after it, and not on the other mark', () => {
    assert.deepEqual(richParts('```\ncode\n```  \nafter'), [{ kind: 'fenced', text: 'code\n', lang: null }, t('after')]);
    assert.deepEqual(richParts('~~~\na\n```\n~~~~'), [{ kind: 'fenced', text: 'a\n```\n', lang: null }]);
    assert.deepEqual(richParts('````md\n```js\nx\n```\n````'), [{ kind: 'fenced', text: '```js\nx\n```\n', lang: 'md' }]);
  });

  it('runs a block not yet closed to the end, as a reply streaming in has it', () => {
    assert.deepEqual(richParts('Here:\n```sh\nnpm te'), [t('Here:\n'), { kind: 'fenced', text: 'npm te\n', lang: 'sh' }]);
  });

  it('takes a code block written with Windows line ends', () => {
    assert.deepEqual(richParts('```sh\r\nnpm test\r\n```\r\nok'), [{ kind: 'fenced', text: 'npm test\n', lang: 'sh' }, t('ok')]);
  });

  it('leaves three backticks on one line as inline code', () => {
    assert.deepEqual(richParts('```npm test```'), [code('npm test')]);
  });

  it('takes a code span in double backticks with backticks inside', () => {
    assert.deepEqual(richParts('Use ``a `b` c`` here'), [t('Use '), code('a `b` c'), t(' here')]);
    assert.deepEqual(richParts('the `` ` `` key'), [t('the '), code('`'), t(' key')]);
  });

  describe('tables', () => {
    const cell = (text: string) => (text ? [t(text)] : []);

    it('draws a table between paragraphs', () => {
      const input = 'Copy to check:\n| Where | What I used |\n|---|---|\n| Title | "Scope" |\n| Summary | "File" |\nThat is all.';
      assert.deepEqual(richParts(input), [
        t('Copy to check:\n'),
        { kind: 'table', head: [cell('Where'), cell('What I used')], rows: [[cell('Title'), cell('"Scope"')], [cell('Summary'), cell('"File"')]] },
        t('That is all.'),
      ]);
    });

    it('takes a table without outer pipes, and keeps formatting in its cells', () => {
      assert.deepEqual(richParts('Name | Note\n:--- | ---:\n**a** | `x \\| y`'), [
        { kind: 'table', head: [cell('Name'), cell('Note')], rows: [[[{ kind: 'strong', parts: [t('a')] }], [code('x | y')]]] },
      ]);
    });

    it('pads short rows and drops extra cells', () => {
      assert.deepEqual(richParts('| a | b |\n|---|---|\n| 1 |\n| 1 | 2 | 3 |'), [
        { kind: 'table', head: [cell('a'), cell('b')], rows: [[cell('1'), cell('')], [cell('1'), cell('2')]] },
      ]);
    });

    it('leaves pipes with no divider, or a divider of another width, as text', () => {
      assert.deepEqual(richParts('a | b\nc | d'), [t('a | b\nc | d')]);
      assert.deepEqual(richParts('a | b\n---\nc'), [t('a | b\n---\nc')]);
    });

    it('leaves a one-cell line over a plain rule as text, but takes a piped one-column table', () => {
      assert.deepEqual(richParts('| note: this is not a table\n---\nnext'), [t('| note: this is not a table\n---\nnext')]);
      assert.deepEqual(richParts('| a |\n|---|\n| 1 |'), [{ kind: 'table', head: [cell('a')], rows: [[cell('1')]] }]);
    });

    it('leaves a table inside a fenced block as code', () => {
      const input = '```\n| a | b |\n|---|---|\n```';
      assert.deepEqual(richParts(input), [{ kind: 'fenced', text: '| a | b |\n|---|---|\n', lang: null }]);
    });
  });

  describe('quotes', () => {
    const quote = (...parts: object[]) => ({ kind: 'blockquote', parts });

    it('takes a one-line quote between paragraphs, without its marker', () => {
      assert.deepEqual(richParts('Send him:\n> Hi Matt\nThat is all.'), [t('Send him:\n'), quote(t('Hi Matt')), t('That is all.')]);
    });

    it('keeps a bare > as a blank line inside one quote', () => {
      assert.deepEqual(richParts('> Hi Matt, two questions:\n>\n> 1. When?\n> 2. Who?\n>\n> Context: tests.'), [
        quote(t('Hi Matt, two questions:\n\n1. When?\n2. Who?\n\nContext: tests.')),
      ]);
    });

    it('keeps formatting inside a quote', () => {
      assert.deepEqual(richParts('> run `npm test` **now**'), [
        quote(t('run '), code('npm test'), t(' '), { kind: 'strong', parts: [t('now')] }),
      ]);
    });

    it('nests a quote inside a quote, with or without a space between markers', () => {
      for (const input of ['>> Hi Matt', '> > Hi Matt']) assert.deepEqual(richParts(input), [quote(quote(t('Hi Matt')))], input);
      assert.deepEqual(richParts('> asked:\n>> Hi Matt\n> reply'), [quote(t('asked:\n'), quote(t('Hi Matt')), t('reply'))]);
    });

    it('leaves a > further along a line as text', () => {
      assert.deepEqual(richParts('a > b\nx -> y'), [t('a > b\nx -> y')]);
    });

    it('leaves a > inside a fenced block as code', () => {
      assert.deepEqual(richParts('```\n> not a quote\n```'), [{ kind: 'fenced', text: '> not a quote\n', lang: null }]);
    });
  });
});

describe('icon buttons', () => {
  /** Emoji and pictographs, which buttons must never use for an icon. */
  const EMOJI = /\p{Extended_Pictographic}/u;

  it('draw every icon as an SVG hidden from screen readers, never an emoji', () => {
    for (const [name, paths] of Object.entries(BUTTON_ICONS)) {
      const svg = iconSvg(paths);
      assert.match(svg, /^<svg class="btn-icon"[^>]*aria-hidden="true">/, name);
      assert.doesNotMatch(svg, EMOJI, name);
    }
  });

  it('are sized by the stylesheet, since an SVG with no size collapses in a small button', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    assert.match(css, /^\.btn-icon \{[^}]*width: \d+px;[^}]*height: \d+px;/m);
    assert.match(css, /^\.btn\.small \.btn-icon \{[^}]*width: \d+px;/m);
  });

  it('draw every text icon, such as the office cat\'s, as an SVG hidden from screen readers, never an emoji', () => {
    for (const [name, paths] of Object.entries(TEXT_ICONS)) {
      const svg = iconSvg(paths, 'text-icon');
      assert.match(svg, /^<svg class="text-icon"[^>]*aria-hidden="true">/, name);
      assert.doesNotMatch(svg, EMOJI, name);
    }
  });

  it('put a text icon before its text, sized to the letters', () => {
    const doc = globalThis as { document?: unknown };
    const before = doc.document;
    doc.document = { createTextNode: (text: string) => ({ text }) };
    try {
      const added: unknown[] = [];
      const node = { innerHTML: '', appendChild: (n: unknown) => void added.push(n) };
      assert.equal(iconText(node as unknown as HTMLElement, TEXT_ICONS.asleep, 'Byte'), node);
      assert.equal(node.innerHTML, iconSvg(TEXT_ICONS.asleep, 'text-icon'));
      assert.deepEqual(added, [{ text: 'Byte' }]);
    } finally {
      doc.document = before;
    }
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    assert.match(css, /^\.text-icon \{[^}]*width: [\d.]+em;[^}]*height: [\d.]+em;/m);
  });

  it('give the attach button a paperclip icon and a name', () => {
    const made: Array<Record<string, unknown>> = [];
    const doc = globalThis as { document?: unknown };
    const before = doc.document;
    doc.document = {
      createElement: (tag: string) => {
        const node: Record<string, unknown> = { tagName: tag.toUpperCase(), attrs: {} as Record<string, string> };
        node.setAttribute = (k: string, v: string) => void ((node.attrs as Record<string, string>)[k] = v);
        made.push(node);
        return node;
      },
    };
    try {
      const button = attachButton() as unknown as Record<string, unknown>;
      assert.equal(button.type, 'button');
      assert.equal((button.attrs as Record<string, string>)['aria-label'], 'Attach files');
      assert.equal(button.innerHTML, iconSvg(BUTTON_ICONS.attach));
      assert.equal(button.textContent, undefined);
    } finally {
      doc.document = before;
    }
  });
});

/** Just enough of a DOM node for searchClear: children, events, focus. */
type FakeNode = {
  tagName: string;
  className?: string;
  type?: string;
  title?: string;
  value: string;
  hidden?: boolean;
  innerHTML?: string;
  attrs: Record<string, string>;
  children: FakeNode[];
  parentNode: FakeNode | null;
  focused: boolean;
  fired: string[];
  setAttribute(k: string, v: string): void;
  addEventListener(type: string, fn: () => void): void;
  dispatchEvent(e: Event): boolean;
  click(): void;
  focus(): void;
  append(...nodes: FakeNode[]): void;
  replaceWith(node: FakeNode): void;
};

function fakeNode(tag: string): FakeNode {
  const listeners: Record<string, Array<() => void>> = {};
  const node: FakeNode = {
    tagName: tag.toUpperCase(),
    value: '',
    attrs: {},
    children: [],
    parentNode: null,
    focused: false,
    fired: [],
    setAttribute: (k, v) => void (node.attrs[k] = v),
    addEventListener: (type, fn) => void (listeners[type] ??= []).push(fn),
    dispatchEvent: (e) => {
      node.fired.push(e.type);
      for (const fn of listeners[e.type] ?? []) fn();
      return true;
    },
    click: () => node.dispatchEvent(new Event('click')),
    focus: () => void (node.focused = true),
    append: (...nodes) => {
      for (const n of nodes) {
        n.parentNode = node;
        node.children.push(n);
      }
    },
    replaceWith: (other) => {
      const parent = node.parentNode!;
      parent.children[parent.children.indexOf(node)] = other;
      other.parentNode = parent;
      node.parentNode = null;
    },
  };
  return node;
}

describe('searchClear', () => {
  const withFakeDocument = (run: () => void): void => {
    const doc = globalThis as { document?: unknown };
    const before = doc.document;
    doc.document = { createElement: fakeNode };
    try {
      run();
    } finally {
      doc.document = before;
    }
  };

  it('wraps the box where it stands and draws an icon, not the browser glyph', () => {
    withFakeDocument(() => {
      const line = fakeNode('div');
      const input = fakeNode('input');
      line.append(input);
      const wrap = searchClear(input as unknown as HTMLInputElement) as unknown as FakeNode;
      const button = wrap.children[1]!;

      assert.equal(line.children[0], wrap);
      assert.equal(wrap.children[0], input);
      assert.equal(button.type, 'button');
      assert.equal(button.attrs['aria-label'], 'Clear search');
      assert.equal(button.innerHTML, iconSvg(BUTTON_ICONS.close));
    });
  });

  it('shows only while the box has text', () => {
    withFakeDocument(() => {
      const input = fakeNode('input');
      const button = (searchClear(input as unknown as HTMLInputElement) as unknown as FakeNode).children[1]!;
      assert.equal(button.hidden, true);

      input.value = 'abc';
      input.dispatchEvent(new Event('input'));
      assert.equal(button.hidden, false);
    });
  });

  it('shows at once for a box that already has text', () => {
    withFakeDocument(() => {
      const input = fakeNode('input');
      input.value = 'kept';
      const button = (searchClear(input as unknown as HTMLInputElement) as unknown as FakeNode).children[1]!;
      assert.equal(button.hidden, false);
    });
  });

  it('empties the box, fires input so results update, and puts the cursor back', () => {
    withFakeDocument(() => {
      const input = fakeNode('input');
      const button = (searchClear(input as unknown as HTMLInputElement) as unknown as FakeNode).children[1]!;
      let seen: string | null = null;
      input.addEventListener('input', () => void (seen = input.value));
      input.value = 'abc';
      input.dispatchEvent(new Event('input'));
      input.fired = [];

      button.click();

      assert.equal(input.value, '');
      assert.deepEqual(input.fired, ['input']);
      assert.equal(seen, '');
      assert.equal(input.focused, true);
      assert.equal(button.hidden, true);
    });
  });

  it('hides the browser clear button on every search box', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    assert.match(css, /input\[type='search'\]::-webkit-search-cancel-button \{[^}]*-webkit-appearance: none;/);
  });

  it('gives the standup and the popovers the same thin scrollbar as the side panels', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    const group = css.match(/^:is\(([^)]*)\) \{\n  scrollbar-width: thin;/m)?.[1];
    assert.ok(group, 'the shared scrollbar group');
    const selectors = group.split(',').map((s) => s.trim());
    for (const s of ['.pb', '.standup-content', '.slash-menu', '.filter-pop', '.usage-pop', '.library-content']) {
      assert.ok(selectors.includes(s), s);
    }
  });
});

describe('no emoji in the UI', () => {
  /**
   * Emoji, and glyphs that stand in for an icon: × to close, ↻, ♪, ✓ and ⚠.
   * Arrows are allowed, since prose ("Settings → Toolkit") and shortcut key
   * names use them as text.
   */
  const BANNED = /\p{Extended_Pictographic}|[×✓✔↻♪⚠]|&times;/u;
  /** Glyphs drawn as pixel art on the Bug Blaster canvas, not shown as text. */
  const ALLOWED: Record<string, RegExp> = { 'ui/bugblaster.ts': /♥/gu };
  const root = new URL('../', import.meta.url);

  const sources = (dir: URL, rel = ''): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((d) => {
      if (d.isDirectory()) return sources(new URL(`${d.name}/`, dir), `${rel}${d.name}/`);
      return /\.(ts|css)$/.test(d.name) && !d.name.endsWith('.test.ts') ? [`${rel}${d.name}`] : [];
    });

  /** Lines a person sees, skipping comments, which may name a glyph. */
  const shown = (text: string): Array<[number, string]> =>
    text
      .split('\n')
      .map((line, i) => [i + 1, line] as [number, string])
      .filter(([, line]) => !/^\s*(\/\/|\/?\*)/.test(line));

  it('uses icons in src, never an emoji or a glyph button', () => {
    const found: string[] = [];
    for (const file of sources(root)) {
      const text = readFileSync(new URL(file, root), 'utf8');
      for (const [n, line] of shown(text)) {
        const rest = ALLOWED[file] ? line.replace(ALLOWED[file], '') : line;
        if (BANNED.test(rest)) found.push(`${file}:${n}: ${line.trim()}`);
      }
    }
    assert.deepEqual(found, []);
  });

  it('uses icons in index.html too', () => {
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const found = html.split('\n').flatMap((line, i) => (BANNED.test(line) ? [`index.html:${i + 1}: ${line.trim()}`] : []));
    assert.deepEqual(found, []);
  });
});

describe('setRichText links', () => {
  it('carry the rich-link class so the stylesheet can colour them', () => {
    const doc = globalThis as { document?: unknown };
    const before = doc.document;
    const node = (tag: string): Record<string, unknown> => {
      const n: Record<string, unknown> = { tagName: tag.toUpperCase(), children: [] as unknown[] };
      n.appendChild = (c: unknown) => void (n.children as unknown[]).push(c);
      n.addEventListener = () => {};
      return n;
    };
    doc.document = { createElement: node, createTextNode: (text: string) => ({ text }) };
    try {
      const host = node('div');
      setRichText(host as unknown as HTMLElement, 'PR: https://github.com/o/r/pull/12');
      const link = (host.children as Array<Record<string, unknown>>).find((c) => c.tagName === 'A');
      assert.equal(link?.className, 'rich-link');
      assert.equal(link?.href, 'https://github.com/o/r/pull/12');
    } finally {
      doc.document = before;
    }
  });

  it('open an office://settings/ link in the office, with no new window', () => {
    const g = globalThis as { document?: unknown; window?: unknown };
    const before = { document: g.document, window: g.window };
    const node = (tag: string): Record<string, unknown> => {
      const n: Record<string, unknown> = { tagName: tag.toUpperCase(), children: [] as unknown[], clicks: [] as unknown[] };
      n.appendChild = (c: unknown) => void (n.children as unknown[]).push(c);
      n.addEventListener = (_type: string, fn: unknown) => void (n.clicks as unknown[]).push(fn);
      return n;
    };
    const opened: unknown[] = [];
    g.document = { createElement: node, createTextNode: (text: string) => ({ text }) };
    g.window = { dispatchEvent: (e: CustomEvent) => void opened.push([e.type, e.detail]), open: () => assert.fail('opened a window') };
    try {
      const host = node('div');
      setRichText(host as unknown as HTMLElement, 'See [Tickets from](office://settings/ticket-source).');
      const link = (host.children as Array<Record<string, unknown>>).find((c) => c.tagName === 'A')!;
      assert.equal(link.target, undefined);
      let prevented = false;
      for (const fn of link.clicks as Array<(e: unknown) => void>) fn({ preventDefault: () => { prevented = true; }, stopPropagation: () => {} });
      assert.equal(prevented, true);
      assert.deepEqual(opened, [['open-setting', 'ticket-source']]);
    } finally {
      g.document = before.document;
      g.window = before.window;
    }
  });

  it('are given a readable colour instead of the browser default blue', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    assert.match(css, /^\.rich-link \{[^}]*color: var\(--ink\);/m);
    assert.match(css, /^\.attach-name \{[^}]*color: var\(--ink\);/m);
  });
});
