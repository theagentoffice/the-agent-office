import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { BugReports, fetchReport, findReportLinks, lockedBrief, readBugReport, reportBrief, reportView } from './bug-report.js';
import {
  isLocked,
  newLock,
  newPassword,
  normalizePassword,
  openReport,
  pagePath,
  PASSWORD_ROUNDS,
  PasswordError,
  reportTitle,
  sealReport,
  scrubBody,
  scrubHtml,
  scrubText,
  scrubUrl,
  type ReportLink,
} from './bug-report-format.js';
import { fixtureReport, fixtureV1Report, sealedFixture } from './bug-report-fixture.js';
import { ReportPasswords } from './report-passwords.js';

const ID = 'abcdefgh12345678';
const PASSWORD = 'abcd-efgh-jkmn-pqrs';

async function sealed(password: string | null = PASSWORD) {
  const { bytes, key } = await sealReport(fixtureReport(), await newLock(password));
  const link: ReportLink = { id: ID, key, url: `https://theagentoffice.app/r/${ID}#${key}` };
  return { bytes, key, link };
}

describe('sealing with the link and a password', () => {
  it('makes 16-letter passwords of 80 random bits, with nothing that reads as something else', () => {
    const made = new Set(Array.from({ length: 200 }, newPassword));
    assert.equal(made.size, 200);
    for (const p of made) assert.match(p, /^[0-9a-hjkmnp-tv-z]{4}(-[0-9a-hjkmnp-tv-z]{4}){3}$/);
    assert.ok(PASSWORD_ROUNDS >= 600_000);
  });

  it('reads a password as typed: any case, spaces or dashes, and i, l and o for 1 and 0', () => {
    assert.equal(normalizePassword(' ABCD efgh-JKMN pqrs '), 'abcdefghjkmnpqrs');
    assert.equal(normalizePassword('1l0o'), '1100');
  });

  it('opens only with both the link\'s key and the password', async () => {
    const { bytes, key } = await sealed();
    assert.equal(isLocked(bytes), true);
    assert.deepEqual(await openReport(bytes, key, PASSWORD), fixtureReport());
    assert.deepEqual(await openReport(bytes, key, 'ABCD EFGH JKMN PQRS'), fixtureReport(), 'as typed');
    await assert.rejects(openReport(bytes, key), (err: unknown) => err instanceof PasswordError && !err.given && /needs its password/.test(err.message));
    await assert.rejects(openReport(bytes, key, newPassword()), (err: unknown) => err instanceof PasswordError && err.given && err.message === 'That password doesn\'t open this report.');
    const other = await sealed();
    await assert.rejects(openReport(bytes, other.key, PASSWORD), PasswordError, 'another link\'s key with the right password');
    assert.ok(!new TextDecoder().decode(bytes).includes('shop.example'), 'ciphertext only');
  });

  it('binds the salt to the ciphertext, so a changed header doesn\'t open', async () => {
    const { bytes, key } = await sealed();
    const tampered = new Uint8Array(bytes);
    tampered[6] = tampered[6]! ^ 1;
    await assert.rejects(openReport(tampered, key, PASSWORD), PasswordError);
  });

  it('still opens an older report with the link alone, whatever password is given', async () => {
    const lock = await newLock(null);
    const { bytes, key } = await sealReport(fixtureV1Report(), lock);
    assert.equal(isLocked(bytes), false);
    const opened = await openReport(bytes, key);
    assert.equal(opened.version, 1);
    assert.deepEqual(opened.items.map((i) => [i.note, i.expected, i.actual]), fixtureV1Report().items.map((i) => ['', i.expected, i.actual]));
    assert.deepEqual(await openReport(bytes, key, 'anything'), opened);
  });

  it('names a report by its first note, or an older one by its Actual', () => {
    assert.equal(reportTitle(fixtureReport()), 'The total says "$0.00", it should be "$42.00"');
    assert.equal(reportTitle(fixtureV1Report()), 'It says "$0.00"');
    assert.equal(reportTitle({ ...fixtureReport(), items: [] }), 'Issue report');
  });
});

