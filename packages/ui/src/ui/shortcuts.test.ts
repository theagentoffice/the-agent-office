import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  DEFAULT_DICTATE_KEY,
  DICTATE_ID,
  FIXED_KEYS,
  MOD,
  SHORTCUTS,
  SHORTCUTS_KEY,
  bindError,
  bindKey,
  defaultBindings,
  dictateBindError,
  dictateKeyLabel,
  dictateKeyName,
  loadDictateKey,
  saveDictateKey,
  firesHere,
  inChat,
  keyLabel,
  keyName,
  loadBindings,
  saveBindings,
  shortcutFor,
  focusedElement,
  takesKeys,
  withKey,
} from './shortcuts.js';

const press = (key: string, mods: Partial<Record<'shiftKey' | 'metaKey' | 'ctrlKey' | 'altKey', boolean>> & { code?: string } = {}) => ({
  key,
  shiftKey: false,
  metaKey: false,
  ctrlKey: false,
  altKey: false,
  ...mods,
});

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const focused = (tagName: string, attrs: Record<string, string> = {}, isContentEditable = false) => ({
  tagName,
  isContentEditable,
  getAttribute: (name: string) => attrs[name] ?? null,
});

describe('keyName', () => {
  it('names letters by key and Shift, whatever Caps Lock says', () => {
    assert.equal(keyName(press('h')), 'H');
    assert.equal(keyName(press('H')), 'H');
    assert.equal(keyName(press('H', { shiftKey: true })), 'Shift+H');
  });

  it('names arrows and other keys with Shift when it is held', () => {
    assert.equal(keyName(press('ArrowLeft')), 'ArrowLeft');
    assert.equal(keyName(press('ArrowRight', { shiftKey: true })), 'Shift+ArrowRight');
    assert.equal(keyName(press('F2')), 'F2');
  });

  it('names a typed character as it is, since Shift already changed it', () => {
    assert.equal(keyName(press('[')), '[');
    assert.equal(keyName(press('{', { shiftKey: true })), '{');
  });

  it('gives no name to a bare modifier', () => {
    assert.equal(keyName(press('Shift', { shiftKey: true })), null);
    assert.equal(keyName(press('Control', { ctrlKey: true })), null);
  });

  it('names Cmd, Ctrl and Alt first, in that order, and letters and digits held with them by where they are', () => {
    assert.equal(keyName(press('ArrowLeft', { metaKey: true })), 'Cmd+ArrowLeft');
    assert.equal(keyName(press('ArrowRight', { ctrlKey: true, shiftKey: true })), 'Ctrl+Shift+ArrowRight');
    assert.equal(keyName(press('h', { metaKey: true, code: 'KeyH' })), 'Cmd+H');
    // Alt types œ for Q on a Mac; the key is still Q.
    assert.equal(keyName(press('œ', { altKey: true, code: 'KeyQ' })), 'Alt+Q');
    assert.equal(keyName(press('!', { metaKey: true, shiftKey: true, code: 'Digit1' })), 'Cmd+Shift+1');
    assert.equal(keyName(press(',', { metaKey: true, code: 'Comma' })), 'Cmd+,');
  });
});

describe('bindError', () => {
  it('keeps typing, button and desk keys free', () => {
    for (const key of ['Escape', 'Enter', 'Tab', 'Shift+Tab', ' ', 'Backspace', '1', '9']) assert.ok(bindError(key), key);
  });

  it('takes letters, arrows and 0', () => {
    for (const key of ['H', 'Shift+H', 'Shift+ArrowLeft', '0', '[']) assert.equal(bindError(key), null, key);
  });

  it('keeps Cmd + 1–9 for the spaces, and what Cmd already does in the app', () => {
    assert.equal(bindError(`${MOD}+3`), `${MOD} + 1–9 switch to that space.`);
    for (const key of ['Q', 'W', 'H', 'M', 'C', 'V', 'X', 'A', 'Z', 'R', ',']) assert.ok(bindError(`${MOD}+${key}`), key);
  });

  it('takes other combinations with Cmd, Ctrl or Alt', () => {
    for (const key of [`${MOD}+ArrowLeft`, `${MOD}+Shift+ArrowRight`, `${MOD}+J`, `${MOD}+0`, 'Alt+Q']) assert.equal(bindError(key), null, key);
  });
});

