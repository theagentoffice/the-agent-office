import { readFileSync } from 'node:fs';

export function loopbackNames(hosts?: string): string[] {
  let text = hosts;
  if (text === undefined) {
    try {
      text = readFileSync('/etc/hosts', 'utf8');
    } catch {
      return [];
    }
  }
  return text.split('\n').flatMap((line) => {
    const [ip, ...names] = line.replace(/#.*/, '').trim().split(/\s+/);
    return ip && (ip.startsWith('127.') || ip === '::1') ? names.map((n) => n.toLowerCase()) : [];
  });
}

/** A page a worker's app serves on this Mac, the only kind the Preview tab shows. */
export function isLocalPage(url: string, names: readonly string[] = loopbackNames()): boolean {
  try {
    const { protocol, hostname } = new URL(url);
    return /^https?:$/.test(protocol) && (['localhost', '127.0.0.1', '[::1]'].includes(hostname) || names.includes(hostname));
  } catch {
    return false;
  }
}
