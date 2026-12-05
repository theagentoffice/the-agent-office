import type { CallToolResult, Tool } from '@modelcontextprotocol/sdk/types.js';
import type { WorkerToolProvider } from '../sources/mcp-proxy.js';
import { FigmaError, parseFigmaLink, type FigmaLink, type FigmaNode } from './api.js';
import type { FigmaAccount, FigmaAccounts } from './accounts.js';

const WHERE = 'Settings, Connectors, Figma';
/** Past this a node's JSON would flood the context, so its outline goes back instead. */
const MAX_JSON_CHARS = 80_000;
const MAX_OUTLINE_LINES = 400;
const MAX_NODES = 10;
const MAX_RENDERS = 4;
/** A bigger render goes back as its link rather than inline. */
const MAX_IMAGE_BYTES = 4 * 1024 * 1024;

const LINK = { type: 'string', description: 'A Figma link (figma.com/design/..., /file/, /board/ or /proto/), ideally to a frame, with node-id. A bare file key works too.' };
const NODE_IDS = { type: 'array', items: { type: 'string' }, description: 'Node ids such as "1:2", used instead of the link\'s node-id.' };

const TOOLS: Tool[] = [
  {
    name: 'figma_whoami',
    description: 'Which Figma account the office uses for this repo.',
    inputSchema: { type: 'object', properties: {} },
  },
  {
    name: 'figma_get_file',
    description: 'Outline of a Figma file: its pages and the frames in them, with node ids and sizes. Start here when given a link to a whole file.',
    inputSchema: {
      type: 'object',
      properties: { url: LINK, depth: { type: 'number', description: 'Levels to list, pages being the first. 1 to 4, default 2.' } },
      required: ['url'],
    },
  },
  {
    name: 'figma_get_nodes',
    description: 'Full details of the frames or layers a Figma link points to: layout, sizes, colors, text and styles, as Figma\'s JSON. Use it to build UI to match a design.',
    inputSchema: {
      type: 'object',
      properties: { url: LINK, node_ids: NODE_IDS, depth: { type: 'number', description: 'Levels of children to include. Leave out for all.' } },
      required: ['url'],
    },
  },
  {
    name: 'figma_render',
    description: 'Renders the frames or layers a Figma link points to as PNG images, so you can see the design.',
    inputSchema: {
      type: 'object',
      properties: { url: LINK, node_ids: NODE_IDS, scale: { type: 'number', description: '0.5 to 4, default 1.' } },
      required: ['url'],
    },
  },
  {
    name: 'figma_get_comments',
    description: 'Comments on a Figma file, newest first.',
    inputSchema: {
      type: 'object',
      properties: { url: LINK, include_resolved: { type: 'boolean', description: 'Include resolved comments. Default false.' } },
      required: ['url'],
    },
  },
  {
    name: 'figma_post_comment',
    description: 'Posts a comment on a Figma file, pinned to the frame the link points to, or as a reply to a comment.',
    inputSchema: {
      type: 'object',
      properties: {
        url: LINK,
        message: { type: 'string', description: 'The comment.' },
        reply_to: { type: 'string', description: 'Id of a top-level comment to reply to.' },
      },
      required: ['url', 'message'],
    },
  },
];

const text = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }] });
const fail = (t: string): CallToolResult => ({ content: [{ type: 'text', text: t }], isError: true });

const clamp = (value: unknown, min: number, max: number, fallback: number): number =>
  typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;

function outline(node: FigmaNode, depth: number, indent = ''): string[] {
  const box = node.absoluteBoundingBox;
  const size = box ? ` ${Math.round(box.width)}×${Math.round(box.height)}` : '';
  const line = `${indent}- ${node.name} [${node.id}] ${node.type}${size}`;
  const children = node.children ?? [];
  if (depth <= 1) return [children.length ? `${line} (${children.length} inside)` : line];
  return [line, ...children.flatMap((child) => outline(child, depth - 1, `${indent}  `))];
}

