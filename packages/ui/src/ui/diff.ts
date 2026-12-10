/**
 * The open worker's diff, beside its chat: changed files on the left, the
 * picked one on the right, drawn by `@pierre/diffs`. Read only. Selected
 * lines, or a double-clicked file, go into the chat box as a chip, to ask about.
 */

import { isMidTurn, type AgentDiff, type DiffFile, type WorkerFile } from '@shared';
import type { File as FileView, FileDiff } from '@pierre/diffs';
import type { FileTree } from '@pierre/trees';
import type { Store } from '../state/store.js';
import { api } from '../net/client.js';
import { DIFF_SIDE_SIZE, mountPanelResize } from './panel-resize.js';
import { $, BUTTON_ICONS, clear, closeButton, el, iconSvg, type FileMenu, type FileRef } from './dom.js';
import { downloadItem, offerMenu, revealLabel, type MenuItem } from './context-menu.js';
import { showToast } from './toasts.js';
import { chipLabel, chipsProblem, diffChips, fileChip, fileLinesChip, patchRows, lineEnd, selectionChip, splitPatch, wholeFileChip, type LineRange, type PatchRow } from './diff-chips.js';

/** A file's diff past this waits behind Show anyway, since drawing it can stall the page. */
export const SHOW_ANYWAY_BYTES = 200 * 1024;

/** "View diff · 3", or just "View diff" with nothing changed. */
export function viewDiffLabel(files: number): string {
  return files ? `View diff · ${files}` : 'View diff';
}

/** "+12 −3", or "binary" for a file git gives no line counts for. */
export function countsText(file: Pick<DiffFile, 'added' | 'removed'>): string {
  return file.added === null ? 'binary' : `+${file.added} −${file.removed}`;
}

const STATUS_LETTER: Record<DiffFile['status'], string> = { added: 'A', modified: 'M', deleted: 'D' };