describe('the space shortcuts', () => {
  it('switch to the previous and next space with Cmd and the arrows (Ctrl away from a Mac)', () => {
    const bindings = defaultBindings();
    assert.equal(bindings.prevSpace, `${MOD}+ArrowLeft`);
    assert.equal(bindings.nextSpace, `${MOD}+ArrowRight`);
    assert.equal(shortcutFor(bindings, `${MOD}+ArrowRight`), 'nextSpace');
    assert.equal(firesHere('nextSpace', true), false);
  });

  it('can be given another key, which a saved set from before them leaves to the defaults', () => {
    const store = memoryStore({ [SHORTCUTS_KEY]: JSON.stringify({ hire: 'J' }) });
    assert.equal(loadBindings(store).prevSpace, `${MOD}+ArrowLeft`);
    const { bindings } = bindKey(loadBindings(store), 'prevSpace', 'Alt+ArrowLeft');
    saveBindings(bindings, store);
    assert.equal(loadBindings(store).prevSpace, 'Alt+ArrowLeft');
  });
});

describe('labels', () => {
  it('shows arrows as arrows', () => {
    assert.equal(keyLabel('Shift+ArrowLeft'), 'Shift + ←');
    assert.equal(keyLabel('Cmd+Shift+ArrowRight'), 'Cmd + Shift + →');
    assert.equal(keyLabel('Ctrl+,'), 'Ctrl + ,');
    assert.equal(keyLabel('Shift+H'), 'Shift + H');
    assert.equal(keyLabel('+'), '+');
    assert.equal(keyLabel('ArrowRight'), '→');
    assert.equal(keyLabel('H'), 'H');
  });

  it('adds the key to a tooltip only when there is one', () => {
    assert.equal(withKey('Hire', 'H'), 'Hire (H)');
    assert.equal(withKey('See Sam', 'Shift+ArrowRight'), 'See Sam (Shift + →)');
    assert.equal(withKey('Hire', null), 'Hire');
  });
});

describe('defaults', () => {
  it('match what was asked for, each key once', () => {
    const d = defaultBindings();
    assert.deepEqual(
      { prevChat: d.prevChat, nextChat: d.nextChat, hire: d.hire, workers: d.workers, profile: d.profile, turnLeft: d.turnLeft, turnRight: d.turnRight, ideas: d.ideas, view: d.view },
      { prevChat: 'Shift+ArrowLeft', nextChat: 'Shift+ArrowRight', hire: 'H', workers: 'W', profile: 'P', turnLeft: 'Q', turnRight: 'E', ideas: 'I', view: 'V' },
    );
    const keys = Object.values(d);
    assert.equal(new Set(keys).size, keys.length);
  });

  it('each say what they do, the fixed keys too', () => {
    for (const s of [...SHORTCUTS, ...FIXED_KEYS]) assert.ok(s.description.trim().endsWith('.'), s.label);
  });
});

