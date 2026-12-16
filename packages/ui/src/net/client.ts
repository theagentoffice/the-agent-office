import type {
  AgentDiff,
  AgentDiffCount,
  TerminalState,
  Agent,
  BugReportView,
  ClassicStyle,
  LockedBugReport,
  FiledReportTicket,
  ReportTicketTargets,
  TicketDraft,
  PreviewApps,
  PreviewCall,
  PreviewChoice,
  PreviewConsoleLine,
  PreviewState,
  RepoAutomationSettings,
  RepoAutomationView,
  AttachmentUpload,
  Editor,
  FactorySettings,
  GeneralAgentInfo,
  HintId,
  HireRequest,
  Idea,
  IdeaUpdate,
  IssueType,
  McpServersInfo,
  McpSyncInfo,
  Memory,
  MemoryInput,
  MemoryMatch,
  TrackerId,
  TrackerProject,
  TrackerSettings,
  TrackerSettingsUpdate,
  Message,
  MessageStyle,
  WorkersSort,
  ReviewerRunner,
  NewIdea,
  Onboarding,
  Persona,
  QuestionAnswers,
  SecretNames,
  SavedLogins,
  OfficeLogins,
  RepoAgentsInfo,
  RepoAgentsSyncInfo,
  Space,
  SpaceHirePatch,
  Goal,
  GoalClientMessage,
  RemoteSettings,
  SlackChannel,
  SlackPostDraft,
  SlackScope,
  SlackSettings,
  SlackStandupDraft,
  SlackStandupPost,
  SlackStandupResult,
  RepoChoice,
  RepoGitHubAccounts,
  RepoLookup,
  StandupSummary,
  OfficeDay,
  SyncSummaryInfo,
  RunnerChoice,
  RunnerDefaults,
  RunnerSetup,
  RunnerMode,
  ServerEvent,
  Settings,
  WorkerInstructionId,
  WorkerInstructions,
  Snapshot,
  SkillImportResult,
  SkillImportScan,
  SyncMatrixInfo,
  TicketQuery,
  ToolkitUsageInfo,
  WorkerUsage,
  WorkerFile,
  WorkerFiles,
  WorkerLook,
  WorkerSetup,
  QuestId,
  DesignerLogEntry,
  OfficeGeneration,
  OfficeRecord,
  OfficeSummary,
  OfficeDetails,
  SuggestDetailsRequest,
  GenerateOfficeRequest,
  InstallOfficeRequest,
  FigmaSettings,
  VoiceModel,
  VoiceRewrite,
  VoiceSettings,
  VoiceSettingsUpdate,
  VoiceTranscript,
  AutoCompact,
} from '@shared';

/** Which coding agents are on, the default, and what new hires on each start on. */
type RunnerSettingsView = { runner: RunnerChoice; enabledRunners: RunnerChoice[]; runnerDefaults: RunnerDefaults; workerDefaults: WorkerSetup; autoCompact: AutoCompact };

/** A Claude Code sign-in started from the office. */
export interface SignInState {
  running: boolean;
  url: string | null;
  error: string | null;
  /** What the sign-in said after a code was pasted, such as that it was wrong. */
  note: string | null;
  command: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      // Claimed only when there is a body to describe. Fastify rejects a
      // bodyless request that says it carries JSON, which is how the first
      // DELETE through here came back 400.
      ...(init?.body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(init?.headers ?? {}),
    },
    // The session cookie, when Fastify served the page.
    credentials: 'same-origin',
  });
  if (!res.ok) {
    let message = `${res.status} ${res.statusText}`;
    try {
      const body = (await res.json()) as { error?: string };
      if (body.error) message = body.error;
    } catch {
      // Keep the status line.
    }
    // The status rides along, so a caller can tell a worker who isn't at a desk (404) from other failures.
    throw Object.assign(new Error(message), { status: res.status });
  }
  return (await res.json()) as T;
}

export const MAX_UPLOAD_BYTES = 25 * 1024 * 1024;

export function toUpload(file: File): Promise<AttachmentUpload> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result);
      resolve({
        name: file.name || `pasted-${Date.now()}.${file.type.split('/')[1] ?? 'bin'}`,
        mimeType: file.type,
        data: url.slice(url.indexOf(',') + 1),
      });
    };
    reader.onerror = () => reject(reader.error ?? new Error(`Could not read ${file.name}.`));
    reader.readAsDataURL(file);
  });
}

/** Where one of an idea's saved files opens. */
export function ideaFileUrl(id: number, file: string): string {
  return `/api/ideas/${id}/files/${encodeURIComponent(file)}`;
}

