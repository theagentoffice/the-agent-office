/**
 * A worker's steps in its own app in Preview (issue #640), folded in the
 * chat: a run of them reads "Used the page: 6 steps", and opens to each step,
 * so an end-to-end pass doesn't drown the chat.
 */

import { PAGE_STEP, type Message } from '@shared';

/** The worker's own call of a page tool, in any runner's words, such as mcp__office__preview_click. */
const PAGE_TOOL = /preview_(snapshot|click|type|goto|wait|scroll|press)\b/;

/** A chat line from a worker's steps in its page: the office's line for a step, or the worker's call itself. */
export function isPageLine(m: Pick<Message, 'role' | 'text'>): boolean {
  return m.role === 'tool' && (m.text.startsWith(PAGE_STEP) || PAGE_TOOL.test(m.text));
}

export interface PageRun<T> {
  /** Every line in the run, the first included. */
  members: Set<T>;
  /** What each step did, such as "Clicked Sign in". */
  steps: string[];
}

/** Each run of page lines that took at least one step, by its first line. A run that only read the page stays as it was. */
export function pageRuns<T extends Pick<Message, 'role' | 'text'>>(messages: readonly T[]): Map<T, PageRun<T>> {
  const runs = new Map<T, PageRun<T>>();
  let run: T[] = [];
  const close = () => {
    const steps = run.filter((m) => m.text.startsWith(PAGE_STEP)).map((m) => m.text.slice(PAGE_STEP.length));
    if (steps.length) runs.set(run[0]!, { members: new Set(run), steps });
    run = [];
  };
  for (const m of messages) {
    if (isPageLine(m)) run.push(m);
    else close();
  }
  close();
  return runs;
}
