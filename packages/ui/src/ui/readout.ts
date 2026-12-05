/**
 * Reading replies aloud in the chat, with the system's own voice: a play button on each
 * reply reads it and carries on down the chat, a "Now reading" bar above the
 * box pauses, skips, changes the speed and stops it, and the sentence and word
 * being said are highlighted as it goes. The rules are in readout-logic.ts.
 */
import type { Message } from '@shared';
import type { Store } from '../state/store.js';
import { BUTTON_ICONS, el, iconSvg } from './dom.js';
import { settingCard, subSetting } from './setting-card.js';
import {
  advance,
  chooseVoice,
  followsScroll,
  latestReply,
  loadRate,
  loadVoice,
  nextRate,
  onlyBasicVoices,
  pieceSpan,
  rankVoices,
  rateLabel,
  speechOutcome,
  readsAloud,
  saveRate,
  saveVoice,
  speakable,
  stillReplying,
  voiceLabel,
  wordAt,
  type Piece,
  type ReadoutState,
  type Speakable,
} from './readout-logic.js';

export interface SpeakEvents {
  word(index: number, length: number): void;
  done(): void;
  failed(error: string): void;
}

/** Says one stretch of text; what it returns stops it, with no events after. */
export type Speak = (text: string, rate: number, on: SpeakEvents) => () => void;

export function canSpeak(): boolean {
  return typeof window !== 'undefined' && 'speechSynthesis' in window && typeof SpeechSynthesisUtterance !== 'undefined';
}

type Synth = Pick<SpeechSynthesis, 'speak' | 'cancel' | 'speaking' | 'pending'>;

/** How often, and how many times, to look for a cancel having settled before speaking anyway. */
const QUIET_MS = 25;
const QUIET_TRIES = 20;
/** How long an engine gets to start a sentence before it is taken as dropped. */
export const START_MS = 3000;

/**
 * Speech through an engine: the browser's and the desktop app's own, or a
 * fake in the tests. One sentence at a time, so a pause or a speed change
 * starts the sentence again rather than leaning on pause(), which some
 * engines ignore.
 *
 * Chromium drops a sentence spoken in the same turn as a cancel, or reports
 * it interrupted, so each one waits for the engine to go quiet first. A
 * sentence that never started is said once more before giving up, rather
 * than being counted as said.
 */
export function engineSpeak(synth: Synth, utter: (text: string) => SpeechSynthesisUtterance): Speak {
  return (text, rate, on) => {
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Holding the utterance here also keeps Chrome from letting go of it mid-sentence, when its end would never come.
    let current: SpeechSynthesisUtterance | null = null;
    const end = (run: () => void): void => {
      if (!live) return;
      live = false;
      clearTimeout(timer);
      current = null;
      run();
    };
    const again = (retried: boolean, error: string): void => {
      current = null;
      clearTimeout(timer);
      if (retried) return end(() => on.failed(error));
      synth.cancel();
      timer = setTimeout(() => attempt(0, true), 0);
    };
    const attempt = (tries: number, retried: boolean): void => {
      if (!live) return;
      if ((synth.speaking || synth.pending) && tries < QUIET_TRIES) {
        timer = setTimeout(() => attempt(tries + 1, retried), QUIET_MS);
        return;
      }
      let started = false;
      const u = utter(text);
      u.rate = rate;
      current = u;
      u.onstart = () => {
        if (current !== u) return;
        started = true;
        clearTimeout(timer);
      };
      u.onboundary = (e) => {
        if (current === u && e.name === 'word') on.word(e.charIndex, e.charLength ?? 0);
      };
      u.onend = () => {
        if (current !== u) return;
        // An end with no start is a sentence that was dropped, not one that was said.
        if (started) end(on.done);
        else again(retried, 'no-start');
      };
      u.onerror = (e) => {
        if (current !== u) return;
        const next = speechOutcome(e.error, started, retried);
        if (next === 'retry') again(false, e.error);
        else end(next === 'done' ? on.done : () => on.failed(e.error));
      };
      synth.speak(u);
      timer = setTimeout(() => {
        if (current === u && !started) again(retried, 'no-start');
      }, START_MS);
    };
    // The next turn at the soonest: whatever was just cancelled has to settle first.
    timer = setTimeout(() => attempt(0, false), 0);
    return () => {
      live = false;
      clearTimeout(timer);
      if (current) current.onstart = current.onboundary = current.onend = current.onerror = null;
      current = null;
      synth.cancel();
    };
  };
}

