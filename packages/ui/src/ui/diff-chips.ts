/**
 * Bits of a worker's diff picked to ask it about: a file, or some of its
 * lines, attached as soon as they are picked. They wait as chips in the chat box, one set per worker, and go out
 * as fenced `diff` blocks before the typed question.
 */

import type { DiffFileStatus } from '@shared';

export interface DiffChip {
  id: number;
  path: string;
  status: DiffFileStatus | null;
  /** "L12–L30", or null for the whole file. */
  lines: string | null;
  /** The lines are the old file's, because only deleted lines were picked. */
  old: boolean;
  /** The diff lines, each starting with its +, - or space. */
  text: string;
  /** Output picked in the worker's terminal, not from a file. */
  terminal?: true;
}

export type NewChip = Omit<DiffChip, 'id'>;

/** The most the chips can come to in one message. */
export const DIFF_CHIPS_CAP = 40 * 1024;

/** One line of a file's patch, with where it sits in the old and new file. */
export interface PatchRow {
  kind: ' ' | '+' | '-';
  old: number | null;
  new: number | null;
  /** The line as the patch has it, prefix and all. */
  text: string;
}

/** A line selection as `@pierre/diffs` reports it: file line numbers, on the old or new side. */
export interface LineRange {
  start: number;
  side?: 'deletions' | 'additions';
  end: number;
  endSide?: 'deletions' | 'additions';
}

/**
 * The line a selection ends in, from the attributes `@pierre/diffs` puts on
 * a code line or line number: numbered by the old file for a deleted line or
 * one in the split view's old column, by the new file otherwise.
 */
export function lineEnd(
  row: { line?: string; columnNumber?: string; lineType?: string },
  inDeletions: boolean,
): { line: number; side: 'deletions' | 'additions' } | null {
  const line = Number(row.line ?? row.columnNumber);
  if (!line) return null;
  return { line, side: row.lineType === 'change-deletion' || inDeletions ? 'deletions' : 'additions' };
}

/** A whole patch cut into its files' patches, keyed by path. */
export function splitPatch(patch: string): Map<string, string> {
  const files = new Map<string, string>();
  for (const chunk of patch.split(/^(?=diff --git )/m)) {
    // The +++ line names the file, or the --- line when it was deleted. Git
    // ends either with a tab when the path has a space in it.
    const m = /^\+\+\+ b\/(.*)$/m.exec(chunk) ?? /^--- a\/(.*)$/m.exec(chunk) ?? /^diff --git a\/.* b\/(.*)$/m.exec(chunk);
    if (m) files.set(m[1]!.replace(/\t$/, ''), chunk);
  }
  return files;
}

/** The rows of a file's hunks, numbered from their `@@` headers. */
export function patchRows(filePatch: string): PatchRow[] {
  const rows: PatchRow[] = [];
  let oldNo = 0;
  let newNo = 0;
  let inHunk = false;
  for (const line of filePatch.split('\n')) {
    const hunk = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(line);
    if (hunk) {
      oldNo = Number(hunk[1]);
      newNo = Number(hunk[2]);
      inHunk = true;
      continue;
    }
    if (!inHunk) continue;
    const kind = line[0];
    if (kind === '+') rows.push({ kind, old: null, new: newNo++, text: line });
    else if (kind === '-') rows.push({ kind, old: oldNo++, new: null, text: line });
    else if (kind === ' ') rows.push({ kind, old: oldNo++, new: newNo++, text: line });
    // "\ No newline at end of file" belongs to the line before it, and is left out.
  }
  return rows;
}

const rowAt = (rows: PatchRow[], line: number, side: LineRange['side']): number => {
  const onNew = rows.findIndex((r) => r.new === line);
  const onOld = rows.findIndex((r) => r.old === line);
  return side === 'deletions' ? (onOld === -1 ? onNew : onOld) : onNew === -1 ? onOld : onNew;
};

const span = (numbers: number[]): string => {
  const first = Math.min(...numbers);
  const last = Math.max(...numbers);
  return first === last ? `L${first}` : `L${first}–L${last}`;
};

/** The chip for some lines of a file, or null when the range is not in its patch. */
export function selectionChip(path: string, status: DiffFileStatus, rows: PatchRow[], range: LineRange): NewChip | null {
  const a = rowAt(rows, range.start, range.side);
  const b = rowAt(rows, range.end, range.endSide ?? range.side);
  if (a === -1 || b === -1) return null;
  const picked = rows.slice(Math.min(a, b), Math.max(a, b) + 1);
  const newLines = picked.flatMap((r) => (r.new === null ? [] : [r.new]));
  // The old file's numbers for a pick made on the old side, or one with only deleted lines in it.
  const oldSide = range.side === 'deletions' && (range.endSide ?? range.side) === 'deletions';
  const old = oldSide || !newLines.length;
  return {
    path,
    status,
    lines: span(old ? picked.flatMap((r) => (r.old === null ? [] : [r.old])) : newLines),
    old,
    text: picked.map((r) => r.text).join('\n'),
  };
}

