/**
 * Telegram remote control gave way to the phone remote control at
 * theagentoffice.app/remote (issue #420). Anyone who had a bot set up has its
 * stored credentials deleted, and is told once where to go instead.
 */

import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { authDir } from '../config.js';

export const TELEGRAM_NOTICE =
  'Telegram remote control is gone. Run the office from your phone at theagentoffice.app/remote instead: sign in there and allow your phone here.';

/** Deletes the signed-in user's old bot credentials; true when there were some, so they get the notice. */
export function retireTelegram(): boolean {
  const dir = join(authDir(), 'telegram');
  if (!existsSync(dir)) return false;
  rmSync(dir, { recursive: true, force: true });
  return true;
}