/** The system's voices. They arrive after the page loads, and change when one is downloaded. */
function systemVoices(): SpeechSynthesisVoice[] {
  return canSpeak() ? window.speechSynthesis.getVoices() : [];
}

const replyLang = (): string => navigator.language || 'en-US';

/** The voice replies are read in: the one picked in Settings, or the best installed. */
export function readingVoice(): SpeechSynthesisVoice | null {
  return chooseVoice(systemVoices(), replyLang(), loadVoice());
}

function utterIn(voice: SpeechSynthesisVoice | null): (text: string) => SpeechSynthesisUtterance {
  return (text) => {
    const utterance = new SpeechSynthesisUtterance(text);
    // Left to itself the engine reads in the system's default, a compact voice that sounds it.
    if (voice) {
      utterance.voice = voice;
      utterance.lang = voice.lang;
    }
    return utterance;
  };
}

export const systemSpeak: Speak = (text, rate, on) => engineSpeak(window.speechSynthesis, utterIn(readingVoice()))(text, rate, on);

const PREVIEW = 'This is how replies will sound when they are read aloud.';

/**
 * Settings → Read aloud: which voice replies are read in, with a preview, and
 * where to get a better one when only the basic voices are installed.
 */
export function readAloudSection(): HTMLElement {
  const card = settingCard('Read aloud', 'The voice for the play button on a reply, and Space in the chat. Saved in this browser only.');
  card.id = 'readAloudCard';
  if (!canSpeak()) {
    card.appendChild(el('span', 'm', 'This browser has no voices to read with.'));
    return card;
  }
  const select = el('select', 'dropdown readout-voice');
  select.setAttribute('aria-label', 'Read-aloud voice');
  const preview = el('button', 'btn small', 'Preview');
  preview.type = 'button';
  const hint = el('span', 'm');
  const line = subSetting('Voice', [hint], [select, preview]);
  card.appendChild(line);
  let stopPreview: (() => void) | null = null;

  const draw = (): void => {
    const voices = systemVoices();
    const ranked = rankVoices(voices, replyLang());
    const best = ranked[0];
    const auto = el('option', null, best ? `Automatic (${voiceLabel(best)})` : 'Automatic');
    auto.value = '';
    // A voice picked here that is not in the ranked list, in another language say, is still shown.
    const picked = loadVoice();
    const extra = picked && !ranked.some((v) => v.voiceURI === picked) ? voices.filter((v) => v.voiceURI === picked) : [];
    select.replaceChildren(auto, ...[...ranked, ...extra].map((v) => {
      const option = el('option', null, voiceLabel(v));
      option.value = v.voiceURI;
      return option;
    }));
    select.value = picked && [...ranked, ...extra].some((v) => v.voiceURI === picked) ? picked : '';
    const mac = /Mac/.test(navigator.platform || navigator.userAgent);
    hint.textContent = !voices.length
      ? 'Looking for voices…'
      : onlyBasicVoices(voices, replyLang())
        ? mac
          ? 'Only the basic voices are installed. For a natural one, download Ava, Zoe or Evan (Premium) in System Settings → Accessibility → Spoken Content → System voice → Manage Voices, then restart the app.'
          : 'Only the basic voices are installed. Your system’s speech settings can add more natural ones.'
        : 'The best installed voice is picked for you, or choose one.';
  };
  draw();
  // The list fills in after the page loads, and again when a voice is downloaded.
  window.speechSynthesis.addEventListener('voiceschanged', draw);

  select.addEventListener('change', () => {
    saveVoice(select.value || null);
    preview.click();
  });
  preview.addEventListener('click', () => {
    stopPreview?.();
    stopPreview = engineSpeak(window.speechSynthesis, utterIn(readingVoice()))(PREVIEW, loadRate(), {
      word: () => {},
      done: () => (stopPreview = null),
      failed: () => (stopPreview = null),
    });
  });
  return card;
}

