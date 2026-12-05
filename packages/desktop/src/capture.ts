import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * Saving the Preview tab's Screenshot or Record (issue #693): the Save window
 * opens in Downloads on the name the office suggests, and the file is written
 * where the user says. Nothing is written when they cancel.
 */

/** A name the office suggests: letters, digits, dots and dashes, ending in .png or .mp4. */
const NAME = /^[A-Za-z0-9][\w.-]{0,119}\.(png|mp4)$/;
/** Ten minutes of the sharpest recording comes well under this. */
const MAX_BYTES = 1024 * 1024 * 1024;

export interface SaveAsk {
  defaultPath: string;
  filters: Array<{ name: string; extensions: string[] }>;
}

/** Where the file went, or null when the user cancelled or the office sent something it doesn't. */
export async function saveCapture(name: unknown, bytes: unknown, downloads: string, ask: (options: SaveAsk) => Promise<{ canceled: boolean; filePath?: string }>): Promise<string | null> {
  const ext = typeof name === 'string' ? NAME.exec(name)?.[1] : undefined;
  if (!ext || !(bytes instanceof Uint8Array) || !bytes.length || bytes.length > MAX_BYTES) return null;
  const { canceled, filePath } = await ask({ defaultPath: join(downloads, name as string), filters: [{ name: ext === 'png' ? 'Image' : 'Video', extensions: [ext] }] });
  if (canceled || !filePath) return null;
  writeFileSync(filePath, bytes);
  return filePath;
}
