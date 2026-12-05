import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { OFFICE_LIMITS, validateOfficeBrief, validateOfficeManifest } from './office-contract.js';

const EXAMPLE = readFileSync(new URL('./skills/builtin/office-designer/example.json', import.meta.url), 'utf8');
const example = () => JSON.parse(EXAMPLE) as Record<string, any>;

function errorsOf(manifest: unknown): string[] {
  const r = validateOfficeManifest(manifest);
  return r.ok ? [] : r.errors;
}

describe('validateOfficeManifest', () => {
  it('accepts the example the skill ships with, as text and as parsed JSON', () => {
    assert.deepEqual(errorsOf(EXAMPLE), []);
    assert.deepEqual(errorsOf(example()), []);
  });

  it('returns only contract fields', () => {
    const r = validateOfficeManifest(EXAMPLE);
    assert.ok(r.ok);
    assert.equal(r.value.looks.length, 3);
    assert.equal(r.value.decorations[0]?.slot, 'back-left-corner');
  });

  it('rejects fields outside the contract, anywhere', () => {
    const m = example();
    m.script = 'alert(1)';
    m.decorations[0].parts[0].onclick = 'x';
    const errors = errorsOf(m);
    assert.ok(errors.some((e) => e.startsWith('manifest.script')));
    assert.ok(errors.some((e) => e.startsWith('manifest.decorations[0].parts[0].onclick')));
  });

  it('rejects text that looks like markup or code', () => {
    for (const name of ['<script>alert(1)</script>', 'javascript:alert(1)', 'img onerror=x', '${process.env}', '{{x}}']) {
      const m = example();
      m.name = name;
      assert.ok(errorsOf(m).some((e) => e.startsWith('manifest.name')), name);
    }
  });

  it('rejects bad colours, numbers out of range and unknown choices', () => {
    const m = example();
    m.lighting.sun = 'red';
    m.lighting.sunIntensity = 9;
    m.base = 'castle';
    m.decorations[0].parts[0].shape = 'mesh';
    m.particles.density = Number.NaN;
    const errors = errorsOf(m);
    for (const path of ['manifest.lighting.sun', 'manifest.lighting.sunIntensity', 'manifest.base', 'manifest.decorations[0].parts[0].shape', 'manifest.particles.density']) {
      assert.ok(errors.some((e) => e.startsWith(path)), path);
    }
  });

  it('rejects parts that do not fit their slot', () => {
    const m = example();
    m.decorations[0].parts.push({ shape: 'box', size: [3, 1, 1], at: [0, 0.5, 0], color: '#ffffff' });
    assert.ok(errorsOf(m).some((e) => e.includes('does not fit')));
    const sunk = example();
    sunk.decorations[0].parts[0].at[1] = 0;
    assert.ok(errorsOf(sunk).some((e) => e.includes('does not fit')), 'below the floor');
  });

  it('counts a turned part by its turned footprint', () => {
    const m = example();
    // 2.2 long fits the 3.4 deep right-wall-floor slot along z, but not across its 1.2 width.
    m.decorations.push({ slot: 'right-wall-floor', name: 'bench', parts: [{ shape: 'box', size: [0.4, 0.5, 2.2], at: [0, 0.25, 0], color: '#7d4a26' }] });
    assert.deepEqual(errorsOf(m), []);
    m.decorations.at(-1).parts[0].rotate = 90;
    assert.ok(errorsOf(m).some((e) => e.includes('does not fit')));
  });

  it('needs three to six looks and at most one desk decoration', () => {
    const few = example();
    few.looks = few.looks.slice(0, 2);
    assert.ok(errorsOf(few).some((e) => e.startsWith('manifest.looks')));
    const desks = example();
    desks.decorations.push({ ...desks.decorations.at(-1) });
    assert.ok(errorsOf(desks).some((e) => e.includes('only one desk decoration')));
  });

  it('rejects add-ons too big for their anchor', () => {
    const m = example();
    m.looks[0].addons[0].parts.push({ shape: 'box', size: [2, 0.1, 0.1], at: [0, 0, 0], color: '#ffffff' });
    assert.ok(errorsOf(m).some((e) => e.startsWith('manifest.looks[0].addons[0].parts')));
  });

  it('rejects a manifest that is too big or not JSON', () => {
    assert.match(errorsOf('{ not json')[0] ?? '', /not valid JSON/);
    assert.match(errorsOf(' '.repeat(OFFICE_LIMITS.bytes + 1))[0] ?? '', /at most/);
  });
});

describe('validateOfficeBrief', () => {
  const brief = { prompt: 'a cozy pirate ship', details: { theme: 'Pirate ship', scene: '', people: '', decor: '', notes: '', style: 'cozy' } };

  it('accepts a brief with only a theme', () => {
    assert.ok(validateOfficeBrief(brief).ok);
  });

  it('needs a theme and a known style', () => {
    const r = validateOfficeBrief({ ...brief, details: { ...brief.details, theme: ' ', style: 'gothic' } });
    assert.ok(!r.ok);
    assert.ok(r.errors.some((e) => e.startsWith('brief.details.theme')));
    assert.ok(r.errors.some((e) => e.startsWith('brief.details.style')));
  });
});
