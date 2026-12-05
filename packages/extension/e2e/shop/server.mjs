// A small shop with a seeded bug, for the extension's end-to-end test and for
// trying replay_steps in the sandbox office: checkout answers 500 and the cart
// comes back empty with a total of $0.00. With the fix in shop.json
// ("fixed": true) the order goes through: "Order confirmed", total $42.00.
//
// It sets a cookie and sends an Authorization header and a password, which a
// report must never contain, and so are the cart's signed S3 link, the JWT
// the session call answers with, and the "eyJ" value it tracks with.
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const fixed = () => JSON.parse(readFileSync(join(here, 'shop.json'), 'utf8')).fixed === true;
const port = Number(process.env.PORT ?? 4390);
// Secrets by shape, in names the old scrubbing didn't know.
const JWT = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJKV1RfQk9EWV9TRUNSRVQifQ.SldUX1NJR05BVFVSRV9TRUNSRVQ';
const S3 = '/files/receipt.png?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAS3CREDSECRET99%2F20261120%2Fus-east-1%2Fs3%2Faws4_request&X-Amz-Date=20261120T000000Z&X-Amz-Signature=S3SIGNATURESECRETfe5f80f77d5fa3beca038a248ff027d0';
const TRACK = '/api/track?jzb=eyJ1c2VyIjoiRVlKX1FVRVJZX1NFQ1JFVCJ9';

const page = (title, body) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><title>${title}</title>
<style>body{font:16px system-ui;margin:40px;max-width:640px} button,a.btn{font:inherit;padding:8px 14px;margin:4px 0} .row{margin:12px 0} #total{font-weight:700} #login{padding:12px;border:1px solid #ccc}</style>
</head><body>${body}</body></html>`;

const cart = (error) => page('Cart', `
  <h1>Your cart</h1>
  ${error ? '<p class="row" id="message">Your cart is empty.</p>' : '<p class="row" id="message">1 × Voxel desk lamp</p>'}
  <p class="row">Total: <span id="total">${error ? '$0.00' : '$42.00'}</span></p>
  <p class="row"><label>Email <input name="email" type="email"></label></p>
  <p class="row"><button id="checkout-btn" type="button">Checkout</button></p>
  <p class="row"><a href="/help" target="_blank" id="help">Help</a> · <a href="/login">Sign in</a> · <a href="/old-cart">Old cart link</a></p>
  <script>
    document.cookie = 'sid=COOKIE_SECRET_123; path=/';
    document.cookie = 'beta=true; path=/';
    console.warn('Session cookies: ' + document.cookie);
    fetch(${JSON.stringify(S3)});
    fetch('/api/session').then((r) => r.json()).then((s) => fetch(${JSON.stringify(TRACK)}, { method: 'POST', body: JSON.stringify({ enabled: true, session: s.jwt }) }));
    document.getElementById('checkout-btn').addEventListener('click', async () => {
      const res = await fetch('/api/orders', { method: 'POST', headers: { 'content-type': 'application/json', authorization: 'Bearer HEADER_SECRET_456' }, body: JSON.stringify({ items: [1], email: document.querySelector('[name=email]').value }) });
      if (!res.ok) { console.error('Checkout failed: ' + res.status); location.href = '/cart?error=1'; return; }
      location.href = '/done';
    });
  </script>`);

const routes = {
  '/cart': (url) => cart(url.searchParams.get('error') === '1'),
  '/done': () => page('Order', '<h1>Order confirmed</h1><p>Total: <span id="total">$42.00</span></p>'),
  '/help': () => page('Help', '<h1>Help</h1><p><button id="contact" type="button">Contact us</button></p>'),
  '/login': () => page('Sign in', `<h1>Sign in</h1>
    <form id="login"><label>Email <input name="email"></label> <label>Password <input type="password" name="password"></label> <label>Recovery password <textarea name="recovery_password">TEXTAREA_SECRET_000</textarea></label> <button type="submit">Sign in</button></form>
    <script>document.getElementById('login').addEventListener('submit', async (e) => { e.preventDefault(); await fetch('/api/login', { method: 'POST', body: new URLSearchParams(new FormData(e.target)) }); location.href = '/cart'; });</script>`),
};

createServer((req, res) => {
  const url = new URL(req.url, `http://localhost:${port}`);
  if (url.pathname === '/old-cart') return res.writeHead(302, { location: '/cart' }).end();
  if (url.pathname === '/api/orders') {
    if (fixed()) return res.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'order=SETCOOKIE_SECRET_789' }).end('{"ok":true,"total":42}');
    return res.writeHead(500, { 'content-type': 'application/json', 'set-cookie': 'order=SETCOOKIE_SECRET_789' }).end('{"error":"Order total is null"}');
  }
  if (url.pathname === '/api/login') return res.writeHead(200, { 'content-type': 'application/json' }).end('{"token":"LOGIN_TOKEN_SECRET"}');
  if (url.pathname === '/api/session') return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ jwt: JWT, isMultiStep: true }));
  if (url.pathname === '/api/track') return res.writeHead(204).end();
  if (url.pathname === '/files/receipt.png') return res.writeHead(200, { 'content-type': 'image/png' }).end('png');
  const route = routes[url.pathname];
  if (!route) return res.writeHead(404).end('Not found');
  res.writeHead(200, { 'content-type': 'text/html' }).end(route(url));
}).listen(port, '127.0.0.1', () => console.log(`shop on http://localhost:${port}`));
