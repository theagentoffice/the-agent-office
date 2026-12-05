/**
 * Stepping away (ASK-330): while the office says it is on, the Mac stays
 * awake so workers keep going, and the screen is still free to sleep. A
 * MacBook's lid closing can still put it to sleep.
 */

/** The part of Electron's powerSaveBlocker this uses. */
export interface Blocker {
  start(type: 'prevent-app-suspension'): number;
  stop(id: number): void;
}

/** The office server's word on Stepping away, or null when the message is about something else. */
export function steppingAwayOf(message: unknown): boolean | null {
  const m = message as { type?: unknown; on?: unknown } | null;
  return m?.type === 'stepping.away' && typeof m.on === 'boolean' ? m.on : null;
}

/** Holds at most one block at a time, however often it is told. */
export class StayAwake {
  private id: number | null = null;

  constructor(private readonly blocker: Blocker) {}

  set(on: boolean): void {
    if (on && this.id === null) this.id = this.blocker.start('prevent-app-suspension');
    else if (!on && this.id !== null) {
      this.blocker.stop(this.id);
      this.id = null;
    }
  }
}
