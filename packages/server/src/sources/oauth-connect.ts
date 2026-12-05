import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { UnauthorizedError } from '@modelcontextprotocol/sdk/client/auth.js';
import { FileOAuthProvider } from './oauth-store.js';

export interface OAuthTarget {
  mcpUrl: string;
  redirectUri: string;
  headers?: Record<string, string>;
  service: string;
}

function transportFor(target: OAuthTarget, auth: FileOAuthProvider): StreamableHTTPClientTransport {
  return new StreamableHTTPClientTransport(new URL(target.mcpUrl), {
    authProvider: auth,
    requestInit: { headers: target.headers ?? {} },
  });
}

export function oauthProvider(target: OAuthTarget): FileOAuthProvider {
  return new FileOAuthProvider(target.mcpUrl, target.redirectUri);
}

export async function startConnect(target: OAuthTarget): Promise<{ url: string | null }> {
  const auth = oauthProvider(target);
  auth.invalidateCredentials('all');
  const transport = transportFor(target, auth);
  const client = new Client({ name: 'agent-office', version: '0.1.0' }, { capabilities: {} });
  try {
    await client.connect(transport);
    return { url: null };
  } catch (err) {
    if (!(err instanceof UnauthorizedError)) throw err;
    const url = auth.pendingAuthorizationUrl();
    if (!url) throw new Error(`${target.service} did not return a sign-in page.`);
    return { url };
  } finally {
    await transport.close().catch(() => {});
  }
}

export async function finishConnect(target: OAuthTarget, code: string, state: string | null): Promise<void> {
  const auth = oauthProvider(target);
  if (!state || state !== auth.savedState()) {
    throw new Error(`This sign-in link is stale or was not started here. Click Connect ${target.service} again.`);
  }
  const transport = transportFor(target, auth);
  await transport.finishAuth(code);
  await transport.close().catch(() => {});
}
