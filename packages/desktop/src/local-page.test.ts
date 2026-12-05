import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isLocalPage, loopbackNames } from './local-page.js';

describe('a page the Preview tab shows', () => {
  const names = loopbackNames('127.0.0.1 localhost\n255.255.255.255 broadcasthost\n127.0.0.1 localhost.meltwater.net # dev\n10.0.0.5 nas.home\n');

  it('is on localhost or a loopback address', () => {
    for (const url of ['http://localhost:5173/', 'https://127.0.0.1:8080/app', 'http://[::1]:3000']) assert.ok(isLocalPage(url, []), url);
  });
  it('can be on a name the hosts file points at this Mac', () => {
    assert.ok(isLocalPage('https://localhost.meltwater.net:4000/a/home', names));
    assert.ok(!isLocalPage('https://localhost.meltwater.net:4000/a/home', []));
  });
  it('is never another machine, or a page that is not on the web', () => {
    for (const url of ['https://nas.home/', 'https://staging.meltwater.net/login', 'file:///etc/hosts', 'javascript:alert(1)', 'not a url']) assert.ok(!isLocalPage(url, names), url);
  });

});
