import type { RemoteSettings } from '@shared';
import type { Store } from '../state/store.js';
import { $ } from './dom.js';

export function phoneDot(remote: RemoteSettings): { on: boolean; label: string } {
  const phones = remote.devices.length;
  if (!remote.enabled) return { on: false, label: 'Remote control is off' };
  if (remote.link === 'signed_out') return { on: false, label: 'Remote control: waiting for sign-in' };
  if (remote.link === 'conflict') return { on: false, label: 'Remote control: another Mac is linked to this account' };
  if (remote.link !== 'online' && remote.link !== 'polling') return { on: false, label: 'Remote control: connecting to the relay' };
  if (!phones) return { on: false, label: 'Remote control: no phone approved yet' };
  return { on: true, label: `Remote control: on, ${phones} ${phones === 1 ? 'phone' : 'phones'} approved` };
}

export function mountPhoneDot(store: Store): void {
  const button = $<HTMLButtonElement>('phoneBtn');
  const dot = $<HTMLElement>('phoneDot');
  button.addEventListener('click', () => window.dispatchEvent(new CustomEvent('open-remote-settings')));

  let last = '';
  store.subscribe((state) => {
    const { on, label } = phoneDot(state.remote);
    if (label === last) return;
    last = label;
    dot.classList.toggle('off', !on);
    button.title = label;
    button.setAttribute('aria-label', label);
  });
}
