import { api, connect } from './net/client.js';
import { Store, loadClassicStyle, loadRoom, loadView, userOfficeId } from './state/store.js';
import { sendLatest } from './net/latest.js';
import { markColour, pageColour } from './state/colour.js';
import { mountOffice } from './scene/office.js';
import { mountHud } from './ui/hud.js';
import { mountTicketPanel } from './ui/tickets.js';
import { mountToasts, onErrorToast } from './ui/toasts.js';
import { mountTooltips } from './ui/tooltip.js';
import { mountWorkerPanel } from './ui/worker.js';
import { mountDiffPanel } from './ui/diff.js';
import { mountContextMenu } from './ui/context-menu.js';
import { escapePicking, mountPreviewPanel } from './ui/preview.js';
import { mountTerminalPanel } from './ui/terminal.js';
import { mountSettings } from './ui/settings.js';
import { mountIdeasPanel } from './ui/ideas.js';
import { mountWorkersPanel } from './ui/workers.js';
import { mountGoalsPanel } from './ui/goals.js';
import { mountSound } from './ui/sound.js';
import { mountRanks } from './ui/ranks.js';
import { checkForUpdateBeforeSignIn, mountUpdate } from './ui/update.js';
import { mountViews } from './ui/cards.js';
import { mountHomeWidth, mountSideWidth } from './ui/classic.js';
import { mountSidePane } from './ui/side-pane.js';
import { mountToolsPane } from './ui/tools-pane.js';
import { CLOSES, mountPanelStack, topPanel } from './ui/panel-stack.js';
import { mountHome } from './ui/home.js';
import { mountOnboarding } from './ui/onboarding.js';
import { requireSignIn, sendRemoteSession, getInboxMessages, getInboxUnreadCount, markMessageRead, deleteInboxMessage, getSharePreview, downloadShare, blockSender } from './ui/auth.js';
import { connectedSources, sourceStatus, ticketBucket, type SharePackageData, type Persona, type TrackingChoice, type ClassicStyle as PhoneStyle } from '@shared';
import { mountQuitConfirm } from './ui/quit.js';
import { noteProgress, recordTracking, reportErrorShown, startTracking, watchUiCrashes, type LaunchSnapshot } from './ui/tracking.js';
import { mountMessages } from './ui/messages.js';
import { mountLibrary } from './ui/library.js';
import { mountStandup } from './ui/standup.js';
import { mountRemoteApproval } from './ui/remote-approval.js';
import { mountPhoneDot } from './ui/remote-dot.js';
import { mountSteppingAway } from './ui/stepping-away.js';
import { mountSeasonIcon } from './state/season.js';
import { mountMemoryPanel } from './ui/memory.js';
import { mountMemoryIndicator } from './ui/memory-indicator.js';
import { mountWorkerUsage } from './ui/worker-usage.js';
import { mountOffices } from './ui/offices.js';
import { mountReportLinks } from './ui/bug-report-chips.js';
import { officeManifest } from './state/offices.js';
import { focusedElement, mountShortcuts } from './ui/shortcuts.js';
import { mountSpaces } from './ui/spaces.js';

const startup = {
  set(progress: number, status: string): void {
    document.getElementById('startupBar')?.style.setProperty('width', `${progress}%`);
    const label = document.getElementById('startupStatus');
    if (label) label.textContent = status;
    const percent = document.getElementById('startupPercent');
    if (percent) percent.textContent = `${progress}%`;
  },
  done(): void {
    this.set(100, 'Ready');
    document.getElementById('startup')?.classList.add('done');
  },
};

// index.html has marked the page before its first paint, from the room and view kept. From here it follows what is picked.
markColour(pageColour({ room: loadRoom(), view: loadView(), classicStyle: loadClassicStyle() }));

// The screen an uncaught error happened on; it says startup until the office is built.
let screen: () => TrackingChoice = () => 'startup';
watchUiCrashes(() => screen());

startup.set(12, 'Starting the office…');
mountUpdate();
// The app's icon goes on with the season straight away, signed in or not (it needs nothing from the server).
mountSeasonIcon();
startup.set(24, 'Checking for updates…');
await checkForUpdateBeforeSignIn();
startup.set(36, 'Checking sign-in…');
await requireSignIn();
startup.set(48, 'Building the office…');

