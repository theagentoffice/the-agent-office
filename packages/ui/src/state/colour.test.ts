import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { DEFAULT_PERKS } from '@shared';
import { STATUS_LABELS } from '../ui/worker.js';
import { ROOM_PICKS, baseRoom, loadRoom, saveClassicStyle, saveRoom, saveView, type RoomChoice } from './store.js';
import { colourOf, markColour, pageColour } from './colour.js';
import { RENDER_STYLES } from '../scene/shading.js';
import { drawnAs } from '../scene/skin.js';

function memory(): Pick<Storage, 'getItem' | 'setItem'> {
  const items = new Map<string, string>();
  return { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => void items.set(k, v) };
}

describe('the Manga office style', () => {
  it('draws the app in black and white, and every other room keeps it in colour', () => {
    assert.equal(colourOf('mono'), 'mono');
    const others: RoomChoice[] = [...ROOM_PICKS.filter((r) => r !== 'mono'), 'user:below-deck'];
    for (const room of others) assert.equal(colourOf(room), 'full', room);
  });

  it('is offered with the rooms, last, and drawn as the office', () => {
    assert.equal(ROOM_PICKS.at(-1), 'mono');
    assert.equal(baseRoom('mono'), 'office');
  });

  it('is drawn as a manga page whatever art style is picked, and every other room as it was', () => {
    for (const picked of [null, ...RENDER_STYLES]) assert.deepEqual(drawnAs('mono', picked, 'office'), { style: 'storybook', finish: 'manga' });
    assert.deepEqual(drawnAs('office', null, 'office'), { style: 'voxel', finish: 'voxel' });
    assert.deepEqual(drawnAs('future', 'smooth', 'future'), { style: 'smooth', finish: 'smooth' });
    assert.deepEqual(drawnAs('user:below-deck', 'storybook', 'garage'), { style: 'storybook', finish: 'storybook' });
  });

  it('is a skin anyone can pick, from the first level', () => {
    const perk = DEFAULT_PERKS.find((p) => p.id === 'mono');
    assert.equal(perk?.category, 'skin');
    assert.equal(perk?.unlockLevel, 0);
  });

  it('is kept like any other room, so the next visit opens in it', () => {
    const storage = memory();
    saveRoom('mono', storage);
    assert.equal(loadRoom(storage), 'mono');
  });
});

describe('the Classic view’s Dark and Light styles', () => {
  it('draw the app in the editor’s colours while the Classic view shows them, Manga’s room too', () => {
    assert.equal(pageColour({ room: 'office', view: 'classic', classicStyle: 'dark' }), 'ide-dark');
    assert.equal(pageColour({ room: 'mono', view: 'classic', classicStyle: 'light' }), 'ide-light');
  });

  it('give the room its colour back in the other views, and in the Standard style', () => {
    for (const view of ['office', 'cards'] as const) assert.equal(pageColour({ room: 'mono', view, classicStyle: 'dark' }), 'mono', view);
    assert.equal(pageColour({ room: 'mono', view: 'classic', classicStyle: 'standard' }), 'mono');
    assert.equal(pageColour({ room: 'garage', view: 'classic', classicStyle: 'standard' }), 'full');
  });
});