function capped(lines: string[]): string {
  if (lines.length <= MAX_OUTLINE_LINES) return lines.join('\n');
  return [...lines.slice(0, MAX_OUTLINE_LINES), `…and ${lines.length - MAX_OUTLINE_LINES} more lines. Ask for a smaller depth or a single frame.`].join('\n');
}

/**
 * Figma tools for a worker, answered with the Figma account of the repo it
 * works in. The account is looked up on each call.
 */
export class FigmaWorkerTools implements WorkerToolProvider {
  constructor(
    private readonly accounts: FigmaAccounts,
    private readonly repoPath: () => string | null,
  ) {}

  async listTools(): Promise<Tool[]> {
    return TOOLS;
  }

  async callTool(name: string, args: Record<string, unknown>): Promise<CallToolResult> {
    const repoPath = this.repoPath();
    const account = this.accounts.accountFor(repoPath);
    if (!account) return fail(`No Figma account is set for this repo. The user can add one under ${WHERE}.`);
    if (account.expired) return fail(this.expired(account));
    try {
      switch (name) {
        case 'figma_whoami':
          return text(`This repo uses the Figma account ${account.email} (${account.handle}), ${this.accounts.hasOwn(repoPath) ? 'chosen for this repo' : 'the default account'}.`);
        case 'figma_get_file':
          return await this.getFile(account, args);
        case 'figma_get_nodes':
          return await this.getNodes(account, args);
        case 'figma_render':
          return await this.render(account, args);
        case 'figma_get_comments':
          return await this.getComments(account, args);
        case 'figma_post_comment':
          return await this.postComment(account, args);
        default:
          return fail(`Unknown tool: ${name}`);
      }
    } catch (err) {
      return fail(this.explain(account, err));
    }
  }

  private expired(account: FigmaAccount): string {
    return `The Figma token for ${account.email} has expired or was revoked. Ask the user to make a new one in Figma and click Replace token under ${WHERE}.`;
  }

  private explain(account: FigmaAccount, err: unknown): string {
    if (!(err instanceof FigmaError)) return (err as Error).message;
    switch (err.kind) {
      case 'token':
        this.accounts.markExpired(account.id);
        return this.expired(account);
      case 'scope':
        return `${err.message} Ask the user to make a new token for ${account.email} with that permission and click Replace token under ${WHERE}.`;
      case 'access':
        return `${account.email} cannot open that Figma file, or it does not exist (${err.message}). Check the link, or ask the user to pick another Figma account for this repo under ${WHERE}.`;
      default:
        return err.message;
    }
  }

  private link(args: Record<string, unknown>): FigmaLink {
    const url = typeof args.url === 'string' ? args.url : '';
    const link = parseFigmaLink(url);
    if (!link) throw new Error('That is not a Figma file link. Pass one like https://www.figma.com/design/<key>/<name>?node-id=1-2.');
    if (Array.isArray(args.node_ids)) {
      const ids = args.node_ids.filter((id): id is string => typeof id === 'string' && !!id.trim()).map((id) => id.trim().replace(/-/g, ':'));
      if (ids.length) link.nodeIds = ids;
    }
    return link;
  }

  private nodeIds(link: FigmaLink, max: number): string[] {
    if (!link.nodeIds.length) {
      throw new Error('That link is to the whole file. Use figma_get_file to see its frames and pass their node_ids, or a link to a frame (in Figma, right-click it and choose Copy/Paste as, then Copy link to selection).');
    }
    return link.nodeIds.slice(0, max);
  }

  private async getFile(account: FigmaAccount, args: Record<string, unknown>): Promise<CallToolResult> {
    const link = this.link(args);
    const depth = Math.round(clamp(args.depth, 1, 4, 2));
    const file = await this.accounts.api(account).file(link.fileKey, depth);
    const lines = (file.document.children ?? []).flatMap((page) => outline(page, depth));
    return text([
      `${file.name} (${file.editorType ?? 'figma'}), last changed ${file.lastModified}.`,
      'Pages and frames, as name [node id] type width×height:',
      capped(lines),
      '',
      'Pass node_ids to figma_get_nodes for a frame\'s details, or to figma_render to see it.',
    ].join('\n'));
  }

