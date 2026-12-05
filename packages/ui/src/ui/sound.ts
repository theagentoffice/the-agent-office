import type { Store } from '../state/store.js';

export interface SoundPrefs {
  music: boolean;
  alerts: boolean;
}

const PREFS_KEY = 'agent-office.sound';
const DEFAULT_PREFS: SoundPrefs = { music: true, alerts: true };

export function loadSoundPrefs(storage?: Pick<Storage, 'getItem'>): SoundPrefs {
  try {
    const saved = JSON.parse((storage ?? localStorage).getItem(PREFS_KEY) ?? '{}') as Record<string, unknown>;
    return {
      music: typeof saved.music === 'boolean' ? saved.music : DEFAULT_PREFS.music,
      alerts: typeof saved.alerts === 'boolean' ? saved.alerts : DEFAULT_PREFS.alerts,
    };
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function saveSoundPrefs(prefs: SoundPrefs, storage?: Pick<Storage, 'setItem'>): void {
  try {
    (storage ?? localStorage).setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}

const BAR_SECONDS = 4;
const MUSIC_VOLUME = 0.05;
const CHIME_GAP_MS = 1500;
const CHORDS = [
  [53, 57, 60, 64],
  [52, 55, 59, 62],
  [50, 53, 57, 60],
  [48, 52, 55, 59],
];
const MELODY = [72, 74, 76, 79, 81];
const FANFARE: ReadonlyArray<[number, number, number]> = [
  [67, 0, 0.16], [72, 0.16, 0.16], [76, 0.32, 0.16], [79, 0.48, 0.36],
  [76, 0.86, 0.14], [79, 1.0, 1.2], [72, 1.0, 1.2], [84, 1.0, 1.2],
];

const freq = (midi: number) => 440 * 2 ** ((midi - 69) / 12);

let prefs = loadSoundPrefs();
let ctx: AudioContext | null = null;
let musicGain: GainNode | null = null;
let scheduler: number | undefined;
let nextBarAt = 0;
let bar = 0;
let lastChimeAt = 0;
let ducked = false;
let marchNote = 0;
let noiseBuffer: AudioBuffer | null = null;

export type ArcadeSfx = 'start' | 'shoot' | 'kill' | 'clink' | 'hit' | 'wave' | 'bossWave' | 'boss' | 'over' | 'march';

const MARCH_NOTES = [40, 38, 36, 35];
const ARPEGGIOS: Record<'start' | 'wave' | 'bossWave' | 'over', ReadonlyArray<number>> = {
  start: [72, 76, 79, 84],
  wave: [72, 76, 79, 84, 88, 91],
  bossWave: [45, 44, 45, 44, 45, 51],
  over: [67, 63, 60, 55],
};

export function soundPrefs(): SoundPrefs {
  return { ...prefs };
}

export function setSoundPrefs(patch: Partial<SoundPrefs>): void {
  prefs = { ...prefs, ...patch };
  saveSoundPrefs(prefs);
  applyMusic();
}

function applyMusic(): void {
  if (prefs.music) startMusic();
  else stopMusic();
}

/** Hooks up sounds that accompany notices, separately from ambient music. */
export function mountAlertSounds(
  store: Pick<Store, 'onToast'>,
  sounds: { chime: () => void; fanfare: () => void },
): void {
  store.onToast((toast) => {
    if (!prefs.alerts) return;
    if (toast.kind === 'needs_you') sounds.chime();
    if (toast.kind === 'levelup') sounds.fanfare();
  });
}

export function mountSound(store: Store): void {
  mountAlertSounds(store, { chime: playChime, fanfare: playFanfare });

  // Wire up the music toggle button
  const musicToggle = document.getElementById('musicToggle');
  if (musicToggle) {
    const updateIcon = () => {
      musicToggle.classList.toggle('off', !prefs.music);
      musicToggle.setAttribute('aria-pressed', String(prefs.music));
    };
    updateIcon();
    musicToggle.addEventListener('click', () => {
      setSoundPrefs({ music: !prefs.music });
      updateIcon();
    });
  }

  const unlock = () => {
    if (!audio()) return;
    window.removeEventListener('pointerdown', unlock);
    window.removeEventListener('keydown', unlock);
    if (prefs.music) startMusic();
  };
  window.addEventListener('pointerdown', unlock);
  window.addEventListener('keydown', unlock);
  if (prefs.music) {
    const ac = audio();
    void ac?.resume().then(() => {
      if (ac.state === 'running') unlock();
    });
  }

  window.addEventListener('storage', (e) => {
    if (e.key !== PREFS_KEY) return;
    prefs = loadSoundPrefs();
    if (ctx) applyMusic();
    // Update toggle button when prefs change in another tab
    if (musicToggle) {
      musicToggle.classList.toggle('off', !prefs.music);
      musicToggle.setAttribute('aria-pressed', String(prefs.music));
    }
  });
}

function audio(): AudioContext | null {
  try {
    ctx ??= new AudioContext();
    if (ctx.state === 'suspended') void ctx.resume();
    return ctx;
  } catch {
    return null;
  }
}

function startMusic(): void {
  const ac = audio();
  if (!ac || scheduler !== undefined) return;
  musicGain = ac.createGain();
  musicGain.gain.setValueAtTime(0, ac.currentTime);
  musicGain.gain.linearRampToValueAtTime(ducked ? 0 : MUSIC_VOLUME, ac.currentTime + 2);
  const filter = ac.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = 1400;
  musicGain.connect(filter).connect(ac.destination);
  nextBarAt = ac.currentTime + 0.1;
  const tick = () => {
    while (musicGain && nextBarAt < ac.currentTime + 1) {
      scheduleBar(ac, musicGain, nextBarAt, bar++);
      nextBarAt += BAR_SECONDS;
    }
  };
  tick();
  scheduler = window.setInterval(tick, 500);
}

function stopMusic(): void {
  window.clearInterval(scheduler);
  scheduler = undefined;
  if (!ctx || !musicGain) return;
  const gain = musicGain;
  musicGain = null;
  gain.gain.cancelScheduledValues(ctx.currentTime);
  gain.gain.setValueAtTime(gain.gain.value, ctx.currentTime);
  gain.gain.linearRampToValueAtTime(0, ctx.currentTime + 0.6);
  window.setTimeout(() => gain.disconnect(), 1000);
}

function scheduleBar(ac: AudioContext, out: AudioNode, at: number, index: number): void {
  const chord = CHORDS[index % CHORDS.length] ?? [];
  for (const note of chord) {
    tone(ac, out, freq(note), at, BAR_SECONDS + 0.5, 'triangle', 0.18, 1.2);
  }
  tone(ac, out, freq((chord[0] ?? 48) - 12), at, BAR_SECONDS, 'sine', 0.35, 0.3);
  for (let beat = 0; beat < 8; beat++) {
    if (Math.random() < 0.55) continue;
    const note = MELODY[Math.floor(Math.random() * MELODY.length)] ?? 72;
    tone(ac, out, freq(note), at + beat * (BAR_SECONDS / 8), 1.2, 'sine', 0.12, 0.01);
  }
}

function tone(
  ac: AudioContext,
  out: AudioNode,
  hz: number,
  at: number,
  length: number,
  type: OscillatorType,
  peak: number,
  attack: number,
): void {
  const osc = ac.createOscillator();
  const env = ac.createGain();
  osc.type = type;
  osc.frequency.value = hz;
  env.gain.setValueAtTime(0, at);
  env.gain.linearRampToValueAtTime(peak, at + attack);
  env.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(env).connect(out);
  osc.start(at);
  osc.stop(at + length + 0.05);
}

function playFanfare(): void {
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime;
  for (const [midi, at, length] of FANFARE) tone(ac, ac.destination, freq(midi), now + at, length, 'triangle', 0.18, 0.01);
}

/** A coin pickup, for a finished quest. Plays with the alerts. */
export function playCoin(): void {
  if (!soundPrefs().alerts) return;
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime;
  tone(ac, ac.destination, freq(83), now, 0.08, 'square', 0.08, 0.002);
  tone(ac, ac.destination, freq(88), now + 0.08, 0.32, 'square', 0.08, 0.002);
}

function playChime(): void {
  if (Date.now() - lastChimeAt < CHIME_GAP_MS) return;
  const ac = audio();
  if (!ac) return;
  lastChimeAt = Date.now();
  const now = ac.currentTime;
  tone(ac, ac.destination, freq(84), now, 0.6, 'sine', 0.25, 0.01);
  tone(ac, ac.destination, freq(88), now + 0.14, 0.9, 'sine', 0.25, 0.01);
}

export function setMusicDucked(on: boolean): void {
  ducked = on;
  if (!ctx || !musicGain) return;
  const gain = musicGain.gain;
  gain.cancelScheduledValues(ctx.currentTime);
  gain.setValueAtTime(gain.value, ctx.currentTime);
  gain.linearRampToValueAtTime(on ? 0 : MUSIC_VOLUME, ctx.currentTime + 0.4);
}

export function playArcade(sfx: ArcadeSfx): void {
  const ac = audio();
  if (!ac) return;
  const now = ac.currentTime;
  const out = ac.destination;
  if (sfx === 'shoot') sweep(ac, out, 1400, 260, now, 0.12, 'square', 0.05);
  else if (sfx === 'kill') {
    noise(ac, out, now, 0.18, 0.12, 2400);
    sweep(ac, out, 600, 90, now, 0.15, 'square', 0.04);
  } else if (sfx === 'hit') {
    noise(ac, out, now, 0.6, 0.18, 900);
    sweep(ac, out, 420, 40, now, 0.6, 'sawtooth', 0.07);
  } else if (sfx === 'clink') {
    tone(ac, out, 1900, now, 0.08, 'square', 0.04, 0.002);
    tone(ac, out, 2850, now + 0.02, 0.06, 'square', 0.03, 0.002);
  } else if (sfx === 'boss') {
    noise(ac, out, now, 1.2, 0.25, 1600);
    sweep(ac, out, 300, 30, now, 1.2, 'sawtooth', 0.08);
  } else if (sfx === 'march') {
    tone(ac, out, freq(MARCH_NOTES[marchNote++ % MARCH_NOTES.length] ?? 40), now, 0.1, 'square', 0.07, 0.005);
  } else {
    const gap = sfx === 'over' ? 0.22 : sfx === 'bossWave' ? 0.18 : 0.07;
    const wave: OscillatorType = sfx === 'over' ? 'triangle' : sfx === 'bossWave' ? 'sawtooth' : 'square';
    ARPEGGIOS[sfx].forEach((midi, i) => tone(ac, out, freq(midi), now + i * gap, gap * 1.6, wave, 0.06, 0.005));
  }
}

function sweep(ac: AudioContext, out: AudioNode, from: number, to: number, at: number, length: number, type: OscillatorType, peak: number): void {
  const osc = ac.createOscillator();
  const env = ac.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, at);
  osc.frequency.exponentialRampToValueAtTime(to, at + length);
  env.gain.setValueAtTime(peak, at);
  env.gain.exponentialRampToValueAtTime(0.0001, at + length);
  osc.connect(env).connect(out);
  osc.start(at);
  osc.stop(at + length + 0.05);
}

function noise(ac: AudioContext, out: AudioNode, at: number, length: number, peak: number, cutoff: number): void {
  if (!noiseBuffer) {
    noiseBuffer = ac.createBuffer(1, ac.sampleRate, ac.sampleRate);
    const data = noiseBuffer.getChannelData(0);
    for (let i = 0; i < data.length; i++) data[i] = Math.random() * 2 - 1;
  }
  const src = ac.createBufferSource();
  src.buffer = noiseBuffer;
  const filter = ac.createBiquadFilter();
  filter.type = 'lowpass';
  filter.frequency.value = cutoff;
  const env = ac.createGain();
  env.gain.setValueAtTime(peak, at);
  env.gain.exponentialRampToValueAtTime(0.0001, at + length);
  src.connect(filter).connect(env).connect(out);
  src.start(at);
  src.stop(at + length + 0.05);
}
