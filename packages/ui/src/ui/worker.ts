import {
  displayKey,
  isHandoffNote,
  isMidTurn,
  isTextQuestion,
  NO_EFFORT_MODELS,
  PERMISSION_LEVELS,
  offersMarkDone,
  reviewActions,
  runnerLabel,
  viewPrUrl,
  helperRunning,
  type Agent,
  type AgentStatus,
  type Attachment,
  type ErrorAction,
  type Message,
  type ModelMenu,
  type QuestionAnswers,
  type QuestionRequest,
  type RepoSwitch,
  type RunnerMode,
  type SetupChoice,
  type WaitingMessage,
  type WorkerSetup,
} from '@shared';
import { commandNote, commandsRunning, elapsed, helperHeading, helperNote, lastUpdate, liveClock, QUIET_HEADING, QUIET_NOTE, runLine, stuckLine } from './live.js';
import { recoveryControls } from './recovery.js';
import { confirmDialog } from './offices.js';
import { secretBox } from './secrets.js';
import { receiptCard } from './receipt.js';
import { ticketCard } from './report-ticket.js';
import { feedbackCard } from './feedback-card.js';
import { pageRuns } from './page-steps.js';
import { repoName } from './memory.js';
import { api, toUpload } from '../net/client.js';
import { attachTray, wireFileDrop, type AttachTray } from './attach.js';
import { chipsProblem, diffChips, withChips } from './diff-chips.js';
import { drawDiffChips } from './diff.js';
import { elementPins, pinUploads, withPins } from './element-chips.js';
import { networkChips, withCalls } from './network-chips.js';
import { reportCards } from './bug-report-chips.js';
import { drawPreviewChips, messageSent, previewPageShot } from './preview.js';
import { mountVoice } from './voice.js';
import type { Store } from '../state/store.js';
import { $, clear, el, setLinkedText, setRichText } from './dom.js';
import { chatStamp, stamped } from './stamp.js';
import { chatScroll, drawn, scrolled, startFollowing, unchanged, type ChatView, type ScrollAt } from './chat-scroll.js';
import { mountSlashMenu } from './slash-menu.js';
import { mountAtMenu } from './at-menu.js';
import { mountHashMenu } from './hash-menu.js';
import { splitOpen } from './classic.js';
import { CHAT_SIZE, CLASSIC_CHAT_SIZE, CLASSIC_SPLIT_SIZE, mountPanelResize, resetSplitWidth } from './panel-resize.js';
import { currentKey, inChatWindow, onShortcut, withKey } from './shortcuts.js';
import { contextLine, draftOnRunner, placeLines, planPickState, reposChange, savedDraft, saveSteps, setupControls, setupLine, slidersIcon, type PlanPickState, type SetupDraft } from './setup.js';
import { reposControl } from './repo-field.js';
import { progressRing, ringOffset } from './ring.js';
import { canWatchPr, prWatchFailing, prWatchLine } from './pr-watch.js';
import { agentMenu, canSwitchRunner, runnerControl, switchRunnerWarning } from './runners.js';
import { dropSlackPost, offersSlackPost, slackPostBox, slackPostOpen, toggleSlackPost } from './slack-post.js';
import { mountReadout, type Readout } from './readout.js';
import { spaceReads } from './readout-logic.js';
import { moveMenu } from './spaces.js';
import { markSeen } from './home-logic.js';
import { downloadItem, offerMenu, revealLabel } from './context-menu.js';
import { showToast } from './toasts.js';

export const STATUS_LABELS: Record<AgentStatus, { label: string; color: string }> = {
  starting: { label: 'Arriving', color: '#9cc2ff' },
  working: { label: 'Working', color: '#4f7fe0' },
  needs_you: { label: 'Needs you', color: '#f2a93b' },
  idle: { label: 'Idle', color: '#b7a993' },
  review: { label: 'PR ready', color: '#3e9a5c' },
  awaiting_review: { label: 'Awaiting review', color: '#7a5cc4' },
  in_review: { label: 'In review', color: '#7a5cc4' },
  fixing_findings: { label: 'Fixing findings', color: '#d98a3d' },
  reviewing: { label: 'Reviewing', color: '#7a5cc4' },
  pr_merged: { label: 'PR merged', color: '#8250df' },
  done: { label: 'Shipped', color: '#3e9a5c' },
  error: { label: 'Error', color: '#c8553d' },
};

export const canFireWorker = (agent: Pick<Agent, 'builtInPam'>, previous: boolean): boolean =>
  !previous && !agent.builtInPam;

/**
 * A fire request outlives any one rendering of its confirmation buttons.
 * Keeping it here also gives every replacement button the same duplicate-call
 * guard while snapshots and agent events redraw the panel.
 */
export class FireRequests {
  private active = new Map<string, { removeWorktree: boolean }>();

  progress(agentId: string): { removeWorktree: boolean } | undefined {
    return this.active.get(agentId);
  }

  run(agentId: string, removeWorktree: boolean, request: () => Promise<void>): Promise<void> | null {
    if (this.active.has(agentId)) return null;
    this.active.set(agentId, { removeWorktree });
    return Promise.resolve()
      .then(request)
      .finally(() => this.active.delete(agentId));
  }
}

const fireRequests = new FireRequests();

const markingDone = new Set<string>();

export const isClosing = (agent: Pick<Agent, 'id' | 'closing'>, clicked: ReadonlySet<string> = markingDone): boolean =>
  agent.closing === true || clicked.has(agent.id);

/** Workers a suggestion was clicked for, until it has been sent, so a redraw keeps the buttons disabled. */
const suggesting = new Set<string>();

/**
 * The next messages offered as buttons under the last reply. None while the
 * turn runs, or while a request, a question the worker waits on or a plan is
 * what to answer. A choices card read out of the reply is not waited on, so it
 * keeps them.
 */
export function suggestionsFor(agent: Agent, previous = false): string[] {
  const asked = agent.pendingQuestion !== null && !isTextQuestion(agent.pendingQuestion);
  if (previous || isMidTurn(agent.status) || agent.pendingPermission !== null || asked || agent.workPlan || agent.repoSwitch || agent.status === 'done' || isClosing(agent)) return [];
  return agent.suggestions ?? [];
}

export { offersMarkDone, reviewActions };

/**
 * An idle worker with no `/` commands to offer has its session started for it
 * when its panel opens, once per worker, so the menu is there before the user sends
 * anything. Only one with a chat to load: one without still has a brief to read.
 */
export class CommandWarmer {
  private asked = new Set<string>();

  warm(agent: Agent, previous: boolean, request: (id: string) => Promise<unknown>): void {
    if (previous || this.asked.has(agent.id)) return;
    if (agent.sessionLive || agent.commands?.length || !agent.chatId) return;
    if (agent.status === 'starting' || agent.status === 'error') return;
    this.asked.add(agent.id);
    // Quiet either way: the agent.updated it causes is what fills the menu.
    request(agent.id).catch(() => {});
  }
}

const commandWarmer = new CommandWarmer();

/**
 * The worker `step` places along from `currentId`, wrapping at either end.
 * A current worker that is not in the list (a previous one, say) steps from
 * just outside it, so next lands on the first and previous on the last.
 */
export function adjacentAgentId(
  agents: readonly Pick<Agent, 'id'>[],
  currentId: string | null,
  step: 1 | -1,
): string | null {
  if (!agents.length) return null;
  const at = agents.findIndex((a) => a.id === currentId);
  const from = at === -1 ? (step === 1 ? -1 : 0) : at;
  return agents[(from + step + agents.length) % agents.length]!.id;
}

/** The tooltip on a step arrow: who it goes to, once there is someone else. */
export function stepTitle(
  agents: readonly Pick<Agent, 'id' | 'name'>[],
  currentId: string | null,
  step: 1 | -1,
): string {
  const id = adjacentAgentId(agents, currentId, step);
  const to = id === currentId ? undefined : agents.find((a) => a.id === id);
  if (to) return `See ${to.name}`;
  return step === 1 ? 'Next worker' : 'Previous worker';
}

/**
 * The worker panel: chat with one agent, answer it, and open its worktree.
 *
 * Where the mock had a Terminal tab, this has an Open in IDE button. A
 * read-only stream was the weakest part of the mock; the editor pointed at the
 * agent's own worktree is what the user actually wants when they need to look.
 */