/** The chip for a whole file: every hunk, headers and all. */
export function fileChip(path: string, status: DiffFileStatus, filePatch: string): NewChip {
  const start = filePatch.search(/^@@ /m);
  const text = start === -1 ? filePatch.trimEnd() : filePatch.slice(start).trimEnd();
  return { path, status, lines: null, old: false, text };
}

export function fileLinesChip(path: string, lines: readonly string[], range: Pick<LineRange, 'start' | 'end'>): NewChip | null {
  const first = Math.min(range.start, range.end);
  const last = Math.max(range.start, range.end);
  if (first < 1 || last > lines.length) return null;
  return { path, status: null, lines: span([first, last]), old: false, text: lines.slice(first - 1, last).join('\n') };
}

export function wholeFileChip(path: string, contents: string): NewChip {
  return { path, status: null, lines: null, old: false, text: contents.trimEnd() };
}

/** The chip for output picked in the worker's terminal. */
export function terminalChip(text: string): NewChip {
  const count = text.split('\n').length;
  return { path: 'Terminal output', status: null, lines: count === 1 ? '1 line' : `${count} lines`, old: false, text, terminal: true };
}

/** What the chip says in the chat box. */
export function chipLabel(chip: Pick<DiffChip, 'path' | 'lines' | 'old' | 'terminal'>): string {
  if (chip.terminal) return `${chip.path} · ${chip.lines}`;
  if (!chip.lines) return chip.path;
  return `${chip.path} ${chip.lines}${chip.old ? ' (old)' : ''}`;
}

/** The chips as they go in the message, each a heading line over a fenced `diff` block. */
export function serializeChips(chips: readonly DiffChip[]): string {
  return chips
    .map((chip) => {
      const where = chip.lines ? ` ${chip.lines}` : '';
      const about = chip.status === null ? '' : ` (${chip.old ? `old, ${chip.status}` : chip.status})`;
      // A fence longer than any run of backticks inside, so the block cannot end early.
      const longest = Math.max(0, ...(chip.text.match(/`+/g) ?? []).map((run) => run.length));
      const fence = '`'.repeat(Math.max(3, longest + 1));
      if (chip.terminal) return `Terminal output, run in your folder:\n${fence}\n${chip.text}\n${fence}`;
      return `\`${chip.path}\`${where}${about}:\n${fence}${chip.status === null ? '' : 'diff'}\n${chip.text}\n${fence}`;
    })
    .join('\n\n');
}

/** The message to send: the chips, then what was typed. */
export function withChips(chips: readonly DiffChip[], typed: string): string {
  if (!chips.length) return typed;
  return typed ? `${serializeChips(chips)}\n\n${typed}` : serializeChips(chips);
}

/** Why the chips cannot go as they are, or null when they can. */
export function chipsProblem(chips: readonly DiffChip[]): string | null {
  const bytes = new TextEncoder().encode(serializeChips(chips)).length;
  if (bytes <= DIFF_CHIPS_CAP) return null;
  return `The diff picked comes to ${Math.ceil(bytes / 1024)} KB, and ${DIFF_CHIPS_CAP / 1024} KB is the most one message can take. Remove some, or pick fewer lines.`;
}

/**
 * The chips waiting for each worker, kept in memory so they are still there
 * after switching to another worker and back.
 */
export class DiffChips {
  private byAgent = new Map<string, DiffChip[]>();
  private nextId = 1;
  private listeners = new Set<() => void>();

  get(agentId: string): readonly DiffChip[] {
    return this.byAgent.get(agentId) ?? [];
  }

  /**
   * Attaches what was just picked in the diff. The same pick twice is one
   * chip, and lines picked in a file take the place of that file's whole-file chip.
   * Terminal output is the same pick only when it is the same text.
   */
  add(agentId: string, chip: NewChip): void {
    const same = (c: DiffChip) => c.path === chip.path && c.lines === chip.lines && c.old === chip.old && (!chip.terminal || c.text === chip.text);
    const chips = this.get(agentId);
    if (chips.some(same)) return;
    const kept = chip.lines ? chips.filter((c) => c.path !== chip.path || c.lines !== null) : chips;
    this.byAgent.set(agentId, [...kept, { ...chip, id: this.nextId++ }]);
    this.changed();
  }

  remove(agentId: string, id: number): void {
    this.byAgent.set(agentId, this.get(agentId).filter((c) => c.id !== id));
    this.changed();
  }

  /** Takes away the chips with these ids, as once they have been sent. */
  drop(agentId: string, ids: readonly number[]): void {
    if (!ids.length) return;
    const gone = new Set(ids);
    this.byAgent.set(agentId, this.get(agentId).filter((c) => !gone.has(c.id)));
    this.changed();
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private changed(): void {
    for (const fn of this.listeners) fn();
  }
}

export const diffChips = new DiffChips();
