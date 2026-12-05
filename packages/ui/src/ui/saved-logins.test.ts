import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { keepsLoginBar, saveEdit, usernameToSave } from './saved-logins.js';

describe('keepsLoginBar', () => {
  it('leaves the save bar, and the email box being typed in, as it is while the same login is on offer, as a worker streams a reply', () => {
    const offer = { origin: 'https://auth.example.com', username: '' };
    assert.equal(keepsLoginBar(offer, offer), true, 'a store update while the email is typed');
    assert.equal(keepsLoginBar(null, offer), false, 'a new offer is drawn');
    assert.equal(keepsLoginBar({ ...offer }, offer), false, 'another offer is drawn');
    assert.equal(keepsLoginBar(offer, null), false, 'a saved or dismissed offer is cleared');
    assert.equal(keepsLoginBar(null, null), false);
  });
});

describe('usernameToSave', () => {
  it('saves the username the password page had, else the one typed in the save bar, as for a two-step sign-in', () => {
    assert.equal(usernameToSave('ada@example.com', 'ignored'), 'ada@example.com');
    assert.equal(usernameToSave('', '  ada@example.com '), 'ada@example.com');
    assert.equal(usernameToSave('', ''), '');
  });
});

describe('saveEdit', () => {
  it('keeps a new password typed into a login edit the office turned down, so saving again still changes it', async () => {
    const fields = { site: { value: ' https://taken.example.com ' }, username: { value: 'ada@example.com' }, password: { value: 'new-pass-123' } };
    const sent: unknown[] = [];
    await assert.rejects(saveEdit(fields, async (change) => {
      sent.push(change);
      throw new Error('A login is already saved for taken.example.com in this repo. Delete that one first.');
    }), /already saved/);
    assert.equal(fields.password.value, 'new-pass-123');

    fields.site.value = 'https://free.example.com';
    assert.equal(await saveEdit(fields, async (change) => (sent.push(change), 'saved')), 'saved');
    assert.deepEqual(sent, [
      { site: 'https://taken.example.com', username: 'ada@example.com', password: 'new-pass-123' },
      { site: 'https://free.example.com', username: 'ada@example.com', password: 'new-pass-123' },
    ]);
    assert.equal(fields.password.value, '', 'emptied once it is saved');
  });
});
