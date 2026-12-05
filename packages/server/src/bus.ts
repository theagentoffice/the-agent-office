import { randomUUID } from 'node:crypto';
import type { ServerEvent, Toast, TrackingErrorCode, UnstampedServerEvent } from './protocol.js';

type Subscriber = (event: ServerEvent) => void;

/**
 * One fan-out point for everything the browser needs to see.
 *
 * Every event carries a monotonically increasing `seq`, so a client that spots
 * a gap can refetch the snapshot instead of drifting out of sync.
 */
export class EventBus {
  private seq = 0;
  private readonly subscribers = new Set<Subscriber>();

  get currentSeq(): number {
    return this.seq;
  }

  subscribe(fn: Subscriber): () => void {
    this.subscribers.add(fn);
    return () => this.subscribers.delete(fn);
  }

  /** Stamps the event with the next seq and delivers it. */
  emit(event: UnstampedServerEvent): void {
    const stamped = { ...event, seq: ++this.seq } as ServerEvent;
    for (const fn of this.subscribers) {
      try {
        fn(stamped);
      } catch (err) {
        console.error('[bus] subscriber threw:', (err as Error).message);
      }
    }
  }

  /** An error toast needs a code: the window counts the code as error_shown, and the text stays on this machine. */
  toast(text: string, kind: 'error', agentId: string | null, code: TrackingErrorCode): void;
  toast(text: string, kind?: Exclude<Toast['kind'], 'error'>, agentId?: string | null): void;
  toast(text: string, kind: Toast['kind'] = 'info', agentId: string | null = null, code?: TrackingErrorCode): void {
    this.emit({ type: 'toast', toast: { id: randomUUID(), text, kind, agentId, ...(code ? { code } : {}) } });
  }
}
