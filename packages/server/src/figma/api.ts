/**
 * Figma's REST API, called with a personal access token.
 *
 * Figma's own MCP server only lets in the apps on its list, so the office
 * calls the REST API itself and offers workers tools on top of it. A token
 * reaches only what its Figma account can open.
 */

import { FIGMA_PERMISSIONS } from '../protocol.js';

export const FIGMA_API = 'https://api.figma.com';

type Permission = (typeof FIGMA_PERMISSIONS)[keyof typeof FIGMA_PERMISSIONS];

/** What went wrong, so a caller can say it in words that fit. */
export type FigmaErrorKind = 'token' | 'scope' | 'access' | 'rate' | 'other';

export class FigmaError extends Error {
  constructor(
    readonly kind: FigmaErrorKind,
    message: string,
    readonly status: number | null = null,
  ) {
    super(message);
    this.name = 'FigmaError';
  }
}

export interface FigmaUser {
  id: string;
  email: string;
  handle: string;
}

/** A file and the layers a link points to. */
export interface FigmaLink {
  fileKey: string;
  nodeIds: string[];
}

const FILE_PATHS = new Set(['design', 'file', 'board', 'proto']);

/**
 * The file key and node of a Figma link: `/design/`, `/file/`, `/board/` and
 * `/proto/` links, a branch's own key when the link is to a branch, and
 * `node-id=1-2` as the API spells it, `1:2`. A bare file key is taken too.
 */
export function parseFigmaLink(input: string): FigmaLink | null {
  const text = input.trim();
  if (/^[A-Za-z0-9]{10,}$/.test(text)) return { fileKey: text, nodeIds: [] };
  let url: URL;
  try {
    url = new URL(text);
  } catch {
    return null;
  }
  if (!/(^|\.)figma\.com$/i.test(url.hostname)) return null;
  const [kind, key, ...rest] = url.pathname.split('/').filter(Boolean);
  if (!kind || !key || !FILE_PATHS.has(kind)) return null;
  const fileKey = rest[0] === 'branch' && rest[1] ? rest[1] : key;
  const node = url.searchParams.get('node-id');
  return { fileKey, nodeIds: node ? node.split(',').map((id) => id.trim().replace(/-/g, ':')).filter(Boolean) : [] };
}

function waitText(seconds: number): string {
  if (seconds < 90) return `${seconds} seconds`;
  if (seconds < 90 * 60) return `${Math.round(seconds / 60)} minutes`;
  if (seconds < 36 * 3600) return `${Math.round(seconds / 3600)} hours`;
  return `${Math.round(seconds / 86_400)} days`;
}

export class FigmaApi {
  private readonly fetchFn: typeof fetch;

  constructor(
    private readonly token: string,
    deps: { fetch?: typeof fetch } = {},
  ) {
    this.fetchFn = deps.fetch ?? fetch;
  }

  me(): Promise<FigmaUser> {
    return this.request<FigmaUser>('/v1/me', FIGMA_PERMISSIONS.currentUser);
  }

  file(fileKey: string, depth: number): Promise<FigmaFile> {
    return this.request<FigmaFile>(`/v1/files/${encodeURIComponent(fileKey)}?depth=${depth}`, FIGMA_PERMISSIONS.fileContent);
  }

  nodes(fileKey: string, ids: string[], depth: number | null): Promise<FigmaNodes> {
    const query = new URLSearchParams({ ids: ids.join(',') });
    if (depth !== null) query.set('depth', String(depth));
    return this.request<FigmaNodes>(`/v1/files/${encodeURIComponent(fileKey)}/nodes?${query}`, FIGMA_PERMISSIONS.fileContent);
  }

  /** Temporary URLs of PNG renders, by node id; null for a node Figma could not render. */
  async images(fileKey: string, ids: string[], scale: number): Promise<Record<string, string | null>> {
    const query = new URLSearchParams({ ids: ids.join(','), format: 'png', scale: String(scale) });
    const answer = await this.request<{ err: string | null; images: Record<string, string | null> }>(
      `/v1/images/${encodeURIComponent(fileKey)}?${query}`,
      FIGMA_PERMISSIONS.fileContent,
    );
    if (answer.err) throw new FigmaError('other', `Figma could not render that: ${answer.err}`);
    return answer.images ?? {};
  }