export interface Readout {
  /** The play button for a reply's bubble, or null for anything else or where there is no voice. */
  button(m: Message): HTMLButtonElement | null;
  /** After the chat is redrawn: puts the highlight back, keeps it in view, and picks up a reply it was waiting for. */
  restore(): void;
  /** Space: reads from the latest reply, or stops. False when there was nothing to do. */
  toggle(): boolean;
  stop(): void;
}

/** What is never read: the play button itself, attachments and a code block's copy button. */
const SKIP = '.readout-play, .msg-files, .code-copy, .code-copy-status';

/** A bubble's text nodes in reading order, a code block standing as one. */
function piecesOf(bubble: HTMLElement): { pieces: Piece[]; nodes: Node[] } {
  const pieces: Piece[] = [];
  const nodes: Node[] = [];
  const walk = (node: Node): void => {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        pieces.push((child as Text).data);
        nodes.push(child);
      } else if (child instanceof HTMLElement && !child.matches(SKIP)) {
        if (child.matches('pre.fenced')) {
          pieces.push(null);
          nodes.push(child);
        } else {
          walk(child);
        }
      }
    }
  };
  walk(bubble);
  return { pieces, nodes };
}

function rangeOf(nodes: readonly Node[], s: Speakable, span: { start: number; end: number }): Range | null {
  const at = pieceSpan(s, span.start, span.end);
  const from = at && nodes[at.from.piece];
  const to = at && nodes[at.to.piece];
  if (!at || !from || !to) return null;
  const range = document.createRange();
  if (at.from.offset < 0) range.setStartBefore(from);
  else range.setStart(from, Math.min(at.from.offset, from.textContent?.length ?? 0));
  if (at.to.offset < 0) range.setEndAfter(to);
  else range.setEnd(to, Math.min(at.to.offset + 1, to.textContent?.length ?? 0));
  return range;
}

