import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { htmlText, safeUrl } from './sanitize.js';

// sanitizeHtml needs a DOM; packages/admin/tests/sanitize.test.ts runs it under
// jsdom against the byte-identical admin copy of this file.

describe('safeUrl', () => {
  it('keeps absolute http(s) links and images, and mailto links', () => {
    assert.equal(safeUrl('https://theagentoffice.app/a?b=1', 'link'), 'https://theagentoffice.app/a?b=1');
    assert.equal(safeUrl(' http://x.test ', 'image'), 'http://x.test/');
    assert.equal(safeUrl('mailto:hello@theagentoffice.app', 'link'), 'mailto:hello@theagentoffice.app');
  });

  it('refuses script, data and relative URLs, however they are disguised', () => {
    for (const url of ['javascript:alert(1)', 'JaVaScRiPt:alert(1)', 'java\tscript:alert(1)', '\u0000javascript:alert(1)', 'vbscript:x', 'data:text/html,<script>alert(1)</script>', '/relative', '//evil.test/x', 'file:///etc/passwd']) {
      assert.equal(safeUrl(url, 'link'), null, url);
    }
    assert.equal(safeUrl('mailto:a@b.test', 'image'), null);
    assert.equal(safeUrl('data:image/png;base64,AAAA', 'image'), null);
  });
});

describe('htmlText', () => {
  it('drops tags, comments, scripts and styles and decodes the common entities', () => {
    assert.equal(htmlText('<p>a &lt;b&gt; &quot;c&quot; &#39;d&#39;</p><!-- x --><script>evil()</script>').replace(/\s+/g, ' ').trim(), 'a <b> "c" \'d\'');
  });
});
