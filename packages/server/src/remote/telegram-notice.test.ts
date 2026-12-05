import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, describe, it } from 'node:test';

const home = mkdtempSync(join(tmpdir(), 'agent-office-telegram-notice-'));
process.env.AGENT_OFFICE_HOME = home;
delete process.env.AGENT_OFFICE_CONFIG;
const { authDir } = await import('../config.js');
const { retireTelegram } = await import('./telegram-notice.js');

after(() => rmSync(home, { recursive: true, force: true }));

describe('retiring Telegram', () => {
  it('deletes a stored bot once, and says so that one time', () => {
    const bot = join(authDir(), 'telegram');
    mkdirSync(bot, { recursive: true });
    writeFileSync(join(bot, 'token'), '123:abc');
    assert.equal(retireTelegram(), true);
    assert.equal(existsSync(bot), false);
    assert.equal(retireTelegram(), false);
  });
});