describe('the office\'s report passwords', () => {
  const sealer = { encrypt: async (v: string) => `sealed:${[...v].reverse().join('')}`, decrypt: async (v: string) => [...v.slice(7)].reverse().join('') };

  it('keep a password sealed in their file until the report expires', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'report-passwords-'));
    const file = join(dir, 'report-passwords.json');
    let now = 1_000;
    const store = new ReportPasswords(sealer, file, () => now);
    await store.save(ID, PASSWORD, 2_000);
    assert.ok(!readFileSync(file, 'utf8').includes(PASSWORD), 'only sealed in the file');
    assert.equal(statSync(file).mode & 0o777, 0o600);
    assert.equal(await new ReportPasswords(sealer, file, () => now).get(ID), PASSWORD, 'after a restart');
    now = 2_000;
    assert.equal(await store.get(ID), null, 'gone once the report expired');
    assert.ok(!readFileSync(file, 'utf8').includes(ID), 'and gone from the file');
  });

  it('take an expired report\'s password out of the file with nobody asking for it', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'report-passwords-'));
    const file = join(dir, 'report-passwords.json');
    let now = 1_000;
    const store = new ReportPasswords(sealer, file, () => now);
    await store.save(ID, PASSWORD, 2_000);
    await store.save('otherreport00001', PASSWORD, 9_000);
    now = 2_000;
    store.prune();
    const left = readFileSync(file, 'utf8');
    assert.ok(!left.includes(ID) && left.includes('otherreport00001'), 'only the expired one goes');
  });

  it('keep it in memory only without the desktop app\'s keychain', async () => {
    const store = new ReportPasswords(null, null);
    await store.save(ID, PASSWORD, Date.now() + 60_000);
    assert.equal(await store.get(ID), PASSWORD);
    assert.equal(await new ReportPasswords(null, null).get(ID), null);
  });
});

describe('report links', () => {
  it('are found in ticket text and chat messages, once each, with or without www', () => {
    const key = 'k'.repeat(43);
    const text = `See https://theagentoffice.app/r/${ID}#${key} and again (https://www.theagentoffice.app/r/${ID}#${key}). Also https://theagentoffice.app/r/zzzzzzzzzzzzzzzz#${'Z'.repeat(43)}.`;
    assert.deepEqual(findReportLinks(text).map((l) => l.id), [ID, 'zzzzzzzzzzzzzzzz']);
    assert.equal(findReportLinks(text)[0]!.url, `https://theagentoffice.app/r/${ID}#${key}`);
  });

  it('need the key: a link without its #fragment is no report', () => {
    assert.deepEqual(findReportLinks(`https://theagentoffice.app/r/${ID}`), []);
    assert.deepEqual(findReportLinks(`https://theagentoffice.app/r/${ID}#short`), []);
  });
});