export function mountDiffPanel(store: Store): void {
  const panel = $<HTMLElement>('diffPanel');
  const button = $<HTMLButtonElement>('viewDiff');
  const sub = $<HTMLElement>('diffSub');
  const stale = $<HTMLElement>('diffStale');
  const list = $<HTMLElement>('diffFiles');
  const view = $<HTMLElement>('diffView');
  const unifiedBtn = $<HTMLButtonElement>('diffUnified');
  const splitBtn = $<HTMLButtonElement>('diffSplit');
  const title = $<HTMLElement>('diffTitle');
  const filesBtn = $<HTMLButtonElement>('viewFiles');
  const toDiff = $<HTMLButtonElement>('fileToDiff');
  const treeBox = $<HTMLElement>('diffTree');
  const styleGroup = $<HTMLElement>('diffStyle');
  mountPanelResize($<HTMLElement>('diffSide'), $<HTMLElement>('diffSideResize'), [DIFF_SIDE_SIZE]);

  let mode: 'changes' | 'files' = 'changes';
  let workerId: string | null = null;
  let tree: FileTree | null = null;
  let treeFor: string | null = null;
  let fileCount = 0;
  let changedPaths = new Set<string>();
  let opened: (FileRef & { launch: boolean }) | null = null;
  let shownFile: WorkerFile | null = null;
  let fileView: FileView | null = null;
  let shownText: { path: string; lines: string[] } | null = null;
  let drawn = 0;
  let closes = 0;

  /** The worker the button and panel are showing. */
  let agentId: string | null = null;
  let diff: AgentDiff | null = null;
  /** Each file's patch: cut from the whole one, or fetched on its own when that was too large. */
  let patches = new Map<string, string | 'too large'>();
  let picked: string | null = null;
  let style: 'unified' | 'split' = 'unified';
  const shownAnyway = new Set<string>();
  let renderer: FileDiff | null = null;
  /** The file on show and its patch's rows, for turning a selection into a chip. */
  let shown: { file: DiffFile; rows: PatchRow[] } | null = null;
  /** Bumped on each load, so a late answer for another worker or an older load is dropped. */
  let asked = 0;
  let wasRunning = false;

  const setCount = (files: number) => {
    button.innerHTML = iconSvg(BUTTON_ICONS.diff);
    if (files) button.appendChild(el('span', null, String(files)));
    button.setAttribute('aria-label', viewDiffLabel(files));
  };

  const fetchCount = async (id: string) => {
    try {
      const count = await api.diffCount(id);
      if (id !== agentId) return;
      setCount(count.files);
      if (diff && !panel.hidden && mode === 'changes' && count.fingerprint !== diff.fingerprint) stale.hidden = false;
    } catch {
      // The count is a convenience: the button still opens the diff.
    }
  };

  const load = async () => {
    const id = agentId;
    if (!id) return;
    const ticket = ++asked;
    stale.hidden = true;
    sub.textContent = 'Loading…';
    try {
      const next = await api.diff(id);
      if (ticket !== asked) return;
      diff = next;
      patches = new Map(splitPatch(next.patch));
      shownAnyway.clear();
      if (!next.files.some((f) => f.path === picked)) picked = next.files[0]?.path ?? null;
      setCount(next.files.length);
      draw();
    } catch (err) {
      if (ticket !== asked) return;
      sub.textContent = '';
      store.fail('worker', err);
    }
  };

  const draw = () => {
    if (!diff) return;
    const added = diff.files.reduce((n, f) => n + (f.added ?? 0), 0);
    const removed = diff.files.reduce((n, f) => n + (f.removed ?? 0), 0);
    sub.textContent = diff.files.length
      ? `${diff.files.length} ${diff.files.length === 1 ? 'file' : 'files'} · +${added} −${removed}, committed or not, since the branch left its base`
      : '';
    clear(list);
    for (const file of diff.files) list.appendChild(fileRow(file));
    void drawFile();
  };

  const fileRow = (file: DiffFile): HTMLElement => {
    const row = el('li', `diff-file${file.path === picked ? ' picked' : ''}`);
    const open = el('button', 'diff-file-open');
    open.type = 'button';
    open.title = `${file.path} · double-click to add it to the chat`;
    open.setAttribute('aria-current', String(file.path === picked));
    const status = el('span', `diff-status ${file.status}`, STATUS_LETTER[file.status]);
    status.title = file.status;
    const slash = file.path.lastIndexOf('/');
    const name = el('span', 'diff-file-name', file.path.slice(slash + 1));
    const dir = el('span', 'diff-file-dir', slash === -1 ? '' : file.path.slice(0, slash));
    open.append(status, name, dir, el('span', 'diff-counts', countsText(file)));
    // A click shows the file. A double click attaches the whole of it too, so
    // looking through the list never fills the chat box by accident. The row
    // is marked in place rather than the list redrawn, or the second click
    // would land on a new button and never make a double click.
    open.addEventListener('click', () => {
      if (picked === file.path) return;
      picked = file.path;
      for (const other of list.querySelectorAll<HTMLElement>('.diff-file')) {
        const on = other === row;
        other.classList.toggle('picked', on);
        other.querySelector('.diff-file-open')?.setAttribute('aria-current', String(on));
      }
      void drawFile();
    });
    open.addEventListener('dblclick', async () => {
      const id = agentId;
      const patch = file.added === null ? null : await patchOf(file);
      if (id && id === agentId && typeof patch === 'string') diffChips.add(id, fileChip(file.path, file.status, patch));
    });
    // A deleted file has nothing left to download or show.
    open.addEventListener('contextmenu', (e) => {
      if (agentId && file.status !== 'deleted') offerMenu(e, fileItems(agentId, file.path));
    });
    row.append(open);
    return row;
  };

  /** The file's patch, fetched on its own when the whole diff was too large to send. */
  const patchOf = async (file: DiffFile): Promise<string | 'too large' | null> => {
    const have = patches.get(file.path);
    if (have !== undefined) return have;
    if (!diff?.tooLarge || !agentId) return null;
    const id = agentId;
    try {
      const one = await api.diff(id, file.path);
      if (id !== agentId) return null;
      const patch = one.tooLarge ? 'too large' : (splitPatch(one.patch).get(file.path) ?? '');
      patches.set(file.path, patch);
      return patch;
    } catch (err) {
      store.fail('worker', err);
      return null;
    }
  };

  const note = (text: string, action?: HTMLButtonElement) => {
    const box = el('div', 'diff-note');
    box.appendChild(el('p', null, text));
    if (action) box.appendChild(action);
    view.appendChild(box);
  };

  const cleanView = () => {
    renderer?.cleanUp();
    renderer = null;
    fileView?.cleanUp();
    fileView = null;
    shown = null;
    shownText = null;
    clear(view);
  };

  const drawFile = async () => {
    cleanView();
    const file = diff?.files.find((f) => f.path === picked);
    if (!diff || !file) {
      note(diff && !diff.files.length ? 'No changes yet.' : '');
      return;
    }
    if (diff.tooLarge && !patches.has(file.path)) note('Loading this file…');
    const ticket = asked;
    const patch = await patchOf(file);
    if (ticket !== asked || picked !== file.path || mode !== 'changes') return;
    clear(view);
    if (patch === null) return;
    if (patch === 'too large') {
      note("This file's diff is too large to show here. Open the worktree in the IDE to read it.");
      return;
    }
    if (file.added === null) {
      note('Binary file. There are no lines to show.');
      return;
    }
    const bytes = new TextEncoder().encode(patch).length;
    if (bytes > SHOW_ANYWAY_BYTES && !shownAnyway.has(file.path)) {
      const show = el('button', 'btn small', 'Show anyway');
      show.type = 'button';
      show.addEventListener('click', () => {
        shownAnyway.add(file.path);
        void drawFile();
      });
      note(`This file's diff is ${Math.round(bytes / 1024)} KB, and drawing it can slow the office down.`, show);
      return;
    }
    // Loaded the first time a diff is opened, so the office does not pay for Shiki up front.
    const { FileDiff, parsePatchFiles } = await import('@pierre/diffs');
    if (ticket !== asked || picked !== file.path || mode !== 'changes') return;
    const parsed = parsePatchFiles(patch)[0]?.files[0];
    if (!parsed) {
      note('Nothing to show for this file.');
      return;
    }
    const rows = patchRows(patch);
    const theme = document.documentElement.dataset.theme;
    const into = el('div', 'diff-file-view');
    view.appendChild(into);
    renderer = new FileDiff({
      diffStyle: style,
      themeType: theme === 'light' || theme === 'dark' ? theme : 'system',
      overflow: 'wrap',
      enableLineSelection: true,
      onLineSelectionEnd: attach,
    });
    renderer.render({ fileDiff: parsed, containerWrapper: into });
    shown = { file, rows };
  };

  const attach = (range: LineRange | null) => {
    if (range && shownText && workerId) {
      const chip = fileLinesChip(shownText.path, shownText.lines, range);
      if (chip) diffChips.add(workerId, chip);
      return;
    }
    const chip = range && shown && agentId ? selectionChip(shown.file.path, shown.file.status, shown.rows, range) : null;
    if (chip && agentId) diffChips.add(agentId, chip);
  };

  const syncToDiff = () => {
    toDiff.hidden = !(mode === 'files' && agentId && shownFile?.rel && changedPaths.has(shownFile.rel));
  };

  const markChanges = async (id: string) => {
    const files = (agentId === id ? (await api.diff(id).catch(() => null))?.files : null) ?? [];
    if (id !== workerId || !tree) return;
    changedPaths = new Set(files.map((f) => f.path));
    tree.setGitStatus(files.map((f) => ({ path: f.path, status: f.status })));
    syncToDiff();
  };

  const dropFiles = () => {
    tree?.cleanUp();
    tree = null;
    treeFor = null;
    changedPaths = new Set();
    opened = null;
    shownFile = null;
    clear(treeBox);
  };

  const loadTree = async () => {
    const id = workerId;
    if (!id || (tree && treeFor === id)) return;
    const ticket = drawn;
    sub.textContent = 'Loading…';
    try {
      const [listed, { FileTree }] = await Promise.all([api.workerFiles(id), import('@pierre/trees')]);
      if (id !== workerId || ticket !== drawn) return;
      tree?.cleanUp();
      clear(treeBox);
      const next = new FileTree({
        paths: listed.paths,
        flattenEmptyDirectories: true,
        initialExpansion: 'closed',
        search: true,
        onSelectionChange: (selected) => {
          const path = selected[selected.length - 1];
          if (!path || next.getItem(path)?.isDirectory() || path === shownFile?.rel) return;
          opened = { path, line: null, launch: false };
          void drawText();
        },
      });
      next.render({ containerWrapper: treeBox });
      tree = next;
      treeFor = id;
      fileCount = listed.paths.length;
      const count = listed.truncated ? `The first ${listed.paths.length} files` : `${listed.paths.length} ${listed.paths.length === 1 ? 'file' : 'files'}`;
      sub.textContent = listed.paths.length ? `${count} · double-click one, or select lines, to add it to the chat` : count;
      void markChanges(id);
    } catch (err) {
      if (id !== workerId) return;
      sub.textContent = '';
      store.fail('worker', err);
    }
  };

  treeBox.addEventListener('dblclick', async (e) => {
    const id = workerId;
    const row = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.type === 'item');
    const path = row?.dataset.itemType === 'file' ? row.dataset.itemPath : undefined;
    if (!id || !path) return;
    try {
      const file = await api.workerFile(id, path);
      if (id !== workerId) return;
      if (file.status !== 'text') throw new Error(`${path} is not a text file small enough to add to the chat.`);
      diffChips.add(id, wholeFileChip(file.rel ?? path, file.contents));
    } catch (err) {
      store.fail('worker', err);
    }
  });

  treeBox.addEventListener('contextmenu', (e) => {
    const row = e.composedPath().find((n): n is HTMLElement => n instanceof HTMLElement && n.dataset.type === 'item');
    const path = row?.dataset.itemType === 'file' ? row.dataset.itemPath : undefined;
    if (workerId && path) offerMenu(e, fileItems(workerId, path));
  });

  const openOutside = (id: string, path: string) => api.openWorkerFile(id, path).catch((err) => store.fail('worker', err));

  /** Download and Show in Finder, on a right-click on one of the worker's files. */
  const fileItems = (id: string, path: string): MenuItem[] => [
    downloadItem(api.workerFileDownload(id, path), path.slice(path.lastIndexOf('/') + 1), showToast),
    { label: revealLabel(navigator.platform), run: () => void api.revealWorkerFile(id, path).catch((err: Error) => showToast(err.message)) },
  ];

  const drawText = async () => {
    const id = workerId;
    const target = opened;
    cleanView();
    shownFile = null;
    syncToDiff();
    if (!id || !target) {
      note(fileCount ? 'Pick a file to read it.' : "Nothing in this worker's folder yet.");
      return;
    }
    const ticket = ++drawn;
    note('Loading this file…');
    let file: WorkerFile;
    try {
      file = await api.workerFile(id, target.path);
    } catch (err) {
      if (ticket === drawn) clear(view);
      store.fail('worker', err);
      return;
    }
    if (ticket !== drawn || id !== workerId || mode !== 'files') return;
    clear(view);
    shownFile = file;
    const where = file.rel ?? file.path;
    sub.textContent = target.line ? `${where}:${target.line}` : where;
    const item = file.rel ? tree?.getItem(file.rel) : null;
    if (tree && file.rel && item && !item.isSelected()) {
      const dirs = file.rel.split('/').slice(0, -1);
      for (let i = 1; i <= dirs.length; i++) {
        const dir = tree.getItem(dirs.slice(0, i).join('/'));
        if (dir && 'expand' in dir) dir.expand();
      }
      for (const path of tree.getSelectedPaths()) tree.getItem(path)?.deselect();
      item.select();
      tree.scrollToPath(file.rel, { focus: false, offset: 'center' });
    }
    syncToDiff();
    const name = file.path.slice(file.path.lastIndexOf('/') + 1);
    if (file.status === 'missing') {
      note(`There is no file at ${where}. It may have moved, or the worker meant another folder.`);
      return;
    }
    if (file.status !== 'text') {
      const open = el('button', 'btn small', 'Open in its usual app');
      open.type = 'button';
      open.addEventListener('click', () => void openOutside(id, file.path));
      if (file.status === 'binary' && target.launch) {
        target.launch = false;
        void openOutside(id, file.path);
        open.textContent = 'Open again';
        note(`Opened ${name} in its usual app.`, open);
      } else {
        note(file.status === 'binary' ? `${name} is not text, so it cannot show here.` : `${name} is ${(file.bytes / 1024 / 1024).toFixed(1)} MB, too large to show here.`, open);
      }
      return;
    }
    if (file.bytes > SHOW_ANYWAY_BYTES && !shownAnyway.has(file.path)) {
      const show = el('button', 'btn small', 'Show anyway');
      show.type = 'button';
      show.addEventListener('click', () => {
        shownAnyway.add(file.path);
        void drawText();
      });
      note(`${name} is ${Math.round(file.bytes / 1024)} KB, and drawing it can slow the office down.`, show);
      return;
    }
    const { File } = await import('@pierre/diffs');
    if (ticket !== drawn || mode !== 'files') return;
    const theme = document.documentElement.dataset.theme;
    const into = el('div', 'diff-file-view');
    view.appendChild(into);
    let scrolled = !target.line;
    fileView = new File({
      themeType: theme === 'light' || theme === 'dark' ? theme : 'system',
      overflow: 'wrap',
      enableLineSelection: true,
      onLineSelectionEnd: attach,
      onPostRender: (node) => {
        if (scrolled || !target.line) return;
        const row = node.shadowRoot?.querySelector(`[data-line="${target.line}"]`) ?? node.querySelector(`[data-line="${target.line}"]`);
        if (!row) return;
        scrolled = true;
        row.scrollIntoView({ block: 'center' });
      },
    });
    fileView.render({ file: { name: file.rel ?? file.path, contents: file.contents }, containerWrapper: into });
    if (target.line) fileView.setSelectedLines({ start: target.line, end: target.line }, { notify: false });
    shownText = { path: file.rel ?? file.path, lines: file.contents.split('\n') };
  };

  const show = async () => {
    title.textContent = mode === 'files' ? 'Files' : 'Changes';
    styleGroup.hidden = mode === 'files';
    list.hidden = mode === 'files';
    treeBox.hidden = mode !== 'files';
    stale.hidden = true;
    syncToDiff();
    if (mode === 'changes') return load();
    asked++;
    const visit = closes;
    await loadTree();
    if (visit === closes && mode === 'files') await drawText();
  };

  const openAs = (next: 'changes' | 'files') => {
    if (!panel.hidden && mode === next) {
      store.patch({ diffOpen: false });
      return;
    }
    store.patch({ diffMode: next, diffOpen: true, previewOpen: false, terminalOpen: false });
  };

  window.addEventListener('open-file', (e) => {
    if (!workerId) return;
    opened = { ...(e as CustomEvent<FileRef>).detail, launch: true };
    // Already on Files, the store sees nothing new, so the file is drawn here.
    if (!panel.hidden && mode === 'files') void show();
    store.patch({ diffMode: 'files', diffOpen: true, previewOpen: false, terminalOpen: false });
  });

  window.addEventListener('file-menu', (e) => {
    const { ref, event } = (e as CustomEvent<FileMenu>).detail;
    if (workerId) offerMenu(event, fileItems(workerId, ref.path));
  });

  toDiff.addEventListener('click', () => {
    if (!shownFile?.rel) return;
    picked = shownFile.rel;
    openAs('changes');
  });

  // Dragging over line numbers is the library's own selection, reported above.
  // Selecting the code itself, as text, is the other way people pick lines.
  view.addEventListener('pointerup', () => requestAnimationFrame(() => attach(textSelection())));

  /** The lines under the text selection in the drawn file, or null when nothing is selected there. */
  const textSelection = (): LineRange | null => {
    const root = view.querySelector('diffs-container')?.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null | undefined;
    const sel = root?.getSelection?.() ?? document.getSelection();
    if (!sel || sel.isCollapsed || !sel.anchorNode || !sel.focusNode) return null;
    const a = selectedLine(sel.anchorNode);
    const b = selectedLine(sel.focusNode);
    return a && b ? { start: a.line, side: a.side, end: b.line, endSide: b.side } : null;
  };

  const setStyle = (next: 'unified' | 'split') => {
    style = next;
    unifiedBtn.setAttribute('aria-pressed', String(next === 'unified'));
    splitBtn.setAttribute('aria-pressed', String(next === 'split'));
    unifiedBtn.classList.toggle('selected', next === 'unified');
    splitBtn.classList.toggle('selected', next === 'split');
    if (!panel.hidden && mode === 'changes') void drawFile();
  };
  unifiedBtn.addEventListener('click', () => setStyle('unified'));
  splitBtn.addEventListener('click', () => setStyle('split'));
  setStyle('unified');

  const besideChat = keepBesideChat(panel);

  button.addEventListener('click', () => openAs('changes'));
  filesBtn.addEventListener('click', () => openAs('files'));
  $('closeDiff').addEventListener('click', () => store.patch({ diffOpen: false }));
  $('diffRefresh').addEventListener('click', () => void load());

  store.subscribe(() => {
    const agent = store.selectedAgent();
    // A worker who has left keeps its branch, but has no button to open it from.
    const previous = !!agent && store.state.previous.some((a) => a.id === agent.id);
    const next = agent?.branch && !previous ? agent.id : null;
    const live = agent && !previous ? agent.id : null;
    const changed = next !== agentId || live !== workerId;
    if (changed) {
      agentId = next;
      workerId = live;
      diff = null;
      patches = new Map();
      asked++;
      drawn++;
      dropFiles();
      setCount(0);
      wasRunning = false;
      if (next) void fetchCount(next);
    }
    filesBtn.hidden = !workerId;
    const switched = store.state.diffMode !== mode;
    mode = store.state.diffMode;
    const open = store.state.diffOpen && (mode === 'files' ? !!workerId : !!agentId);
    button.setAttribute('aria-expanded', String(open && mode === 'changes'));
    button.classList.toggle('selected', open && mode === 'changes');
    filesBtn.setAttribute('aria-expanded', String(open && mode === 'files'));
    filesBtn.classList.toggle('selected', open && mode === 'files');
    if (!open) {
      if (!panel.hidden) {
        panel.hidden = true;
        treeFor = null;
        closes++;
        asked++;
        drawn++;
        cleanView();
      }
    } else {
      besideChat();
      if (panel.hidden || changed || switched) {
        panel.hidden = false;
        void show();
      }
    }
    // At the end of each turn, see whether the worker changed anything since.
    const running = !!agent && isMidTurn(agent.status);
    if (wasRunning && !running && agentId) void fetchCount(agentId);
    if (wasRunning && !running) treeFor = null;
    wasRunning = running;
  });
}

