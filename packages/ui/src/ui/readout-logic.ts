/**
 * Reading replies aloud, the rules: which messages are read and in what order,
 * what of a message is said, where in the bubble each sentence and word sits,
 * the speed, and when Space means "read" rather than a space. Kept apart from
 * the DOM and the speech engine so they can be tested; readout.ts drives them.
 */
import type { Agent, Message } from '@shared';
import { takesKeys, type FocusTarget } from './shortcuts.js';

/**
 * A bubble's text as it is shown, one piece per text node in reading order,
 * and null for a code block, which is said as "Code block skipped".
 */
export type Piece = string | null;

export interface Speakable {
  /** What is said. */
  text: string;
  /**
   * For each character of `text`, the piece it came from, or -1 for one put
   * in, like the full stop that ends a list item.
   */
  piece: Int32Array;
  /** Where in that piece, or -1 for the whole of a code block. */
  offset: Int32Array;
  /** Each sentence as [start, end) in `text`. */
  sentences: Array<{ start: number; end: number }>;
}

export const CODE_SKIPPED = 'Code block skipped.';

/** Markdown left as characters at the start of a line: a list marker, a quote, a heading or a rule. */
const LINE_MARKUP = /^(?:[-*+•][ \t]+|\d+[.)][ \t]+|>[ \t]?|#{1,6}[ \t]+|[-*_]{3,}[ \t]*(?=\n|$))/;
const ENDS_SENTENCE = /[.!?…:;,]/;

/**
 * Pieces turned into text a voice reads well, keeping track of where each
 * character came from so the highlight can follow along. The renderer has
 * already dropped code ticks, bold and italic markers and links' addresses;
 * what is left of markdown here is what it shows as written.
 */
export function speakable(pieces: readonly Piece[]): Speakable {
  const out: string[] = [];
  const piece: number[] = [];
  const offset: number[] = [];
  const push = (c: string, p: number, o: number): void => {
    out.push(c);
    piece.push(p);
    offset.push(o);
  };
  const last = (): string => out[out.length - 1] ?? '';
  // A line break says where a list item or a paragraph ends. Spoken, that is a
  // pause, so it gets a full stop when it doesn't already end on one. A code
  // block is a sentence of its own, so the line before it ends one outright.
  const pause = (p: number, o: number, ends = ENDS_SENTENCE): void => {
    while (last() === ' ') {
      out.pop();
      piece.pop();
      offset.pop();
    }
    if (!out.length) return;
    if (!ends.test(last())) push('.', -1, -1);
    push(' ', p, o);
  };
  let lineStart = true;

  pieces.forEach((text, p) => {
    if (text === null) {
      pause(-1, -1, /[.!?…]/);
      for (const c of CODE_SKIPPED) push(c, p, -1);
      push(' ', -1, -1);
      lineStart = true;
      return;
    }
    let i = 0;
    while (i < text.length) {
      if (lineStart) {
        while (i < text.length && (text[i] === ' ' || text[i] === '\t')) i++;
        const markup = LINE_MARKUP.exec(text.slice(i));
        if (markup) i += markup[0].length;
        if (i >= text.length) break;
        lineStart = false;
      }
      const c = text[i]!;
      if (c === '\n') {
        pause(p, i);
        lineStart = true;
      } else if (c === '|' || /\s/.test(c)) {
        // A table's cell walls are a pause too, not a word.
        if (out.length && last() !== ' ') push(' ', p, i);
      } else {
        push(c, p, i);
      }
      i++;
    }
  });
  while (last() === ' ') {
    out.pop();
    piece.pop();
    offset.pop();
  }

  const text = out.join('');
  return { text, piece: Int32Array.from(piece), offset: Int32Array.from(offset), sentences: sentencesOf(text) };
}

/** Sentences end at a full stop, question or exclamation mark followed by a space. */
export function sentencesOf(text: string): Array<{ start: number; end: number }> {
  const out: Array<{ start: number; end: number }> = [];
  let start = 0;
  for (const match of text.matchAll(/[.!?…]+(?=\s|$)/g)) {
    const end = match.index + match[0].length;
    if (text.slice(start, end).trim()) out.push({ start, end });
    start = end;
    while (text[start] === ' ') start++;
  }
  if (text.slice(start).trim()) out.push({ start, end: text.length });
  return out;
}

/**
 * The word a boundary event points at. Chrome says how long it is; where the
 * engine doesn't, it runs to the next space.
 */