const post = <T>(path: string, body?: unknown): Promise<T> =>
  call<T>(path, { method: 'POST', ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

export const api = {
  selectAccount: (userId: string, accessToken: string, username: string) => post<{ ok: true }>('/api/account', { userId, accessToken, username }),
  /** A refreshed session token, for the remote control's relay link. */
  remoteSession: (userId: string, accessToken: string) => post<{ ok: true }>('/api/remote/session', { userId, accessToken }),
  remoteStyle: (style: ClassicStyle) => post<{ ok: true }>('/api/remote/style', { style }),
  /** The window has no signed-in session: the office stops lending the last one to the Chrome reporter (issue #699). */
  signedOut: () => call<{ ok: true }>('/api/account/session', { method: 'DELETE' }),
  state: () => call<Snapshot>('/api/state'),
  diagnostics: () => call<{ report: string }>('/api/diagnostics'),
  /** Pam's morning standup: what happened since the given timestamp. */
  standup: (since: string) => call<StandupSummary>(`/api/standup?since=${encodeURIComponent(since)}`),
  /** Post to Slack from the standup: a message per linked workspace, then the ones the owner approved. */
  standupSlack: (since: string) => call<{ drafts: SlackStandupDraft[] }>(`/api/standup/slack?since=${encodeURIComponent(since)}`),
  standupSlackPost: (posts: SlackStandupPost[]) => post<{ results: SlackStandupResult[] }>('/api/standup/slack', { posts }),
  /** The office's moments between two times, for the day's timelapse; ticket titles only when asked for. */
  day: (from: string, to: string, titles: boolean) =>
    call<OfficeDay>(`/api/day?from=${encodeURIComponent(from)}&to=${encodeURIComponent(to)}${titles ? '&titles=1' : ''}`),
  /** The day's clip is ready: Pam says so. */
  dayReady: () => post<{ ok: boolean }>('/api/day/ready'),
  /** The user shared a day's clip: XP, once per day. */
  dayShared: (date: string) => post<{ awarded: boolean; xp: number }>('/api/day/shared', { date }),
  /** Sync XP from cloud if it's higher than local (multi-computer sync). */
  syncXp: (xp: number) => post<{ synced: boolean; game: Snapshot['game'] }>('/api/game/sync', { xp }),
  /** Crashes since the last launch, process and time only. Asking forgets them. */
  signError: (text: string) => post<{ signature: string | null; fingerprint: string | null }>('/api/tracking/signature', { text }),
  takeCrashes: () => post<{ crashes: Array<{ process: 'main' | 'server'; at: string; signature?: string | null; fingerprint?: string | null; frames?: string[] }> }>('/api/tracking/crashes'),
  /** Repos the office can work in. `refresh` rescans the disk. */
  repos: (refresh = false) => call<{ repos: RepoChoice[] }>(`/api/repos${refresh ? '?refresh=1' : ''}`),
  /** Which GitHub account works each repo and which one watches its PRs. */
  githubAccounts: (refresh = false) => call<{ repos: RepoGitHubAccounts[] }>(`/api/repos/github-accounts${refresh ? '?refresh=1' : ''}`),
  /** GitHub's consent page for reading one repo's PRs, suggesting `login`. Apart from GitHub Issues. */
  connectRepoGitHub: (repo: string, session: string | null, login: string | null) =>
    post<{ url: string }>('/api/repos/github/connect', { repo, session, login }),
  /** Forgets a connected account for every repo that used it. */
  disconnectRepoGitHub: (login: string) => call<{ ok: true }>(`/api/repos/github/${encodeURIComponent(login)}`, { method: 'DELETE' }),
  refreshTickets: () => post<{ tickets: Snapshot['tickets']; health: Snapshot['health'] }>('/api/tickets/refresh'),
  /** Open tickets matching a key or words in the connected trackers. */
  searchTickets: (q: string | TicketQuery) =>
    call<{ tickets: Snapshot['tickets']; errors: string[] }>(
      typeof q === 'string'
        ? `/api/tickets/search?q=${encodeURIComponent(q)}`
        : `/api/tickets/search?q=${encodeURIComponent(q.text)}&mine=${q.mine ? 1 : 0}&unassigned=${q.unassigned ? 1 : 0}${q.source ? `&source=${q.source}` : ''}`,
    ),
  hire: (req: HireRequest) => post<Agent>('/api/agents', req),
  /** `channels` are the ids of Slack channels picked with # in the chat box. */
  send: (id: string, text: string, attachments: AttachmentUpload[] = [], channels: string[] = []) =>
    post<{ ok: true }>(`/api/agents/${id}/messages`, {
      text,
      ...(attachments.length ? { attachments } : {}),
      ...(channels.length ? { channels } : {}),
    }),
  permission: (id: string, requestId: string, allow: boolean, scope: 'once' | 'session' | 'always' = 'once') =>
    post<{ ok: true }>(`/api/agents/${id}/permission`, { requestId, allow, scope }),
  question: (id: string, requestId: string, answers: QuestionAnswers | null) =>
    post<{ ok: true }>(`/api/agents/${id}/question`, { requestId, answers }),
  /** The worker's repo's saved check_api secrets: names only. */
  secrets: (id: string) => call<SecretNames>(`/api/agents/${id}/secrets`),
  saveSecret: (id: string, name: string, value: string) =>
    call<SecretNames>(`/api/agents/${id}/secrets/${encodeURIComponent(name)}`, { method: 'PUT', body: JSON.stringify({ value }) }),
  /** Skip on the box that asks for secrets: the worker carries on without them. */
  skipSecrets: (id: string) => post<{ ok: true }>(`/api/agents/${id}/secrets/skip`, {}),
  /** Run again on a receipt card: a new receipt follows in the chat. */
  rerunReceipt: (id: string, messageId: number) => post<{ ok: true }>(`/api/agents/${id}/receipts/${messageId}/run`, {}),
  removeSecret: (id: string, name: string) => call<SecretNames>(`/api/agents/${id}/secrets/${encodeURIComponent(name)}`, { method: 'DELETE' }),
  logins: (id: string) => call<SavedLogins>(`/api/agents/${id}/logins`),
  saveLogin: (id: string, origin: string, username: string, password: string) =>
    call<SavedLogins>(`/api/agents/${id}/logins`, { method: 'PUT', body: JSON.stringify({ origin, username, password }) }),
  officeLogins: () => call<OfficeLogins>('/api/logins'),
  updateOfficeLogin: (repo: string, origin: string, change: { site: string; username: string; password: string }) =>
    call<OfficeLogins>('/api/logins', { method: 'PATCH', body: JSON.stringify({ repo, origin, ...change }) }),
  removeOfficeLogin: (repo: string, origin: string) =>
    call<OfficeLogins>(`/api/logins?repo=${encodeURIComponent(repo)}&origin=${encodeURIComponent(origin)}`, { method: 'DELETE' }),
  removeLogin: (id: string, origin: string) => call<SavedLogins>(`/api/agents/${id}/logins?origin=${encodeURIComponent(origin)}`, { method: 'DELETE' }),
  /** Takes back a standing approval, so the next matching request asks again. */
  revokeGrant: (id: string, grantId: number) =>
    call<{ ok: true }>(`/api/agents/${id}/grants/${grantId}`, { method: 'DELETE' }),
  /** Forgets what this worker was told yes to for the session. */
  clearSessionGrants: (id: string) => call<{ ok: true }>(`/api/agents/${id}/session-grants`, { method: 'DELETE' }),
  addIdea: (idea: NewIdea) => post<Idea>('/api/ideas', idea),
  issueTypes: (project: string) =>
    call<{ issueTypes: IssueType[] }>(`/api/tracker/projects/${encodeURIComponent(project)}/issue-types`),
  shapeIdea: (id: number, repo: string | null, spaceId: string) => post<Idea>(`/api/ideas/${id}/shape`, { repo, spaceId }),
  createTicket: (id: number, project: string, issueType: string, startWork = false, spaceId?: string) =>
    post<Idea>(`/api/ideas/${id}/ticket`, { project, issueType, ...(startWork ? { startWork, spaceId } : {}) }),
  markIdeaReady: (id: number) => post<Idea>(`/api/ideas/${id}/ready`),
  startIdeaWork: (id: number, spaceId: string) => post<Idea>(`/api/ideas/${id}/start-work`, { spaceId }),
  updateIdea: (id: number, patch: IdeaUpdate) =>
    call<Idea>(`/api/ideas/${id}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  saveLook: (id: string, look: Partial<WorkerLook>) =>
    call<Agent>(`/api/agents/${id}/look`, { method: 'PUT', body: JSON.stringify(look) }),
  saveSetup: (id: string, setup: Partial<WorkerSetup>) =>
    call<Agent>(`/api/agents/${id}/setup`, { method: 'PUT', body: JSON.stringify(setup) }),
  /** Switches a worker's runner engine. Only allowed when not mid-turn. */
  switchRunner: (id: string, runnerMode: RunnerMode) =>
    call<Agent>(`/api/agents/${id}/runner`, { method: 'PUT', body: JSON.stringify({ runnerMode }) }),
  /** `primary` null for no repo, left out to keep it; `extra` the repos read beside it. */
  setRepos: (id: string, repos: { primary?: string | null; extra: string[] }) =>
    call<Agent>(`/api/agents/${id}/repos`, { method: 'PUT', body: JSON.stringify(repos) }),
  savePersonas: (personas: Persona[]) =>
    call<{ personas: Persona[] }>('/api/settings/personas', { method: 'PUT', body: JSON.stringify({ personas }) }),
  saveWorkerDefaults: (setup: Partial<WorkerSetup>) =>
    call<WorkerSetup>('/api/settings/worker-defaults', { method: 'PUT', body: JSON.stringify(setup) }),
  rename: (id: string, name: string) =>
    call<Agent>(`/api/agents/${id}/name`, { method: 'PUT', body: JSON.stringify({ name }) }),
  stop: (id: string) => post<{ ok: true }>(`/api/agents/${id}/stop`),
  /** Sends the messages waiting on a busy worker now: into its turn, or after stopping it when it can't take them mid-turn. */
  sendQueued: (id: string, messageId: number) => post<{ ok: true }>(`/api/agents/${id}/send-queued`, { messageId }),
  removeQueued: (id: string, messageId: number) => post<{ ok: true }>(`/api/agents/${id}/remove-queued`, { messageId }),
  /** Interrupts the turn `runId` and picks the conversation back up; does nothing once that turn is over. */
  stopAndRetry: (id: string, runId: string) => post<{ retried: boolean }>(`/api/agents/${id}/stop-and-retry`, { runId }),
  /** A fresh session: the worker keeps its desk and remembers none of this. */
  newConversation: (id: string) => post<{ ok: true }>(`/api/agents/${id}/conversations`),
  openConversation: (id: string, cid: number) =>
    post<{ ok: true }>(`/api/agents/${id}/conversations/${cid}/open`),
  /** A chat as it was saved, including one belonging to a previous worker. */
  conversationMessages: (id: string, cid: number) =>
    call<{ messages: Message[] }>(`/api/agents/${id}/conversations/${cid}/messages`),
  /** Sends the worker home. Nothing is written back to 8090. */
  fire: (id: string, removeWorktree: boolean) =>
    post<{ ok: true }>(`/api/agents/${id}/fire`, { removeWorktree }),
  /** Brings a previous worker back with the same name, look, setup and chats. */
  rehire: (id: string) => post<Agent>(`/api/agents/${id}/rehire`),
  /** Seats a worker at a free desk in another space; its reviewer goes with it. */
  moveAgent: (id: string, spaceId: string) => post<Agent>(`/api/agents/${id}/move`, { spaceId }),
  createSpace: (name: string, style: string | null) => post<{ space: Space }>('/api/spaces', { name, style }),
  /** A new name, or a style: null for the office's. */
  updateSpace: (id: string, patch: { name?: string; style?: string | null; hire?: SpaceHirePatch }) =>
    call<{ space: Space }>(`/api/spaces/${encodeURIComponent(id)}`, { method: 'PATCH', body: JSON.stringify(patch) }),
  deleteSpace: (id: string) => call<{ ok: true }>(`/api/spaces/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  /** Puts the spaces in a new order: every space's id, once each. */
  reorderSpaces: (ids: string[]) => post<{ ok: true }>('/api/spaces/order', { ids }),
  /** The space on screen, where hires from Pam and the phone go. */
  viewSpace: (id: string) => post<{ ok: true }>('/api/spaces/view', { id }),
  resume: (id: string) => post<{ ok: true }>(`/api/agents/${id}/resume`),
  /** Starts an idle worker's session so it lists its `/` commands. Nothing is sent to it. */
  warm: (id: string) => post<{ ok: true }>(`/api/agents/${id}/warm`),
  startWork: (id: string, approve: boolean, setup?: Partial<WorkerSetup>) => post<{ ok: true }>(`/api/agents/${id}/start`, { approve, ...setup }),
  /** Approves or declines a worker's ask to move to `repo`, the one its card shows. */
  answerRepoSwitch: (id: string, approve: boolean, repo: string) => post<Agent>(`/api/agents/${id}/repo-switch`, { approve, repo }),
  done: (id: string) => post<{ ok: true }>(`/api/agents/${id}/done`),
  requestReview: (id: string) => post<{ ok: true; reviewerId: string | null }>(`/api/agents/${id}/request-review`),
  openPr: (id: string) => post<{ ok: true }>(`/api/agents/${id}/open-pr`),
  publishPr: (id: string) => post<{ ok: true; prUrl: string | null }>(`/api/agents/${id}/publish-pr`),
  dismissReviewer: (id: string, outcome: 'approved' | 'dismissed') =>
    post<{ ok: true }>(`/api/agents/${id}/dismiss-reviewer`, { outcome }),
  /** Turns watching the worker's own PR for comments, conflicts and failed checks on or off. */
  setPrWatch: (id: string, on: boolean) => post<Agent>(`/api/agents/${id}/pr-watch`, { on }),
  settings: () => call<Settings>('/api/settings'),
  saveRunner: (mode: RunnerChoice) =>
    call<RunnerSettingsView & { mode: RunnerChoice }>('/api/settings/runner', { method: 'PUT', body: JSON.stringify({ mode }) }),
  setRunnerEnabled: (id: RunnerChoice, enabled: boolean) =>
    call<RunnerSettingsView>(`/api/settings/runners/${id}`, { method: 'PUT', body: JSON.stringify({ enabled }) }),
  /** One agent's model and effort for new hires. */
  saveRunnerDefaults: (id: RunnerChoice, setup: RunnerSetup) =>
    call<RunnerSettingsView>(`/api/settings/runners/${id}/defaults`, { method: 'PUT', body: JSON.stringify(setup) }),
  /** When workers compact their context, for every agent and any one's own. */
  saveAutoCompact: (autoCompact: AutoCompact) =>
    call<RunnerSettingsView>('/api/settings/auto-compact', { method: 'PUT', body: JSON.stringify(autoCompact) }),
  checkRunner: (id: RunnerChoice) => post<{ checking: RunnerChoice }>(`/api/runners/${id}/check`),
  saveEditor: (editor: Editor) =>
    call<{ editor: Editor }>('/api/settings/editor', { method: 'PUT', body: JSON.stringify({ editor }) }),
  /** Auto mode. Turning it on also approves whatever is already waiting. */
  saveMessageStyle: (style: MessageStyle) =>
    call<{ style: MessageStyle }>('/api/settings/message-style', { method: 'PUT', body: JSON.stringify({ style }) }),
  saveWorkersSort: (sort: WorkersSort) =>
    call<{ sort: WorkersSort }>('/api/settings/workers-sort', { method: 'PUT', body: JSON.stringify({ sort }) }),
  /** Stepping away, keeping the Mac awake: when it was turned on, or null. */
  saveSteppingAway: (enabled: boolean) =>
    call<{ since: string | null }>('/api/settings/stepping-away', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  saveAutoApprove: (enabled: boolean) =>
    call<{ enabled: boolean }>('/api/settings/auto-approve', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  /** An empty model lets the office pick one. */
  saveReviewer: (runner: ReviewerRunner, model: string) =>
    call<{ runner: ReviewerRunner; model: string }>('/api/settings/reviewer', { method: 'PUT', body: JSON.stringify({ runner, model }) }),
  savePrFooter: (enabled: boolean) =>
    call<{ enabled: boolean }>('/api/settings/pr-footer', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  saveAutoWatch: (enabled: boolean) =>
    call<{ enabled: boolean }>('/api/settings/auto-watch', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  /** Empty text puts the built-in one back. */
  saveWorkerInstruction: (id: WorkerInstructionId, text: string) =>
    call<WorkerInstructions>(`/api/settings/worker-instructions/${id}`, { method: 'PUT', body: JSON.stringify({ text }) }),
  /** Voice input: the account's switches, and the Mac's speech model. Progress comes as `voice` events. */
  saveVoice: (update: VoiceSettingsUpdate) =>
    call<VoiceSettings>('/api/settings/voice', { method: 'PUT', body: JSON.stringify(update) }),
  downloadVoiceModel: () => call<VoiceModel>('/api/voice/model/download', { method: 'POST' }),
  cancelVoiceModel: () => call<VoiceModel>('/api/voice/model/cancel', { method: 'POST' }),
  deleteVoiceModel: () => call<VoiceModel>('/api/voice/model', { method: 'DELETE' }),
  /** Key-down: the clean-up's session boots while the user speaks. */
  warmVoice: (clip: string) => call<{ ok: true }>('/api/voice/warm', { method: 'POST', body: JSON.stringify({ clip }) }),
  cancelVoice: (clip: string) => call<{ ok: true }>('/api/voice/cancel', { method: 'POST', body: JSON.stringify({ clip }) }),
  /** 16 kHz mono samples in, the transcript out. */
  transcribe: (clip: string, samples: Float32Array) =>
    call<VoiceTranscript>(`/api/voice/transcribe?clip=${encodeURIComponent(clip)}`, {
      method: 'POST',
      body: samples.buffer.slice(samples.byteOffset, samples.byteOffset + samples.byteLength) as ArrayBuffer,
      headers: { 'content-type': 'application/octet-stream' },
    }),
  rewriteVoice: (clip: string, raw: string) =>
    call<VoiceRewrite>('/api/voice/rewrite', { method: 'POST', body: JSON.stringify({ clip, raw }) }),
  /** Signing Claude Code in from the office: its sign-in page opens in the browser. */
  signInState: () => call<SignInState>('/api/agent-cli/sign-in'),
  startSignIn: () => post<SignInState>('/api/agent-cli/sign-in'),
  sendSignInCode: (code: string) => post<SignInState>('/api/agent-cli/sign-in/code', { code }),
  cancelSignIn: () => call<{ ok: true }>('/api/agent-cli/sign-in', { method: 'DELETE' }),
  /** Looks again at the first-day quests, asking the agent CLI afresh. */
  checkQuests: () => post<Onboarding>('/api/onboarding/check'),
  skipQuest: (id: QuestId) => post<Onboarding>(`/api/onboarding/skip/${encodeURIComponent(id)}`),
  /**
   * Opens a folder picker; `path` is null if it was cancelled. The desktop
   * app's own, on a Mac or Linux; in a browser the server opens the Mac's.
   */
  chooseFolder: async (prompt: string): Promise<{ path: string | null }> => {
    const desktop = (globalThis as { desktop?: { chooseFolder?: (prompt: string) => Promise<string | null> } }).desktop;
    if (desktop?.chooseFolder) return { path: await desktop.chooseFolder(prompt) };
    return post<{ path: string | null }>('/api/folders/choose', { prompt });
  },
  /** Git repos on this Mac the office does not have yet, under the home folder or `folder`, for the guide to offer. */
  foundRepos: (folder?: string) =>
    call<{ repos: Array<{ name: string; path: string; label: string }> }>(`/api/repos/found${folder ? `?folder=${encodeURIComponent(folder)}` : ''}`),
  setTourDismissed: (dismissed: boolean) =>
    call<Onboarding>('/api/onboarding/tour', { method: 'PUT', body: JSON.stringify({ dismissed }) }),
  restartTour: () => post<Onboarding>('/api/onboarding/restart'),
  /** Claims the one-time reward after the private referral answer is saved. */
  completeReferral: () => post<{ awarded: boolean }>('/api/onboarding/referral'),
  /** Marks a one-time hint as seen. */
  markHintSeen: (id: HintId) => post<Onboarding>(`/api/onboarding/hints/${encodeURIComponent(id)}`),
  /** The user opened Pam's chat, so the note she left is read. */
  pamOpened: () => post<{ ok: true }>('/api/pam/opened'),
  /** Sends a goal message (issue #72): a step on a whole goal, or Retry or Skip on one of its tasks. */
  goalMessage: (message: GoalClientMessage) => post<{ goal: Goal }>('/api/goals/message', message),
  /** Switches the office to another tracker. */
  saveTracker: (active: TrackerId) =>
    call<{ active: TrackerId }>('/api/settings/tracker', { method: 'PUT', body: JSON.stringify({ active }) }),
  saveTrackerSettings: (id: TrackerId, patch: TrackerSettingsUpdate) =>
    call<TrackerSettings>(`/api/settings/trackers/${id}`, { method: 'PUT', body: JSON.stringify(patch) }),
  trackerProjects: (id: TrackerId, q: string) =>
    call<{ projects: TrackerProject[] }>(`/api/trackers/${id}/projects?q=${encodeURIComponent(q)}`),
  saveRepoRoots: (roots: string[], cloneInto?: string | null) =>
    call<{ roots: string[]; cloneInto: string; repos: RepoChoice[] }>('/api/settings/repos', {
      method: 'PUT',
      body: JSON.stringify({ roots, ...(cloneInto !== undefined ? { cloneInto } : {}) }),
    }),
  lookupRepo: (q: string) => call<RepoLookup>(`/api/repos/lookup?q=${encodeURIComponent(q)}`),
  cloneRepo: (repo: string) => post<{ repo: RepoChoice; repos: RepoChoice[] }>('/api/repos/clone', { repo }),
  /** Adds a repo already on this Mac to the office's repos. */
  addRepo: (path: string) => post<{ repo: RepoChoice; repos: RepoChoice[] }>('/api/repos/add', { path }),
  /** Takes a repo out of the office's list; its folder stays on disk. */
  removeRepo: (path: string) => post<{ repos: RepoChoice[] }>('/api/repos/remove', { path }),
  removeRepos: (paths: string[]) => post<{ repos: RepoChoice[] }>('/api/repos/remove-many', { paths }),
  /** Each repo's Automatic QA and Auto-development: switches, runs, coverage, findings and claims. */
  automation: () => call<{ repos: RepoAutomationView[] }>('/api/automation'),
  saveAutomation: (path: string, patch: Partial<RepoAutomationSettings>) =>
    call<RepoAutomationView>('/api/automation', { method: 'PUT', body: JSON.stringify({ path, ...patch }) }),
  /** Hires the QA worker for a repo now, rather than waiting for the next poll. */
  startQa: (path: string, mode: 'discovery' | 'gaps' | 'changes' = 'discovery') => post<RepoAutomationView>('/api/automation/qa', { path, mode }),
  /** Lets go of a claim, so its issue or the repo's QA can be taken again. Its worker, if any, stays. */
  releaseAutomationClaim: (path: string, issueKey: string) => post<RepoAutomationView>('/api/automation/release', { path, issueKey }),
  saveFactory: (enabled: boolean) =>
    call<{ enabled: boolean }>('/api/settings/factory', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  /** The organization address from 8090's Settings > MCP Server. A new one needs Connect again. */
  saveFactoryAddress: (mcpUrl: string) =>
    call<FactorySettings>('/api/settings/factory', { method: 'PUT', body: JSON.stringify({ mcpUrl }) }),
  saveFactoryProject: (projectId: string) =>
    call<FactorySettings>('/api/settings/factory', { method: 'PUT', body: JSON.stringify({ projectId }) }),
  factoryProjects: () => call<{ projects: Array<{ id: string; name: string }> }>('/api/sources/8090/projects'),
  /** `session` is the office sign-in's access token, which GitHub's code exchange needs. */
  connectTracker: (id: TrackerId, session: string | null) =>
    post<{ url: string | null }>(`/api/trackers/${id}/connect`, { session }),
  disconnectTracker: (id: TrackerId) => call<{ ok: true }>(`/api/trackers/${id}`, { method: 'DELETE' }),
  connectFactory: () => post<{ url: string | null }>('/api/sources/8090/connect'),
  disconnectFactory: () => call<{ ok: true }>('/api/sources/8090', { method: 'DELETE' }),
  /** Launches the IDE picked in Settings on the agent's worktree. */
  open: (id: string) => post<{ command: string; path: string }>(`/api/agents/${id}/open`),

  /* ---------- Skills Library ---------- */
  skills: (repo?: string) =>
    call<SyncMatrixInfo>(`/api/skills${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`),
  skillsSync: () => post<{ summary: SyncSummaryInfo; agents: RepoAgentsSyncInfo[]; mcp: McpSyncInfo[] }>('/api/skills/sync'),
  skillsSyncRepo: (repo: string) =>
    post<{ summary: SyncSummaryInfo; agents: RepoAgentsSyncInfo[]; mcp: McpSyncInfo[] }>(`/api/skills/sync/${encodeURIComponent(repo)}`),
  mcpServers: (repo: string | null) => call<McpServersInfo>(`/api/user-mcp${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`),
  mcpServerSet: (key: string, patch: { on?: boolean; askFirst?: boolean }) =>
    call<{ ok: true }>('/api/user-mcp', { method: 'PUT', body: JSON.stringify({ key, ...patch }) }),
  /** A web server added by hand, off at first. Returns its key. */
  mcpServerAdd: (server: { name: string; url: string; headers: Array<{ name: string; value: string }> }) =>
    post<{ ok: true; key: string }>('/api/user-mcp/added', server),
  /** Edits one added by hand; a header value sent back masked keeps the saved one. Returns its key, which a new name changes. */
  mcpServerEdit: (key: string, server: { name?: string; url?: string; headers?: Array<{ name: string; value: string }> }) =>
    call<{ ok: true; key: string }>('/api/user-mcp/added', { method: 'PATCH', body: JSON.stringify({ key, ...server }) }),
  mcpServerRemove: (key: string) =>
    call<{ ok: true }>(`/api/user-mcp/added?key=${encodeURIComponent(key)}`, { method: 'DELETE' }),
  repoAgents: (repo: string) => call<RepoAgentsInfo>(`/api/repo-agents/${encodeURIComponent(repo)}`),
  repoAgentHide: (repo: string, id: string, hidden: boolean) =>
    call<{ ok: true }>(`/api/repo-agents/${encodeURIComponent(repo)}/${encodeURIComponent(id)}/hidden`, { method: 'PUT', body: JSON.stringify({ hidden }) }),
  repoAgentCopy: (repo: string, id: string) =>
    post<{ persona: Persona }>(`/api/repo-agents/${encodeURIComponent(repo)}/${encodeURIComponent(id)}/copy`),
  generalAgents: () => call<{ agents: GeneralAgentInfo[] }>('/api/general-agents'),
  toolkitUsage: () => call<{ days: number; usage: ToolkitUsageInfo[] }>('/api/toolkit/usage'),
  /** What one worker drew on: its Toolkit items and the lessons it read and saved. */
  workerUsage: (id: string) => call<WorkerUsage>(`/api/agents/${id}/usage`),
  /** What a worker changed in its worktree; with `file`, just that file, for a diff too large to send whole. */
  diff: (id: string, file?: string) =>
    call<AgentDiff>(`/api/agents/${id}/diff${file === undefined ? '' : `?file=${encodeURIComponent(file)}`}`),
  diffCount: (id: string) => call<AgentDiffCount>(`/api/agents/${id}/diff/count`),
  /** Whether the worker's terminal has a shell, and a command running in it; and ending it. */
  terminal: (id: string) => call<TerminalState>(`/api/agents/${id}/terminal`),
  endTerminal: (id: string) => call<{ ok: true }>(`/api/agents/${id}/terminal`, { method: 'DELETE' }),
  workerFiles: (id: string) => call<WorkerFiles>(`/api/agents/${id}/files`),
  workerFile: (id: string, path: string) => call<WorkerFile>(`/api/agents/${id}/file?path=${encodeURIComponent(path)}`),
  openWorkerFile: (id: string, path: string) => post<{ ok: true }>(`/api/agents/${id}/file/open`, { path }),
  /** Right-click on a file: where Download saves it from, and Show in Finder. */
  workerFileDownload: (id: string, path: string) => `/api/agents/${id}/file/download?path=${encodeURIComponent(path)}`,
  revealWorkerFile: (id: string, path: string) => post<{ ok: true }>(`/api/agents/${id}/file/reveal`, { path }),
  revealUpload: (id: string, file: string) => post<{ ok: true }>(`/api/agents/${id}/uploads/${encodeURIComponent(file)}/reveal`, {}),
  /** The worker's app for the Preview tab: how it stands, and starting and stopping it. */
  preview: (id: string) => call<PreviewState>(`/api/agents/${id}/preview`),
  previewApps: (id: string) => call<PreviewApps>(`/api/agents/${id}/preview/apps`),
  /** The port Preview tries first for the app in `folder`, kept for the worker's repo; null for any free port. Text that isn't one is turned down. */
  previewPort: (id: string, folder: string, port: number | string | null) => post<PreviewApps>(`/api/agents/${id}/preview/port`, { folder, port }),
  /** `backendId` runs it against that worker's app from now on, null on its own; left out, as last time. */
  previewStart: (id: string, choice?: PreviewChoice, backendId?: string | null) =>
    post<PreviewState>(`/api/agents/${id}/preview/start`, backendId === undefined ? choice : { ...choice, backendId }),
  previewOpen: (id: string, url: string) => post<PreviewState>(`/api/agents/${id}/preview/open`, { url }),
  previewStop: (id: string, alsoBackend = false) => post<PreviewState>(`/api/agents/${id}/preview/stop`, alsoBackend ? { alsoBackend } : undefined),
  /** A call the worker's app made, so the worker can read it with its preview_network tool. */
  previewCall: (id: string, call: PreviewCall) => post<{ ok: true }>(`/api/agents/${id}/preview/calls`, { call }),
  /** An issue report linked in a chat, opened by the office with the key in its link and its saved password, or locked (issues #607 and #687). */
  bugReport: (link: string, opened = false) => post<BugReportView | LockedBugReport>('/api/bug-reports/view', { link, ...(opened ? { opened } : {}) }),
  /** A locked report's password, kept on this computer until the report expires; rejects when it doesn't open the report. */
  unlockBugReport: (link: string, password: string) => post<BugReportView>('/api/bug-reports/unlock', { link, password }),
  /** The connected trackers a ticket from a report can go to (issue #687). */
  reportTicketTargets: () => call<ReportTicketTargets>('/api/report-tickets/targets'),
  /** A model's draft of a ticket from a report, its link last. */
  draftReportTicket: (link: string) => post<{ draft: TicketDraft }>('/api/report-tickets/draft', { link }),
  reportTicketIssueTypes: (tracker: string, project: string) =>
    call<{ issueTypes: IssueType[] }>(`/api/report-tickets/issue-types?tracker=${encodeURIComponent(tracker)}&project=${encodeURIComponent(project)}`),
  /** Files a ticket QA checked; `messageId` marks Pam's draft card filed. */
  fileReportTicket: (ticket: { link: string; tracker: string; project: string; issueType: string | null; title: string; description: string; priority: string | null; messageId?: number }) =>
    post<FiledReportTicket>('/api/report-tickets', ticket),
  /** A line the worker's app wrote to its console, so the worker can read it with its preview_console tool. */
  previewConsole: (id: string, line: PreviewConsoleLine) => post<{ ok: true }>(`/api/agents/${id}/preview/console`, { line }),
  generalAgentTool: (personaId: string, toolId: string, on: boolean) =>
    call<{ agents: GeneralAgentInfo[] }>(
      `/api/general-agents/${encodeURIComponent(personaId)}/tools/${encodeURIComponent(toolId)}`,
      { method: 'PUT', body: JSON.stringify({ on }) },
    ),
  skillsGet: (id: string, repo?: string) =>
    call<{
      id: string;
      name: string;
      description: string;
      scope: 'global' | 'repo';
      repo: string | null;
      content: string;
      /** SKILL.md without its frontmatter: the instructions themselves. */
      body: string;
      files: string[];
      fromRepo: boolean;
      required: boolean;
      onlyWhenAsked: boolean;
      modifiedAt: string;
    }>(`/api/skills/${encodeURIComponent(id)}${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`),
  skillsCreate: (id: string, name: string, description: string, scope: 'global' | 'repo', repo?: string, instructions?: string) =>
    post<{ skill: unknown }>('/api/skills', { id, name, description, scope, repo, instructions }),
  skillsUpdate: (id: string, scope: 'global' | 'repo', repo: string | undefined, updates: { name?: string; description?: string; content?: string }) =>
    call<{ skill: unknown }>(`/api/skills/${encodeURIComponent(id)}`, { method: 'PUT', body: JSON.stringify({ ...updates, scope, repo }) }),
  /** `repoPath` is the repo the skills would go into, or null for General skills. */
  skillsImportScan: (url: string, repoPath: string | null) =>
    post<SkillImportScan>('/api/skills/import/scan', { url, scope: repoPath ? 'repo' : 'global', repoPath: repoPath ?? undefined }),
  skillsImport: (url: string, skills: string[], repoPath: string | null) =>
    post<SkillImportResult>('/api/skills/import', { url, skills, scope: repoPath ? 'repo' : 'global', repoPath: repoPath ?? undefined }),
  skillsSetRepos: (paths: string[]) =>
    call<{ libraryRepos: string[] }>('/api/skills/repos', { method: 'PUT', body: JSON.stringify({ paths }) }),
  skillsDelete: (id: string, scope: 'global' | 'repo', repo?: string) =>
    call<{ ok: true }>(`/api/skills/${encodeURIComponent(id)}?scope=${scope}${repo ? `&repo=${encodeURIComponent(repo)}` : ''}`, { method: 'DELETE' }),
  /** Turns a tool on for a skill; a repo skill names its repo. */
  skillsLink: (skillId: string, toolId: string, repo?: string) =>
    post<{ ok: true }>(`/api/skills/${encodeURIComponent(skillId)}/link/${encodeURIComponent(toolId)}${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`),
  skillsUnlink: (skillId: string, toolId: string, repo?: string) =>
    call<{ ok: true }>(`/api/skills/${encodeURIComponent(skillId)}/link/${encodeURIComponent(toolId)}${repo ? `?repo=${encodeURIComponent(repo)}` : ''}`, { method: 'DELETE' }),
  skillsAdopt: (toolId: string, skillId: string, scope: 'global' | 'repo', repo: string | null) =>
    post<{ skill: unknown }>(`/api/skills/adopt/${encodeURIComponent(toolId)}/${encodeURIComponent(skillId)}`, { scope, repo }),
  skillsEdit: (skillId: string, edit: { id: string; description: string; instructions: string; repo?: string }) =>
    post<{ skill: { id: string } }>(`/api/skills/${encodeURIComponent(skillId)}/edit`, edit),
  skillsSettings: (skillId: string, settings: { required?: boolean; onlyWhenAsked?: boolean; repo?: string }) =>
    call<{ skill: unknown }>(`/api/skills/${encodeURIComponent(skillId)}/settings`, { method: 'PUT', body: JSON.stringify(settings) }),
  skillsHealth: () =>
    call<{
      brokenLinks: Array<{ skillId: string; toolId: string }>;
      conflicts: Array<{ skillId: string; toolId: string }>;
      invalidFrontmatter: Array<{ skillId: string; error: string }>;
      missingTools: string[];
    }>('/api/skills/health'),
  skillsHealthFixLink: (skillId: string, toolId: string) =>
    post<{ ok: true }>(`/api/skills/health/fix-link/${encodeURIComponent(skillId)}/${encodeURIComponent(toolId)}`),
  /** Moves a tool's own copy of a skill aside to `<name>-backup` and links the library's in its place. */
  skillsHealthUseLibrary: (skillId: string, toolId: string) =>
    post<{ ok: true }>(`/api/skills/health/fix-conflict/${encodeURIComponent(skillId)}/${encodeURIComponent(toolId)}`, { action: 'rename' }),

  /* ---------- Office Memory ---------- */
  memories: (repo: string) => call<{ memories: Memory[] }>(`/api/memories?repo=${encodeURIComponent(repo)}`),
  memorySearch: (repo: string, query: string) =>
    call<{ matches: MemoryMatch[] }>(`/api/memories/search?repo=${encodeURIComponent(repo)}&query=${encodeURIComponent(query)}`),
  memoryCreate: (repo: string, input: MemoryInput) => post<{ memory: Memory }>('/api/memories', { repo, ...input }),
  memoryUpdate: (id: number, input: MemoryInput) =>
    call<{ memory: Memory }>(`/api/memories/${id}`, { method: 'PUT', body: JSON.stringify(input) }),
  memoryDelete: (id: number) => call<{ ok: true }>(`/api/memories/${id}`, { method: 'DELETE' }),
  /** Whether a repo's past PRs can be studied for lessons: on GitHub, and readable by an account here. */
  memoryStudyStatus: (repo: string) =>
    call<{ github: string | null; readable: boolean; lessons: number }>(`/api/memories/study?repo=${encodeURIComponent(repo)}`),
  /** Hires a worker to learn lessons from the repo's last merged PRs. */
  memoryStudy: (repo: string) => post<{ agent: Agent }>('/api/memories/study', { repo }),
  /** Clears the New badge on these lessons. */
  memoriesSeen: (ids: number[]) => post<{ ok: true }>('/api/memories/seen', { ids }),
  /** The repo's memories as a Markdown file. */
  memoryExport: async (repo: string): Promise<Blob> => {
    const res = await fetch(`/api/memories/export?repo=${encodeURIComponent(repo)}`, { credentials: 'same-origin' });
    if (!res.ok) throw new Error(`${res.status} ${res.statusText}`);
    return res.blob();
  },

  /* ---------- Slack ---------- */
  slackConnect: () => post<{ url: string }>('/api/slack/connect', {}),
  slackDisconnect: (team: string) => post<{ slack: SlackSettings }>('/api/slack/disconnect', { team }),
  slackSetDefault: (id: string) => call<{ slack: SlackSettings }>('/api/settings/slack/default', { method: 'PUT', body: JSON.stringify({ id }) }),
  slackSetScope: (id: string, scope: SlackScope) => call<{ slack: SlackSettings }>('/api/settings/slack/scope', { method: 'PUT', body: JSON.stringify({ id, scope }) }),
  slackSetRepo: (repoPath: string, workspaceId: string | null) =>
    call<{ slack: SlackSettings }>('/api/settings/slack/repos', { method: 'PUT', body: JSON.stringify({ repoPath, workspaceId }) }),
  slackSetAutoPr: (on: boolean) => call<{ slack: SlackSettings }>('/api/settings/slack/auto-pr', { method: 'PUT', body: JSON.stringify({ on }) }),
  /** The owner's Slack channels, for the chat box's # menu. */
  slackChannels: () => call<{ linked: boolean; needsRelink: boolean; channels: SlackChannel[] }>('/api/slack/channels'),
  /** Post in Slack (issue #574): the draft the owner sees, then the post once they approve it. */
  slackPostDraft: (id: string) => call<SlackPostDraft>(`/api/agents/${id}/slack-post`),
  slackPost: (id: string, channel: string) => post<{ ok: boolean; message: string }>(`/api/agents/${id}/slack-post`, { channel }),

  /* ---------- phone remote control ---------- */
  remoteSetEnabled: (enabled: boolean) =>
    call<{ remote: RemoteSettings }>('/api/settings/remote', { method: 'PUT', body: JSON.stringify({ enabled }) }),
  remoteAllow: (deviceId: string) => post<{ remote: RemoteSettings }>(`/api/remote/devices/${encodeURIComponent(deviceId)}/allow`, {}),
  remoteDeny: (deviceId: string) => post<{ remote: RemoteSettings }>(`/api/remote/devices/${encodeURIComponent(deviceId)}/deny`, {}),
  remoteClaim: () => post<{ remote: RemoteSettings }>('/api/remote/claim', {}),
  remoteRevoke: (deviceId: string) => call<{ remote: RemoteSettings }>(`/api/remote/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' }),

  /* ---------- Figma ---------- */
  /** Checks a personal access token with Figma and keeps it. The same account again replaces its token. */
  figmaAddAccount: (token: string) => post<FigmaSettings>('/api/figma/accounts', { token }),
  figmaRemoveAccount: (id: string) =>
    call<FigmaSettings>(`/api/figma/accounts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  figmaSetDefault: (id: string) =>
    call<FigmaSettings>('/api/figma/default', { method: 'PUT', body: JSON.stringify({ id }) }),
  /** `accountId` null puts the repo back on the default account; `'none'` gives it no Figma. */
  figmaSetRepo: (repoPath: string, accountId: string | null) =>
    call<FigmaSettings>('/api/figma/repos', { method: 'PUT', body: JSON.stringify({ repoPath, accountId }) }),
  /* Generated offices (issue #157). */
  offices: () => call<{ offices: OfficeSummary[]; generations: OfficeGeneration[] }>('/api/offices'),
  office: (id: string) => call<OfficeRecord>(`/api/offices/${encodeURIComponent(id)}`),
  officeThumbnailUrl: (id: string, version = '') => `/api/offices/${encodeURIComponent(id)}/thumbnail${version ? `?v=${encodeURIComponent(version)}` : ''}`,
  /** A PNG data URL, captured from the office's preview render. */
  saveOfficeThumbnail: (id: string, dataUrl: string) =>
    call<{ ok: true }>(`/api/offices/${encodeURIComponent(id)}/thumbnail`, { method: 'PUT', body: JSON.stringify({ dataUrl }) }),
  deleteOffice: (id: string) => call<{ ok: true }>(`/api/offices/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  suggestOfficeDetails: (req: SuggestDetailsRequest) => post<{ details: OfficeDetails }>('/api/offices/details', req),
  generateOffice: (req: GenerateOfficeRequest) => post<{ generation: OfficeGeneration }>('/api/offices/generate', req),
  cancelOfficeGeneration: (id: string) => call<{ ok: true }>(`/api/offices/generations/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  officeGenerationLog: (id: string) => call<{ entries: DesignerLogEntry[] }>(`/api/offices/generations/${encodeURIComponent(id)}/log`),
  resumeOfficeGeneration: (id: string) => post<{ generation: OfficeGeneration }>(`/api/offices/generations/${encodeURIComponent(id)}/resume`, {}),
  installOffice: (req: InstallOfficeRequest) => post<{ summary: OfficeSummary }>('/api/offices/install', req),
  /** Records the showcase listing an office was published as, or null once unpublished. */
  markOfficePublished: (id: string, listingId: string | null) =>
    post<{ summary: OfficeSummary }>(`/api/offices/${encodeURIComponent(id)}/published`, { listingId }),
};

export interface SocketHandlers {
  onEvent: (event: ServerEvent) => void;
  onStatus: (connected: boolean) => void;
  /** A gap in `seq` means events were missed, so refetch the snapshot. */
  onGap: () => void;
  /** The office server has been out of reach for SERVER_UNREACHABLE_MS; once per outage. */
  onUnreachable?: () => void;
}

export const SERVER_UNREACHABLE_MS = 30_000;

/** Reconnecting WebSocket client with sequence-gap detection. */
export function connect(handlers: SocketHandlers): void {
  let lastSeq = 0;
  let retry = 500;
  let downSince: number | null = null;
  let reported = false;

  const open = () => {
    const proto = location.protocol === 'https:' ? 'wss' : 'ws';
    const ws = new WebSocket(`${proto}://${location.host}/ws`);

    ws.addEventListener('open', () => {
      retry = 500;
      downSince = null;
      reported = false;
      handlers.onStatus(true);
    });

    ws.addEventListener('message', (ev) => {
      let event: ServerEvent;
      try {
        event = JSON.parse(String(ev.data)) as ServerEvent;
      } catch {
        return;
      }

      if (event.type === 'snapshot') {
        lastSeq = event.seq;
      } else if (lastSeq && event.seq > lastSeq + 1) {
        lastSeq = event.seq;
        handlers.onGap();
        return;
      } else {
        lastSeq = event.seq;
      }
      handlers.onEvent(event);
    });

    const reopen = () => {
      handlers.onStatus(false);
      downSince ??= Date.now();
      if (!reported && Date.now() - downSince >= SERVER_UNREACHABLE_MS) {
        reported = true;
        handlers.onUnreachable?.();
      }
      setTimeout(open, retry);
      retry = Math.min(retry * 2, 10_000);
    };
    ws.addEventListener('close', reopen);
    ws.addEventListener('error', () => ws.close());
  };

  open();
}
