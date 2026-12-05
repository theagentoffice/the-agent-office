/**
 * Stepping away (ASK-330): while it is on, the desktop app keeps the Mac
 * awake, the screen free to sleep. The office keeps when it was turned on, so
 * a restart keeps it on and its timer counts from then.
 */

import { saveConfigValue, type Config } from './config.js';
import type { EventBus } from './bus.js';
import type { Channel } from './preview-drive.js';

/**
 * Turns it on or off, saves it, and tells every window and phone. Turning it
 * on again keeps the first start. Returns when it was turned on, or null.
 */
export function setSteppingAway(cfg: Config, bus: EventBus, on: boolean): string | null {
  const since = on ? (cfg.steppingAway ?? new Date().toISOString()) : null;
  if (since === cfg.steppingAway) return since;
  // Saved first: one config.json refuses is not on, here or on the phone.
  saveConfigValue('steppingAway', since);
  cfg.steppingAway = since;
  bus.emit({ type: 'steppingAway', since });
  return since;
}

/** Tells the desktop app that started this server whether to keep the Mac awake: now, and whenever it changes. */
export function tellDesktopSteppingAway(cfg: Config, bus: EventBus, proc: Pick<Channel, 'send'> & { connected?: boolean } = process): void {
  const tell = (since: string | null) => {
    if (proc.send && proc.connected !== false) proc.send({ type: 'stepping.away', on: since !== null });
  };
  tell(cfg.steppingAway);
  bus.subscribe((event) => {
    if (event.type === 'steppingAway') tell(event.since);
  });
}