describe('loadBindings / saveBindings', () => {
  it('uses the defaults when nothing is saved, or what is saved is broken', () => {
    assert.deepEqual(loadBindings(memoryStore()), defaultBindings());
    assert.deepEqual(loadBindings(memoryStore({ [SHORTCUTS_KEY]: '{nope' })), defaultBindings());
    assert.deepEqual(loadBindings(memoryStore({ [SHORTCUTS_KEY]: '["H"]' })), defaultBindings());
    assert.deepEqual(loadBindings(undefined), defaultBindings());
  });

  it('round-trips changed keys and keys turned off', () => {
    const store = memoryStore();
    const changed = { ...defaultBindings(), hire: 'N', ideas: null };
    saveBindings(changed, store);
    assert.deepEqual(loadBindings(store), changed);
  });

  it('lets a saved key win over a default, which then has none', () => {
    const store = memoryStore({ [SHORTCUTS_KEY]: JSON.stringify({ turnLeft: 'H' }) });
    const b = loadBindings(store);
    assert.equal(b.turnLeft, 'H');
    assert.equal(b.hire, null);
    assert.equal(b.workers, 'W');
  });

  it('drops a key saved twice, one that cannot be a shortcut, and unknown shortcuts', () => {
    const store = memoryStore({ [SHORTCUTS_KEY]: JSON.stringify({ hire: 'N', workers: 'N', ideas: '3', view: 42, gone: 'X' }) });
    const b = loadBindings(store);
    assert.equal(b.hire, 'N');
    assert.equal(b.workers, null);
    assert.equal(b.ideas, null);
    assert.equal(b.view, null);
    assert.equal('gone' in b, false);
  });
});

describe('bindKey', () => {
  it('takes the key from the shortcut that had it', () => {
    const { bindings, displaced } = bindKey(defaultBindings(), 'hire', 'W');
    assert.equal(bindings.hire, 'W');
    assert.equal(bindings.workers, null);
    assert.equal(displaced, 'workers');
  });

  it('displaces nothing for a free key, its own key, or none', () => {
    assert.equal(bindKey(defaultBindings(), 'hire', 'N').displaced, null);
    assert.equal(bindKey(defaultBindings(), 'hire', 'H').displaced, null);
    const off = bindKey(defaultBindings(), 'hire', null);
    assert.equal(off.bindings.hire, null);
    assert.equal(off.displaced, null);
  });

  it('leaves the bindings it was given alone', () => {
    const before = defaultBindings();
    bindKey(before, 'hire', 'W');
    assert.deepEqual(before, defaultBindings());
  });
});

describe('shortcutFor', () => {
  it('finds the shortcut on a key', () => {
    assert.equal(shortcutFor(defaultBindings(), 'Shift+ArrowLeft'), 'prevChat');
    assert.equal(shortcutFor(defaultBindings(), 'ArrowLeft'), null);
    assert.equal(shortcutFor(defaultBindings(), 'Shift+H'), null);
  });
});

describe('takesKeys', () => {
  it('is true for fields, dropdowns and editable text', () => {
    assert.equal(takesKeys(focused('INPUT')), true);
    assert.equal(takesKeys(focused('TEXTAREA')), true);
    assert.equal(takesKeys(focused('SELECT')), true);
    assert.equal(takesKeys(focused('DIV', {}, true)), true);
  });

  it('is true for widgets that use arrows, like the resize grip', () => {
    for (const role of ['separator', 'slider', 'radio', 'listbox', 'menu', 'combobox', 'tree', 'treeitem']) assert.equal(takesKeys(focused('DIV', { role })), true, role);
  });

  it("sees the field inside a component with its own shadow root, like the Files tree's search box", () => {
    const search = { ...focused('INPUT'), shadowRoot: null };
    const tree = { ...focused('FILE-TREE-CONTAINER'), shadowRoot: { activeElement: search } };
    const page = (activeElement: unknown) => ({ activeElement }) as unknown as DocumentOrShadowRoot;
    assert.equal(focusedElement(page(tree)), search);
    assert.equal(takesKeys(focusedElement(page(tree))), true);
    const button = { ...focused('BUTTON'), shadowRoot: null };
    assert.equal(focusedElement(page(button)), button);
    assert.equal(focusedElement(page(null)), null);
  });

  it('is false for the page, buttons and links', () => {
    assert.equal(takesKeys(null), false);
    assert.equal(takesKeys(focused('BODY')), false);
    assert.equal(takesKeys(focused('BUTTON')), false);
    assert.equal(takesKeys(focused('A')), false);
    assert.equal(takesKeys(focused('DIV', { role: 'button' })), false);
  });
});