export function mountWorkerPanel(store: Store): void {
  const panel = $<HTMLElement>('agentPanel');
  const body = $<HTMLElement>('agentBody');
  const foot = $<HTMLElement>('agentFoot');
  const prWatchBar = $<HTMLElement>('prWatchBar');
  const queueBar = $<HTMLElement>('queueBar');
  const input = $<HTMLTextAreaElement>('chatInput');
  const openIdeBtn = $<HTMLButtonElement>('openIde');
  const viewDiffBtn = $<HTMLButtonElement>('viewDiff');
  const diffChipList = $<HTMLElement>('diffChipList');
  const elementChipList = $<HTMLElement>('elementChipList');
  const openTicketLink = $<HTMLAnchorElement>('openTicket');
  const sendBtn = $<HTMLButtonElement>('sendBtn');
  const newChatBtn = $<HTMLButtonElement>('newChat');
  const historyBtn = $<HTMLButtonElement>('chatHistory');
  const fireBtn = $<HTMLButtonElement>('fireAgent');
  const rehireBtn = $<HTMLButtonElement>('rehireAgent');
  const attachBtn = $<HTMLButtonElement>('attachBtn');
  const attachInput = $<HTMLInputElement>('attachInput');
  const attachList = $<HTMLElement>('attachList');
  const newMsgsBtn = $<HTMLButtonElement>('newMsgs');
  const prevWorkerBtn = $<HTMLButtonElement>('prevWorker');
  const nextWorkerBtn = $<HTMLButtonElement>('nextWorker');

  // The chat has a width over the room, another docked beside the Classic view's list, and a third there beside a diff or a preview.
  // The width dragged beside a diff, the files or a preview lasts while one is open, so one kept by an earlier version is dropped here.
  resetSplitWidth($('app'));
  mountPanelResize(panel, $<HTMLElement>('agentResize'), [CHAT_SIZE, CLASSIC_CHAT_SIZE, CLASSIC_SPLIT_SIZE], () => {
    if (store.state.view !== 'classic') return CHAT_SIZE;
    return splitOpen() ? CLASSIC_SPLIT_SIZE : CLASSIC_CHAT_SIZE;
  });
  // The right pane's tiles keep the width too, so it lasts from one tool to the next.
  const beside = [$('diffPanel'), $('previewPanel'), $('terminalPanel'), $('toolsPanel')];
  const closedBeside = new MutationObserver(() => {
    if (beside.every((p) => p.hidden)) resetSplitWidth($('app'));
  });
  for (const p of beside) closedBeside.observe(p, { attributes: true, attributeFilter: ['hidden'] });
  moveTo = moveMenu(store);
  fireBtn.before(moveTo.node);

  body.addEventListener('scroll', () => {
    follow = scrolled(follow, scrollAt(body));
    if (follow.following) newMsgsBtn.hidden = true;
  });
  // A trackpad scrolls ahead of what the page has heard, so a reply streaming in
  // pinned the chat back to the bottom as you began scrolling up. The wheel comes
  // first, unless a box in the chat with room to scroll up, such as what a command printed, takes it.
  body.addEventListener('wheel', (e) => {
    if (e.deltaY >= 0 || body.scrollTop <= 0) return;
    for (let box = e.target instanceof Element ? e.target : null; box && box !== body; box = box.parentElement) {
      if (box.scrollTop > 0) return;
    }
    follow = { ...follow, following: false };
  }, { passive: true });
  newMsgsBtn.addEventListener('click', () => {
    follow = { ...follow, following: true };
    body.scrollTo({ top: body.scrollHeight, behavior: 'smooth' });
    newMsgsBtn.hidden = true;
  });

  const pending = attachTray(attachList, {
    onChange: () => syncSendButton(store, input, sendBtn),
    onError: (message) => store.fail('worker', message),
  });
  tray = pending;

  const addFiles = (files: Iterable<File>) => {
    const agent = store.selectedAgent();
    if (!agent) return;
    if (pendingFor !== agent.id) {
      pending.clear();
      pendingFor = agent.id;
    }
    pending.add(files);
  };
  const send = async () => {
    const agent = store.selectedAgent();
    const typed = input.value.trim();
    const files = pendingFor === agent?.id ? [...pending.files] : [];
    const chips = agent ? diffChips.get(agent.id) : [];
    const pins = agent ? elementPins.get(agent.id) : [];
    const calls = agent ? networkChips.get(agent.id) : [];
    if (!agent || isClosing(agent) || (!typed && !files.length && !chips.length && !pins.length && !calls.length)) return;
    // Over the cap the chips stay put, rather than going out cut short.
    const problem = chipsProblem(chips);
    if (problem) {
      store.fail('message', problem);
      return;
    }
    const text = withCalls(calls, withChips(chips, typed));
    const channels = hashMenu.channels(text);

    follow = { ...follow, following: true };
    input.value = '';
    voice.sent();
    fitToContent(input);
    pendingFor = null;
    pending.clear();
    syncSendButton(store, input, sendBtn);
    try {
      hashMenu.clear();
      // The page as it looks with the pins numbered on it, taken before sending clears them.
      const page = pins.length ? await previewPageShot(agent.id) : null;
      await api.send(agent.id, withPins(pins, text, !!page), [...pinUploads(pins, page), ...(await Promise.all(files.map(toUpload)))], channels);
      // Only the chips that went: one added while the send was in flight stays for the next message.
      diffChips.drop(agent.id, chips.map((c) => c.id));
      elementPins.drop(agent.id, pins.map((p) => p.id));
      networkChips.drop(agent.id, calls.map((c) => c.id));
      messageSent(agent.id);
      if (store.state.agents.some((a) => a.id !== agent.id && typed.includes(`@${a.name}`))) markSeen('mention');
      if (agent.status === 'needs_you') markSeen('answer');
    } catch (err) {
      store.fail('message', err);
      // Not at a desk: the worker list is out of date, so reloading it closes a chat for someone who has gone.
      if ((err as { status?: number }).status === 404) void api.state().then((snap) => store.applySnapshot(snap)).catch(() => {});
    }
    syncSendButton(store, input, sendBtn);
  };

  attachBtn.addEventListener('click', () => attachInput.click());
  attachInput.addEventListener('change', () => {
    addFiles(attachInput.files ?? []);
    attachInput.value = '';
  });
  wireFileDrop(panel, input, addFiles);
  // The mic sits in the box's corner, and what it's doing on its own line above the disclaimer. The key works anywhere in the chat window.
  const voice = mountVoice(store, input, { in: foot, before: foot.querySelector('.pf-meta') }, { within: inChatWindow });

  // Replies read aloud. Space starts from the latest one and stops it again, anywhere in the chat window but a text box.
  readout = mountReadout(store, body, $<HTMLElement>('readoutBar'));
  window.addEventListener('keydown', (e) => {
    const active = document.activeElement instanceof HTMLElement && document.activeElement !== document.body ? document.activeElement : null;
    const dialogOpen = !!document.querySelector('dialog[open], [role="dialog"]:not([hidden])');
    if (!spaceReads(e, active, { chatOpen: inChatWindow(), dialogOpen })) return;
    if (readout?.toggle()) e.preventDefault();
  });

  const stop = async () => {
    const agent = store.selectedAgent();
    if (!agent) return;
    try {
      await api.stop(agent.id);
    } catch (err) {
      store.fail('worker', err);
    }
  };

  const slash = mountSlashMenu($('slashMenu'), input, () => store.selectedAgent()?.commands ?? [], () => {
    fitToContent(input);
    syncSendButton(store, input, sendBtn);
  });

  const atMenu = mountAtMenu(
    $('atMenu'),
    input,
    () => store.selectedAgent()?.id ?? null,
    () => store.state.agents,
    () => {
      fitToContent(input);
      syncSendButton(store, input, sendBtn);
    },
  );

  const hashMenu = mountHashMenu($('hashMenu'), input, () => store.state.slack, () => {
    fitToContent(input);
    syncSendButton(store, input, sendBtn);
  });

  sendBtn.addEventListener('click', () => void (isStopping(store, input) ? stop() : send()));
  // Enter always sends. With nothing typed there is nothing to send, so it
  // cannot be the way a turn gets stopped by accident.
  input.addEventListener('keydown', (e) => {
    if (slash.onKey(e)) return;
    if (atMenu.onKey(e)) return;
    if (hashMenu.onKey(e)) return;
    if (e.key !== 'Enter' || e.shiftKey || e.isComposing) return;
    e.preventDefault();
    void send();
  });
  // The one button has two jobs, and which one depends on whether anything is
  // typed — so it has to be re-decided on every keystroke, not just when the
  // server says something.
  input.addEventListener('input', () => {
    fitToContent(input);
    syncSendButton(store, input, sendBtn);
    slash.refresh();
    atMenu.refresh();
    hashMenu.refresh();
  });

  $('closeAgent').addEventListener('click', () => store.selectAgent(null));

  const stepWorker = (step: 1 | -1) => {
    const id = adjacentAgentId(store.spaceAgentsByDesk(), store.state.selectedAgentId, step);
    if (id) store.selectAgent(id);
  };
  $('aSetupBtn').addEventListener('click', () => {
    const id = store.state.selectedAgentId;
    tuningSetup = tuningSetup === id ? null : id;
    const agent = store.selectedAgent();
    if (agent) renderSetup(store, agent, store.state.previous.some((a) => a.id === agent.id));
  });
  prevWorkerBtn.addEventListener('click', () => stepWorker(-1));
  nextWorkerBtn.addEventListener('click', () => stepWorker(1));
  // Like the arrows, but only while a chat is open: with none, the key does nothing.
  for (const [id, step] of [['prevChat', -1], ['nextChat', 1]] as const) {
    onShortcut(id, () => {
      if (!store.state.selectedAgentId) return false;
      stepWorker(step);
    });
  }

  openIdeBtn.addEventListener('click', async () => {
    const agent = store.selectedAgent();
    if (!agent) return;
    openIdeBtn.disabled = true;
    try {
      await api.open(agent.id);
    } catch (err) {
      store.fail('worker', err);
    } finally {
      openIdeBtn.disabled = !store.selectedAgent()?.branch;
    }
  });

  newChatBtn.addEventListener('click', async () => {
    const agent = store.selectedAgent();
    if (!agent) return;
    newChatBtn.disabled = true;
    try {
      await api.newConversation(agent.id);
      store.patch({ showHistory: false, confirmFire: false });
    } catch (err) {
      store.fail('worker', err);
    } finally {
      newChatBtn.disabled = false;
    }
  });

  // Both of these are shown in the body rather than as floating menus, so
  // they close each other: two panels of choices at once would be a mess.
  historyBtn.addEventListener('click', () =>
    store.patch({ showHistory: !store.state.showHistory, confirmFire: false }),
  );
  rehireBtn.addEventListener('click', async () => {
    const id = store.state.selectedAgentId;
    const agent = id ? store.state.previous.find((a) => a.id === id) : null;
    if (!agent) return;
    rehireBtn.disabled = true;
    try {
      const rehired = await api.rehire(agent.id);
      // Immediately update the store so Open IDE appears, regardless of SSE timing
      store.patch({
        agents: [...store.state.agents.filter((a) => a.id !== rehired.id), rehired],
        previous: store.state.previous.filter((a) => a.id !== rehired.id),
      });
    } catch (err) {
      store.fail('hire', err);
    } finally {
      rehireBtn.disabled = false;
    }
  });

  fireBtn.addEventListener('click', async () => {
    const agent = store.selectedAgent();
    if (!agent) return;
    // With no repo there is no worktree to decide about, and a researcher's
    // notes stay where they are either way, so there is nothing to ask.
    if (!agent.repoPath || !agent.branch) {
      fireBtn.disabled = true;
      await doFire(store, agent, false);
      fireBtn.disabled = false;
      return;
    }
    store.patch({ confirmFire: !store.state.confirmFire, showHistory: false });
  });

  // Each worker keeps its own chips, so switching away and back finds them still there.
  const drawChips = () => {
    drawDiffChips(diffChipList, store.selectedAgent()?.id ?? null);
    drawPreviewChips(elementChipList, store.selectedAgent()?.id ?? null);
    syncSendButton(store, input, sendBtn);
  };
  diffChips.onChange(drawChips);
  elementPins.onChange(drawChips);
  networkChips.onChange(drawChips);
  let chipsFor: string | null = null;
  let seen: unknown[] | null = null;

  store.subscribe(() => {
    // store.patch({}) changes nothing, and is how a redraw is asked for.
    const now = Object.values(store.state);
    const asked = unchanged(seen, now);
    seen = now;
    const selected = store.selectedAgent()?.id ?? null;
    if (selected !== chipsFor) {
      chipsFor = selected;
      drawChips();
    }
    if (pendingFor && pendingFor !== store.selectedAgent()?.id) {
      pendingFor = null;
      pending.clear();
    }
    render(store, { panel, body, foot, prWatchBar, queueBar, input, openIdeBtn, viewDiffBtn, openTicketLink, sendBtn, newChatBtn, historyBtn, fireBtn, rehireBtn, newMsgsBtn, prevWorkerBtn, nextWorkerBtn }, asked);
    const shown = store.selectedAgent();
    if (shown) commandWarmer.warm(shown, store.state.previous.some((a) => a.id === shown.id), api.warm);
    // The session reports its commands after it starts, maybe while the user is already typing one.
    if (document.activeElement === input) slash.refresh();
  });
}