export function mountReadout(store: Store, body: HTMLElement, bar: HTMLElement, speak: Speak = systemSpeak): Readout {
  let state: ReadoutState = { kind: 'idle' };
  let rate = loadRate();
  let cancel: (() => void) | null = null;
  let spoken: { messageId: number; s: Speakable } | null = null;
  let word: { start: number; end: number } | null = null;
  // Off once the user scrolls the highlight out of sight, and on again when they bring it back or presses play.
  let follow = true;
  let userScrollAt = 0;
  // The Highlight API draws over the text without touching the DOM; the bubble's tint is there either way.
  const highlights = typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null;

  const status = el('span', 'readout-status');
  const back = el('button', 'link-button readout-back', 'Back to it');
  back.type = 'button';
  const playPause = barButton('Pause', BUTTON_ICONS.pause);
  const skip = barButton('Next reply', BUTTON_ICONS.skip);
  const speed = el('button', 'btn small readout-rate');
  speed.type = 'button';
  const stopBtn = barButton('Stop reading', BUTTON_ICONS.stop);
  const controls = el('div', 'readout-controls');
  controls.append(playPause, skip, speed, stopBtn);
  bar.append(status, back, controls);

  const messages = (agentId: string): Message[] => store.messagesFor(agentId);
  const bubbleFor = (id: number): HTMLElement | null => body.querySelector<HTMLElement>(`.msg[data-msg-id="${id}"]`);
  const nameOf = (agentId: string): string => store.state.agents.find((a) => a.id === agentId)?.name ?? 'the worker';
  const replying = (agentId: string): boolean => {
    const agent = store.state.agents.find((a) => a.id === agentId);
    return !!agent && stillReplying(agent, store.state.streaming.get(agentId));
  };

  const halt = (): void => {
    cancel?.();
    cancel = null;
  };

  const sentenceRange = (): { range: Range | null; bubble: HTMLElement | null } => {
    if ((state.kind !== 'speaking' && state.kind !== 'paused') || spoken?.messageId !== state.messageId) return { range: null, bubble: null };
    const bubble = bubbleFor(state.messageId);
    const sentence = spoken.s.sentences[state.sentence];
    if (!bubble || !sentence) return { range: null, bubble };
    return { range: rangeOf(piecesOf(bubble).nodes, spoken.s, sentence), bubble };
  };

  const highlight = (): void => {
    for (const n of body.querySelectorAll('.msg.reading')) n.classList.remove('reading');
    highlights?.delete('readout-sentence');
    highlights?.delete('readout-word');
    const { range, bubble } = sentenceRange();
    bubble?.classList.add('reading');
    if (!bubble || !range || !highlights || !spoken) return;
    highlights.set('readout-sentence', new Highlight(range));
    if (state.kind === 'speaking' && word) {
      const w = rangeOf(piecesOf(bubble).nodes, spoken.s, word);
      if (w) highlights.set('readout-word', new Highlight(w));
    }
  };

  const shownRect = (): DOMRect | null => {
    const { range, bubble } = sentenceRange();
    const rect = range?.getBoundingClientRect() ?? bubble?.getBoundingClientRect() ?? null;
    return rect && (rect.width || rect.height) ? rect : null;
  };

  const inView = (): boolean => {
    const rect = shownRect();
    const box = body.getBoundingClientRect();
    return !!rect && rect.bottom > box.top && rect.top < box.bottom;
  };

  const keepInView = (): void => {
    if (!follow) return;
    const rect = shownRect();
    if (!rect) return;
    const box = body.getBoundingClientRect();
    const margin = 24;
    if (rect.top >= box.top + margin && rect.bottom <= box.bottom - margin) return;
    body.scrollTop += rect.top - box.top - box.height / 3;
  };

  const syncButton = (btn: HTMLButtonElement): void => {
    const reading = (state.kind === 'speaking' || state.kind === 'paused') && String(state.messageId) === btn.dataset.msgId;
    btn.innerHTML = iconSvg(reading ? BUTTON_ICONS.stop : BUTTON_ICONS.play);
    btn.title = reading ? 'Stop reading' : 'Read aloud from here';
    btn.setAttribute('aria-label', btn.title);
    btn.classList.toggle('on', reading);
  };

  const paint = (): void => {
    bar.hidden = state.kind === 'idle';
    for (const btn of body.querySelectorAll<HTMLButtonElement>('.readout-play')) syncButton(btn);
    if (state.kind === 'idle') return;
    const name = nameOf(state.agentId);
    status.textContent = state.kind === 'waiting' ? `Waiting for ${name}'s next reply…` : state.kind === 'paused' ? 'Paused' : `Reading ${name}'s reply`;
    back.hidden = follow || state.kind === 'waiting';
    const paused = state.kind === 'paused';
    playPause.innerHTML = iconSvg(paused ? BUTTON_ICONS.play : BUTTON_ICONS.pause);
    playPause.title = paused ? 'Resume' : 'Pause';
    playPause.setAttribute('aria-label', playPause.title);
    playPause.disabled = state.kind === 'waiting';
    skip.disabled = state.kind === 'waiting';
    speed.textContent = rateLabel(rate);
    speed.title = 'Reading speed';
    speed.setAttribute('aria-label', `Reading speed, ${rateLabel(rate)}`);
  };

  const stop = (): void => {
    halt();
    state = { kind: 'idle' };
    spoken = null;
    word = null;
    follow = true;
    highlight();
    paint();
  };

  /** Moves on from a reply that has been read, or skipped. */
  const finished = (agentId: string, messageId: number): void => {
    halt();
    state = advance(agentId, messageId, messages(agentId), replying(agentId));
    word = null;
    if (state.kind === 'speaking') return say();
    highlight();
    paint();
  };

  /** Says the current sentence, and the ones after it. */
  const say = (): void => {
    halt();
    if (state.kind !== 'speaking') return paint();
    const { agentId, messageId } = state;
    const m = messages(agentId).find((x) => x.id === messageId);
    if (!m) return stop();
    if (spoken?.messageId !== m.id) {
      const bubble = bubbleFor(m.id);
      spoken = { messageId: m.id, s: speakable(bubble ? piecesOf(bubble).pieces : [m.text]) };
    }
    const s = spoken.s;
    const at = state.sentence;
    const sentence = s.sentences[at];
    if (!sentence) return finished(agentId, messageId);
    word = null;
    cancel = speak(s.text.slice(sentence.start, sentence.end), rate, {
      word: (index, length) => {
        word = wordAt(s.text, sentence.start + index, length);
        highlight();
      },
      done: () => {
        cancel = null;
        if (state.kind !== 'speaking' || state.messageId !== messageId || state.sentence !== at) return;
        state = { ...state, sentence: at + 1 };
        say();
      },
      failed: (error) => {
        stop();
        store.fail('readout', `Couldn't read that aloud (${error}).`);
      },
    });
    highlight();
    keepInView();
    paint();
  };

  const start = (agentId: string, messageId: number): void => {
    halt();
    state = { kind: 'speaking', agentId, messageId, sentence: 0 };
    spoken = null;
    follow = true;
    say();
  };

  playPause.addEventListener('click', () => {
    if (state.kind === 'speaking') {
      halt();
      state = { ...state, kind: 'paused' };
      word = null;
      highlight();
      paint();
    } else if (state.kind === 'paused') {
      state = { ...state, kind: 'speaking' };
      follow = true;
      say();
    }
  });
  skip.addEventListener('click', () => {
    if (state.kind === 'speaking' || state.kind === 'paused') finished(state.agentId, state.messageId);
  });
  speed.addEventListener('click', () => {
    rate = nextRate(rate);
    saveRate(rate);
    // From the start of the sentence, at the new speed.
    if (state.kind === 'speaking') say();
    else paint();
  });
  stopBtn.addEventListener('click', stop);
  back.addEventListener('click', () => {
    follow = true;
    keepInView();
    paint();
  });

  // Only the user's own scrolling turns following off; the chat's own redraws and this scroll the body too.
  const scrolledByHand = (): void => {
    userScrollAt = Date.now();
  };
  body.addEventListener('wheel', scrolledByHand, { passive: true });
  body.addEventListener('touchmove', scrolledByHand, { passive: true });
  body.addEventListener('pointerdown', (e) => {
    if (e.target === body) scrolledByHand();
  });
  body.addEventListener('keydown', (e) => {
    if (['ArrowUp', 'ArrowDown', 'PageUp', 'PageDown', 'Home', 'End'].includes(e.key)) scrolledByHand();
  });
  let lastTop = body.scrollTop;
  body.addEventListener('scroll', () => {
    const up = body.scrollTop < lastTop;
    lastTop = body.scrollTop;
    if (state.kind !== 'speaking' && state.kind !== 'paused') return;
    if (Date.now() - userScrollAt > 600) return;
    const was = follow;
    follow = followsScroll(up, inView());
    if (follow !== was) paint();
  });

  // Reading is for the chat that is open: another worker, a new chat, History or closing the panel stops it.
  store.subscribe(() => {
    if (state.kind === 'idle') return;
    if (state.agentId !== store.state.selectedAgentId) return stop();
    // History and Approvals take the chat's place, so there is nothing on screen to follow.
    if (store.state.showHistory || store.state.showApprovals) return stop();
    const { kind, agentId } = state;
    const messageId = kind === 'waiting' ? null : state.messageId;
    if (messageId !== null && !messages(agentId).some((m) => m.id === messageId)) stop();
  });

  return {
    button(m) {
      if (!readsAloud(m) || !canSpeak()) return null;
      const btn = el('button', 'readout-play');
      btn.type = 'button';
      btn.dataset.msgId = String(m.id);
      syncButton(btn);
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        if ((state.kind === 'speaking' || state.kind === 'paused') && state.messageId === m.id) stop();
        else start(m.agentId, m.id);
      });
      return btn;
    },
    restore() {
      if (state.kind === 'waiting') {
        const next = advance(state.agentId, state.afterId, messages(state.agentId), replying(state.agentId));
        if (next.kind !== 'waiting') {
          state = next;
          if (state.kind === 'speaking') return say();
          // Done with no reply to read: let go of the ranges on the bubbles just redrawn away.
          highlight();
          return paint();
        }
      }
      highlight();
      keepInView();
      paint();
    },
    toggle() {
      if (state.kind !== 'idle') {
        stop();
        return true;
      }
      if (!canSpeak()) return false;
      const agentId = store.state.selectedAgentId;
      const latest = agentId ? latestReply(messages(agentId)) : null;
      if (!agentId || !latest) return false;
      start(agentId, latest.id);
      return true;
    },
    stop,
  };
}

function barButton(label: string, icon: string): HTMLButtonElement {
  const button = el('button', 'btn small readout-btn');
  button.type = 'button';
  button.title = label;
  button.setAttribute('aria-label', label);
  button.innerHTML = iconSvg(icon);
  return button;
}