describe('firesHere', () => {
  it('lets only the chat shortcuts fire in the chat window', () => {
    assert.equal(firesHere('prevChat', true), true);
    assert.equal(firesHere('nextChat', true), true);
    for (const id of ['hire', 'workers', 'profile', 'ideas', 'view', 'turnLeft', 'turnRight'] as const) assert.equal(firesHere(id, true), false, id);
  });

  it('lets every shortcut fire outside it', () => {
    for (const id of ['prevChat', 'hire', 'turnRight'] as const) assert.equal(firesHere(id, false), true, id);
  });
});

describe('inChat', () => {
  it('goes by focus when something has it', () => {
    assert.equal(inChat({ shown: true, focusIn: true, clickedIn: false }), true);
    assert.equal(inChat({ shown: true, focusIn: false, clickedIn: true }), false);
  });

  it('goes by the last click when focus is on the page', () => {
    assert.equal(inChat({ shown: true, focusIn: null, clickedIn: true }), true);
    assert.equal(inChat({ shown: true, focusIn: null, clickedIn: false }), false);
  });

  it('is never in a hidden chat window', () => {
    assert.equal(inChat({ shown: false, focusIn: true, clickedIn: true }), false);
  });
});

describe('the dictation key', () => {
  it('takes only a lone Option, Command or Control, left or right', () => {
    assert.equal(dictateKeyName({ code: 'AltRight' }), 'AltRight');
    assert.equal(dictateKeyName({ code: 'MetaLeft' }), 'MetaLeft');
    assert.equal(dictateKeyName({ code: 'ControlRight' }), 'ControlRight');
    assert.equal(dictateKeyName({ code: 'ShiftLeft' }), null);
    assert.equal(dictateKeyName({ code: 'KeyD' }), null);
    assert.equal(dictateKeyName({ code: 'Space' }), null);
    assert.match(dictateBindError('KeyD') ?? '', /on its own/);
    assert.equal(dictateBindError('AltLeft'), null);
  });

  it('reads as the key on the keyboard', () => {
    assert.equal(dictateKeyLabel('AltRight'), 'Right Option');
    assert.equal(dictateKeyLabel('MetaLeft'), 'Left Command');
  });

  it('is Right Option until another is saved, and none once taken away', () => {
    assert.equal(loadDictateKey(memoryStore()), DEFAULT_DICTATE_KEY);
    assert.equal(DEFAULT_DICTATE_KEY, 'AltRight');
    const store = memoryStore();
    saveDictateKey('ControlLeft', store);
    assert.equal(loadDictateKey(store), 'ControlLeft');
    saveDictateKey(null, store);
    assert.equal(loadDictateKey(store), null);
    assert.equal(loadDictateKey(memoryStore({ [SHORTCUTS_KEY]: JSON.stringify({ [DICTATE_ID]: 'KeyD' }) })), DEFAULT_DICTATE_KEY);
  });

  it('is saved beside the other shortcuts, and neither save loses the other', () => {
    const store = memoryStore();
    saveDictateKey('MetaRight', store);
    saveBindings({ ...defaultBindings(), hire: 'J' }, store);
    assert.equal(loadDictateKey(store), 'MetaRight');
    assert.equal(loadBindings(store).hire, 'J');
    saveDictateKey('AltLeft', store);
    assert.equal(loadBindings(store).hire, 'J');
    assert.equal(JSON.parse(store.data.get(SHORTCUTS_KEY)!)[DICTATE_ID], 'AltLeft');
  });

  it('is no shortcut of its own: a bare modifier never names one', () => {
    assert.equal(keyName(press('Alt', { altKey: true })), null);
    assert.equal(keyName(press('Meta', { metaKey: true })), null);
  });
});
