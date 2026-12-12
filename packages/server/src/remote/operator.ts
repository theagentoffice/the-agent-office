/**
 * What a remote control may do in the office: read its board and its goals,
 * hire, and message workers in the user's voice. The phone remote control's
 * bridge (remote/bridge.ts) answers its requests with these.
 */

import type { Agent, AttachmentUpload, HireRequest, Ticket, TrackingOrigin } from '../protocol.js';
import { displayKey } from '../protocol.js';
import { HireError, type AgentManager } from '../agents/manager.js';
import { GoalError } from '../agents/goals.js';

export interface TicketFilter {
  source?: string;
  query?: string;
  mine?: boolean;
}

/** Board tickets narrowed by tracker, text, or assignment. */
export function matchTickets(tickets: Ticket[], filter: TicketFilter = {}): Ticket[] {
  const query = filter.query?.trim().toLowerCase();
  return tickets.filter(
    (t) =>
      (!filter.source || t.source === filter.source) &&
      (!filter.mine || t.assignedToMe === true) &&
      (!query || [t.key, t.summary, t.status ?? '', ...t.assignees].some((field) => field.toLowerCase().includes(query))),
  );
}

/**
 * Hires for a ticket or an ask, as the hire panel does. A full office queues
 * the hire, which counts as done: it starts when a desk frees up.
 */
export async function hireWorker(
  office: Pick<AgentManager, 'hire'>,
  req: HireRequest,
): Promise<{ ok: true; text: string; worker: Agent | null } | { ok: false; error: string }> {
  try {
    const hired = await office.hire(req);
    return { ok: true, text: `${hired.name} was hired for ${displayKey(hired.ticketKey)}.`, worker: hired };
  } catch (err) {
    if (err instanceof HireError && err.reason === 'queued') {
      return { ok: true, text: `${req.ticketKey ? displayKey(req.ticketKey) : 'The ask'} is queued, and starts when a desk frees up.`, worker: null };
    }
    return { ok: false, error: (err as Error).message };
  }
}

/**
 * goal_status, read only (issue #72): one goal by its id, or every goal
 * still open and the latest finished, as Pam reads them.
 */
export function goalStatus(office: Pick<AgentManager, 'goalStatus'>, id?: unknown): { ok: true; text: string } | { ok: false; error: string } {
  if (id !== undefined && id !== null && !(typeof id === 'number' && Number.isInteger(id))) return { ok: false, error: "A mission's number is a whole number." };
  try {
    return { ok: true, text: office.goalStatus(id ?? undefined) };
  } catch (err) {
    if (err instanceof GoalError) return { ok: false, error: err.message };
    throw err;
  }
}

/**
 * Sends a worker, or Pam, a message as the user, with any files; files alone are a message too.
 */
export async function messageWorker(
  office: Pick<AgentManager, 'resolveWorker' | 'sendMessage'>,
  ref: string,
  text: string,
  attachments?: AttachmentUpload[],
  origin?: TrackingOrigin,
): Promise<{ ok: true; worker: Agent } | { ok: false; error: string }> {
  const cleaned = text.trim();
  if (!ref.trim()) return { ok: false, error: 'Say which worker to message.' };
  if (!cleaned && !attachments?.length) return { ok: false, error: 'Say what to tell them.' };
  const worker = office.resolveWorker(ref.trim());
  if (typeof worker === 'string') return { ok: false, error: worker };
  try {
    await office.sendMessage(worker.id, cleaned, attachments, origin, [], true);
  } catch (e) {
    return { ok: false, error: (e as Error).message };
  }
  return { ok: true, worker };
}