/** The files waiting in the chat box, which belong to the worker they were added for. */
let tray: AttachTray | null = null;
/** Move to…, in the row of what can be done to the worker. */
let moveTo: ReturnType<typeof moveMenu> | null = null;
/** Reading replies aloud; null until the panel is mounted. */
let readout: Readout | null = null;
let pendingFor: string | null = null;

function renderAttachments(agentId: string, attachments: Attachment[]): HTMLElement {
  const box = el('div', 'msg-files');
  for (const a of attachments) {
    const link = el('a', a.mimeType.startsWith('image/') ? 'msg-image' : 'msg-file');
    link.href = `/api/agents/${encodeURIComponent(agentId)}/uploads/${encodeURIComponent(a.file)}`;
    link.target = '_blank';
    link.rel = 'noreferrer';
    link.title = a.name;
    if (a.mimeType.startsWith('image/')) {
      const img = el('img');
      img.src = link.href;
      img.alt = a.name;
      img.loading = 'lazy';
      link.appendChild(img);
    } else {
      link.textContent = `${a.name} · ${fileSize(a.size)}`;
    }
    link.addEventListener('contextmenu', (e) =>
      offerMenu(e, [
        downloadItem(link.href, a.name, showToast),
        { label: revealLabel(navigator.platform), run: () => void api.revealUpload(agentId, a.file).catch((err: Error) => showToast(err.message)) },
      ]),
    );
    box.appendChild(link);
  }
  return box;
}

function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

/** What a runner switch passed on to the new agent, folded under its heading. */
function handoffFold(text: string): HTMLElement {
  const [heading = '', ...rest] = text.split('\n');
  const fold = el('details', 'out-fold handoff-fold');
  fold.appendChild(el('summary', null, heading.replace(/:$/, '')));
  const msg = el('div', 'msg brief');
  setRichText(msg, rest.join('\n').trim(), { copyFencedCode: true, fileLinks: true });
  fold.appendChild(msg);
  return fold;
}

function messageBubble(m: Message): HTMLElement {
  const msg = el('div', `msg ${m.role}`);
  if (m.text) {
    const text = el('div');
    setRichText(text, m.text, { copyFencedCode: true, fileLinks: true });
    msg.appendChild(text);
  }
  if (m.attachments?.length) msg.appendChild(renderAttachments(m.agentId, m.attachments));
  withReadout(msg, m);
  return msg;
}

/** Gives a reply's bubble its play button, which reads it aloud and carries on down the chat. */
function withReadout(msg: HTMLElement, m: Message): void {
  const play = readout?.button(m);
  if (!play) return;
  msg.dataset.msgId = String(m.id);
  msg.classList.add('readable');
  msg.appendChild(play);
}

/**
 * Whether a turn is running, and so whether there is anything to stop.
 *
 * A worker waiting on a permission request counts: the turn is still open on
 * the other side, blocked on an answer. A worker that ended its turn with a
 * QUESTION: does not — that one is waiting to be typed to, and there is no
 * `needs_you` left to distinguish them by except the request itself.
 */
export function isRunning(agent: Agent): boolean {
  return isMidTurn(agent.status) || agent.pendingPermission !== null || agent.pendingQuestion !== null;
}

/**
 * Whether the one footer button is currently a Stop rather than a Send.
 *
 * Typing turns it back into Send even mid-turn, because a message sent then is
 * queued for the end of the turn, and losing that would be a worse trade than
 * having the button change under you.
 */
function fitToContent(input: HTMLTextAreaElement): void {
  input.style.height = 'auto';
  input.style.height = `${input.scrollHeight + input.offsetHeight - input.clientHeight}px`;
}

function isStopping(store: Store, input: HTMLTextAreaElement): boolean {
  const agent = store.selectedAgent();
  return (
    !!agent &&
    isRunning(agent) &&
    !input.value.trim() &&
    !(pendingFor === agent.id && tray?.files.length) &&
    !diffChips.get(agent.id).length &&
    !elementPins.get(agent.id).length &&
    !networkChips.get(agent.id).length
  );
}

function syncSendButton(store: Store, input: HTMLTextAreaElement, button: HTMLButtonElement): void {
  const agent = store.selectedAgent();
  const stopping = isStopping(store, input);

  button.textContent = stopping ? 'Stop' : 'Send';
  button.title = stopping ? `Stop ${agent?.name ?? 'the worker'} mid-answer` : '';
  // Amber for Send, plain for Stop: stopping is a way out, not the thing the
  // panel is inviting you to do.
  button.className = stopping ? 'btn' : 'btn primary';
  button.disabled = !agent || agent.status === 'done' || isClosing(agent);
}

interface Refs {
  panel: HTMLElement;
  body: HTMLElement;
  foot: HTMLElement;
  /** Watch PR, between the chat and the input, so it doesn't scroll away with the chat. */
  prWatchBar: HTMLElement;
  /** Messages typed mid-turn, just above the input, until they are sent. */
  queueBar: HTMLElement;
  input: HTMLTextAreaElement;
  openIdeBtn: HTMLButtonElement;
  viewDiffBtn: HTMLButtonElement;
  openTicketLink: HTMLAnchorElement;
  sendBtn: HTMLButtonElement;
  newChatBtn: HTMLButtonElement;
  historyBtn: HTMLButtonElement;
  fireBtn: HTMLButtonElement;
  rehireBtn: HTMLButtonElement;
  newMsgsBtn: HTMLButtonElement;
  prevWorkerBtn: HTMLButtonElement;
  nextWorkerBtn: HTMLButtonElement;
}

let shownChat: ChatView | null = null;
/** What the chat was last drawn from, so it is drawn again only when that changes. */
let drawnChat: unknown[] | null = null;
/** Whether the chat keeps to the bottom as the reply comes in. Any scroll up stops it, and scrolling back down to the bottom starts it again. */
let follow = startFollowing();

/** The worker whose Model and Effort dropdowns are open in the header, and what they were drawn from. */
let tuningSetup: string | null = null;
let drawnSetup = '';
/** What is picked in the open setup panel and not saved yet, and why the last Save failed. */
let setupDraft: { agentId: string; draft: SetupDraft; saving: boolean; error: string | null } | null = null;
let contextArc: SVGCircleElement | null = null;

/**
 * The header's "Model: … · Effort: …" line, and the same dropdowns as the
 * Workers list behind its sliders button. Nothing applies until Save, and
 * Cancel puts back what is saved; the server answers a Save with
 * agent.updated, which redraws the line.
 */
function renderSetup(store: Store, agent: Agent, previous: boolean): void {
  const menu = agentMenu(agent, store.state.health);
  const line = $('aSetup');
  line.textContent = setupLine(agent, menu);
  // The line can be cut short in a narrow chat, so the whole of it is a hover away.
  line.title = line.textContent;
  const context = contextLine(agent.context);
  const usage = $('aContext');
  usage.hidden = !context;
  if (!contextArc) {
    const { ring, arc } = progressRing();
    usage.replaceChildren(ring);
    contextArc = arc;
  }
  contextArc.style.strokeDashoffset = String(ringOffset(context?.fraction ?? 0));
  usage.title = context?.title ?? '';
  usage.classList.toggle('full', !!context?.full);
  const button = $<HTMLButtonElement>('aSetupBtn');
  const box = $('aSetupControls');
  // A worker that has left has no session to switch.
  button.hidden = previous;
  button.disabled = isClosing(agent);
  const open = !previous && !isClosing(agent) && tuningSetup === agent.id;
  const repos = reposChange(agent);
  const what = repos.show ? 'model, effort, permission, runner and repos' : 'model, effort, permission and runner';
  button.setAttribute('aria-expanded', String(open));
  button.title = open ? `Hide ${what}` : `Change ${agent.name}'s ${what}`;
  button.setAttribute('aria-label', button.title);
  if (!button.firstChild) button.appendChild(slidersIcon());
  box.hidden = !open;
  if (!open) {
    drawnSetup = '';
    setupDraft = null;
    clear(box);
    return;
  }
  if (setupDraft?.agentId !== agent.id) setupDraft = null;
  // A redraw would close a dropdown the user has open.
  if (document.activeElement instanceof HTMLSelectElement && box.contains(document.activeElement)) return;
  const saved = savedDraft(agent);
  const current = (): SetupDraft => setupDraft?.draft ?? saved;
  const draft = current();
  // A coding agent picked and not saved yet offers its own models.
  const menuOn = (runner: RunnerMode): ModelMenu => runner === agent.runnerMode ? menu : agentMenu({ runnerMode: runner, modelMenu: null }, store.state.health);
  const draftMenu = menuOn(draft.runner);
  const switchable = canSwitchRunner(agent);
  const key = JSON.stringify([
    agent.id, agent.permission, agent.chosenModel, agent.effort, draftMenu, agent.status,
    // The runner switch shows only between turns, and lists the agents that are on and ready.
    agent.runnerMode, switchable, store.state.enabledRunners, Object.values(store.state.health.runners).map((r) => r.status),
    // The repos can change until there is a branch, and not mid-turn or with a plan waiting.
    repos, agent.repoPath, agent.extraRepos, store.state.repos,
    setupDraft,
  ]);
  if (key === drawnSetup) return;
  drawnSetup = key;
  clear(box);

  const redraw = (): void => {
    drawnSetup = '';
    const now = store.selectedAgent();
    if (now) renderSetup(store, now, store.state.previous.some((a) => a.id === now.id));
  };
  const keep = (next: SetupDraft): void => {
    setupDraft = { agentId: agent.id, draft: next, saving: false, error: null };
    sync();
  };

  const controls = setupControls(draft.setup, draftMenu, (s) => keep({ ...current(), setup: { ...current().setup, model: s.model, effort: s.effort } }), { permission: false });
  // Its own row under the model and effort, as on the hire card. The level a
  // worker was hired on can change here at any point in the chat.
  const permission = setupControls(draft.setup, draftMenu, (s) => keep({ ...current(), setup: { ...current().setup, permission: s.permission } }), { model: false });
  // The agent first: the models and efforts below are its own.
  box.appendChild(runnerControl(agent, store, {
    value: draft.runner,
    onPick: (runner) => {
      keep(draftOnRunner(saved, current(), runner, menuOn(runner)));
      redraw();
    },
  }));
  box.appendChild(controls.node);
  box.appendChild(permission.node);
  if (repos.show) box.appendChild(reposControl(agent, store, repos.blocked, { value: draft.repos, onPick: (picked) => keep({ ...current(), repos: picked }) }));

  const actions = el('div', 'setup-actions');
  const why = el('span', 'why');
  why.setAttribute('role', 'alert');
  const cancel = el('button', 'btn small', 'Cancel');
  cancel.type = 'button';
  const save = el('button', 'btn small primary', 'Save');
  save.type = 'button';
  actions.append(why, cancel, save);
  box.appendChild(actions);
  const sync = (): void => {
    const pending = saveSteps(saved, current(), agent.status).length > 0;
    save.disabled = cancel.disabled = !pending || !!setupDraft?.saving;
    why.textContent = setupDraft?.error ?? '';
    why.hidden = !why.textContent;
  };
  sync();

  cancel.addEventListener('click', () => {
    setupDraft = null;
    redraw();
  });
  // In order: the agent, then the setup it runs on, then the repos, then back to work for a worker in error.
  const commit = async (): Promise<void> => {
    const picked = current();
    setupDraft = { agentId: agent.id, draft: picked, saving: true, error: null };
    sync();
    try {
      for (const step of saveSteps(saved, picked, agent.status)) {
        if (step === 'runner') await api.switchRunner(agent.id, picked.runner);
        else if (step === 'setup') await api.saveSetup(agent.id, picked.setup);
        else if (step === 'repos') {
          await api.setRepos(agent.id, {
            ...(picked.repos.primary !== saved.repos.primary ? { primary: picked.repos.primary } : {}),
            extra: picked.repos.extra,
          });
        } else await api.resume(agent.id);
      }
      if (setupDraft?.agentId === agent.id) setupDraft = null;
    } catch (err) {
      // What is picked stays, to try again.
      if (setupDraft?.agentId === agent.id) setupDraft = { ...setupDraft, saving: false, error: (err as Error).message };
    }
    redraw();
  };
  save.addEventListener('click', () => {
    const picked = current();
    const warning = picked.runner !== saved.runner ? switchRunnerWarning(agent, picked.runner) : null;
    if (!warning) {
      void commit();
      return;
    }
    showToast(warning, 'info', { label: `Switch to ${runnerLabel(picked.runner)}`, run: () => void commit(), cancel: () => save.focus() });
  });
  actions.addEventListener('click', (e) => e.stopPropagation());
}

