import type { OfficeLogins } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { clear, el } from './dom.js';
import { settingCard } from './setting-card.js';

const repoName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path;

export function savedLoginsSection(store: Store): HTMLElement {
  const card = settingCard('Saved logins', 'Logins saved from Preview, for each repo. A worker on a repo signs in with them when a page asks. Passwords stay on this computer, locked with its keychain, and are never shown.');
  card.id = 'savedLoginsCard';
  const list = el('div', 'secret-list');
  card.appendChild(list);

  const draw = (saved: OfficeLogins): void => {
    clear(list);
    if (!saved.available) {
      list.appendChild(el('p', 'm secret-off', saved.reason ?? 'Logins cannot be saved here.'));
      return;
    }
    if (!saved.logins.length) list.appendChild(el('p', 'm secret-none', 'No logins saved yet. Sign in to your app in Preview and choose Save.'));
    let repo: string | null = null;
    for (const login of saved.logins) {
      if (login.repo !== repo) {
        repo = login.repo;
        const heading = el('h3', 'secret-heading', repoName(repo));
        heading.title = repo;
        list.appendChild(heading);
      }
      const row = el('div', 'secret-row');
      row.appendChild(el('span', 'secret-name', new URL(login.origin).host));
      row.appendChild(el('span', 'secret-user', login.username));
      row.appendChild(el('span', 'secret-dots', '••••••'));
      const edit = el('button', 'btn small', 'Edit');
      edit.type = 'button';
      edit.setAttribute('aria-label', `Edit the login for ${new URL(login.origin).host} in ${repoName(login.repo)}`);
      edit.addEventListener('click', () => {
        const form = editForm(login, draw, () => draw(saved), store);
        row.replaceWith(form);
        form.querySelector('input')?.focus();
      });
      row.appendChild(edit);
      const remove = el('button', 'btn small danger', 'Delete');
      remove.type = 'button';
      remove.setAttribute('aria-label', `Delete the login for ${new URL(login.origin).host} in ${repoName(login.repo)}`);
      remove.addEventListener('click', () => {
        remove.disabled = true;
        api.removeOfficeLogin(login.repo, login.origin).then(draw, (err: unknown) => {
          remove.disabled = false;
          store.fail('worker', err);
        });
      });
      row.appendChild(remove);
      list.appendChild(row);
    }
  };

  list.appendChild(el('div', 'empty', 'Loading…'));
  api.officeLogins().then(draw, (err: unknown) => {
    clear(list);
    list.appendChild(el('div', 'error-box', (err as Error).message));
  });
  return card;
}

function field(label: string, value: string, type: string, placeholder: string): HTMLInputElement {
  const input = el('input', 'ask-input secret-input');
  input.type = type;
  input.value = value;
  input.autocomplete = 'off';
  input.spellcheck = false;
  input.placeholder = placeholder;
  input.setAttribute('aria-label', label);
  return input;
}

export const keepsLoginBar = (drawn: object | null, offer: object | null): boolean => offer !== null && drawn === offer;

export const usernameToSave = (offered: string, typed: string): string => offered || typed.trim();

export async function saveEdit<T>(fields: Record<'site' | 'username' | 'password', { value: string }>, send: (change: { site: string; username: string; password: string }) => Promise<T>): Promise<T> {
  const saved = await send({ site: fields.site.value.trim(), username: fields.username.value.trim(), password: fields.password.value });
  fields.password.value = '';
  return saved;
}

function editForm(login: OfficeLogins['logins'][number], done: (saved: OfficeLogins) => void, cancel: () => void, store: Store): HTMLFormElement {
  const form = el('form', 'secret-row');
  const site = field('Site', login.origin, 'url', 'https://example.com');
  const username = field('Username', login.username, 'text', 'Username');
  const password = field('New password, blank keeps the saved one', '', 'password', 'Password unchanged');
  const save = el('button', 'btn small primary', 'Save');
  save.type = 'submit';
  const back = el('button', 'btn small ghost', 'Cancel');
  back.type = 'button';
  back.addEventListener('click', cancel);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    save.disabled = true;
    saveEdit({ site, username, password }, (change) => api.updateOfficeLogin(login.repo, login.origin, change)).then(done, (err: unknown) => {
      save.disabled = false;
      store.fail('worker', err);
    });
  });
  form.append(site, username, password, save, back);
  return form;
}