const store = new Store();
// Black and white comes with the Manga room, and leaves with it, the moment another is picked.
// The Classic view's Dark and Light styles bring their own colours while it is on screen.
let colour = pageColour(store.state);
store.subscribe((state) => {
  if (pageColour(state) === colour) return;
  colour = pageColour(state);
  markColour(colour);
});
screen = () => {
  const s = store.state;
  if (s.settingsOpen) return 'settings';
  if (s.selectedAgentId) return 'worker';
  if (s.ticketPanelOpen) return 'tickets';
  if (s.ideasOpen) return 'ideas';
  if (s.messagesOpen) return 'inbox';
  return s.view;
};
store.onErrorShown((code, text) => void reportErrorShown(code, text));
onErrorToast((code, text) => void reportErrorShown(code, text));
store.onSpaceSwitched((via) => recordTracking({ name: 'space_switched', choice: via }));
store.onTracking((fact, progress) => {
  // The server attaches its authoritative post-event progress snapshot. Keep
  // it as the next upload payload so hires and XP awards cannot diverge from
  // the local display before the next hourly flush.
  noteProgress(progress);
  recordTracking(fact);
});
store.subscribe((state) => noteProgress({
  xp: state.game.xp,
  level: state.game.level,
  streak: state.game.streak,
  workersHired: state.game.workersHired,
  completedWork: state.game.completedWork,
  completedPrs: state.game.completedPrs,
}));

mountHud(store);
mountOffice(store);
mountTicketPanel(store);
mountWorkerPanel(store);
mountDiffPanel(store);
mountContextMenu();
mountPreviewPanel(store);
mountTerminalPanel(store);
mountMemoryIndicator(store);
mountWorkerUsage(store);
mountMemoryPanel(store, api);
mountToasts(store);
mountTooltips();
mountSettings(store);
mountShortcuts();
mountSpaces(store);
mountWorkersPanel(store);
mountGoalsPanel(store);
mountIdeasPanel(store);
mountSound(store);
mountRanks(store);
mountLibrary(store);
mountQuitConfirm();
mountMessages(store, {
  getMessages: getInboxMessages,
  getUnreadCount: getInboxUnreadCount,
  markRead: markMessageRead,
  deleteMessage: deleteInboxMessage,
  getSharePreview,
  downloadShare,
  blockSender,
  saveDownloadedAgent: async (data: SharePackageData): Promise<Persona> => {
    if (!data.persona) throw new Error('Invalid agent package');
    // Save the persona to the office
    const personas = [...store.state.personas, data.persona];
    const result = await api.savePersonas(personas);
    store.patch({ personas: result.personas });
    return result.personas[result.personas.length - 1]!;
  },
  saveDownloadedSkill: async (data: SharePackageData): Promise<void> => {
    if (!data.skill) throw new Error('Invalid skill package');
    // Create the skill in the library
    await api.skillsCreate(
      data.skill.id,
      data.skill.name,
      data.skill.description,
      'global',
      undefined,
      data.skill.instructions
    );
  },
});
mountViews(store);
mountSideWidth(store);
mountHomeWidth();
mountSidePane(store);
mountToolsPane(store);
mountPanelStack();
mountHome(store);
mountOffices(store);
mountReportLinks(store);
mountOnboarding(store);
mountStandup(store);
mountRemoteApproval(store);
mountPhoneDot(store);
mountSteppingAway(store);
store.onRemoteToken(() => void sendRemoteSession().catch(() => {}));
// The phone draws itself in the Classic style picked here, Dark and Light both as the editor: told on each connect,
// as the server may have restarted, and on each change, one request at a time so the server always ends on the newest.
const phoneStyle = sendLatest((style: PhoneStyle) => api.remoteStyle(style));
store.subscribe(({ connected, classicStyle }) => (connected ? phoneStyle.tell(classicStyle === 'standard' ? 'standard' : 'ide') : phoneStyle.forget()));
startup.set(78, 'Connecting to the office server…');

