import { originOf } from './drive.js';

export const MIN_PASSWORD_CHARS = 4;
const MAX_FIELD_CHARS = 10_000;

export interface Login {
  username: string;
  password: string;
}

export interface LoginEvent extends Login {
  kind: 'login';
}

export interface ForwardedEvent {
  message: unknown;
  password: string | null;
}

export function forwardedEvent(message: unknown, frameUrl: string): ForwardedEvent | null {
  if ((message as { kind?: unknown } | null)?.kind !== 'login') return { message, password: null };
  const origin = originOf(frameUrl);
  if (!isLoginEvent(message) || !origin) return null;
  const { username, password } = message;
  return { message: { kind: 'login', origin, username, password }, password };
}

function isLoginEvent(message: unknown): message is LoginEvent {
  const m = message as Partial<LoginEvent> | null;
  return m?.kind === 'login' && typeof m.username === 'string' && typeof m.password === 'string' && m.password.length >= MIN_PASSWORD_CHARS && m.username.length <= MAX_FIELD_CHARS && m.password.length <= MAX_FIELD_CHARS;
}

export class WorkerLogins {
  private readonly typed = new Map<string, Set<string>>();

  add(agentId: string, origin: string, password: string): void {
    this.typed.set(agentId, (this.typed.get(agentId) ?? new Set()).add(`${origin}\n${password}`));
  }

  take(agentId: string, origin: string, password: string): boolean {
    return this.typed.get(agentId)?.delete(`${origin}\n${password}`) ?? false;
  }
}
