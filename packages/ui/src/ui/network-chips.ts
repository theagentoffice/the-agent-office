/**
 * Network calls picked from the Preview tab's Network list, to ask the worker
 * about. Like pinned elements they wait in the chat box, one set per worker,
 * and go out before the typed message: each call's address, status, and its
 * request and response bodies (packages/server/src/preview-calls.ts).
 */

import { callPath, callStatus, formatCall, type PreviewCall } from '@shared';
import { WorkerChips } from './element-chips.js';

export { callFailed, callPath, callStatus } from '@shared';
export type NetworkCall = PreviewCall;

/** A picked call: `id` is the chip's own, `call` the recorded call's. */
export type NetworkChip = Omit<NetworkCall, 'id'> & { id: number; call: string };

/** What the chip says in the chat box. */
export function callLabel(call: Pick<NetworkCall, 'method' | 'url' | 'status' | 'error'>): string {
  return `${call.method} ${callPath(call.url)} · ${callStatus(call)}`;
}

/** The calls as they go in the message. */
export function serializeCalls(calls: readonly Omit<NetworkCall, 'id'>[]): string {
  return ['These are network calls the preview of your app made.', ...calls.map((call) => formatCall(call))].join('\n\n');
}

/** The message to send: the calls, then whatever else there is. */
export function withCalls(calls: readonly Omit<NetworkCall, 'id'>[], text: string): string {
  if (!calls.length) return text;
  const picked = serializeCalls(calls);
  return text ? `${picked}\n\n${text}` : picked;
}

/** The calls picked for each worker. */
export class NetworkChips extends WorkerChips<NetworkChip> {
  /** Picks a call; picking it again takes it back off. */
  toggle(agentId: string, call: NetworkCall): void {
    const chips = this.get(agentId);
    const picked = chips.find((c) => c.call === call.id);
    if (picked) this.remove(agentId, picked.id);
    else this.put(agentId, [...chips, { ...call, call: call.id, id: this.nextId++ }]);
  }
}

export const networkChips = new NetworkChips();
