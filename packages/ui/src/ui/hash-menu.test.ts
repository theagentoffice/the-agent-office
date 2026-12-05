import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { answerNote, hashQuery, matchChannels, pickedIn, staleAnswer, type ChannelAnswer } from './hash-menu.js';

const channel = (name: string, id = `C-${name}`) => ({ id, name, private: false, team: 'T1' });

describe('hashQuery', () => {
  const at = (text: string, cursor = text.length) => hashQuery(text, cursor);

  it('is the name typed after a # that starts a word', () => {
    assert.deepEqual(at('#'), { query: '', start: 0 });
    assert.deepEqual(at('post it in #Eng'), { query: 'eng', start: 11 });
    assert.deepEqual(at('post in #eng-rel'), { query: 'eng-rel', start: 8 });
    assert.deepEqual(at('first line\n#eng'), { query: 'eng', start: 11 });
    assert.deepEqual(at('in #eng and more', 7), { query: 'eng', start: 3 });
  });

  it('is null inside a word, a link or a heading mark, and once the name is done', () => {
    assert.equal(at('C#'), null);
    assert.equal(at('see page/#top'), null);
    assert.equal(at('## Notes'), null);
    assert.equal(at('&#39'), null);
    assert.equal(at('#eng done'), null);
    assert.equal(at(''), null);
  });
});

describe('matchChannels', () => {
  const all = [channel('random'), channel('eng-releases'), channel('design-eng'), channel('eng')];

  it('puts names that start with what is typed first, then names that contain it, each by name', () => {
    assert.deepEqual(matchChannels(all, 'eng').map((c) => c.name), ['eng', 'eng-releases', 'design-eng']);
    assert.deepEqual(matchChannels(all, 'ENG-R').map((c) => c.name), ['eng-releases']);
    assert.deepEqual(matchChannels(all, '').map((c) => c.name), ['design-eng', 'eng', 'eng-releases', 'random']);
    assert.deepEqual(matchChannels(all, 'zzz'), []);
  });
});

describe('pickedIn', () => {
  it('keeps a picked channel only while its #name is still in the text, once', () => {
    const eng = channel('eng');
    const releases = channel('eng-releases');
    assert.deepEqual(pickedIn([eng, releases, eng], 'post in #eng-releases and #eng'), [eng, releases]);
    assert.deepEqual(pickedIn([eng, releases], 'post in #eng-releases'), [releases]);
    assert.deepEqual(pickedIn([eng], 'post in #engineering'), []);
    assert.deepEqual(pickedIn([eng], 'post in eng'), []);
  });
});

describe('what the menu knows about the channels', () => {
  const settings = (linked: boolean) => ({ workspaces: linked ? [{ id: 'T1', team: 'Acme', name: 'The user', needsRelink: false, scope: 'all' as const }] : [], defaultId: linked ? 'T1' : null, repos: [], needsRelink: false, autoPr: false });
  const unlinked = settings(false);
  const answer = (patch: Partial<ChannelAnswer> = {}): ChannelAnswer => ({ at: 0, settings: unlinked, linked: false, needsRelink: false, channels: [], ...patch });

  it('asks again as soon as Slack is linked in Settings, not a minute later', () => {
    const known = answer();
    assert.equal(staleAnswer(null, unlinked, 0), true);
    assert.equal(staleAnswer(known, unlinked, 5_000), false);
    // Settings hears Slack is linked: a new settings object.
    assert.equal(staleAnswer(known, settings(true), 5_000), true);
    assert.equal(staleAnswer(known, unlinked, 60_000), true);
  });

  it('asks again sooner after the office could not read them', () => {
    assert.equal(staleAnswer(answer({ linked: true, error: 'Slack needs more access.' }), unlinked, 10_000), true);
  });

  it('says how to link, how to relink, or why Slack turned the office down', () => {
    assert.match(answerNote(answer())!, /Link Slack in Settings/);
    assert.match(answerNote(answer({ linked: true, needsRelink: true }))!, /Add to Slack again/);
    assert.equal(answerNote(answer({ linked: true, error: 'Slack needs more access. Add to Slack again in Settings.' })), 'Slack needs more access. Add to Slack again in Settings.');
    assert.equal(answerNote(answer({ linked: true, channels: [channel('eng')] })), null);
  });
});
