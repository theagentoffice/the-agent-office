import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import type { BugReportView } from '@shared';
import { failingLabel, itemLabel, summary } from './bug-report-labels.js';

const view: BugReportView = {
  locked: false,
  id: 'abcdefgh12345678',
  url: 'https://theagentoffice.app/r/abcdefgh12345678#k',
  origin: 'https://shop.example',
  mode: 'buffer',
  signedIn: true,
  steps: 6,
  items: [
    { number: 1, kind: 'pin', path: '/cart', note: 'Too much padding below' },
    { number: 2, kind: 'note', path: '/cart', note: '' },
  ],
  failing: [{ method: 'POST', path: '/api/orders', status: 500, error: null }, { method: 'GET', path: '/api/me', status: null, error: 'net::ERR_FAILED' }],
  timeline: [],
};

describe("an issue report's card", () => {
  it('numbers each pin and note with its Note', () => {
    assert.equal(itemLabel(view.items[0]!), '1 · Pin · Note: Too much padding below');
    assert.equal(itemLabel(view.items[1]!), "2 · Page note · something is wrong here");
  });

  it('keeps an older report\'s Expected and Actual', () => {
    assert.equal(itemLabel({ number: 1, kind: 'pin', path: '/cart', note: '', expected: 'Total $42.00', actual: 'Total $0.00' }), '1 · Pin · Expected: Total $42.00 · Actual: Total $0.00');
    assert.equal(itemLabel({ number: 2, kind: 'box', path: '/cart', note: '', expected: '', actual: '' }), '2 · Box · something is wrong here');
  });

  it('names the failing calls by status, or why they failed', () => {
    assert.deepEqual(view.failing.map(failingLabel), ['POST /api/orders · 500', 'GET /api/me · net::ERR_FAILED']);
  });

  it('says where, how much and how it was captured, and when a replay needs a sign-in', () => {
    assert.equal(summary(view), 'https://shop.example · 6 steps, last 5 minutes · tester was signed in');
    assert.equal(summary({ ...view, mode: 'record', signedIn: false, steps: 1, origin: null }), 'a web page · 1 step, recorded');
  });
});