export function wordAt(text: string, index: number, length = 0): { start: number; end: number } {
  if (length > 0) return { start: index, end: Math.min(text.length, index + length) };
  let end = index;
  while (end < text.length && !/\s/.test(text[end]!)) end++;
  return { start: index, end };
}

/**
 * The span of pieces that [start, end) of `text` covers, for drawing it: the
 * first and last characters that came from the bubble, inserted ones aside.
 */
export function pieceSpan(s: Speakable, start: number, end: number): { from: { piece: number; offset: number }; to: { piece: number; offset: number } } | null {
  let a = start;
  while (a < end && s.piece[a]! < 0) a++;
  let b = end - 1;
  while (b >= a && s.piece[b]! < 0) b--;
  if (a > b) return null;
  return { from: { piece: s.piece[a]!, offset: s.offset[a]! }, to: { piece: s.piece[b]!, offset: s.offset[b]! } };
}

/** Only the worker's own replies are read: not what you sent, tool steps, what a command printed or a handoff. */
export function readsAloud(m: Pick<Message, 'role' | 'text'>): boolean {
  return m.role === 'agent' && m.text.trim() !== '';
}

/** The reply after `afterId`, going down the chat, or null when there is none yet. */
export function nextReply(messages: readonly Message[], afterId: number): Message | null {
  const at = messages.findIndex((m) => m.id === afterId);
  if (at === -1) return null;
  return messages.slice(at + 1).find(readsAloud) ?? null;
}

/** The last reply in the chat, where Space starts. */
export function latestReply(messages: readonly Message[]): Message | null {
  for (let i = messages.length - 1; i >= 0; i--) if (readsAloud(messages[i]!)) return messages[i]!;
  return null;
}

/** Whether more of a reply is on its way, so reading should wait for it rather than stop. */
export function stillReplying(agent: Pick<Agent, 'status'>, streaming: string | undefined): boolean {
  return agent.status === 'working' || agent.status === 'starting' || !!streaming;
}

export type ReadoutState =
  | { kind: 'idle' }
  | { kind: 'speaking' | 'paused'; agentId: string; messageId: number; sentence: number }
  /** Read to the end of the chat while the worker is still answering: the next reply is read once it lands. */
  | { kind: 'waiting'; agentId: string; afterId: number };

/**
 * Where reading goes once `afterId` has been read: the next reply, or waiting
 * for one while the worker is still at it, or nowhere.
 */
export function advance(agentId: string, afterId: number, messages: readonly Message[], replying: boolean): ReadoutState {
  if (!messages.some((m) => m.id === afterId)) return { kind: 'idle' };
  const next = nextReply(messages, afterId);
  if (next) return { kind: 'speaking', agentId, messageId: next.id, sentence: 0 };
  return replying ? { kind: 'waiting', agentId, afterId } : { kind: 'idle' };
}

/**
 * Whether the chat keeps the highlight in view after the user scrolls it by hand.
 * Scrolling up is looking back, so it stops following; scrolling down to
 * where it is reading picks it up again, and past it stops it.
 */
export function followsScroll(up: boolean, highlightInView: boolean): boolean {
  return !up && highlightInView;
}

/**
 * What a speech error means. Interrupted or cancelled after it started is the
 * end of that sentence; before it started, the engine dropped it, so it is
 * said once more, and then given up on. Anything else is a real failure.
 */
export function speechOutcome(error: string, started: boolean, retried: boolean): 'done' | 'retry' | 'failed' {
  if (error !== 'interrupted' && error !== 'canceled') return 'failed';
  if (started) return 'done';
  return retried ? 'failed' : 'retry';
}

/** The parts of a SpeechSynthesisVoice the choice is made from. */
export type VoiceLike = Pick<SpeechSynthesisVoice, 'name' | 'lang' | 'voiceURI' | 'localService' | 'default'>;

export const VOICE_KEY = 'readoutVoice';

/**
 * macOS's joke voices, and its old Eloquence and MacinTalk ones: there to be
 * picked on purpose, never as the voice replies are read in.
 */
const NOVELTY = /^(Albert|Bad News|Bahh|Bells|Boing|Bubbles|Cellos|Good News|Jester|Organ|Superstar|Trinoids|Whisper|Wobble|Zarvox|Fred|Junior|Kathy|Ralph)$/;
const ELOQUENCE = /^(Eddy|Flo|Grandma|Grandpa|Reed|Rocko|Sandy|Shelley)\b/;

