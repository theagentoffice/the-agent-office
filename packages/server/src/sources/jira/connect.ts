import type { Config } from '../../config.js';
import type { FileOAuthProvider } from '../oauth-store.js';
import { finishConnect, oauthProvider, startConnect, type OAuthTarget } from '../oauth-connect.js';

export function jiraRedirectUri(cfg: Config): string {
  return `http://127.0.0.1:${cfg.port}/auth/jira/callback`;
}

function jiraTarget(cfg: Config): OAuthTarget {
  return { mcpUrl: cfg.jira.mcpUrl, redirectUri: jiraRedirectUri(cfg), service: 'Jira' };
}

export function jiraAuth(cfg: Config): FileOAuthProvider {
  return oauthProvider(jiraTarget(cfg));
}

export function startJiraConnect(cfg: Config): Promise<{ url: string | null }> {
  return startConnect(jiraTarget(cfg));
}

export function finishJiraConnect(cfg: Config, code: string, state: string | null): Promise<void> {
  return finishConnect(jiraTarget(cfg), code, state);
}

export function disconnectJira(cfg: Config): void {
  jiraAuth(cfg).invalidateCredentials('all');
}