/**
 * Keeps `panel` beside the chat, however wide it is dragged. On a narrow window the chat
 * is a bottom sheet, so the panel covers its messages instead, between the
 * HUD (which wraps to a varying height) and the chat box, leaving both in reach.
 * The Classic view's CSS has it right of the chat instead, over the right edge set here.
 * Returns the placing, to run again as the panel opens.
 */
export function keepBesideChat(panel: HTMLElement): () => void {
  const chat = $<HTMLElement>('agentPanel');
  const foot = $<HTMLElement>('agentFoot');
  const hud = document.querySelector<HTMLElement>('.hud');
  const narrow = window.matchMedia('(max-width: 760px)');
  const besideChat = () => {
    if (narrow.matches) {
      panel.style.top = `${(hud?.getBoundingClientRect().bottom ?? 0) + 8}px`;
      panel.style.bottom = `${window.innerHeight - foot.getBoundingClientRect().top + 8}px`;
    } else {
      panel.style.top = panel.style.bottom = '';
      panel.style.right = `${chat.offsetWidth + 24}px`;
    }
  };
  const watch = new ResizeObserver(besideChat);
  for (const node of [chat, foot, hud]) if (node) watch.observe(node);
  window.addEventListener('resize', besideChat);
  return besideChat;
}

/** The line a selection ends in, or null outside any line. */
function selectedLine(node: Node): ReturnType<typeof lineEnd> {
  const row = (node instanceof Element ? node : node.parentElement)?.closest<HTMLElement>('[data-line], [data-column-number]');
  return row ? lineEnd(row.dataset, !!row.closest('[data-deletions]')) : null;
}

/** The chips waiting in the chat box for `agentId`, each with a remove button, and a warning over the cap. */
export function drawDiffChips(list: HTMLElement, agentId: string | null): void {
  clear(list);
  const chips = agentId ? diffChips.get(agentId) : [];
  list.hidden = !chips.length;
  for (const chip of chips) {
    const node = el('span', 'attach-chip diff-chip');
    const label = chipLabel(chip);
    node.title = label;
    node.appendChild(el('span', 'attach-name', label));
    const remove = closeButton('attach-remove', `Remove ${label}`);
    remove.addEventListener('click', () => diffChips.remove(agentId!, chip.id));
    node.appendChild(remove);
    list.appendChild(node);
  }
  const problem = chipsProblem(chips);
  if (problem) list.appendChild(el('p', 'diff-chips-warning', problem));
}
