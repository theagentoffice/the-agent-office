/**
 * check_api's saved secrets in the worker's chat (issue #599), also typed
 * into Preview by preview_type (issue #640): the box that asks for one a
 * check or a login needed, and the Manage secrets window. A value is
 * typed as dots, sent once, and never shown again: the office only ever
 * gives back names.
 */

import type { Agent, SavedLogins, SecretNames } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { clear, el } from './dom.js';
import { openShell } from './offices.js';

function valueInput(name: string): HTMLInputElement {
  const input = el('input', 'ask-input secret-input');
  input.type = 'password';
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = `Value of ${name}`;
  input.setAttribute('aria-label', `Value of ${name}`);
  return input;
}

function textButton(label: string, cls: string, onClick: () => void): HTMLButtonElement {
  const b = el('button', cls, label);
  b.type = 'button';
  b.addEventListener('click', onClick);
  return b;
}

/** Saves one value; the names saved after, or null when it wasn't saved. The input is emptied either way, so the value doesn't linger in the page. */
async function save(store: Store, agentId: string, name: string, input: HTMLInputElement): Promise<SecretNames | null> {
  const value = input.value;
  if (!value.trim()) return null;
  input.disabled = true;
  try {
    const names = await api.saveSecret(agentId, name, value);
    input.value = '';
    return names;
  } catch (err) {
    store.fail('worker', err);
    return null;
  } finally {
    input.disabled = false;
  }
}

let shownBox: { key: string; box: HTMLElement } | null = null;

/** The box under the chat that asks for the secrets a check needed. Kept across redraws, so typing isn't lost. */
export function secretBox(store: Store, agent: Agent): HTMLElement {
  const names = agent.missingSecrets ?? [];
  const key = `${agent.id}:${names.join(',')}`;
  if (shownBox?.key === key) return shownBox.box;

  const box = el('div', 'ask secret-box');
  box.appendChild(el('b', null, `${names.length > 1 ? 'These secrets are' : 'A secret is'} needed to check the API or log in to the app`));
  box.appendChild(el('div', 'question-text', 'Saved for this repo on this computer, locked with its keychain. The worker only sees the name.'));
  for (const name of names) {
    const row = el('form', 'secret-row');
    row.appendChild(el('label', 'secret-name', name));
    const input = valueInput(name);
    const saveBtn = el('button', 'btn small primary', 'Save');
    saveBtn.type = 'submit';
    row.addEventListener('submit', (e) => {
      e.preventDefault();
      void save(store, agent.id, name, input);
    });
    row.append(input, saveBtn);
    box.appendChild(row);
  }
  const actions = el('div', 'actions');
  actions.appendChild(textButton('Manage secrets', 'btn small', () => openSecrets(store, agent.id)));
  const skip = textButton('Skip', 'btn small ghost', () => {
    skip.disabled = true;
    // Forgotten, so the same names asked for again get a fresh box.
    api.skipSecrets(agent.id).then(() => (shownBox = null), (err: unknown) => {
      skip.disabled = false;
      store.fail('worker', err);
    });
  });
  actions.appendChild(skip);
  box.appendChild(actions);
  shownBox = { key, box };
  return box;
}

/** The repo's saved names, each with Replace and Remove. */
export function openSecrets(store: Store, agentId: string): void {
  const shell = openShell('Manage secrets');
  const body = shell.body;
  body.appendChild(el('p', 'm', 'Values check_api fills in for ${env:NAME} in this repo. They stay on this computer, locked with its keychain, and are never shown again once saved.'));
  body.appendChild(el('p', 'm', 'Saved values can also be typed into Preview, e.g. a test login.'));
  const list = el('div', 'secret-list');
  body.appendChild(list);

  const draw = (saved: SecretNames): void => {
    clear(list);
    if (!saved.available) {
      list.appendChild(el('p', 'm secret-off', saved.reason ?? 'Secrets cannot be saved here.'));
      return;
    }
    if (!saved.names.length) list.appendChild(el('p', 'm secret-none', 'No secrets saved for this repo yet.'));
    for (const name of saved.names) {
      const row = el('div', 'secret-row');
      row.appendChild(el('span', 'secret-name', name));
      row.appendChild(el('span', 'secret-dots', '••••••'));
      const replace = textButton('Replace', 'btn small', () => {
        const form = el('form', 'secret-row');
        const input = valueInput(name);
        const saveBtn = el('button', 'btn small primary', 'Save');
        saveBtn.type = 'submit';
        form.addEventListener('submit', (e) => {
          e.preventDefault();
          void save(store, agentId, name, input).then((next) => next && draw(next));
        });
        form.append(el('span', 'secret-name', name), input, saveBtn, textButton('Cancel', 'btn small ghost', () => draw(saved)));
        row.replaceWith(form);
        input.focus();
      });
      const remove = textButton('Remove', 'btn small danger', () => {
        remove.disabled = true;
        api.removeSecret(agentId, name).then(draw, (err: unknown) => {
          remove.disabled = false;
          store.fail('worker', err);
        });
      });
      row.append(replace, remove);
      list.appendChild(row);
    }
  };

  api.secrets(agentId).then(draw, (err: unknown) => {
    store.fail('worker', err);
    shell.close();
  });

  body.appendChild(el('h3', 'secret-heading', 'Saved logins'));
  body.appendChild(el('p', 'm', 'Logins saved from Preview. A worker on this repo signs in with them when a page asks; the password is never shown to you or the workers.'));
  const logins = el('div', 'secret-list');
  body.appendChild(logins);

  const drawLogins = (saved: SavedLogins): void => {
    clear(logins);
    if (!saved.available) {
      logins.appendChild(el('p', 'm secret-off', saved.reason ?? 'Logins cannot be saved here.'));
      return;
    }
    if (!saved.logins.length) logins.appendChild(el('p', 'm secret-none', 'No logins saved for this repo yet. Sign in to your app in Preview and choose Save.'));
    for (const login of saved.logins) {
      const row = el('div', 'secret-row');
      row.appendChild(el('span', 'secret-name', new URL(login.origin).host));
      row.appendChild(el('span', 'secret-user', login.username));
      row.appendChild(el('span', 'secret-dots', '••••••'));
      const remove = textButton('Delete', 'btn small danger', () => {
        remove.disabled = true;
        api.removeLogin(agentId, login.origin).then(drawLogins, (err: unknown) => {
          remove.disabled = false;
          store.fail('worker', err);
        });
      });
      row.appendChild(remove);
      logins.appendChild(row);
    }
  };

  api.logins(agentId).then(drawLogins, (err: unknown) => store.fail('worker', err));
}
