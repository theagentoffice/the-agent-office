import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { pickName } from './identity.js';

describe('pickName', () => {
  it('picks from the whole pool, not always the first name', () => {
    assert.equal(pickName([], () => 0), 'Ada');
    assert.equal(pickName([], () => 0.999), 'Zia');
    const seen = new Set(Array.from({ length: 200 }, () => pickName([])));
    assert.ok(seen.size > 5, `only saw ${[...seen].join(', ')}`);
  });

  it('never picks a name already in the office', () => {
    for (let i = 0; i < 100; i++) assert.notEqual(pickName(['Ada', 'Bo']), 'Ada');
    assert.equal(pickName(['Ada', 'Bo'], () => 0), 'Cy');
  });

  it('numbers workers once every name is taken', () => {
    const all = Array.from({ length: 25 }, (_, i) => pickName([], () => i / 25));
    assert.equal(new Set(all).size, 25);
    assert.equal(pickName(all), 'Worker 26');
  });
});