const scrollAt = (body: HTMLElement): ScrollAt => ({ top: body.scrollTop, end: body.scrollHeight - body.clientHeight, at: performance.now() });

function render(store: Store, refs: Refs, asked: boolean): void {
  const agent = store.selectedAgent();
  if (!agent) {
    refs.panel.hidden = true;
    shownChat = null;
    drawnChat = null;
    return;
  }
  refs.panel.hidden = false;

  const { state } = store;
  const previous = state.previous.some((a) => a.id === agent.id);
  const fired = previous && agent.status !== 'done';
  refs.fireBtn.hidden = !canFireWorker(agent, previous);
  // A helper's work was its lead's to merge, so it is not brought back on its own.
  refs.rehireBtn.hidden = !previous || !!agent.helpingId;
  refs.newChatBtn.hidden = previous;
  refs.openIdeBtn.hidden = previous;
  refs.viewDiffBtn.hidden = previous;
  moveTo?.update(previous ? null : agent);
  // The ←/→ row goes with it, deliberately: they step through hired workers
  // only, and a previous worker's panel is closed or rehired from, not stepped on from.
  refs.foot.hidden = previous;
  $('aName').textContent = agent.name;
  $('aTicket').textContent = agent.builtInPam ? 'Built-in secretary · delegates work' : `${displayKey(agent.ticketKey)}: ${agent.ticketSummary}`;
  renderSetup(store, agent, previous);
  const place = $('aPlace');
  clear(place);
  for (const line of placeLines(agent)) {
    const row = el('span', 'sub place-line');
    row.append(el('span', 'place-label', `${line.label}:`), el('span', 'mono', line.text));
    place.appendChild(row);
  }
  refs.openIdeBtn.disabled = !agent.branch;
  refs.openIdeBtn.title = agent.branch ? 'Open in IDE' : 'No worktree yet';
  refs.viewDiffBtn.disabled = !agent.branch;
  refs.viewDiffBtn.title = agent.branch ? 'View diff' : 'No worktree yet';

  // The address comes from the board, so a ticket that has left it has none.
  // Ad-hoc and research jobs never find one there.
  const ticketUrl = state.tickets.find((t) => t.key === agent.ticketKey)?.url ?? null;
  refs.openTicketLink.hidden = !ticketUrl;
  if (ticketUrl) {
    refs.openTicketLink.href = ticketUrl;
    refs.openTicketLink.title = 'Open ticket';
  }

  const status = STATUS_LABELS[agent.status];
  const pill = $<HTMLElement>('aPill');
  // Say so plainly when the worktree predates the office, rather than showing
  // a plain 'Idle' that implies an agent ran there and stopped.
  const untouched = agent.adopted && !agent.chatId;
  pill.textContent = fired ? 'Fired' : previous && agent.status === 'done' ? 'Done' : untouched && agent.status === 'idle' ? 'Already underway' : status.label;
  // The colour goes in --st, which .pill paints with, so Manga can paint the pill its own way.
  pill.style.setProperty('--st', fired ? '#c8553d' : untouched && agent.status === 'idle' ? '#8a7fd0' : status.color);
  pill.dataset.status = agent.status;

  // Anything typed mid-turn is held until the turn ends, in either runner
  // mode, and the placeholder is the only thing that says so.
  const closing = isClosing(agent);
  refs.input.disabled = closing;
  refs.input.placeholder = closing
    ? `Marking ${agent.name} done…`
    : isRunning(agent) ? `Queue a note for ${agent.name}` : `Message ${agent.name}`;
  refs.fireBtn.disabled = closing;
  refs.newChatBtn.disabled = closing;
  refs.historyBtn.disabled = closing;
  syncSendButton(store, refs.input, refs.sendBtn);

  // With one worker there is nowhere to step to.
  refs.prevWorkerBtn.disabled = refs.nextWorkerBtn.disabled = store.spaceAgents().length < 2;
  const byDesk = store.spaceAgentsByDesk();
  for (const [btn, id, step] of [[refs.prevWorkerBtn, 'prevChat', -1], [refs.nextWorkerBtn, 'nextChat', 1]] as const) {
    const key = currentKey(id);
    btn.title = withKey(stepTitle(byDesk, agent.id, step), key);
    if (key) btn.setAttribute('aria-keyshortcuts', key);
    else btn.removeAttribute('aria-keyshortcuts');
  }

  // Only worth offering once there is something to go back to.
  refs.historyBtn.hidden = agent.conversations.length < 2;
  refs.historyBtn.setAttribute('aria-expanded', String(state.showHistory));

  if (prWatchTick !== null) {
    window.clearInterval(prWatchTick);
    prWatchTick = null;
  }
  clear(refs.prWatchBar);
  refs.prWatchBar.hidden = previous || !canWatchPr(agent);
  if (!refs.prWatchBar.hidden) refs.prWatchBar.appendChild(prWatchRow(store, agent));
  renderQueue(refs.queueBar, agent, previous);

  // Everything the chat below is drawn from. The plan's dropdowns read health,
  // which every ticket refresh replaces, so it counts only while a plan shows.
  const plan = !previous && !agent.builtInPam && !!agent.workPlan;
  const review = reviewActions(agent, state.agents, state.limits.reviewEnabled);
  const chat = [
    agent, previous, state.streaming.get(agent.id), state.lastError, state.showHistory, state.showApprovals, state.confirmFire,
    state.messageStyle, state.slack, plan && state.health, plan && state.autoApprove,
    review.endReviewerId, review.reviewerName, review.canRequest, review.canOpenPr, review.canPublish,
    agent.helpingId && state.agents.find((a) => a.id === agent.helpingId)?.name,
    ...store.messagesFor(agent.id),
  ];
  if (!asked && unchanged(drawnChat, chat)) return;
  drawnChat = chat;

  if (liveTick !== null) {
    window.clearInterval(liveTick);
    liveTick = null;
  }
  // A scroll made since the last render may not have fired its event yet.
  follow = scrolled(follow, scrollAt(refs.body));
  const scrollTop = refs.body.scrollTop;
  const focused = document.activeElement;
  // Drawn apart and swapped in whole. A chat left empty while it is drawn can
  // drop to the top, and putting it back pulls a trackpad still scrolling up back down.
  const next = el('div');

  if (state.lastError) {
    const box = el('div', 'error-box', state.lastError);
    next.appendChild(box);
  }

  if (state.showHistory || state.showApprovals) {
    shownChat = null;
    refs.newMsgsBtn.hidden = true;
    if (state.showHistory) renderHistory(store, next, agent);
    else renderApprovals(store, next, agent);
    refs.body.replaceChildren(...next.childNodes);
    return;
  }

  renderChat(store, next, agent, previous);
  refs.body.replaceChildren(...next.childNodes);

  const view: ChatView = {
    agentId: agent.id,
    messages: store.messagesFor(agent.id).length,
    streamed: state.streaming.get(agent.id)?.length ?? 0,
  };
  const scroll = chatScroll(shownChat, view, follow.following);
  if (scroll.stick) {
    refs.body.scrollTop = refs.body.scrollHeight;
    refs.newMsgsBtn.hidden = true;
  } else {
    // Put back only if the redraw moved it. Writing it lands where the chat was
    // a moment ago, behind a trackpad still scrolling up, and pulls it back down.
    if (refs.body.scrollTop !== scrollTop) refs.body.scrollTop = scrollTop;
    if (scroll.pill) refs.newMsgsBtn.hidden = false;
  }
  shownChat = view;

  // After the chat, not before it: the chat ends scrolled to the bottom, and a
  // confirm above it was scrolled straight out of sight. The permission box
  // sits at the bottom for the same reason — that is where you are looking.
  if (state.confirmFire) {
    renderFireConfirm(store, refs.body, agent);
    refs.body.scrollTop = refs.body.scrollHeight;
  }
  // The fire confirm pins the chat to the bottom too, so it follows from there.
  follow = drawn(follow, scrollAt(refs.body), scroll.stick || state.confirmFire);

  if (focused instanceof HTMLElement && focused !== document.activeElement && refs.body.contains(focused)) {
    focused.focus({ preventScroll: true });
  }
  // Last, once the chat has been scrolled where it goes: the highlight is drawn on the new bubbles and kept in view.
  readout?.restore();
}

