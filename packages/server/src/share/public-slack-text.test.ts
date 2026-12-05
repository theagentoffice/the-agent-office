import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { publicSlackText } from './public-slack-text.js';

describe('publicSlackText', () => {
  it('keeps a summary, a ticket key and link, a worker name and a PR link', () => {
    const text = '*Summary*\nAgreed to move login to email OTP. Open: keep Google sign-in?\nENG-412 created · Rita is on it · https://github.com/acme/web/pull/88';
    assert.equal(publicSlackText(text), text);
  });

  it('takes out local paths on a Mac, Linux, Windows and under ~', () => {
    const out = publicSlackText('Logs in /Users/me/git/app/logs/out.txt, ~/work/app and C:\\Users\\me\\app, also /srv/app/config and /opt/x/y.');
    assert.doesNotMatch(out, /\/Users|~\/work|C:\\|\/srv\/app|\/opt\/x/);
    assert.match(out, /\[path\]/);
  });

  it('takes out any other rooted path, but not a URL or and/or', () => {
    const out = publicSlackText('See /data/exports/today and https://example.com/a/b, and/or ask.');
    assert.doesNotMatch(out, /\/data\/exports/);
    assert.match(out, /https:\/\/example\.com\/a\/b/);
    assert.match(out, /and\/or/);
  });

  it('takes out branches', () => {
    const out = publicSlackText('Pushed feat/ari-home-546-slack and fix/login-otp, merged release/1.2.');
    assert.doesNotMatch(out, /ari-home-546|login-otp|release\/1\.2/);
  });

  it('takes out the office’s private repo names, as owner/name and as a folder name', () => {
    const out = publicSlackText('Work is in acme/secret-billing (secret-billing) and the api.', { repos: ['acme/secret-billing', '/Users/me/api'] });
    assert.doesNotMatch(out, /secret-billing/);
    // A one-word folder name could be any word, so it stays.
    assert.match(out, /the api\./);
  });

  it('keeps a ticket or PR link whole, even with a private repo in it', () => {
    const out = publicSlackText('acme/secret-billing#12 is <https://github.com/acme/secret-billing/pull/12|PR 12>.', { repos: ['acme/secret-billing'] });
    assert.equal(out, '[repo]#12 is <https://github.com/acme/secret-billing/pull/12|PR 12>.');
  });

  it('takes the name out of any other link', () => {
    const out = publicSlackText('docs: https://github.com/acme/secret-billing/blob/main/README', { repos: ['acme/secret-billing'] });
    assert.doesNotMatch(out, /secret-billing/);
  });

  it('takes out emails and secrets', () => {
    const out = publicSlackText('Ask rita@acme.io; key ghp_abcdefghijklmnopqrstuvwxyz0123456789 works.');
    assert.doesNotMatch(out, /rita@acme\.io|ghp_/);
    assert.match(out, /\[email\]/);
    assert.match(out, /\[REDACTED\]/);
  });

  it('never sets off @channel, @here or @everyone', () => {
    assert.equal(publicSlackText('Heads up <!channel> <!here|here> <!everyone>!').trim(), 'Heads up   !'.trim());
  });
});