  private async getNodes(account: FigmaAccount, args: Record<string, unknown>): Promise<CallToolResult> {
    const link = this.link(args);
    const ids = this.nodeIds(link, MAX_NODES);
    const depth = args.depth === undefined ? null : Math.round(clamp(args.depth, 1, 20, 1));
    const answer = await this.accounts.api(account).nodes(link.fileKey, ids, depth);
    const missing = ids.filter((id) => !answer.nodes[id]);
    if (missing.length === ids.length) return fail(`${answer.name} has no node ${missing.join(', ')}. Use figma_get_file to see its node ids.`);
    const json = JSON.stringify(answer.nodes, null, 1);
    const note = missing.length ? `\nNot found in the file: ${missing.join(', ')}.` : '';
    if (json.length <= MAX_JSON_CHARS) return text(`${answer.name}, last changed ${answer.lastModified}.${note}\n${json}`);
    const lines = Object.values(answer.nodes).flatMap((n) => (n ? outline(n.document, 3) : []));
    return text([
      `${answer.name}: that is too big to send whole (${Math.round(json.length / 1000)} KB), so here is its outline.${note}`,
      capped(lines),
      '',
      'Ask for one of the children by node id, or pass a depth, for its details.',
    ].join('\n'));
  }

  private async render(account: FigmaAccount, args: Record<string, unknown>): Promise<CallToolResult> {
    const link = this.link(args);
    const ids = this.nodeIds(link, MAX_RENDERS);
    const scale = clamp(args.scale, 0.5, 4, 1);
    const api = this.accounts.api(account);
    const urls = await api.images(link.fileKey, ids, scale);
    const content: CallToolResult['content'] = [];
    for (const id of ids) {
      const url = urls[id];
      if (!url) {
        content.push({ type: 'text', text: `${id}: Figma could not render it (it may be empty or hidden).` });
        continue;
      }
      const png = await api.download(url);
      if (png.length > MAX_IMAGE_BYTES) {
        content.push({ type: 'text', text: `${id}: the render is ${Math.round(png.length / 1_048_576)} MB, too big to show. Ask for a smaller scale, or download it: ${url}` });
        continue;
      }
      content.push({ type: 'text', text: `${id} at ${scale}x (link valid for 30 days: ${url})` });
      content.push({ type: 'image', data: png.toString('base64'), mimeType: 'image/png' });
    }
    if (link.nodeIds.length > MAX_RENDERS) content.push({ type: 'text', text: `Only the first ${MAX_RENDERS} were rendered; ask for the rest separately.` });
    return { content };
  }

  private async getComments(account: FigmaAccount, args: Record<string, unknown>): Promise<CallToolResult> {
    const link = this.link(args);
    const all = await this.accounts.api(account).comments(link.fileKey);
    const shown = (args.include_resolved === true ? all : all.filter((c) => !c.resolved_at))
      .sort((a, b) => b.created_at.localeCompare(a.created_at));
    if (!shown.length) return text(all.length ? 'No open comments; pass include_resolved to see the resolved ones.' : 'No comments on this file.');
    return text(shown.map((c) => {
      const on = c.client_meta?.node_id ? ` on ${c.client_meta.node_id}` : '';
      const reply = c.parent_id ? ` (reply to ${c.parent_id})` : '';
      const resolved = c.resolved_at ? ' [resolved]' : '';
      return `[${c.id}] ${c.user?.handle ?? 'someone'}, ${c.created_at}${on}${reply}${resolved}: ${c.message}`;
    }).join('\n'));
  }

  private async postComment(account: FigmaAccount, args: Record<string, unknown>): Promise<CallToolResult> {
    const link = this.link(args);
    const message = typeof args.message === 'string' ? args.message.trim() : '';
    if (!message) return fail('message is required');
    const replyTo = typeof args.reply_to === 'string' && args.reply_to.trim() ? args.reply_to.trim() : null;
    const posted = await this.accounts.api(account).postComment(link.fileKey, { message, nodeId: link.nodeIds[0] ?? null, replyTo });
    return text(`Posted comment ${posted.id} as ${account.email}.`);
  }
}