  async comments(fileKey: string): Promise<FigmaComment[]> {
    const answer = await this.request<{ comments: FigmaComment[] }>(`/v1/files/${encodeURIComponent(fileKey)}/comments`, FIGMA_PERMISSIONS.comments);
    return answer.comments ?? [];
  }

  postComment(fileKey: string, body: { message: string; nodeId?: string | null; replyTo?: string | null }): Promise<FigmaComment> {
    return this.request<FigmaComment>(`/v1/files/${encodeURIComponent(fileKey)}/comments`, FIGMA_PERMISSIONS.comments, {
      method: 'POST',
      body: {
        message: body.message,
        ...(body.replyTo ? { comment_id: body.replyTo } : {}),
        ...(body.nodeId && !body.replyTo ? { client_meta: { node_id: body.nodeId, node_offset: { x: 0, y: 0 } } } : {}),
      },
    });
  }

  /** A render's bytes. The URL is Figma's own storage, which takes no token. */
  async download(url: string): Promise<Buffer> {
    const res = await this.fetchFn(url);
    if (!res.ok) throw new FigmaError('other', `Could not download the render from Figma (${res.status}).`, res.status);
    return Buffer.from(await res.arrayBuffer());
  }

  private async request<T>(path: string, need: Permission, init: { method?: string; body?: unknown } = {}): Promise<T> {
    let res: Response;
    try {
      res = await this.fetchFn(`${FIGMA_API}${path}`, {
        method: init.method ?? 'GET',
        headers: {
          'X-Figma-Token': this.token,
          ...(init.body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        ...(init.body === undefined ? {} : { body: JSON.stringify(init.body) }),
      });
    } catch (err) {
      throw new FigmaError('other', `Could not reach Figma: ${(err as Error).message}`);
    }
    if (res.ok) return (await res.json()) as T;

    const answer = (await res.json().catch(() => null)) as { err?: unknown; message?: unknown } | null;
    const said = typeof answer?.err === 'string' ? answer.err : typeof answer?.message === 'string' ? answer.message : '';
    if (res.status === 401 || (res.status === 403 && /invalid token|expired/i.test(said))) {
      throw new FigmaError('token', 'The Figma token was turned down: it has expired or was revoked.', res.status);
    }
    if (res.status === 403 && /scope/i.test(said)) {
      throw new FigmaError('scope', `The Figma token is missing a permission: set ${need.label} to ${need.level} when making it.`, res.status);
    }
    if (res.status === 403 || res.status === 404) {
      throw new FigmaError('access', said || 'Not found', res.status);
    }
    if (res.status === 429) {
      const seconds = Number(res.headers.get('retry-after'));
      const wait = Number.isFinite(seconds) && seconds > 0 ? ` Try again in ${waitText(seconds)}.` : ' Try again later.';
      const low = res.headers.get('x-figma-rate-limit-type') === 'low'
        ? ' This account has a View or Collab seat, which Figma allows only about 20 file reads a month; a Dev or Full seat gets far more.'
        : '';
      throw new FigmaError('rate', `Figma's rate limit for this account was reached.${wait}${low}`, 429);
    }
    throw new FigmaError('other', `Figma answered ${res.status}${said ? `: ${said}` : '.'}`, res.status);
  }
}

export interface FigmaNode {
  id: string;
  name: string;
  type: string;
  children?: FigmaNode[];
  absoluteBoundingBox?: { x: number; y: number; width: number; height: number } | null;
  [key: string]: unknown;
}

export interface FigmaFile {
  name: string;
  lastModified: string;
  editorType?: string;
  document: FigmaNode;
}

export interface FigmaNodes {
  name: string;
  lastModified: string;
  nodes: Record<string, { document: FigmaNode } | null>;
}

export interface FigmaComment {
  id: string;
  message: string;
  created_at: string;
  resolved_at?: string | null;
  parent_id?: string | null;
  user?: { handle?: string };
  client_meta?: { node_id?: string } | null;
}