/**
 * How good a voice sounds. The Premium and Enhanced ones macOS downloads are
 * far better than the compact ones it ships with; a browser's own online
 * voices come next; the rest are the compact ones, and the old and joke ones
 * last of all.
 */
export function voiceQuality(v: VoiceLike): number {
  if (NOVELTY.test(v.name) || ELOQUENCE.test(v.name)) return 0;
  if (/premium/i.test(v.name) || /premium/i.test(v.voiceURI)) return 4;
  if (/enhanced/i.test(v.name) || /enhanced/i.test(v.voiceURI)) return 3;
  if (!v.localService) return 2;
  return 1;
}

/** The voices worth offering for `lang`, best first: this language's, then its region's before others'. */
export function rankVoices<V extends VoiceLike>(voices: readonly V[], lang: string): V[] {
  const base = lang.split('-')[0]!.toLowerCase();
  const sameRegion = (v: V): number => (v.lang.toLowerCase() === lang.toLowerCase() ? 1 : 0);
  return voices
    .filter((v) => v.lang.toLowerCase().split(/[-_]/)[0] === base && !NOVELTY.test(v.name))
    .sort((a, b) =>
      voiceQuality(b) - voiceQuality(a) ||
      sameRegion(b) - sameRegion(a) ||
      Number(b.default) - Number(a.default) ||
      a.name.localeCompare(b.name));
}

/** The voice to read in: the one picked, while it is still installed, or else the best there is. */
export function chooseVoice<V extends VoiceLike>(voices: readonly V[], lang: string, picked: string | null): V | null {
  const chosen = picked ? voices.find((v) => v.voiceURI === picked) : undefined;
  return chosen ?? rankVoices(voices, lang)[0] ?? null;
}

/** Whether a better voice could be downloaded: none of the Premium or Enhanced ones is installed. */
export function onlyBasicVoices(voices: readonly VoiceLike[], lang: string): boolean {
  return !rankVoices(voices, lang).some((v) => voiceQuality(v) >= 3);
}

/** A voice's name as a dropdown shows it: "Eddy (English (United States))" reads as "Eddy, en-US". */
export function voiceLabel(v: VoiceLike): string {
  return `${v.name.replace(/\s*\(English \([^)]*\)\)$/, '')}, ${v.lang}`;
}

export function loadVoice(store: RateStore | undefined = globalThis.localStorage): string | null {
  try {
    return store?.getItem(VOICE_KEY) || null;
  } catch {
    return null;
  }
}

/** Saves the picked voice, or null for the automatic choice. */
export function saveVoice(uri: string | null, store: (RateStore & Pick<Storage, 'removeItem'>) | undefined = globalThis.localStorage): void {
  try {
    if (uri) store?.setItem(VOICE_KEY, uri);
    else store?.removeItem(VOICE_KEY);
  } catch {
    return;
  }
}

export const RATES = [1, 1.25, 1.5, 2] as const;
export const RATE_KEY = 'readoutRate';

type RateStore = Pick<Storage, 'getItem' | 'setItem'>;

export function loadRate(store: RateStore | undefined = globalThis.localStorage): number {
  try {
    const saved = Number(store?.getItem(RATE_KEY));
    return (RATES as readonly number[]).includes(saved) ? saved : 1;
  } catch {
    return 1;
  }
}

export function saveRate(rate: number, store: RateStore | undefined = globalThis.localStorage): void {
  try {
    store?.setItem(RATE_KEY, String(rate));
  } catch {
    return;
  }
}

/** The speed after `rate`, round from 2× back to 1×. */
export function nextRate(rate: number): number {
  const at = (RATES as readonly number[]).indexOf(rate);
  return RATES[(at + 1) % RATES.length]!;
}

export const rateLabel = (rate: number): string => `${rate}x`;

/**
 * Whether a key press is Space meaning read or stop. Not in a text box, where
 * it types, nor on a button or link, which Space presses, nor under a dialog.
 */
export function spaceReads(
  e: Pick<KeyboardEvent, 'key' | 'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey' | 'repeat' | 'isComposing' | 'defaultPrevented'>,
  target: FocusTarget | null,
  where: { chatOpen: boolean; dialogOpen: boolean },
): boolean {
  if (e.key !== ' ' || e.shiftKey || e.metaKey || e.ctrlKey || e.altKey) return false;
  if (e.repeat || e.isComposing || e.defaultPrevented) return false;
  if (!where.chatOpen || where.dialogOpen) return false;
  if (target && ['BUTTON', 'A', 'SUMMARY'].includes(target.tagName)) return false;
  return !takesKeys(target);
}