/**
 * The worker's other conversations. Each one is a separate Cursor session, so
 * opening one carries it on from where it stopped rather than replaying it.
 */
function renderHistory(store: Store, body: HTMLElement, agent: Agent): void {
  body.appendChild(el('div', 'grants-head', `Conversations with ${agent.name}`));

  for (const conversation of agent.conversations) {
    const open = conversation.id === agent.conversationId;
    const row = el('button', `convo${open ? ' open' : ''}`);
    row.appendChild(el('span', 'convo-title', conversation.title || 'Nothing said yet'));
    row.appendChild(
      el(
        'span',
        'convo-meta',
        [
          open ? 'open now' : null,
          `${conversation.messageCount} message${conversation.messageCount === 1 ? '' : 's'}`,
          new Date(conversation.createdAt).toLocaleString(undefined, {
            month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
          }),
        ]
          .filter(Boolean)
          .join(' · '),
      ),
    );

    if (open || isClosing(agent)) {
      row.disabled = true;
    } else {
      row.addEventListener('click', async () => {
        row.disabled = true;
        try {
          await api.openConversation(agent.id, conversation.id);
          store.patch({ showHistory: false });
        } catch (err) {
          row.disabled = false;
          store.fail('worker', err);
        }
      });
    }
    body.appendChild(row);
  }
}

/**
 * Firing asks first when there is a worktree, because that is the part worth
 * a decision: it may hold the only copy of what the worker did.
 */
function renderFireConfirm(store: Store, body: HTMLElement, agent: Agent): void {
  const box = el('div', 'ask fire');
  box.appendChild(el('b', null, `Send ${agent.name} home?`));
  const lead = agent.helpingId ? store.state.agents.find((a) => a.id === agent.helpingId)?.name ?? null : null;
  box.appendChild(
    el(
      'div',
      'detail',
      agent.helpingId
        ? helperFireNote(agent, lead)
        : `The desk is freed and nothing is written back to the tracker or 8090 — ${displayKey(agent.ticketKey)} stays exactly as it is on the board. They stay on the Previous tab, and Rehire brings them back with their name, look, setup and chats. Commits that have not been pushed are never deleted, whichever you pick.`,
    ),
  );

  const actions = el('div', 'actions');
  const progress = fireRequests.progress(agent.id);

  if (progress) {
    const busy = el(
      'button',
      'btn small danger filled loading',
      progress.removeWorktree ? 'Firing and deleting…' : 'Firing…',
    );
    busy.disabled = true;
    busy.setAttribute('aria-busy', 'true');
    actions.appendChild(busy);
    box.appendChild(actions);
    body.appendChild(box);
    return;
  }

  // Ordered least to most destructive, so backing out is the first thing read
  // and is never sitting next to the button that deletes a worktree.
  const cancel = el('button', 'btn small', 'Keep them on');
  cancel.addEventListener('click', () => store.patch({ confirmFire: false }));
  actions.appendChild(cancel);

  // A helper's worktree goes the way the office decides (see helperFireNote), so it has one choice.
  if (agent.helpingId) {
    const fire = el('button', 'btn small danger filled', 'Fire');
    fire.addEventListener('click', () => void doFire(store, agent, false));
    actions.appendChild(fire);
    box.appendChild(actions);
    body.appendChild(box);
    return;
  }

  const keep = el('button', 'btn small', 'Fire, keep the worktree');
  keep.addEventListener('click', () => void doFire(store, agent, false));
  actions.appendChild(keep);

  // An adopted worktree was never the office's to delete, so it does not get
  // the offer.
  if (agent.repoPath && agent.branch && !agent.adopted) {
    const drop = el('button', 'btn small danger filled', 'Fire and delete it');
    drop.addEventListener('click', () => void doFire(store, agent, true));
    actions.appendChild(drop);
  }

  box.appendChild(actions);
  body.appendChild(box);
}

/**
 * What firing a helper does, which is not what firing a worker does: it
 * cannot be rehired, and a split helper's worktree goes unless it holds
 * uncommitted work, while its branch stays for its lead to merge.
 */
export function helperFireNote(agent: Pick<Agent, 'helperMode' | 'branch'>, lead: string | null): string {
  const who = lead ?? 'its lead';
  const tree = agent.helperMode === 'split'
    ? ` Its worktree is removed unless it has uncommitted work, and its branch ${agent.branch} stays for ${who} to merge.`
    : ` It reads ${who}'s worktree, which stays as it is.`;
  return `It stops helping ${who}, who carries on.${tree} A helper can't be rehired: ask ${who} to hire another.`;
}

async function doFire(store: Store, agent: Agent, removeWorktree: boolean): Promise<void> {
  const request = fireRequests.run(agent.id, removeWorktree, async () => {
    await api.fire(agent.id, removeWorktree);
  });
  if (!request) return;

  // Rebuild the confirmation immediately. Its replacement reads the request
  // above, so later server events keep showing the same progress state.
  store.patch({});
  try {
    await request;
    store.selectAgent(null);
  } catch (err) {
    // `request` clears its progress marker before this redraw, restoring all
    // confirmation choices alongside the existing error message.
    store.fail('worker', err);
  }
}

/** Cleared on every render, so at most one is ever running. */
let liveTick: number | null = null;
/** Keeps the PR watch line's "last checked" current between checks. Cleared on every render too. */
let prWatchTick: number | null = null;

function addReviewActions(store: Store, actions: HTMLElement, agent: Agent): void {
  const button = (label: string, run: () => Promise<unknown>): void => {
    const b = el('button', 'btn small', label);
    b.addEventListener('click', async () => {
      b.disabled = true;
      try {
        await run();
      } catch (err) {
        b.disabled = false;
        store.fail('worker', err);
      }
    });
    actions.appendChild(b);
  };

  const { endReviewerId, reviewerName, canRequest, canOpenPr, canPublish } = reviewActions(agent, store.state.agents, store.state.limits.reviewEnabled);
  if (reviewerName) actions.appendChild(el('span', 'reviewer-info', reviewerName));
  if (endReviewerId) button('End review', () => api.dismissReviewer(endReviewerId, 'dismissed'));
  if (canRequest) button('Request review', () => api.requestReview(agent.id));
  if (canOpenPr) button('Open the PR', () => api.openPr(agent.id));
  // Automated work the office publishes itself, saying first why its job stopped.
  if (canPublish) {
    actions.appendChild(el('p', 'job-hold', agent.jobHold ?? ''));
    button('Publish the PR', () => api.publishPr(agent.id));
  }
}

/**
 * Watch PR, on a worker with a PR of its own: a switch the user turns on to have
 * the PR checked for comments, conflicts and failed checks, and a line saying
 * how the checks are going. What a check finds reaches the chat as the
 * message the worker is sent.
 */
