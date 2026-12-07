/**
 * The open worker's terminal, beside its chat in the place of its diff or
 * Preview: a shell in the worker's own folder, drawn by `@xterm/xterm`. The
 * shell runs on in the office while the panel is closed, and a panel opened
 * again starts with what it printed. Selected output goes into the chat box as
 * a chip, to ask the worker about.
 */

import { TERMINAL_PATH, type Agent, type TerminalFrame, type TerminalInput } from '@shared';
import type { Terminal } from '@xterm/xterm';
import type { FitAddon } from '@xterm/addon-fit';
import type { Store } from '../state/store.js';
import { api } from '../net/client.js';
import { $, el } from './dom.js';
import { keepBesideChat } from './diff.js';
import { diffChips, terminalChip } from './diff-chips.js';
import { confirmDialog } from './offices.js';

/** The worker whose terminal the button opens: one still in the office, with a folder of its own. */
export function terminalWorker(agent: Pick<Agent, 'id' | 'branch'> | null, previous: readonly Pick<Agent, 'id'>[]): string | null {
  return agent?.branch && !previous.some((a) => a.id === agent.id) ? agent.id : null;
}

/** The address of a worker's terminal socket, on the server that served the page. */
export function terminalAddress(where: Pick<Location, 'protocol' | 'host'>, agentId: string): string {
  return `${where.protocol === 'https:' ? 'wss' : 'ws'}://${where.host}${TERMINAL_PATH}?agent=${encodeURIComponent(agentId)}`;
}

/** What the panel says when its socket closes, by the close code the office sent; null when it closed on purpose. */
export function closedNote(code: number, reason: string): string | null {
  if (code === 1000) return null;
  if (code === 4404) return 'This worker has no folder of its own to open a terminal in.';
  if (code === 4500) return reason ? `The terminal would not start: ${reason}` : 'The terminal would not start.';
  return 'Lost the connection to the terminal.';
}

