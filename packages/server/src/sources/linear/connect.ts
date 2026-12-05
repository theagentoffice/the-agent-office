import type { Config } from '../../config.js';
import type { FileOAuthProvider } from '../oauth-store.js';
import { finishConnect, oauthProvider, startConnect, type OAuthTarget } from '../oauth-connect.js';

export function linearRedirectUri(cfg: Config): string {
  return `http://127.0.0.1:${cfg.port}/auth/linear/callback`;
}

function linearTarget(cfg: Config): OAuthTarget {
  return { mcpUrl: cfg.linear.mcpUrl, redirectUri: linearRedirectUri(cfg), service: 'Linear' };
}

export function linearAuth(cfg: Config): FileOAuthProvider {
  return oauthProvider(linearTarget(cfg));
}

export function startLinearConnect(cfg: Config): Promise<{ url: string | null }> {
  return startConnect(linearTarget(cfg));
}

export function finishLinearConnect(cfg: Config, code: string, state: string | null): Promise<void> {
  return finishConnect(linearTarget(cfg), code, state);
}

export function disconnectLinear(cfg: Config): void {
  linearAuth(cfg).invalidateCredentials('all');
}