function prWatchRow(store: Store, agent: Agent): HTMLElement {
  const row = el('div', `pr-watch${agent.prWatch?.checking ? ' checking' : ''}${prWatchFailing(agent) ? ' failing' : ''}`);
  const label = el('label', 'pr-watch-label');
  const toggle = el('span', 'perk-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = !!agent.prWatch?.on;
  input.disabled = isClosing(agent);
  input.addEventListener('change', async () => {
    input.disabled = true;
    try {
      await api.setPrWatch(agent.id, input.checked);
    } catch (err) {
      input.checked = !input.checked;
      input.disabled = false;
      store.fail('worker', err);
    }
  });
  toggle.append(input, el('span', 'perk-slider'));
  label.append(toggle, el('span', 'pr-watch-name', 'Watch PR'));
  const line = el('span', 'pr-watch-line');
  row.append(label, line);

  const paint = (): void => {
    line.textContent = prWatchLine(agent, Date.now()) ?? 'Check it for comments, conflicts and failed checks';
  };
  paint();
  if (agent.prWatch?.on && !agent.prWatch.checking) prWatchTick = window.setInterval(paint, 15_000);
  return row;
}

/** The runs of page steps opened in the chat, by their first message, so a redraw keeps them open. */
const openPageRuns = new Set<number>();

/** A worker's steps in its page in Preview (issue #640), folded into one row. */
function pageStepsFold(key: number, steps: string[]): HTMLElement {
  const fold = el('details', 'page-steps');
  fold.open = openPageRuns.has(key);
  fold.addEventListener('toggle', () => (fold.open ? openPageRuns.add(key) : openPageRuns.delete(key)));
  fold.appendChild(el('summary', 'chip-tool', `Used the page: ${steps.length} step${steps.length === 1 ? '' : 's'}`));
  for (const step of steps) fold.appendChild(el('div', 'chip-tool', step));
  return fold;
}

/** Why Send now or Remove failed, by the waiting message, so a redraw keeps saying it. */
const queueProblems = new Map<number, string>();
/** What the waiting area was last drawn from, so a redraw for anything else leaves a click in flight alone. */
let drawnQueue = '';

/**
 * Messages typed mid-turn, just above the input, each as it will look in the
 * chat, which it joins only once it reaches the worker. None in a past
 * conversation, which is not the one they wait in.
 */
function renderQueue(bar: HTMLElement, agent: Agent, previous: boolean): void {
  const waiting = previous ? [] : agent.waitingMessages;
  const key = JSON.stringify([agent.id, waiting, agent.sessionLive, agent.canSteer]);
  if (key === drawnQueue) return;
  drawnQueue = key;
  clear(bar);
  bar.hidden = !waiting.length;
  for (const w of waiting) bar.appendChild(waitingRow(agent, w));
}

/**
 * One waiting message, with Remove, and Send now: Claude Code reads it in the
 * turn it is on; the others can only start on it once it stops. No Send now
 * while the worker is still waking: there is no turn to send it into or stop yet.
 */
function waitingRow(agent: Agent, w: WaitingMessage): HTMLElement {
  const row = el('div', 'queued');
  const msg = el('div', 'msg you');
  if (w.text) {
    const text = el('div');
    setRichText(text, w.text, { copyFencedCode: true, fileLinks: true });
    msg.appendChild(text);
  }
  if (w.attachments.length) msg.appendChild(renderAttachments(agent.id, w.attachments));

  const actions = el('div', 'send-now');
  const problem = el('span', 'send-now-problem', queueProblems.get(w.id) ?? '');
  problem.setAttribute('role', 'status');
  const act = (button: HTMLButtonElement, run: () => Promise<unknown>) => {
    button.type = 'button';
    button.addEventListener('click', async () => {
      for (const b of actions.querySelectorAll('button')) b.disabled = true;
      queueProblems.delete(w.id);
      problem.textContent = '';
      try {
        await run();
      } catch (err) {
        problem.textContent = (err as Error).message;
        queueProblems.set(w.id, problem.textContent);
        for (const b of actions.querySelectorAll('button')) b.disabled = false;
      }
    });
    return button;
  };
  actions.append(problem, act(el('button', 'btn small ghost', 'Remove'), () => api.removeQueued(agent.id, w.id)));
  if (agent.sessionLive) {
    const now = act(el('button', 'btn small', agent.canSteer ? 'Send now' : 'Stop and send'), () => api.sendQueued(agent.id, w.id));
    now.title = agent.canSteer
      ? `${agent.name} reads it without stopping what it is doing`
      : `${agent.name} can't read messages mid-turn, so this stops the turn and sends it`;
    actions.append(now);
  }
  row.append(msg, actions);
  return row;
}

function renderChat(store: Store, body: HTMLElement, agent: Agent, previous = false): void {
  const messages = store.messagesFor(agent.id);
  if (previous && !messages.length) {
    const waiting = agent.conversations.some((c) => c.id === agent.conversationId && c.messageCount > 0);
    if (waiting) body.appendChild(el('div', 'empty', 'Opening the chat…'));
  }

  // A divider with the time over the first message, every message you send and
  // wherever the chat picks up after a pause, but not inside the agent's reply.
  const shown = (m: Message): boolean => m.role !== 'brief' || isHandoffNote(m);
  const stamps = stamped(messages, shown);
  const now = new Date();
  const reportsShown = new Set<string>();
  const runs = pageRuns(messages.filter(shown));
  const folded = new Set([...runs.values()].flatMap((run) => [...run.members].slice(1)));
  messages.forEach((m) => {
    // A bug report in the ticket shows where the hidden brief would be; one the user sent, under their message.
    const reports = m.role === 'brief' || m.role === 'you' ? reportCards(m.text, reportsShown) : null;
    if (!shown(m) || folded.has(m)) {
      if (reports) body.appendChild(reports);
      return;
    }
    if (stamps.has(m)) body.appendChild(el('div', 'chat-stamp', chatStamp(m.createdAt, now)));
    const run = runs.get(m);
    if (run) {
      body.appendChild(pageStepsFold(m.id, run.steps));
      return;
    }
    if (isHandoffNote(m)) {
      body.appendChild(handoffFold(m.text));
      return;
    }
    if (m.role === 'output') {
      // Terminal output, so the line breaks are the content and it is left as
      // plain text — backticks in a stack trace are not markdown.
      const out = el('pre', 'out');
      setLinkedText(out, m.text);
      if (store.plain()) {
        // In Plain mode what a command printed is there if wanted, folded away.
        const fold = el('details', 'out-fold');
        fold.appendChild(el('summary', null, 'Show what it printed'));
        fold.appendChild(out);
        body.appendChild(fold);
      } else {
        body.appendChild(out);
      }
      return;
    }
    if (m.role === 'tool') {
      const chip = el('div', 'chip-tool');
      const plainWords = store.plain() ? m.plain : undefined;
      if (plainWords) {
        // Plain words, with the exact command one click away.
        chip.classList.add('plain');
        chip.title = 'Click to see the exact command';
        setRichText(chip, plainWords);
        chip.addEventListener('click', () => setRichText(chip, chip.classList.toggle('raw') ? m.text : plainWords));
      } else {
        setRichText(chip, m.text);
      }
      body.appendChild(chip);
      return;
    }
    if (m.receipt) {
      body.appendChild(receiptCard(store, agent, m as Message & { receipt: NonNullable<Message['receipt']> }));
      return;
    }
    if (m.ticket) {
      body.appendChild(ticketCard(m as Message & { ticket: NonNullable<Message['ticket']> }));
      return;
    }
    if (m.feedback) {
      body.appendChild(feedbackCard(m as Message & { feedback: NonNullable<Message['feedback']> }));
      return;
    }
    if (m.attachments?.length) {
      body.appendChild(messageBubble(m));
      if (reports) body.appendChild(reports);
      return;
    }
    const msg = el('div', `msg ${m.role}`);
    setRichText(msg, m.text, { copyFencedCode: true, fileLinks: true });
    withReadout(msg, m);
    body.appendChild(msg);
    if (reports) body.appendChild(reports);
  });

  const partial = store.state.streaming.get(agent.id);
  if (partial) {
    const streaming = el('div', 'msg agent streaming');
    setRichText(streaming, partial, { copyFencedCode: true, fileLinks: true });
    body.appendChild(streaming);
  }

  // One line, and above everything live. The full list used to sit at the
  // bottom of the chat, and once it had grown to nine entries it filled the
  // panel and pushed the running command out of sight — which looked exactly
  // like a worker that had hung.
  if (!previous && agent.grants.length) {
    const n = agent.grants.length;
    const summary = el(
      'button',
      'grants-summary',
      `Workers no longer ask about ${n} thing${n > 1 ? 's' : ''}`,
    );
    summary.type = 'button';
    summary.title = 'Review what you have let workers stop asking about';
    summary.addEventListener('click', () => store.patch({ showApprovals: true }));
    body.appendChild(summary);
  }

  // This worker's own, until it leaves or the office restarts.
  const session = agent.sessionGrants ?? [];
  if (!previous && session.length) {
    const line = el('div', 'session-grants', `Allowed this session: ${session.join(', ')} · `);
    const clear = el('button', 'link-button', 'Clear');
    clear.type = 'button';
    clear.title = `Ask about these again before ${agent.name} runs them`;
    clear.addEventListener('click', () => void api.clearSessionGrants(agent.id).catch((err) => store.fail('worker', err)));
    line.appendChild(clear);
    body.appendChild(line);
  }

  // What it is doing right now. Tool chips say what it has already done, and
  // between a tool finishing and the next one starting the panel would
  // otherwise sit there looking like nothing was happening.
  const settingUp = agent.status === 'starting' && !!agent.workPlan;
  if (!previous && isMidTurn(agent.status) && !settingUp) {
    // Nothing comes back from the CLI while a command runs, and nothing comes
    // back while the model is thinking either, so a counter that is visibly
    // moving is the whole of the evidence that the worker is alive. Only this
    // one node is rewritten each second; re-rendering would fight the scroll.
    //
    // A running tool is timed from when it started, because that is the
    // question then — how long has this been going. With no tool running the
    // clock is time since anything at all was heard, which is the question
    // the rest of the time: whether this is still happening.

    const live = el('div', 'chip-tool live');
    const label = el('span', 'live-label');
    setRichText(label, store.bubbleOf(agent) || 'Working');
    live.appendChild(label);

    const clock = el('span', 'ticking');
    live.appendChild(clock);
    body.appendChild(live);

    // Working throughout, with how long the turn has run kept apart from how
    // long since anything was heard.
    const meta = el('div', 'live-meta');
    body.appendChild(meta);

    // Agents it sent off, one line each, with what is known of each. The CLI
    // may say nothing while they run, so this is the only sign of them.
    const helpers = agent.backgroundAgents ?? [];
    if (helpers.length) label.textContent = helperHeading(agent);
    const helperClocks: Array<{ clock: HTMLElement; since: number }> = [];
    if (helpers.length) {
      const list = el('ul', 'helper-list');
      list.setAttribute('aria-label', helperHeading(agent));
      for (const h of helpers) {
        const row = el('li');
        const what = el('span', 'helper-what');
        what.append(el('b', '', h.name));
        if (h.task && h.task !== h.name) what.append(` ${h.task}`);
        row.appendChild(what);
        if (helperRunning(h)) {
          const ticking = el('span', 'ticking');
          ticking.title = 'Running for';
          row.appendChild(ticking);
          helperClocks.push({ clock: ticking, since: new Date(h.since).getTime() });
        } else {
          // Said in words, not left to a colour.
          row.classList.add('unknown');
          row.appendChild(el('span', 'helper-state', 'Status unknown'));
        }
        list.appendChild(row);
      }
      body.appendChild(list);
    }

    // Commands the office found running behind the silence, listed apart
    // from the agents. A command sent to the background reports as done and
    // the CLI may then say nothing, so this is the only sign of it.
    const commands = agent.backgroundCommands ?? [];
    if (commands.length) {
      const heading = commandsRunning(commands.length);
      if (!helpers.length) label.textContent = heading;
      else body.appendChild(el('div', 'helper-head', heading));
      const list = el('ul', 'helper-list');
      list.setAttribute('aria-label', heading);
      for (const c of commands) {
        const row = el('li');
        const what = el('span', 'helper-what mono', c.command);
        what.title = c.command;
        const ticking = el('span', 'ticking');
        row.append(what, ticking);
        list.appendChild(row);
        helperClocks.push({ clock: ticking, since: new Date(c.since).getTime() });
      }
      body.appendChild(list);
    }

    // What it is thinking, the latest of it. Thinking can go on for minutes
    // with the bubble saying the same thing throughout.
    if (agent.thought && !helpers.length) {
      const thought = el('div', 'live-thought', agent.thought);
      thought.title = 'What it is thinking';
      body.appendChild(thought);
    }

    // Why the wait may be silent, said straight away.
    const why = helpers.length ? helperNote(agent) : commands.length ? commandNote(agent) : null;
    if (why) body.appendChild(el('div', 'quiet-note', why));

    // With nothing known to be running, a silence of a while is said in
    // words. It is never called a failure: the worker stays Working, and
    // anything heard from it clears this.
    const note = el('div', 'quiet-note');
    const quietHead = el('b', 'quiet-head', QUIET_HEADING);
    const noteText = el('span');
    note.append(quietHead, noteText);
    body.appendChild(note);

    // Stop and retry only once the office's checks find its CLI gone or not
    // answering. A silence on its own proves nothing: a long command or a
    // long think says nothing either. Drawn again when that changes.
    let stuckText: HTMLElement | null = null;
    if (agent.looksStuck) {
      const stuck = el('div', 'quiet-note');
      stuckText = el('span', 'stuck-line');
      const controls = recoveryControls(agent, {
        stopAndRetry: (id, runId) => api.stopAndRetry(id, runId),
        confirm: (warning) => confirmDialog({ title: `Stop and retry ${agent.name}?`, lines: [warning], confirm: 'Stop and retry', danger: true }),
        onError: (message) => store.fail('worker', message),
      });
      stuck.append(stuckText, controls.node);
      body.appendChild(stuck);
    }

    const paint = (): void => {
      const now = Date.now();
      // Read each time: a sign of life that changes nothing is not re-rendered.
      const heardAt = store.state.heardAt.get(agent.id);
      const { since, stalled } = liveClock(agent, heardAt, now);
      clock.textContent = elapsed(since, now);
      meta.textContent = runLine(agent, heardAt, now);
      for (const h of helperClocks) h.clock.textContent = elapsed(h.since, now);
      live.classList.toggle('quiet', stalled);
      note.hidden = !stalled;
      noteText.textContent = stalled ? `${QUIET_NOTE} ${lastUpdate(heardAt ?? now, now)}.` : '';
      if (stuckText) stuckText.textContent = stuckLine(agent, now) ?? '';
    };

    paint();
    liveTick = window.setInterval(paint, 1000);
  }

  const permission = agent.pendingPermission;
  if (permission) {
    const box = el('div', 'ask');
    const what = el('b');
    // In Plain mode the request is said in plain words, and the exact command
    // stays right under it: what is being approved is never hidden.
    const plainWords = store.plain() ? permission.plain : undefined;
    setRichText(what, plainWords ?? permission.title);
    box.appendChild(what);
    if (plainWords) {
      const exact = el('div', 'exact');
      exact.appendChild(el('span', 'setup-label', 'Exactly'));
      const cmd = el('span');
      setRichText(cmd, permission.title);
      exact.appendChild(cmd);
      box.appendChild(exact);
    }
    if (permission.detail) {
      const detail = el('div', 'detail');
      setLinkedText(detail, permission.detail);
      box.appendChild(detail);
    }

    const answer = async (allow: boolean, scope: 'once' | 'session' | 'always') => {
      // Your answer goes into the chat as yours, and the reply follows it.
      follow = { ...follow, following: true };
      try {
        await api.permission(agent.id, permission.id, allow, scope);
        markSeen('answer');
      } catch (err) {
        store.fail('worker', err);
      }
    };

    const actions = el('div', 'actions');
    for (const option of permission.options) {
      const btn = el('button', `btn small${option.kind === 'allow' ? ' primary' : ''}`, option.label);
      btn.addEventListener('click', () => void answer(option.kind === 'allow', 'once'));
      actions.appendChild(btn);
    }

    // Offered only when the request carries a rule. A push, an install, a
    // network call or anything reaching outside the worktree arrives without
    // one, so there is deliberately no way to stop being asked about those.
    if (permission.rule) {
      const always = el('button', 'btn small', `Always allow ${permission.rule.label}`);
      always.addEventListener('click', () => void answer(true, 'always'));
      actions.appendChild(always);
    }

    // Wider than Always allow, so it names what it covers when there is no
    // Always allow beside it to say so. Gone for whatever has to be asked
    // about every time: a delete, sudo, a way out of the worktree.
    if (permission.sessionRule) {
      const label = permission.rule ? 'Yes, this session' : `Yes, this session: ${permission.sessionRule.label}`;
      const forSession = el('button', 'btn small', label);
      forSession.title = `Until ${agent.name} leaves or the office restarts. Other workers still ask.`;
      forSession.addEventListener('click', () => void answer(true, 'session'));
      actions.appendChild(forSession);
    }

    box.appendChild(actions);
    body.appendChild(box);
  }

  if (agent.pendingQuestion) body.appendChild(questionCard(store, agent.id, agent.pendingQuestion));
  if (!previous && agent.repoSwitch) body.appendChild(repoSwitchCard(store, agent, agent.repoSwitch));
  if (agent.missingSecrets?.length) body.appendChild(secretBox(store, agent));

  const suggestions = suggestionsFor(agent, previous);
  if (suggestions.length) {
    const row = el('div', 'suggestions');
    for (const label of suggestions) {
      const btn = el('button', 'btn small suggestion', label);
      btn.type = 'button';
      btn.disabled = suggesting.has(agent.id);
      btn.addEventListener('click', async () => {
        suggesting.add(agent.id);
        follow = { ...follow, following: true };
        store.patch({});
        try {
          await api.send(agent.id, label);
        } catch (err) {
          store.fail('message', err);
        } finally {
          suggesting.delete(agent.id);
          store.patch({});
        }
      });
      row.appendChild(btn);
    }
    body.appendChild(row);
  }

  planPicked = planPickState(planPicked, agent, agentMenu(agent, store.state.health));
  if (!previous && !agent.builtInPam && agent.workPlan) {
    const box = el('div', 'ask');
    box.appendChild(el('b', null, `${agent.name} wants to start work`));
    // The plan is the agent's prose, so it reads as formatted text; a
    // permission's detail below stays monospace, since that is a command.
    const plan = el('div', 'detail plan');
    setRichText(plan, agent.workPlan);
    box.appendChild(plan);
    const picker = planPicker(store, agent);
    if (picker) box.appendChild(picker.node);
    box.appendChild(el('span', 'sub', startWorkNote(agent)));
    const buttons = el('div', 'actions');
    const start = el('button', 'btn small primary', 'Start work');
    const notYet = el('button', 'btn small', 'Not yet');
    const loading = () => {
      start.disabled = true;
      start.classList.add('loading');
      start.textContent = 'Setting up the worktree';
      notYet.hidden = true;
    };
    const decide = async (approve: boolean, btn: HTMLButtonElement) => {
      if (approve) loading();
      else btn.disabled = true;
      try {
        await api.startWork(agent.id, approve, approve ? picker?.setup() : undefined);
        markSeen('answer');
      } catch (err) {
        start.disabled = notYet.disabled = false;
        start.classList.remove('loading');
        start.textContent = 'Start work';
        notYet.hidden = false;
        store.fail('ticket_start', err);
      }
    };
    start.addEventListener('click', () => void decide(true, start));
    notYet.addEventListener('click', () => void decide(false, notYet));
    if (settingUp) loading();
    buttons.append(start, notYet);
    box.appendChild(buttons);
    body.appendChild(box);
  }

  const actions = el('div', 'actions');

  if (offersMarkDone(agent)) {
    const done = el('button', 'btn small primary', isClosing(agent) ? 'Marking done…' : 'Mark done');
    done.addEventListener('click', async () => {
      markingDone.add(agent.id);
      store.patch({});
      try {
        await api.done(agent.id);
        markingDone.delete(agent.id);
      } catch (err) {
        markingDone.delete(agent.id);
        store.fail('worker', err);
      }
    });
    actions.appendChild(done);
  }

  // Post in Slack (issue #574), to tell a channel about the work: beside Mark done, when a linked workspace covers the repo.
  if (!previous && offersSlackPost(agent, store.state.slack)) {
    const post = el('button', 'btn small', slackPostOpen(agent.id) ? 'Cancel post' : 'Post in Slack');
    post.addEventListener('click', () => {
      toggleSlackPost(agent.id);
      store.patch({});
    });
    actions.appendChild(post);
  } else if (slackPostOpen(agent.id)) dropSlackPost(agent.id);

  const prUrl = viewPrUrl(agent);
  if (prUrl) {
    const link = el('a', 'btn small', 'View PR');
    (link as HTMLAnchorElement).href = prUrl;
    (link as HTMLAnchorElement).target = '_blank';
    (link as HTMLAnchorElement).rel = 'noreferrer';
    actions.appendChild(link);
  }

  if (!previous && !agent.builtInPam) addReviewActions(store, actions, agent);

  const resumable = !previous && !agent.builtInPam && agent.status === 'idle' && !agent.sessionLive && (agent.chatId !== null || agent.adopted || !!agent.needsBrief);
  if (!previous && (agent.status === 'error' || resumable)) {
    // An adopted worker has never been briefed, so "Resume" would undersell
    // what the button does: it hands the ticket to an agent for the first time.
    const label = agent.status === 'error'
      ? 'Retry'
      : agent.adopted && !agent.chatId
        ? 'Pick this up'
        : 'Resume';
    const retry = el('button', `btn small${agent.adopted && !agent.chatId ? ' primary' : ''}`, label);
    retry.addEventListener('click', async () => {
      retry.disabled = true;
      try {
        await api.resume(agent.id);
      } catch (err) {
        store.fail('worker', err);
      } finally {
        retry.disabled = false;
      }
    });
    actions.appendChild(retry);

    // Show action buttons based on the error type
    if (agent.status === 'error' && agent.errorAction) {
      const actionBtn = errorActionButton(store, agent);
      if (actionBtn) actions.appendChild(actionBtn);
    }
  }

  if (isClosing(agent)) for (const b of actions.querySelectorAll('button')) b.disabled = true;
  if (actions.childElementCount) body.appendChild(actions);

  if (!previous && slackPostOpen(agent.id)) {
    body.appendChild(
      slackPostBox(agent, {
        draft: (id) => api.slackPostDraft(id),
        send: (id, channel) => api.slackPost(id, channel),
        files: (id, attachments) => renderAttachments(id, attachments),
        redraw: () => store.patch({}),
      }),
    );
  }

  if (agent.lastError) body.appendChild(errorBox(store, agent));
}

/**
 * What workers no longer ask about, as a view of its own. The list is the
 * office's, so it is the same from every worker's panel.
 *
 * Still one click from the chat, because a standing approval the user has
 * forgotten giving is the whole risk of having them at all — but not in the
 * chat, where a list that only grows competes with what is happening now.
 */
function renderApprovals(store: Store, body: HTMLElement, agent: Agent): void {
  const back = el('button', 'btn small', 'Back to the chat');
  back.addEventListener('click', () => store.patch({ showApprovals: false }));
  body.appendChild(back);

  const box = el('div', 'grants');
  box.appendChild(el('div', 'grants-head', 'Workers no longer ask about'));

  for (const grant of agent.grants) {
    const row = el('div', 'grant');
    row.appendChild(el('span', 'grant-label', grant.label));

    const undo = el('button', 'grant-undo', 'Ask again');
    undo.title = `Have every worker ask before ${grant.label} again`;
    undo.addEventListener('click', async () => {
      undo.disabled = true;
      try {
        await api.revokeGrant(agent.id, grant.id);
      } catch (err) {
        undo.disabled = false;
        store.fail('worker', err);
      }
    });
    row.appendChild(undo);
    box.appendChild(row);
  }

  body.appendChild(box);
}

let shownQuestion: { id: string; box: HTMLElement } | null = null;

let planPicked: PlanPickState | null = null;

function planPicker(store: Store, agent: Agent): { node: HTMLElement; setup: () => Partial<WorkerSetup> } | null {
  const menu = agentMenu(agent, store.state.health);
  if (!planPicked) return null;
  const picked = planPicked.setup;
  const hasModels = menu.models.some((m) => m.value);
  const node = el('div', 'plan-setup');
  const rows: Array<() => void> = [];
  const row = (head: string, choices: readonly SetupChoice[], key: keyof WorkerSetup): void => {
    const item = el('div', 'question-item');
    item.appendChild(el('span', 'question-head', head));
    const list = el('div', 'question-options pills');
    const buttons: Array<[string, HTMLButtonElement]> = [];
    for (const choice of choices) {
      if (!choice.value) continue;
      const value = choice.value;
      const btn = el('button', 'question-option');
      btn.type = 'button';
      if (choice.hint) btn.title = choice.hint;
      btn.appendChild(el('span', 'question-label', choice.label));
      if (agent.workSetup?.[key] === value) btn.appendChild(el('span', 'question-desc', 'Recommended'));
      btn.addEventListener('click', () => {
        Object.assign(picked, { [key]: value });
        for (const sync of rows) sync();
      });
      buttons.push([value, btn]);
      list.appendChild(btn);
    }
    rows.push(() => {
      const noEffort = key === 'effort' && !!picked.model && NO_EFFORT_MODELS.has(picked.model);
      for (const [value, btn] of buttons) {
        btn.setAttribute('aria-pressed', String(!noEffort && picked[key] === value));
        btn.disabled = noEffort;
      }
    });
    item.appendChild(list);
    node.appendChild(item);
  };
  if (hasModels) row('Model', menu.models, 'model');
  if (hasModels && menu.efforts.some((e) => e.value)) row('Effort', menu.efforts, 'effort');
  // Auto mode overrides every level, so there is none to pick; the worker keeps its own.
  const levels = !store.state.autoApprove;
  if (levels) row('Permission', PERMISSION_LEVELS, 'permission');
  for (const sync of rows) sync();
  const setup = (): Partial<WorkerSetup> => ({
    ...(levels ? { permission: picked.permission } : {}),
    ...(hasModels ? { model: picked.model, effort: picked.model && NO_EFFORT_MODELS.has(picked.model) ? null : picked.effort } : {}),
  });
  return { node, setup };
}

/** What Start work does, in the repo the plan's `REPO:` line picked when it picked another. */
export function startWorkNote(agent: Pick<Agent, 'repoPath' | 'extraRepos' | 'baseBranch' | 'workSetup'>): string {
  const picked = agent.workSetup?.repo;
  if (picked) {
    return `Start work creates a worktree in ${repoName(picked)}, the repo the plan picked, rather than ${repoName(agent.repoPath ?? '')}, on a new branch off its base branch.`;
  }
  const where = agent.repoPath && agent.extraRepos?.length ? ` in ${repoName(agent.repoPath)}` : '';
  return `Start work creates a worktree${where} on a new branch off ${agent.baseBranch ?? 'the base branch'}.`;
}

/** A worker's ask to move its worktree to another of its repos, with Approve and Decline. */
function repoSwitchCard(store: Store, agent: Agent, ask: RepoSwitch): HTMLElement {
  const box = el('div', 'ask');
  box.appendChild(el('b', null, `${agent.name} wants to move its work to ${repoName(ask.repo)}`));
  if (ask.reason) box.appendChild(el('div', 'detail plan', ask.reason));
  box.appendChild(el('span', 'sub', `Approve removes its worktree and branch in ${repoName(agent.repoPath ?? '')} and makes new ones in ${repoName(ask.repo)}. It only goes through while the worktree has no changes and no commits of its own.`));
  const buttons = el('div', 'actions');
  const approve = el('button', 'btn small primary', 'Approve');
  const decline = el('button', 'btn small', 'Decline');
  const decide = async (yes: boolean) => {
    approve.disabled = decline.disabled = true;
    if (yes) {
      approve.classList.add('loading');
      approve.textContent = `Moving to ${repoName(ask.repo)}`;
    }
    try {
      await api.answerRepoSwitch(agent.id, yes, ask.repo);
    } catch (err) {
      approve.disabled = decline.disabled = false;
      approve.classList.remove('loading');
      approve.textContent = 'Approve';
      store.fail('worker', err);
    }
  };
  approve.addEventListener('click', () => void decide(true));
  decline.addEventListener('click', () => void decide(false));
  buttons.append(approve, decline);
  box.appendChild(buttons);
  return box;
}

function questionCard(store: Store, agentId: string, request: QuestionRequest): HTMLElement {
  if (shownQuestion?.id === request.id) return shownQuestion.box;

  const box = el('div', 'ask question');
  const title = el('b');
  setRichText(title, request.title);
  box.appendChild(title);

  const picks = new Map(request.questions.map((q) => [q.key, new Set<string>()]));
  const others = new Map<string, HTMLInputElement>();
  const oneClick = request.questions.length === 1 && !request.questions[0]!.multiple;
  const submit = el('button', 'btn small primary', 'Submit');
  const skip = el('button', 'btn small', 'Skip');

  const answers = (): QuestionAnswers =>
    Object.fromEntries(
      request.questions.map((q) => {
        const other = others.get(q.key)?.value.trim();
        return [q.key, { picks: [...(picks.get(q.key) ?? [])], ...(other ? { other } : {}) }];
      }),
    );
  const answered = () => Object.values(answers()).some((a) => a.picks.length > 0 || !!a.other);
  const sync = () => {
    submit.disabled = !answered();
  };
  const controls = () => box.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input');
  const send = async (value: QuestionAnswers | null) => {
    for (const c of controls()) c.disabled = true;
    // Your answer goes into the chat as yours, and the reply follows it.
    follow = { ...follow, following: true };
    try {
      await api.question(agentId, request.id, value);
      markSeen('answer');
    } catch (err) {
      for (const c of controls()) c.disabled = false;
      sync();
      store.fail('worker', err);
    }
  };

  for (const q of request.questions) {
    const item = el('div', 'question-item');
    if (q.header) {
      const head = el('span', 'question-head');
      setLinkedText(head, q.header);
      item.appendChild(head);
    }
    if (q.text) {
      const text = el('div', 'question-text');
      setRichText(text, q.text);
      item.appendChild(text);
    }
    const chosen = picks.get(q.key)!;
    const list = el('div', 'question-options');
    const buttons: Array<[string, HTMLButtonElement]> = [];
    for (const option of q.options) {
      const btn = el('button', 'question-option');
      btn.type = 'button';
      btn.setAttribute('aria-pressed', 'false');
      // Agents write options in markdown, so code and bold show as they do in the chat.
      const label = el('span', 'question-label');
      setRichText(label, option.label);
      btn.appendChild(label);
      if (option.description) {
        const description = el('span', 'question-desc');
        setRichText(description, option.description);
        btn.appendChild(description);
      }
      btn.addEventListener('click', () => {
        if (!q.multiple) chosen.clear();
        if (q.multiple && chosen.has(option.value)) chosen.delete(option.value);
        else chosen.add(option.value);
        for (const [value, b] of buttons) b.setAttribute('aria-pressed', String(chosen.has(value)));
        if (oneClick) void send(answers());
        else sync();
      });
      buttons.push([option.value, btn]);
      list.appendChild(btn);
    }
    item.appendChild(list);
    if (q.otherKey) {
      const other = el('input', 'ask-input question-other');
      other.placeholder = q.multiple ? 'Add something else' : 'Or type your own answer';
      other.addEventListener('input', sync);
      other.addEventListener('keydown', (e) => {
        if (e.key !== 'Enter' || e.isComposing || !answered()) return;
        e.preventDefault();
        void send(answers());
      });
      others.set(q.key, other);
      item.appendChild(other);
    }
    box.appendChild(item);
  }

  submit.addEventListener('click', () => void send(answers()));
  skip.addEventListener('click', () => void send(null));
  sync();
  const actions = el('div', 'actions');
  actions.append(submit, skip);
  box.appendChild(actions);

  shownQuestion = { id: request.id, box };
  return box;
}

/**
 * Creates an action button based on the error type.
 * "Switch model" for quota/model errors, nothing for errors that just need a retry.
 */
function errorActionButton(store: Store, agent: Agent): HTMLElement | null {
  const action = agent.errorAction;
  if (!action) return null;

  // Actions that should show a button alongside Retry
  const buttonActions: Partial<Record<ErrorAction, { label: string; title: string }>> = {
    switch_model: {
      label: 'Switch model',
      title: 'Try a different model that may have available credits',
    },
    switch_runner: {
      label: 'Switch runner',
      title: 'Try a different coding agent runner',
    },
  };

  const config = buttonActions[action];
  if (!config) return null;

  const btn = el('button', 'btn small', config.label);
  btn.title = config.title;
  btn.addEventListener('click', () => {
    // Open the Workers panel where the model/runner can be changed
    store.patch({ workersOpen: true });
  });
  return btn;
}

/**
 * Renders an error box with the error message and any helpful context.
 */
function errorBox(store: Store, agent: Agent): HTMLElement {
  const box = el('div', 'error-box');

  // Error message
  const message = el('div', 'error-message', agent.lastError ?? 'An error occurred');
  box.appendChild(message);

  // Helpful hint based on error type
  const hints: Partial<Record<ErrorAction, string>> = {
    switch_model: 'Try switching to a different model in the Workers panel.',
    switch_runner: 'Try switching to a different runner with the sliders button above, or in the Workers panel.',
    sign_in: 'Check your sign-in status in the terminal.',
    wait: 'The service is temporarily rate-limited. Wait a moment and retry.',
    install: 'Make sure the CLI is installed and on your PATH.',
  };

  const hint = agent.errorAction ? hints[agent.errorAction] : null;
  if (hint) {
    const hintEl = el('div', 'error-hint', hint);
    box.appendChild(hintEl);
  }

  return box;
}