// Esc closes the top panel: a worker's diff, preview or terminal, then the worker, then the hire panel, then Home.
window.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  // Typed in the terminal, Esc is the shell's, as vim and the like need it.
  if (e.target instanceof Element && e.target.closest('#terminalScreen')) return;
  // A modal dialog owns Esc. When its focused button was just disabled, focus is on the page and the key lands here,
  // which would close the panel behind the dialog along with it.
  if (document.querySelector('dialog[open]')) return;
  const top = topPanel();
  if (store.state.settingsOpen) store.patch({ settingsOpen: false, memoryOpen: false });
  else if (top === 'previewPanel') {
    if (!escapePicking()) store.patch(CLOSES[top]!);
  }
  else if (top) store.patch(CLOSES[top]!);
  else if (store.state.messagesOpen) store.patch({ messagesOpen: false });
  else if (store.state.diffOpen && store.state.selectedAgentId) store.patch({ diffOpen: false });
  else if (store.state.terminalOpen && store.state.selectedAgentId) store.patch({ terminalOpen: false });
  else if (store.state.previewOpen && store.state.selectedAgentId) {
    if (!escapePicking()) store.patch({ previewOpen: false });
  }
  else if (store.state.selectedAgentId) store.patch({ selectedAgentId: null, lastError: null });
  else if (store.state.workersOpen) store.patch({ workersOpen: false });
  else if (store.state.goalsOpen) store.patch({ goalsOpen: false });
  else if (store.state.ideasOpen) store.patch({ ideasOpen: false });
  else if (store.state.ticketPanelOpen) store.patch({ ticketPanelOpen: false });
  else if (store.state.homeOpen) store.patch({ homeOpen: false });
});

// Number keys select workers by desk order, in the space on screen.
window.addEventListener('keydown', (e) => {
  if (e.metaKey || e.ctrlKey || e.altKey) return;
  const active = focusedElement(document);
  if (active instanceof HTMLInputElement || active instanceof HTMLTextAreaElement) return;
  if (!/^[1-9]$/.test(e.key)) return;
  const index = Number(e.key) - 1;
  const agent = store.spaceAgentsByDesk()[index];
  if (agent) store.selectAgent(agent.id);
});

/** The trackers, phones, tickets and spaces as they stand once the trackers have finished connecting, or after 20 seconds. */
async function launchSnapshot(): Promise<LaunchSnapshot> {
  const until = Date.now() + 20_000;
  const settled = () => connectedSources(store.state.health).every((source) => sourceStatus(store.state.health, source) !== 'connecting');
  while (!settled() && Date.now() < until) await new Promise((resolve) => setTimeout(resolve, 500));
  return {
    trackers: connectedSources(store.state.health),
    phones: store.state.remote.devices.length,
    tickets: ticketBucket(store.state.tickets.length),
    spaces: store.state.spaces.length || null,
  };
}

async function refetch(): Promise<void> {
  try {
    store.applySnapshot(await api.state());
  } catch (err) {
    store.patch({ connected: false });
    store.fail('connect', err);
  }
}


connect({
  onEvent: (event) => store.apply(event),
  onStatus: (connected) => store.patch({ connected }),
  onGap: () => void refetch(),
  onUnreachable: () => recordTracking({ name: 'server_unreachable' }),
});

// First paint comes from REST so the board is there before the socket settles.
startup.set(88, 'Loading workers and tickets…');
await refetch();
// The generated offices, and the manifest of the one the room is set to, so the first frame the user sees is that room.
await store.loadOffices();
const chosenOffice = userOfficeId(store.state.room);
const chosenSummary = chosenOffice ? store.state.offices.find((o) => o.id === chosenOffice) : undefined;
if (chosenOffice && chosenSummary) await officeManifest(chosenOffice, chosenSummary.updatedAt);
// Load the server snapshot before sending the startup batch. Otherwise a
// fresh process can upload EMPTY_GAME and leave cloud XP behind the UI.
startTracking(launchSnapshot());
startup.done();

// Repos change when the user clones something, not when an agent does anything, so
// they are fetched once rather than carried on the event stream.
void store.loadRepos();
