import assert from 'node:assert/strict';
import { createServer } from 'node:net';
import { describe, it } from 'node:test';
import type { Repositories } from '../db/index.js';
import type { Ticket } from '../protocol.js';
import { describeSourceError, errorCode, hostOf } from './fetch-error.js';
import { NeedsLoginError } from './mcp-client.js';
import { TicketPoller } from './poller.js';
import type { WorkSource } from './work-source.js';

/** What Node's fetch throws: a bare TypeError, with what happened in `cause`. */
function fetchFailed(cause: object): TypeError {
  return new TypeError('fetch failed', { cause });
}

function coded(message: string, code: string, extra: object = {}): Error {
  return Object.assign(new Error(message), { code }, extra);
}

describe('describeSourceError', () => {
  it('names a certificate a proxy re-signed', () => {
    const err = fetchFailed(coded('unable to get local issuer certificate', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'));
    assert.equal(
      describeSourceError(err, 'api.github.com'),
      "Couldn't verify api.github.com's certificate (UNABLE_TO_GET_ISSUER_CERT_LOCALLY). A network proxy (e.g. Zscaler) may be intercepting HTTPS.",
    );
  });

  it('says a host that does not resolve cannot be reached, by the name it carries', () => {
    const err = fetchFailed(coded('getaddrinfo ENOTFOUND api.example.test', 'ENOTFOUND', { hostname: 'api.example.test' }));
    assert.equal(describeSourceError(err), "Can't reach api.example.test (ENOTFOUND). Check your connection or VPN.");
  });

  it('says a refused connection cannot be reached, through an AggregateError', () => {
    const attempt = coded('connect ECONNREFUSED 127.0.0.1:9', 'ECONNREFUSED', { address: '127.0.0.1', port: 9 });
    const err = fetchFailed(Object.assign(new AggregateError([attempt]), { code: 'ECONNREFUSED' }));
    assert.equal(describeSourceError(err), "Can't reach 127.0.0.1:9 (ECONNREFUSED). Check your connection or VPN.");
    assert.equal(describeSourceError(err, 'mcp.8090.ai'), "Can't reach mcp.8090.ai (ECONNREFUSED). Check your connection or VPN.");
  });

  it('says a timeout cannot be reached', () => {
    assert.match(
      describeSourceError(fetchFailed(coded('Connect Timeout Error', 'UND_ERR_CONNECT_TIMEOUT')), 'api.github.com'),
      /^Can't reach api\.github\.com \(UND_ERR_CONNECT_TIMEOUT\)/,
    );
    const aborted = Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' });
    assert.equal(describeSourceError(aborted, 'api.github.com'), "Can't reach api.github.com. Check your connection or VPN.");
  });

  it('never leaves a bare "fetch failed"', () => {
    const err = fetchFailed(coded('other side closed', 'UND_ERR_WEIRD'));
    assert.equal(describeSourceError(err, 'api.github.com'), 'Request to api.github.com failed: other side closed (UND_ERR_WEIRD)');
    assert.equal(describeSourceError(new TypeError('fetch failed')), 'fetch failed');
  });

  it('keeps any other message, with its code', () => {
    assert.equal(describeSourceError(new Error('GitHub said 401: Bad credentials')), 'GitHub said 401: Bad credentials');
    assert.equal(describeSourceError(coded('disk full', 'ENOSPC')), 'disk full (ENOSPC)');
    assert.equal(describeSourceError(coded('spawn git ENOENT', 'ENOENT')), 'spawn git ENOENT');
  });

  it('finds the innermost code', () => {
    assert.equal(errorCode(fetchFailed(coded('x', 'ECONNRESET'))), 'ECONNRESET');
    assert.equal(errorCode(new Error('plain')), null);
  });

  it('reads the host from a URL', () => {
    assert.equal(hostOf('https://api.github.com/'), 'api.github.com');
    assert.equal(hostOf('http://127.0.0.1:9/mcp'), '127.0.0.1:9');
    assert.equal(hostOf('not a url'), null);
    assert.equal(hostOf(null), null);
  });

  it('describes what a real fetch to a closed port throws', async () => {
    const server = createServer();
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    const { port } = server.address() as { port: number };
    await new Promise<void>((done) => server.close(() => done()));
    const err = await fetch(`http://127.0.0.1:${port}/`).catch((e: unknown) => e);
    assert.equal(describeSourceError(err, `127.0.0.1:${port}`), `Can't reach 127.0.0.1:${port} (ECONNREFUSED). Check your connection or VPN.`);
  });
});

describe('TicketPoller health', () => {
  function poller(list: () => Promise<Ticket[]>): TicketPoller {
    const source = { id: 'github', name: 'GitHub Issues', host: () => 'api.github.com', list } as unknown as WorkSource;
    const repos = { replaceTickets: () => undefined, listTickets: () => [] } as unknown as Repositories;
    return new TicketPoller(source, repos, 60, 'GitHub is not connected.', () => undefined);
  }

  it('stores the clear message, not "fetch failed", and keeps when it last worked', async () => {
    let fail = false;
    const p = poller(async () => {
      if (fail) throw fetchFailed(coded('unable to get local issuer certificate', 'UNABLE_TO_GET_ISSUER_CERT_LOCALLY'));
      return [];
    });
    await p.poll();
    const worked = p.getHealth().lastPoll;
    assert.ok(worked);
    fail = true;
    await p.poll();
    const health = p.getHealth();
    assert.equal(health.status, 'error');
    assert.match(health.error ?? '', /^Couldn't verify api\.github\.com's certificate/);
    assert.equal(health.lastPoll, worked);
  });

  it('keeps the sign-in hint for a source that needs a login', async () => {
    const p = poller(async () => {
      throw new NeedsLoginError(null);
    });
    await p.poll();
    assert.deepEqual(p.getHealth(), { status: 'unconfigured', error: 'GitHub is not connected.', lastPoll: null });
  });
});
