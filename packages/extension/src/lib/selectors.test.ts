import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { isSecretField, labelOf, stableSelector, type ElLike } from './selectors.js';

/** A plain element: a tag, attributes, children. */
function node(tag: string, attrs: Record<string, string> = {}, children: ElLike[] = [], text = ''): ElLike {
  const el: ElLike = {
    tagName: tag.toUpperCase(),
    id: attrs.id ?? '',
    classList: (attrs.class ?? '').split(/\s+/).filter(Boolean),
    parentElement: null,
    children,
    getAttribute: (name) => attrs[name] ?? null,
    textContent: text || children.map((c) => c.textContent).join(''),
  };
  for (const c of children) c.parentElement = el;
  return el;
}

describe('stableSelector', () => {
  it('prefers a test id, then a steady id, a form name, an aria-label', () => {
    assert.equal(stableSelector(node('button', { 'data-testid': 'checkout', id: 'x1' })), '[data-testid="checkout"]');
    assert.equal(stableSelector(node('button', { id: 'checkout-btn' })), '#checkout-btn');
    assert.equal(stableSelector(node('input', { name: 'email' })), 'input[name="email"]');
    assert.equal(stableSelector(node('button', { 'aria-label': 'Close' })), 'button[aria-label="Close"]');
  });

  it('skips ids and classes a framework generated, which change between builds', () => {
    const btn = node('button', { id: ':r1f:', class: 'css-1x2y3z btn' });
    node('body', {}, [node('main', { id: 'app' }, [btn])]);
    assert.equal(stableSelector(btn), '#app > button.btn');
  });

  it('walks up to the nearest anchored ancestor, numbering same-tag siblings', () => {
    const a = node('li', {}, [], 'A');
    const b = node('li', {}, [], 'B');
    const list = node('ul', { 'data-test': 'items' }, [a, b]);
    node('body', {}, [list]);
    assert.equal(stableSelector(b), '[data-test="items"] > li:nth-of-type(2)');
  });
});

describe('labelOf', () => {
  it('reads what a person sees: text, else aria-label, placeholder, a submit button\'s value', () => {
    assert.equal(labelOf(node('button', {}, [], '  Check\n out ')), 'Check out');
    assert.equal(labelOf(node('input', { placeholder: 'Email' })), 'Email');
    assert.equal(labelOf(node('input', { type: 'submit', value: 'Pay now' })), 'Pay now');
    assert.equal(labelOf(node('a', { 'aria-label': 'Cart' }, [], '3')), 'Cart');
  });

  it('names a field by its <label> before its name', () => {
    assert.equal(labelOf(node('input', { name: 'email' }), 80, ' Email '), 'Email');
  });

  it('never reads a field\'s typed value as its label', () => {
    assert.equal(labelOf(node('input', { name: 'card', value: '4242' })), 'card');
  });
});

describe('isSecretField', () => {
  it('masks password fields and anything named like a secret', () => {
    assert.equal(isSecretField(node('input', { type: 'password' })), true);
    assert.equal(isSecretField(node('input', { type: 'PASSWORD' })), true);
    assert.equal(isSecretField(node('input', { autocomplete: 'current-password' })), true);
    assert.equal(isSecretField(node('input', { autocomplete: 'one-time-code' })), true);
    assert.equal(isSecretField(node('input', { name: 'api_token' })), true);
    assert.equal(isSecretField(node('input', { id: 'cvv' })), true);
  });

  it('leaves ordinary fields readable', () => {
    assert.equal(isSecretField(node('input', { type: 'email', name: 'email' })), false);
    assert.equal(isSecretField(node('textarea', { name: 'comment' })), false);
  });
});
