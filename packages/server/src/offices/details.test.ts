import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { DETAIL_FIELDS, PROMPT_LIMIT, validateOfficeBrief, type OfficeDetails } from '../office-contract.js';
import { planSuggestion, readSuggestion, SUGGEST_LIMIT, suggestDetails, suggestPrompt } from './details.js';
import { OfficeError } from './store.js';

const current: OfficeDetails = {
  theme: 'A pirate ship',
  scene: 'Below deck, lantern light',
  people: 'Crew in striped shirts',
  decor: 'Barrels and rope',
  notes: 'Warm wood tones',
  style: 'playful',
};

describe('suggesting office details', () => {
  it('checks the request before anything is asked', () => {
    assert.throws(() => planSuggestion({}, 'claude'), /Say what the office should be/);
    assert.throws(() => planSuggestion({ prompt: 'x'.repeat(PROMPT_LIMIT + 1) }, 'claude'), /characters or fewer/);
    assert.throws(() => planSuggestion({ prompt: 'a <b>ship</b>' }, 'claude'), /plain words/);
    assert.throws(() => planSuggestion({ prompt: 'ship', style: 'gothic' }, 'claude'), /style must be one of/);
    assert.throws(() => planSuggestion({ prompt: 'ship', field: 'colour' }, 'claude'), /field must be one of/);
    assert.throws(() => planSuggestion({ prompt: 'ship', runner: 'print' }, 'claude'), /runner must be one of/);
    assert.throws(() => planSuggestion({ prompt: 'ship', field: 'scene' }, 'claude'), (err: unknown) => err instanceof OfficeError && /current answers/.test(err.message));

    const plan = planSuggestion({ prompt: '  A pirate ship  ', style: 'retro', field: 'scene', current, runner: 'codex' }, 'claude');
    assert.deepEqual(plan, { prompt: 'A pirate ship', style: 'retro', field: 'scene', current, runner: 'codex' });
    assert.equal(planSuggestion({ prompt: 'ship' }, 'acp').runner, 'acp');
  });

  it('asks for only a JSON object, honouring a given style and a single field', () => {
    const whole = suggestPrompt(planSuggestion({ prompt: 'A pirate ship' }, 'claude'));
    assert.match(whole, /Idea: A pirate ship/);
    assert.match(whole, /ONLY a JSON object/);
    assert.match(whole, /Pick the style that fits best from: cozy, sleek/);
    for (const k of DETAIL_FIELDS) assert.match(whole, new RegExp(`"${k}": "\\.\\.\\."`));
    assert.match(whole, new RegExp(`at most ${SUGGEST_LIMIT} characters`));

    const one = suggestPrompt(planSuggestion({ prompt: 'A pirate ship', style: 'spooky', field: 'decor', current }, 'claude'));
    assert.match(one, /Style: spooky. Keep this style/);
    assert.match(one, /Suggest a fresh, different "decor"/);
    assert.match(one, /"scene": "Below deck, lantern light"/);
  });

  it('reads a clean answer, a fenced one, and one wrapped in chatter', () => {
    const plan = planSuggestion({ prompt: 'A pirate ship' }, 'claude');
    const json = JSON.stringify({ ...current, style: 'retro' });
    for (const text of [json, `\`\`\`json\n${json}\n\`\`\``, `Sure! Here you go:\n\n${json}\n\nLet me know if you want changes.`]) {
      const details = readSuggestion(text, plan);
      assert.deepEqual(details, { ...current, style: 'retro' }, text);
      assert.equal(validateOfficeBrief({ prompt: plan.prompt, details }).ok, true);
    }
  });

  it('picks fields out of an answer that is not quite JSON, and falls back when it is nothing like it', () => {
    const plan = planSuggestion({ prompt: 'A pirate ship' }, 'claude');
    const broken = '{"theme": "Pirates at sea", "scene": "Below deck", "people": "Crew", "decor": "Barrels", "notes": "Warm", "style": "playful",}';
    assert.equal(readSuggestion(broken, plan).theme, 'Pirates at sea');
    assert.equal(readSuggestion(broken, plan).style, 'playful');

    const nothing = readSuggestion('I cannot help with that.', plan);
    assert.equal(nothing.theme, 'A pirate ship');
    assert.equal(nothing.scene, '');
    assert.equal(nothing.style, 'cozy');
    assert.equal(validateOfficeBrief({ prompt: plan.prompt, details: nothing }).ok, true);
  });

  it('clamps long sentences and strips what the contract would refuse', () => {
    const plan = planSuggestion({ prompt: 'A pirate ship' }, 'claude');
    const long = `${'Barrels of rum line the walls. '.repeat(20)}`;
    const details = readSuggestion(
      JSON.stringify({ theme: 'Pirates <b>ahoy</b> `yo`', scene: long, people: 42, decor: '{{decor}} ${x}', notes: 'javascript:alert(1) fine', style: 'PLAYFUL' }),
      plan,
    );
    assert.equal(details.theme, 'Pirates ahoy yo');
    assert.ok(details.scene.length <= SUGGEST_LIMIT);
    assert.match(details.scene, /\.$/);
    assert.equal(details.people, '');
    assert.equal(details.decor, 'decor x');
    assert.equal(details.notes, 'alert(1) fine');
    assert.equal(details.style, 'playful');
    assert.equal(validateOfficeBrief({ prompt: plan.prompt, details }).ok, true);
  });

  it('re-suggests only the asked field and keeps the rest, style included', () => {
    const plan = planSuggestion({ prompt: 'A pirate ship', field: 'people', current }, 'claude');
    const details = readSuggestion(
      JSON.stringify({ theme: 'Changed', scene: 'Changed', people: 'Crew in oilskins and tricorn hats', decor: 'Changed', notes: 'Changed', style: 'spooky' }),
      plan,
    );
    assert.deepEqual(details, { ...current, people: 'Crew in oilskins and tricorn hats' });
    const styled = readSuggestion('{"people": "Ghost crew"}', planSuggestion({ prompt: 'ship', field: 'people', current, style: 'spooky' }, 'claude'));
    assert.deepEqual(styled, { ...current, people: 'Ghost crew', style: 'spooky' });
  });

  it('runs the whole flow on the chosen runner and wraps a runner failure', async () => {
    const asked: Array<{ runner: string; prompt: string }> = [];
    const details = await suggestDetails({ prompt: 'A pirate ship', runner: 'copilot' }, 'claude', async (runner, prompt) => {
      asked.push({ runner, prompt });
      return JSON.stringify(current);
    });
    assert.equal(asked[0]!.runner, 'copilot');
    assert.match(asked[0]!.prompt, /Idea: A pirate ship/);
    assert.deepEqual(details, current);

    await assert.rejects(
      suggestDetails({ prompt: 'ship' }, 'claude', async () => {
        throw new Error('Claude Code did not answer within 90 seconds.');
      }),
      (err: unknown) => err instanceof OfficeError && err.status === 400 && /did not answer within 90 seconds/.test(err.message),
    );
  });
});