export function mountTerminalPanel(store: Store): void {
  const panel = $<HTMLElement>('terminalPanel');
  const button = $<HTMLButtonElement>('viewTerminal');
  const screen = $<HTMLElement>('terminalScreen');
  const note = $<HTMLElement>('terminalNote');
  const sub = $<HTMLElement>('terminalSub');
  const addBtn = $<HTMLButtonElement>('terminalAdd');
  const endBtn = $<HTMLButtonElement>('terminalEnd');
  const besideChat = keepBesideChat(panel);

  /** The worker the button and panel are showing. */
  let agentId: string | null = null;
  /** The worker the socket is connected for. */
  let shownTo: string | null = null;
  let socket: WebSocket | null = null;
  let term: { terminal: Terminal; fit: FitAddon } | null = null;
  let loading: Promise<void> | null = null;

  const send = (input: TerminalInput) => {
    if (socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify(input));
  };

  const fit = () => {
    if (!term || panel.hidden) return;
    try {
      term.fit.fit();
    } catch {
      // Not laid out yet; the next resize fits it.
    }
  };

  // The terminal takes the office's colours and type, read when it opens.
  const theme = () => {
    const css = getComputedStyle(panel);
    const v = (name: string) => css.getPropertyValue(name).trim();
    return { background: v('--panel'), foreground: v('--ink'), cursor: v('--amber'), selectionBackground: v('--amber-tint') };
  };

  // xterm and its stylesheet load the first time a terminal opens, so the office starts no slower for it.
  const load = () =>
    (loading ??= (async () => {
      const [{ Terminal }, { FitAddon }] = await Promise.all([import('@xterm/xterm'), import('@xterm/addon-fit'), import('@xterm/xterm/css/xterm.css')]);
      const terminal = new Terminal({ fontFamily: getComputedStyle(panel).getPropertyValue('--mono').trim(), fontSize: 13, cursorBlink: true, scrollback: 5000, theme: theme() });
      const fitter = new FitAddon();
      terminal.loadAddon(fitter);
      terminal.open(screen);
      terminal.onData((data) => send({ type: 'input', data }));
      terminal.onResize(({ cols, rows }) => send({ type: 'resize', cols, rows }));
      terminal.onSelectionChange(() => (addBtn.hidden = !terminal.hasSelection()));
      term = { terminal, fit: fitter };
      new ResizeObserver(fit).observe(screen);
    })());

  /** Says why there is no shell to type in, with a button to connect again when there can be one. */
  const showNote = (text: string | null, action: string | null) => {
    note.hidden = !text;
    endBtn.disabled = !!text;
    const p = note.querySelector('p')!;
    p.textContent = text ?? '';
    note.querySelector('button')?.remove();
    if (!text || !action) return;
    const start = el('button', 'btn small', action);
    start.type = 'button';
    start.addEventListener('click', () => {
      shownTo = null;
      draw();
    });
    note.appendChild(start);
  };

  const disconnect = () => {
    const was = socket;
    socket = null;
    shownTo = null;
    was?.close(1000);
  };

  const connect = async (id: string) => {
    disconnect();
    shownTo = id;
    showNote(null, null);
    addBtn.hidden = true;
    sub.textContent = 'Starting…';
    await load();
    if (shownTo !== id || !term) return;
    term.terminal.options.theme = theme();
    term.terminal.reset();
    fit();
    const ws = new WebSocket(terminalAddress(location, id));
    socket = ws;
    ws.addEventListener('open', () => {
      sub.textContent = "In the worker's folder";
      send({ type: 'resize', cols: term!.terminal.cols, rows: term!.terminal.rows });
      term!.terminal.focus();
    });
    ws.addEventListener('message', (ev) => {
      let frame: TerminalFrame;
      try {
        frame = JSON.parse(String(ev.data)) as TerminalFrame;
      } catch {
        return;
      }
      if (frame.type === 'output') term!.terminal.write(frame.data);
      else {
        sub.textContent = '';
        showNote('The shell ended.', 'Start a new shell');
        ws.close(1000);
      }
    });
    ws.addEventListener('close', (ev) => {
      if (socket !== ws) return;
      socket = null;
      const text = closedNote(ev.code, ev.reason);
      if (!text || !note.hidden) return;
      sub.textContent = '';
      showNote(text, ev.code === 4404 ? null : 'Try again');
    });
  };

  const draw = () => {
    const open = store.state.terminalOpen && !!agentId;
    button.hidden = !agentId;
    button.setAttribute('aria-expanded', String(open));
    button.classList.toggle('selected', open);
    if (!open) {
      if (!panel.hidden) {
        panel.hidden = true;
        disconnect();
      }
      return;
    }
    besideChat();
    panel.hidden = false;
    if (shownTo !== agentId) void connect(agentId!);
    else requestAnimationFrame(fit);
  };

  button.addEventListener('click', () => store.patch({ terminalOpen: !store.state.terminalOpen, diffOpen: false, previewOpen: false }));
  $('closeTerminal').addEventListener('click', () => store.patch({ terminalOpen: false }));

  addBtn.addEventListener('click', () => {
    const text = term?.terminal.getSelection().replace(/\s+$/, '');
    if (!text || !agentId) return;
    diffChips.add(agentId, terminalChip(text));
    term!.terminal.clearSelection();
  });

  endBtn.addEventListener('click', async () => {
    const id = agentId;
    if (!id) return;
    try {
      const state = await api.terminal(id);
      if (!state.open) return;
      if (state.busy && !(await confirmDialog({ title: 'End the terminal?', lines: ['Something is still running in it, and it stops too.'], confirm: 'End terminal', danger: true }))) return;
      await api.endTerminal(id);
    } catch (err) {
      store.fail('worker', err);
    }
  });

  store.subscribe(() => {
    agentId = terminalWorker(store.selectedAgent(), store.state.previous);
    draw();
  });
}