describe('marking the page', () => {
  const page = () => {
    const attrs = new Map<string, string>();
    const root = {
      setAttribute: (k: string, v: string) => void attrs.set(k, v),
      removeAttribute: (k: string) => void attrs.delete(k),
    };
    return { attrs, root };
  };

  it('puts data-colour on it for Manga, and takes it off for full colour', () => {
    const { attrs, root } = page();
    markColour('mono', root);
    assert.equal(attrs.get('data-colour'), 'mono');
    markColour('full', root);
    assert.equal(attrs.has('data-colour'), false);
  });

  it('puts data-classic and a forced theme on it for Dark and Light in Manga’s place, and gives Manga it back after', () => {
    const { attrs, root } = page();
    markColour('mono', root);
    markColour('ide-dark', root);
    assert.deepEqual([...attrs], [['data-classic', 'ide'], ['data-theme', 'dark']]);
    markColour('ide-light', root);
    assert.deepEqual([...attrs], [['data-classic', 'ide'], ['data-theme', 'light']]);
    markColour('mono', root);
    assert.deepEqual([...attrs], [['data-colour', 'mono']]);
    markColour('full', root);
    assert.deepEqual([...attrs], []);
  });

  it('happens in index.html before the first paint for Dark and Light too, from the view and style kept', () => {
    // The head's script, run against what saveView and saveClassicStyle keep, marks the page as markColour would.
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    const head = html.slice(0, html.indexOf('</head>'));
    const script = /<script>([^<]*)<\/script>/.exec(head)?.[1] ?? '';
    const marked = (style: string, macDark = false): Record<string, string> => {
      const items = new Map<string, string>();
      const storage = { getItem: (k: string) => items.get(k) ?? null, setItem: (k: string, v: string) => void items.set(k, v) };
      saveView('classic', storage);
      if (style === 'ide') storage.setItem('agent-office.classic', 'ide');
      else saveClassicStyle(style as 'standard' | 'dark' | 'light', storage);
      const dataset: Record<string, string> = {};
      const matchMedia = (query: string) => ({ matches: query === '(prefers-color-scheme: dark)' && macDark });
      new Function('localStorage', 'document', 'matchMedia', script)(storage, { documentElement: { dataset } }, matchMedia);
      return dataset;
    };
    assert.deepEqual(marked('dark'), { classic: 'ide', theme: 'dark' });
    assert.deepEqual(marked('light'), { classic: 'ide', theme: 'light' });
    // The old IDE style is Dark or Light as the Mac is set, as loadClassicStyle reads it, since the palettes need data-theme.
    assert.deepEqual(marked('ide', true), { classic: 'ide', theme: 'dark' });
    assert.deepEqual(marked('ide', false), { classic: 'ide', theme: 'light' });
    assert.deepEqual(marked('standard'), {});
  });

  it('happens in index.html before the first paint too, from the room kept', () => {
    // Where saveRoom keeps Manga, which is what the page has to read.
    const kept: Array<[string, string]> = [];
    saveRoom('mono', { setItem: (k, v) => void kept.push([k, v]) });
    const [key, value] = kept[0]!;
    const html = readFileSync(new URL('../../index.html', import.meta.url), 'utf8');
    // A plain script in the head, as a module (main.ts) only runs after the first paint.
    const head = html.slice(0, html.indexOf('</head>'));
    const script = /<script>([^<]*)<\/script>/.exec(head)?.[1] ?? '';
    assert.ok(script.includes(`localStorage.getItem('${key}') === '${value}'`), `the head's script reads ${key}`);
    assert.ok(script.includes("dataset.colour = 'mono'"), 'and marks the page');
  });
});

/* ---------- the stylesheet's Manga ---------- */

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');

/** Every rule with no rule inside it, as its selector and body; one inside @media counts as itself. */
const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((m) => ({ selector: m[1]!.trim(), body: m[2]! }));

const tokens = (selector: string): Map<string, string> => {
  const found = rules.filter((r) => r.selector === selector && /--panel\s*:/.test(r.body));
  assert.equal(found.length, 1, `one palette at ${selector}`);
  return new Map([...found[0]!.body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]));
};

/** A colour's channels, written as hex, rgb(), rgba() or the bare channels of an *-rgb token; null if it isn't one. */
const channels = (value: string): [number, number, number] | null => {
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(value)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join('') : hex;
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as [number, number, number];
  }
  const rgb = /^(?:rgba?\()?\s*(\d+),\s*(\d+),\s*(\d+)\s*(?:,\s*[\d.]+\s*)?\)?$/.exec(value);
  return rgb ? [Number(rgb[1]), Number(rgb[2]), Number(rgb[3])] : null;
};

