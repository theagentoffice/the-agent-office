import type { Config } from '../../config.js';
import type { FileOAuthProvider } from '../oauth-store.js';
import { finishConnect, oauthProvider, startConnect, type OAuthTarget } from '../oauth-connect.js';

export function factoryRedirectUri(cfg: Config): string {
  return `http://127.0.0.1:${cfg.port}/auth/8090/callback`;
}

function factoryTarget(cfg: Config): OAuthTarget {
  return { mcpUrl: cfg.factory.mcpUrl, redirectUri: factoryRedirectUri(cfg), headers: cfg.factory.headers, service: '8090' };
}

export function factoryAuth(cfg: Config): FileOAuthProvider {
  return oauthProvider(factoryTarget(cfg));
}

export async function startFactoryConnect(cfg: Config): Promise<{ url: string | null }> {
  if (!cfg.factory.mcpUrl) throw new Error('Paste your 8090 organization address in Settings, under Tickets from > 8090, first.');
  return startConnect(factoryTarget(cfg));
}

export function finishFactoryConnect(cfg: Config, code: string, state: string | null): Promise<void> {
  return finishConnect(factoryTarget(cfg), code, state);
}

export function disconnectFactory(cfg: Config): void {
  factoryAuth(cfg).invalidateCredentials('all');
}