describe('fetchReport', () => {
  it('fetches the ciphertext by id only and opens it with the key from the link', async () => {
    const { bytes, link } = await sealed();
    let asked = '';
    const fake = (async (url: string) => {
      asked = url;
      return new Response(bytes);
    }) as typeof fetch;
    const report = await fetchReport(link, 'https://api.test/bug-report', fake, PASSWORD);
    assert.equal(asked, `https://api.test/bug-report?id=${ID}`, 'the key and the password never leave the office');
    assert.deepEqual(report, fixtureReport());
  });

  it('says why when the report is gone or the key is wrong', async () => {
    const { bytes, link } = await sealed(null);
    const gone = (async () => new Response(JSON.stringify({ error: 'This report expired after 30 days.' }), { status: 410 })) as typeof fetch;
    await assert.rejects(fetchReport(link, 'https://api.test', gone), /expired after 30 days/);
    const other = await sealed(null);
    const wrong = (async () => new Response(bytes)) as typeof fetch;
    await assert.rejects(fetchReport({ ...link, key: other.key }, 'https://api.test', wrong), /does not open/);
  });

  it('is fetched once per report, and again after a failure', async () => {
    const { bytes, link } = await sealed(null);
    let calls = 0;
    const reports = new BugReports(async () => {
      calls++;
      if (calls === 1) throw new Error('offline');
      return bytes;
    });
    await assert.rejects(reports.get(link), /offline/);
    await reports.get(link);
    await reports.get(link);
    assert.equal(calls, 2);
  });

  it('waits on a locked report\'s password, then opens it with the one saved', async () => {
    const key = 'K'.repeat(43);
    const link: ReportLink = { id: ID, key, url: `https://theagentoffice.app/r/${ID}#${key}` };
    const bytes = await sealedFixture(key, PASSWORD);
    let calls = 0;
    const passwords = new ReportPasswords(null, null);
    const reports = new BugReports(async () => (calls++, bytes), passwords);
    assert.equal(await reports.locked(link), true);
    await assert.rejects(reports.get(link), PasswordError);
    await assert.rejects(reports.unlock(link, newPassword()), /That password doesn't open this report/);
    assert.deepEqual(await reports.unlock(link, PASSWORD), fixtureReport());
    assert.equal(await reports.locked(link), false);
    assert.equal(await passwords.get(ID), PASSWORD, 'kept for the next time');
    // Another office run, with the password saved: opened without asking.
    assert.deepEqual(await new BugReports(async () => bytes, passwords).get(link), fixtureReport());
    assert.equal(calls, 1, 'fetched once');
  });

  it('opens a report it already opened only with that link\'s own key, since an id is no secret', async () => {
    const key = 'K'.repeat(43);
    const link: ReportLink = { id: ID, key, url: `https://theagentoffice.app/r/${ID}#${key}` };
    const forged: ReportLink = { ...link, key: 'A'.repeat(43), url: `https://theagentoffice.app/r/${ID}#${'A'.repeat(43)}` };
    const bytes = await sealedFixture(key, PASSWORD);
    const reports = new BugReports(async () => bytes, new ReportPasswords(null, null));
    await reports.unlock(link, PASSWORD);
    await assert.rejects(reports.get(forged), PasswordError);
    assert.equal(await reports.locked(forged), false, 'no password asked for: the key is wrong, whatever the password');
    await assert.rejects(reports.unlock(forged, PASSWORD), PasswordError);
    assert.deepEqual(await reports.get(link), fixtureReport());
  });

  it('keeps no password for a report from before passwords, and none past 30 days from now', async () => {
    const key = 'K'.repeat(43);
    const link: ReportLink = { id: ID, key, url: `https://theagentoffice.app/r/${ID}#${key}` };
    const passwords = new ReportPasswords(null, null);
    await new BugReports(async () => sealedFixture(key, null), passwords).unlock(link, 'my-bank-password');
    assert.equal(await passwords.get(ID), null);

    const saved: number[] = [];
    const watching = Object.assign(new ReportPasswords(null, null), { save: async (_id: string, _p: string, expiresAt: number) => void saved.push(expiresAt) });
    const future = { ...fixtureReport(), createdAt: Date.now() + 1000 * 86_400_000 };
    await new BugReports(async () => sealedFixture(key, PASSWORD, future), watching).unlock(link, PASSWORD);
    assert.ok(saved[0]! <= Date.now() + 30 * 86_400_000, 'a report claiming to be made later is kept 30 days at most');
  });
});

describe('what a worker reads', () => {
  const report = fixtureReport();
  const link: ReportLink = { id: ID, key: 'k'.repeat(43), url: `https://theagentoffice.app/r/${ID}#${'k'.repeat(43)}` };

  it('briefs the worker on the report and the read, replay, change, replay loop', () => {
    const brief = reportBrief(report, link, 'ticket');
    assert.match(brief, /^The ticket links an issue report/);
    assert.match(brief, /https:\/\/shop\.example, from the last 5 minutes before the tester reported it: 6 steps, 1 pin, 1 box, 1 page note\./);
    assert.match(brief, /- Pin 1 · Note: "The total says "\$0\.00", it should be "\$42\.00"" \(on \/cart\?error=1\)/);
    assert.match(brief, /- Box 2 · Note: "Add a coupon field here"/);
    assert.match(brief, /- Page note 3 · something is wrong here/);
    assert.match(brief, /Failing calls: POST \/api\/orders → 500\./);
    assert.match(brief, /1\. Read each note: .* read_bug_report with note: <its number> shows its close-up and the page it was left on\./);
    assert.match(brief, /2\. Run your app with preview_start, then replay_steps\. .*It doesn't judge the notes: you decide what each one asks for and check it\./);
    assert.match(brief, /5\. Run replay_steps again/);
    assert.doesNotMatch(brief, /Expected/);
    assert.doesNotMatch(brief, /signed in/);
    assert.match(reportBrief({ ...report, signedIn: true }, link, 'chat'), /^The user sent[\s\S]*ask the user for a test account/);
    assert.match(reportBrief(fixtureV1Report(), link, 'chat'), /- Pin 1 · Expected: "The total says "\$42\.00"" · Actual: "It says "\$0\.00""/, 'an older report keeps Expected and Actual');
  });

  it('briefs a locked report without anything of it, and says where the password is asked for', () => {
    const brief = lockedBrief(link, 'chat');
    assert.match(brief, /^The user sent an issue report from The Agent Office's Chrome extension: https:\/\/theagentoffice\.app\/r\//);
    assert.match(brief, /on the report's card in this chat\. Never ask for it in a ticket, a pull request, Slack/);
  });

  it('reads the timeline, the items, the console and the network as asked', () => {
    const timeline = readBugReport(report, 'timeline');
    assert.match(timeline, /^## Timeline\n10:42:01  Went to \/cart\n/);
    assert.match(timeline, /10:42:07    → POST \/api\/orders → 500   ← body attached/);
    assert.doesNotMatch(timeline, /## Network/);

    const items = readBugReport(report, 'items');
    assert.match(items, /### Pin 1 on https:\/\/shop\.example\/cart\?error=1/);
    assert.match(items, /Element: `#total` \(span\), 80×24 at 900,120/);
    assert.match(items, /```html\n<span id="total">\$0\.00<\/span>\n```/);
    assert.match(items, /Design \(Figma\): https:\/\/www\.figma\.com\/design\/abc\/Cart/);
    assert.match(items, /### Pin 1[^#]*Note: The total says "\$0\.00", it should be "\$42\.00"\n/);
    assert.match(items, /### Page note 3[^#]*Note: \(the tester did not say\)\n[^#]*Screenshots: full page\./);
    const old = readBugReport(fixtureV1Report(), 'items');
    assert.match(old, /### Pin 1[^#]*Expected: The total says "\$42\.00"\nActual: It says "\$0\.00"\n/);
    assert.doesNotMatch(old, /Note:/);

    // Calls come out as the Preview tab's do (formatCall).
    const network = readBugReport(report, 'network');
    assert.match(network, /Network call: `POST https:\/\/shop\.example\/api\/orders` → 500, application\/json, 84 ms/);
    assert.match(network, /"error": "Order total is null"/);

    const all = readBugReport(report);
    for (const part of ['## Timeline', '## Pins, boxes and notes', '## Console', '## Network']) assert.ok(all.includes(part), part);
  });

  it('gives the chat what its chips show', () => {
    const view = reportView(report, link);
    assert.equal(view.locked, false);
    assert.deepEqual(view.items.map((i) => [i.number, i.kind, i.path, i.note]), [[1, 'pin', '/cart?error=1', 'The total says "$0.00", it should be "$42.00"'], [2, 'box', '/cart?error=1', 'Add a coupon field here'], [3, 'note', '/cart?error=1', '']]);
    assert.ok(view.items.every((i) => !('expected' in i)));
    assert.deepEqual(view.failing, [{ method: 'POST', path: '/api/orders', status: 500, error: null }]);
    assert.equal(view.timeline.length, 9);
    assert.deepEqual(reportView(fixtureV1Report(), link).items[0], { number: 1, kind: 'pin', path: '/cart?error=1', note: '', expected: 'The total says "$42.00"', actual: 'It says "$0.00"' });
  });
});

describe('scrubbing', () => {
  it('hides secret query values and sign-in fragments', () => {
    assert.equal(scrubUrl('https://a.test/cb?code=abc&next=/cart'), 'https://a.test/cb?code=%E2%80%A2%E2%80%A2%E2%80%A2&next=%2Fcart');
    assert.equal(scrubUrl('https://a.test/#access_token=x'), 'https://a.test/');
    assert.equal(scrubUrl('https://a.test/cart?item=1'), 'https://a.test/cart?item=1');
  });

  it('hides password, token and key fields in JSON, form and other bodies', () => {
    assert.equal(scrubBody('{"email":"a@b.c","password":"hunter2","nested":{"accessToken":"t"}}'), '{"email":"a@b.c","password":"•••","nested":{"accessToken":"•••"}}');
    assert.equal(scrubBody('user=me&password=hunter2'), 'user=me&password=%E2%80%A2%E2%80%A2%E2%80%A2');
    assert.equal(scrubBody('{"password":"hunter2", "cut sh'), '{"password":"•••", "cut sh');
    assert.equal(scrubBody('{"items":[1,2]}'), '{"items":[1,2]}');
  });

  it('hides secrets in console text: JSON, key=value, key: value and bearer tokens', () => {
    assert.equal(scrubText('Login failed {"user":"a","password":"hunter2"}'), 'Login failed {"user":"a","password":"•••"}');
    assert.equal(scrubText('cookies: sid=abc123; theme=dark'), 'cookies: sid=•••; theme=dark');
    assert.equal(scrubText('retry with token: eyJhbGciOi'), 'retry with token: •••');
    assert.equal(scrubText('auth Bearer abcdefghijkl'), 'auth Bearer •••');
    assert.equal(scrubText('Checkout failed: 500'), 'Checkout failed: 500');
  });

  const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U';
  const query = (url: string) => Object.fromEntries(new URL(url).searchParams);

  it('hides signed links\' signatures and credentials, and keeps the rest of the address', () => {
    const s3 = scrubUrl('https://bucket.s3.amazonaws.com/a.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAIOSFODNN7EXAMPLE%2F20261120%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261120T000000Z&X-Amz-Signature=fe5f80f77d5fa3beca038a248ff027d0445342fe2855ddc963176630326f1024');
    assert.deepEqual(query(s3), { 'X-Amz-Algorithm': 'AWS4-HMAC-SHA256', 'X-Amz-Credential': '•••', 'X-Amz-Date': '20261120T000000Z', 'X-Amz-Signature': '•••' });
    assert.equal(query(scrubUrl('https://storage.googleapis.com/b/o?X-Goog-Signature=abc123'))['X-Goog-Signature'], '•••');
    assert.deepEqual(query(scrubUrl('https://acct.blob.core.windows.net/c/b?sv=2022-11-02&sig=a%2Bb%3D')), { sv: '2022-11-02', sig: '•••' });
    assert.equal(query(scrubUrl('https://a.test/x?api_key=k1&apiKey=k2&access_token=t'))['apiKey'], '•••');
  });

  it('hides JWTs and other "eyJ" values in addresses, named or not', () => {
    assert.equal(query(scrubUrl(`https://a.test/x?jwt=${JWT}`)).jwt, '•••');
    assert.equal(query(scrubUrl('https://a.test/x?jzb=eyJ1c2VyIjoxMjM0NSwicGxhbiI6InBybyJ9fQ'))['jzb'], '•••');
    assert.equal(scrubUrl(`https://a.test/x#state=${JWT}`), 'https://a.test/x#state=%E2%80%A2%E2%80%A2%E2%80%A2');
  });

  it('hides long random path parts and long generated query values, keeping the shape', () => {
    assert.equal(scrubUrl('https://a.test/reset/Zx8kq3VnR2pLw9TfB4sD7hJm1CyE5uGa6KoNtQiXlPb/confirm'), 'https://a.test/reset/%E2%80%A2%E2%80%A2%E2%80%A2/confirm');
    assert.equal(scrubUrl(`https://a.test/verify/${'9f86d081884c7d659a2feaa0c55ad015'}`), 'https://a.test/verify/%E2%80%A2%E2%80%A2%E2%80%A2');
    assert.equal(pagePath(scrubUrl('https://a.test/reset/Zx8kq3VnR2pLw9TfB4sD7hJm1CyE5uGa6KoNtQiXlPb')), '/reset/•••', 'shown as dots');
    const long = 'A1b2C3d4'.repeat(30);
    assert.deepEqual(query(scrubUrl(`https://a.test/x?blob=${long}&page=2`)), { blob: '•••', page: '2' });
  });

  it('leaves ordinary names, slugs, ids and searches alone', () => {
    const slug = 'https://a.test/blog/how-to-make-the-checkout-page-faster-without-a-big-rewrite-in-2026';
    assert.equal(scrubUrl(slug), slug);
    const order = 'https://a.test/orders/550e8400-e29b-41d4-a716-446655440000';
    assert.equal(scrubUrl(order), order);
    const search = `https://a.test/search?q=${encodeURIComponent('the quick brown fox jumps over the lazy dog '.repeat(6))}&keyword=lamp&monkey=1`;
    assert.equal(scrubUrl(search), search);
    assert.equal(scrubBody('{"keyword":"lamp","monkey":"george","passengers":2,"author":"Ada"}'), '{"keyword":"lamp","monkey":"george","passengers":2,"author":"Ada"}');
    assert.equal(scrubText('task-list keyword=lamp monkey=george'), 'task-list keyword=lamp monkey=george');
  });

  it('hides jwt, bearer, auth, key and other secret-named fields in bodies, but never a flag', () => {
    const body = { jwt: 'a', bearer: 'b', auth: 'c', key: 'd', access_key: 'e', client_secret: 'f', refresh: 'g', nonce: 'h', userAuth: 'i', otp: 123456 };
    const hidden = Object.fromEntries(Object.keys(body).map((k) => [k, '•••']));
    assert.deepEqual(JSON.parse(scrubBody(JSON.stringify(body))!), hidden);
    assert.equal(scrubBody('{"autoRefresh":true,"authEnabled":false}'), '{"autoRefresh":true,"authEnabled":false}');
    assert.equal(scrubBody('grant=x&refresh=r1&key=k1&lang=en'), 'grant=x&refresh=%E2%80%A2%E2%80%A2%E2%80%A2&key=%E2%80%A2%E2%80%A2%E2%80%A2&lang=en');
    assert.equal(scrubBody(`{"data":{"session":"x","note":"${JWT}"}}`), '{"data":{"session":"•••","note":"•••"}}');
  });

  it('hides secrets by their shape in console text, bodies and pinned elements', () => {
    assert.equal(scrubText(`Decoded ${JWT} failed`), 'Decoded ••• failed');
    for (const key of ['AKIAIOSFODNN7EXAMPLE', 'sk-proj-4f9Qx2Lm8Rt7Vb3Nc6Hd1', 'ghp_1234567890abcdefghijABCDEFGHIJ', 'gho_1234567890abcdefghijABCDEFGHIJ', 'xoxb-123456789012-abcdefABCDEF', 'AIzaSyD-1234567890abcdefghijklmnopqrstu']) {
      assert.equal(scrubText(`using ${key} now`), 'using ••• now', key);
    }
    assert.equal(scrubBody(`not json ${JWT}`), 'not json •••');
    assert.equal(scrubHtml(`<div data-user="${JWT}">ok</div>`), '<div data-user="•••">ok</div>');
    assert.equal(scrubText('{"jwt": "x", "keyword": "y"}'), '{"jwt": "•••", "keyword": "y"}');
  });

  it('stays fast on long runs a page could send to slow it down', () => {
    const started = performance.now();
    for (const text of ['a.'.repeat(50_000), 'sk-'.repeat(30_000), `${'a'.repeat(100_000)}=`, 'ask-ask-'.repeat(15_000)]) scrubBody(text);
    assert.ok(performance.now() - started < 1_000, `took ${Math.round(performance.now() - started)} ms`);
  });

  it('hides the values of password and secret fields in pinned HTML', () => {
    assert.equal(
      scrubHtml('<form><input type="password" value="hunter2"><input name="email" value="a@b.c"><input name=\'api_token\' value=\'t0k\'></form>'),
      '<form><input type="password" value="•••"><input name="email" value="a@b.c"><input name=\'api_token\' value="•••"></form>',
    );
    assert.equal(scrubHtml('<INPUT TYPE=password VALUE=hunter2>'), '<INPUT TYPE=password value="•••">');
    assert.equal(scrubHtml('<form><textarea name="password">hunter2</textarea><textarea name="comment">hi</textarea></form>'), '<form><textarea name="password">•••</textarea><textarea name="comment">hi</textarea></form>');
    assert.equal(scrubHtml('<textarea id="api-token">sk-12345'), '<textarea id="api-token">•••');
  });
});
