/**
 * Settings → Remote control (issue #420): the phone app at
 * theagentoffice.app/remote, on or off, the phones approved on this Mac, and
 * any asking to be. Approving happens here or in the prompt (remote-approval.ts).
 */
import { IPHONE_APP_URL, REMOTE_URL, type RemoteDeviceView, type RemoteLink, type RemoteSettings } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { ago, el } from './dom.js';
import { bindLive } from './offices.js';
import { settingCard, subSetting } from './setting-card.js';

const LINK_TEXT: Record<RemoteLink, string> = {
  off: 'Off',
  signed_out: 'Waiting for sign-in',
  connecting: 'Connecting',
  online: 'Connected',
  polling: 'Connected',
  conflict: 'Another Mac',
};

function deviceGroups(devices: RemoteDeviceView[]): RemoteDeviceView[][] {
  const byName = new Map<string, RemoteDeviceView[]>();
  for (const device of devices) byName.set(device.name, [...(byName.get(device.name) ?? []), device]);
  return [...byName.values()].map((group) => [...group].sort((a, b) =>
    (b.lastSeen ?? '').localeCompare(a.lastSeen ?? '') || b.approvedAt.localeCompare(a.approvedAt)));
}

function deviceText(device: RemoteDeviceView, code = device.code): string {
  return `${code ? `Code ${code} · ` : ''}Approved ${ago(device.approvedAt)} · Last seen ${ago(device.lastSeen)}`;
}

export function onOffTabs(label: string, on: boolean, pick: (on: boolean) => void): HTMLElement {
  const tabs = el('div', 'tabs source-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', label);
  for (const value of [true, false]) {
    const btn = el('button', 'tab', value ? 'On' : 'Off');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(on === value));
    btn.addEventListener('click', () => {
      if (on !== value) pick(value);
    });
    tabs.appendChild(btn);
  }
  return tabs;
}

export function remoteSection(store: Store): HTMLElement {
  const card = el('div', 'remote-card');
  let note: string | null = null;
  let busy = false;
  const opened = new Set<string>();

  const act = async (work: () => Promise<unknown>): Promise<void> => {
    busy = true;
    note = null;
    draw(store.state.remote);
    try {
      await work();
    } catch (err) {
      note = (err as Error).message;
    } finally {
      busy = false;
      draw(store.state.remote);
    }
  };

  const button = (label: string, className: string, onClick: () => void): HTMLButtonElement => {
    const b = el('button', className, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };

  const draw = (remote: RemoteSettings): void => {
    const link = el('a', null, REMOTE_URL.replace('https://', ''));
    link.href = REMOTE_URL;
    link.target = '_blank';
    link.rel = 'noopener';
    const appLink = el('a', null, 'iPhone app');
    appLink.href = IPHONE_APP_URL;
    appLink.target = '_blank';
    appLink.rel = 'noopener';
    const top = settingCard(
      'Remote control',
      [
        el('span', 'm', 'Check in on workers, approve requests and hire from your phone, even on networks that block chat apps. Get the '),
        appLink,
        el('span', 'm', ' or sign in at '),
        link,
        el('span', 'm', ' with this account, then allow your phone here.'),
      ],
      [onOffTabs('Remote control', remote.enabled, (on) => void act(() => api.remoteSetEnabled(on)))],
    );
    top.id = 'remoteCard';
    top.querySelector('.setting-text')?.classList.add('remote-intro');
    const parts: HTMLElement[] = [];

    if (remote.enabled && remote.link === 'conflict') {
      parts.push(subSetting(
        'Another Mac is set up for remote control',
        'Your account’s remote control belongs to another Mac. Use this Mac instead, and the phones paired with the other one pair again here.',
        [button('Use this Mac', 'btn small primary', () => void act(() => api.remoteClaim()))],
      ));
    } else if (remote.enabled) {
      const pill = el('span', remote.link === 'online' || remote.link === 'polling' ? 'pill pill-ok' : 'pill pill-off', LINK_TEXT[remote.link]);
      parts.push(subSetting(
        'Link',
        remote.link === 'polling'
          ? 'This network blocks websockets, so the office checks in over HTTPS instead.'
          : remote.link === 'signed_out'
            ? 'Connects once you are signed in.'
            : 'Messages are encrypted between this Mac and your phone.',
        [pill],
      ));
    }

    for (const asking of remote.pending) {
      parts.push(subSetting(
        `${asking.name} wants to connect`,
        `Allow it if your phone shows the code ${asking.code}.`,
        [
          button('Deny', 'btn small', () => void act(() => api.remoteDeny(asking.id))),
          button('Allow', 'btn small primary', () => void act(() => api.remoteAllow(asking.id))),
        ],
      ));
    }

    const revoke = (devices: RemoteDeviceView[]) => () => void act(async () => {
      for (const device of devices) await api.remoteRevoke(device.id);
    });
    for (const group of deviceGroups(remote.devices)) {
      const newest = group[0]!;
      if (group.length === 1) {
        parts.push(subSetting(newest.name, deviceText(newest), [button('Revoke', 'btn small danger', revoke(group))]));
        continue;
      }
      const open = opened.has(newest.name);
      const toggle = button(open ? 'Hide' : `${group.length} approvals`, 'btn small', () => {
        if (open) opened.delete(newest.name);
        else opened.add(newest.name);
        draw(store.state.remote);
      });
      toggle.setAttribute('aria-expanded', String(open));
      parts.push(subSetting(
        newest.name,
        deviceText(newest, group.find((d) => d.code)?.code ?? ''),
        [toggle, button('Revoke all', 'btn small danger', revoke(group))],
      ));
      if (!open) continue;
      for (const device of group) {
        const line = subSetting(`${device.name} approval`, deviceText(device), [button('Revoke', 'btn small danger', revoke([device]))]);
        line.classList.add('remote-approval');
        parts.push(line);
      }
    }

    if (note) {
      const line = el('span', 'msg-line why', note);
      line.setAttribute('role', 'status');
      parts.push(line);
    }
    for (const b of [top, ...parts].flatMap((n) => [...n.querySelectorAll('button')])) b.disabled = busy;
    top.append(...parts);
    card.replaceChildren(top);
  };

  let shown = store.state.remote;
  draw(shown);
  bindLive(store, card, () => {
    if (busy || store.state.remote === shown) return;
    shown = store.state.remote;
    draw(shown);
  });
  return card;
}