const colours = (palette: Map<string, string>): string[] => [...palette].filter(([, v]) => channels(v)).map(([k]) => k);

const theme = tokens(':root');
const PAPER = ":root[data-colour='mono']";

describe('the Manga palette', () => {
  it('sets every colour the colour theme sets', () => {
    assert.ok(colours(theme).length > 40, 'the colour theme has its colours as tokens');
    const missing = colours(theme).filter((k) => !tokens(PAPER).has(k));
    assert.deepEqual(missing, [], 'Manga leaves these in colour');
  });

  it('is ink and paper, and nothing between: a black and white manga', () => {
    // Black, ink and paper; a shade a dialog dims with, a hover or a glow may be one of them let through.
    const allowed = ['0,0,0', '17,17,17', '255,255,255'];
    for (const [k, v] of tokens(PAPER)) {
      const c = channels(v);
      if (c) assert.ok(allowed.includes(c.join(',')), `${k}: ${v} is not ink or paper`);
    }
  });

  it('stays black on white when the Mac is set to dark, as nothing of it depends on that', () => {
    // Every block the dark theme is set in, its rules and all.
    for (const at of [...css.matchAll(/@media \(prefers-color-scheme: dark\)\s*\{/g)]) {
      let depth = 0;
      let end = at.index! + at[0].length - 1;
      do depth += css[end] === '{' ? 1 : css[end] === '}' ? -1 : 0;
      while (depth > 0 && ++end < css.length);
      assert.doesNotMatch(css.slice(at.index!, end), /data-colour/);
    }
    assert.ok(!rules.some((r) => r.selector.includes('data-colour') && r.selector.includes('data-theme')));
  });

  it('keeps each colour written as channels the same as the colour itself', () => {
    for (const palette of [theme, tokens(PAPER)]) {
      for (const name of ['--amber', '--green', '--red']) {
        assert.deepEqual(channels(palette.get(`${name}-rgb`)!), channels(palette.get(name)!), name);
      }
    }
  });
});

const IDE = ":root[data-classic='ide']";

describe('the IDE palette', () => {
  it('sets every colour of its own the stylesheet uses', () => {
    const used = new Set([...css.matchAll(/var\((--ide-[\w-]+)/g)].map((m) => m[1]!));
    assert.ok(used.size > 3, 'the IDE style draws with tokens of its own');
    assert.deepEqual([...used].filter((k) => !tokens(IDE).has(k)), []);
  });

  it('goes dark with the app set to dark, changing only colours it sets in light', () => {
    const light = tokens(IDE);
    const dark = tokens(`${IDE}[data-theme='dark']`);
    assert.deepEqual([...dark.keys()].filter((k) => !light.has(k)), []);
  });

  it('keeps its accent written as channels the same as the accent itself, light and dark', () => {
    for (const palette of [tokens(IDE), tokens(`${IDE}[data-theme='dark']`)]) {
      assert.deepEqual(channels(palette.get('--amber-rgb')!), channels(palette.get('--amber')!));
    }
  });
});

describe('the Manga statuses', () => {
  const mono = rules.filter((r) => r.selector.startsWith(PAPER));

  it('give every status a shape of its own, since none has a colour', () => {
    for (const status of Object.keys(STATUS_LABELS)) {
      const shaped = mono.some((r) => r.selector.includes(`[data-status='${status}']`) && /--mark\s*:/.test(r.body));
      assert.ok(shaped, `${status} has no Manga mark`);
    }
  });

  it('draw the marks on bubbles and cards from those shapes', () => {
    const marks = mono.find((r) => r.selector.includes('.bubble .st') && r.selector.includes('.wc-pill') && r.selector.endsWith('::before'));
    assert.ok(marks, 'a rule draws the marks');
    assert.match(marks.body, /background: var\(--mark, currentColor\)/);
    assert.match(marks.body, /mask: var\(--mark-icon, none\)/);
  });
});
