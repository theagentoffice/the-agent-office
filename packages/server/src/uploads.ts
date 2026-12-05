import { randomBytes } from 'node:crypto';
import { mkdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join } from 'node:path';
import { uploadsRoot } from './config.js';
import type { Attachment, AttachmentUpload } from './protocol.js';

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

const INLINE_TYPES: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.pdf': 'application/pdf',
  '.webm': 'video/webm',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/plain; charset=utf-8',
  '.csv': 'text/plain; charset=utf-8',
  '.json': 'text/plain; charset=utf-8',
  '.log': 'text/plain; charset=utf-8',
};

/** An upload checked and decoded, not yet on disk. */
export interface DecodedUpload {
  name: string;
  mimeType: string;
  bytes: Buffer;
}

export function uploadsDir(agentId: string, root = uploadsRoot()): string {
  return join(root, agentId);
}

/** Where an idea's own files are kept, beside the workers' folders, whose names start `a-`. */
export function ideaFilesDir(id: number, root = uploadsRoot()): string {
  return join(root, 'ideas', String(id));
}

export function saveUploads(dir: string, uploads: unknown): Attachment[] {
  return writeUploads(dir, decodeUploads(uploads));
}

/**
 * Checks uploads and decodes them, refusing them all if they come to more than
 * the limit along with `alreadyBytes`, the files already kept with them.
 */
export function decodeUploads(uploads: unknown, alreadyBytes = 0): DecodedUpload[] {
  if (uploads === undefined) return [];
  if (!Array.isArray(uploads)) throw new Error('attachments must be a list.');
  const decoded = uploads.map((u: Partial<AttachmentUpload>) => {
    if (typeof u?.name !== 'string' || !u.name.trim() || typeof u.data !== 'string') {
      throw new Error('Each attachment needs a name and its data.');
    }
    return { name: u.name.trim(), mimeType: typeof u.mimeType === 'string' ? u.mimeType : '', bytes: Buffer.from(u.data, 'base64') };
  });
  const total = decoded.reduce((sum, d) => sum + d.bytes.length, alreadyBytes);
  if (total > MAX_UPLOAD_BYTES) throw new Error(`Attachments come to more than ${MAX_UPLOAD_BYTES / 1024 / 1024} MB.`);
  return decoded;
}

export function writeUploads(dir: string, decoded: DecodedUpload[]): Attachment[] {
  if (!decoded.length) return [];
  mkdirSync(dir, { recursive: true });
  const stamp = Date.now();
  return decoded.map((d) => {
    // An idea's folder takes files from save after save, and two saves in one
    // millisecond share a stamp, so each name gets a random part too. `wx`
    // refuses to write over a file, should two names ever match anyway.
    const file = `${stamp}-${randomBytes(4).toString('hex')}-${safeName(d.name)}`;
    writeFileSync(join(dir, file), d.bytes, { mode: 0o600, flag: 'wx' });
    return { name: d.name, mimeType: d.mimeType, size: d.bytes.length, file };
  });
}

export function uploadFile(dir: string, file: string): { path: string; contentType: string } | null {
  if (file !== basename(file) || file.startsWith('.')) return null;
  const path = join(dir, file);
  try {
    if (!statSync(path).isFile()) return null;
  } catch {
    return null;
  }
  return { path, contentType: INLINE_TYPES[extname(file).toLowerCase()] ?? 'application/octet-stream' };
}

/** Deletes one saved file; a name that is not a plain file in `dir` is ignored. */
export function removeUpload(dir: string, file: string): void {
  const found = uploadFile(dir, file);
  if (found) rmSync(found.path, { force: true });
}

const IMAGE_EXTENSIONS: Record<string, string> = { 'image/png': '.png', 'image/jpeg': '.jpg', 'image/gif': '.gif', 'image/webp': '.webp' };

export function imageType(bytes: Buffer): string | null {
  const head = bytes.subarray(0, 12).toString('latin1');
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png';
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg';
  if (head.startsWith('GIF8')) return 'image/gif';
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp';
  return null;
}

export function imageName(name: string, mimeType: string): string {
  const ext = IMAGE_EXTENSIONS[mimeType] ?? '';
  return INLINE_TYPES[extname(name).toLowerCase()] === mimeType ? name : `${name}${ext}`;
}

// sharp, not macOS sips, so this works in the Linux app too. Loaded on first use
// like @huggingface/transformers (which also brings it), so the server starts without it.
export async function shrinkImage(path: string, maxBytes: number): Promise<Buffer> {
  const { default: sharp } = await import('sharp');
  for (const side of [1600, 1100, 700, 400]) {
    const bytes = await sharp(path)
      .rotate()
      .resize(side, side, { fit: 'inside', withoutEnlargement: true })
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 70 })
      .toBuffer();
    if (bytes.length <= maxBytes) return bytes;
  }
  throw new Error('The picture is too big even when shrunk.');
}

function safeName(name: string): string {
  const cleaned = basename(name).replace(/[^\w.-]+/g, '-').replace(/^[.-]+/, '');
  return (cleaned || 'file').slice(-80);
}
