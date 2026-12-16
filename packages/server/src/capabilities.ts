/**
 * What the office can do, for Pam (issue #407): one entry per Settings card,
 * the few screens outside them, and features from recent releases. Pam looks
 * an entry up with find_capability and opens its screen with open_screen, so
 * none of this is in her brief and a user who never asks about the app pays
 * nothing for it. She changes the ones marked `change` with set_setting, and
 * lists the dated ones with what_is_new (issue #821). The UI opens the same
 * ids from `office://settings/<id>` links.
 */

export type SettingsTab = 'general' | 'instructions' | 'perks' | 'workspace' | 'connectors' | 'repos' | 'logins' | 'memory' | 'library' | 'profile' | 'shortcuts';

/** Each tab as its button names it. */
export const SETTINGS_TAB_NAMES: Record<SettingsTab, string> = {
  general: 'General',
  instructions: 'Instructions',
  perks: 'Perks',
  workspace: 'Agents',
  connectors: 'Connectors',
  repos: 'Repos',
  logins: 'Saved logins',
  memory: 'Memory',
  library: 'Toolkit',
  profile: 'Profile',
  shortcuts: 'Shortcuts',
};

export interface Capability {
  id: string;
  label: string;
  /** Other words a user might say for it, matched as whole words or phrases. */
  synonyms: string[];
  description: string;
  /** A setting the user picks, or a feature they use. */
  kind: 'setting' | 'feature';
  /** Its Settings tab; none for a feature used where it is, such as the space strip. */
  tab?: SettingsTab;
  /** The card's element id on that tab; none opens the tab at its top. */
  cardId?: string;
  /** The release it arrived in, for what_is_new. The release skill adds it for each new entry. */
  since?: string;
  /** Pam may change it with set_setting: `confirm` only once the user has said yes to the change. */
  change?: 'yes' | 'confirm';
}

export const CAPABILITIES: readonly Capability[] = [
  { id: 'onboarding', label: 'Onboarding', synonyms: ['first day setup', 'tour', 'setup guide', 'restart onboarding'], description: "Shows the first-day setup on Pam's card again: sign in, add code, hire a worker.", tab: 'general', cardId: 'onboardingCard', kind: 'feature' },
  { id: 'editor', label: 'IDE', synonyms: ['editor', 'vs code', 'vscode', 'cursor', 'jetbrains', 'intellij', 'open in ide'], description: "VS Code, Cursor or JetBrains: where a worker's Open in IDE button opens its worktree.", tab: 'general', cardId: 'editorCard', kind: 'setting', change: 'yes' },
  { id: 'message-style', label: 'Message style', synonyms: ['plain', 'technical', 'plain english', 'everyday words', 'commands'], description: 'Technical shows the exact commands and files; Plain describes steps in everyday words.', tab: 'general', cardId: 'messageStyleCard', kind: 'setting', change: 'yes' },
  { id: 'auto-approve', label: 'Auto mode', synonyms: ['auto approve', 'override', 'everyone on full auto', 'full auto', 'permissions', 'approvals', 'stop asking', 'yolo'], description: 'On by default: puts every worker on full auto at once, whatever their own permission level, so they go ahead without asking.', tab: 'general', cardId: 'permissionsCard', kind: 'setting', change: 'confirm' },
  { id: 'review-before-pr', label: 'Review before the PR', synonyms: ['automatic review', 'auto review', 'code review', 'review prs', 'pr review', 'review every pr', 'review before pr', 'review first', 'review all prs', 'review skill'], description: "Per repo, in Settings → Repos: every worker's finished work there is reviewed first, and the worker opens its PR only after the reviewer approves. A repo can also pick a skill its reviewer follows.", tab: 'repos', cardId: 'reposCard', kind: 'setting', change: 'yes', since: '0.20.0' },
  { id: 'reviewer', label: 'Reviewer agent', synonyms: ['reviewer', 'reviewer agent', 'reviewer model', 'review model', 'who reviews'], description: 'Where a reviewer runs: a different agent from the worker, the same one, or a named agent and model.', tab: 'general', cardId: 'autoReviewCard', kind: 'setting', change: 'yes' },
  { id: 'pr-footer', label: 'PR footer', synonyms: ['created by the agent office', 'pr signature', 'footer'], description: 'Whether PRs end with "Created by The Agent Office".', tab: 'general', cardId: 'prFooterCard', kind: 'setting', change: 'yes' },
  { id: 'auto-watch', label: 'Watch PRs automatically', synonyms: ['auto watch', 'watch new prs', 'pr watcher default', 'watch pr by default'], description: 'Whether each PR a worker opens is watched straight away, without turning on Watch PR.', tab: 'general', cardId: 'autoWatchCard', kind: 'setting', change: 'yes' },
  { id: 'new-workers', label: 'New workers', synonyms: ['hire', 'hiring', 'new hire', 'permission level', 'worker defaults', 'ask first', 'standard'], description: 'How much a new hire may do without asking. To hire someone, the user just asks Pam, who uses hire_worker.', tab: 'general', cardId: 'newWorkersCard', kind: 'setting', change: 'confirm' },
  { id: 'worker-instructions', label: 'Worker instructions', synonyms: ['instructions', 'house rules', 'first message', 'worker prompt', 'brief'], description: 'What every new worker is told before it starts: the house rules and the first step for a Discuss or normal hire.', tab: 'instructions', cardId: 'workerInstructionsCard', kind: 'setting', change: 'confirm' },
  { id: 'sound', label: 'Sound', synonyms: ['music', 'background music', 'chime', 'alerts', 'mute', 'volume'], description: 'Background music, and a chime when a worker needs you. Saved in this browser only.', tab: 'general', cardId: 'soundCard', kind: 'setting' },
  { id: 'read-aloud', label: 'Read aloud', synonyms: ['text to speech', 'tts', 'speak replies', 'play button', 'reading voice'], description: 'The voice replies are read in by the play button and Space in the chat. Saved in this browser only.', tab: 'general', cardId: 'readAloudCard', kind: 'setting' },
  { id: 'standup', label: 'Morning standup', synonyms: ['standup', 'daily summary', 'your day', 'timelapse', 'morning greeting'], description: "Pam's standup the first time the office opens each day, and Your day, yesterday's clip. Saved in this browser only.", tab: 'general', cardId: 'standupCard', kind: 'setting' },
  { id: 'voice', label: 'Voice input', synonyms: ['voice', 'microphone', 'mic', 'dictation', 'speech to text', 'talk'], description: 'Talk instead of typing, transcribed on this Mac. Desktop app only.', tab: 'general', cardId: 'voiceCard', kind: 'setting', change: 'yes' },
  { id: 'remote', label: 'Remote control', synonyms: ['phone', 'mobile', 'remote', 'relay', 'approve from phone', 'iphone'], description: 'Watch the office and answer workers from your phone.', tab: 'connectors', cardId: 'remoteCard', kind: 'setting' },
  { id: 'slack', label: 'Slack', synonyms: ['slack', 'add to slack', 'send to my office', 'slack thread', 'summarize thread', 'slack ticket', 'agentoffice', 'theagentoffice'], description: 'Send a Slack thread to Pam to summarize it, save it as an idea, or make a ticket and start work; mention @TheAgentOffice to ask about the office. Settings for each workspace and the repos it covers.', tab: 'connectors', cardId: 'slackCard', kind: 'setting' },
  { id: 'updates', label: 'Version', synonyms: ['update', 'upgrade', 'version', 'release', 'check for updates'], description: "The app's version, and checking for and installing updates.", tab: 'general', cardId: 'versionCard', kind: 'feature' },
  { id: 'privacy', label: 'Privacy', synonyms: ['privacy', 'error details', 'share errors', 'crash reports', 'telemetry'], description: 'Whether the office sends a short, scrubbed error description to The Agent Office team when something goes wrong. Saved in this browser only.', tab: 'general', cardId: 'privacyCard', kind: 'setting' },
  { id: 'feedback', label: 'Feedback and bug reports', synonyms: ['bug', 'report a bug', 'feature request', 'request a feature', 'feedback', 'logs'], description: 'Report a bug or request a feature publicly, or send private feedback with logs.', tab: 'general', cardId: 'feedbackCard', kind: 'feature' },
  { id: 'account', label: 'Account', synonyms: ['sign out', 'log out', 'logout', 'product emails', 'unsubscribe', 'email updates'], description: 'The signed-in account, signing out, and product update emails.', tab: 'general', cardId: 'accountCard', kind: 'setting' },
  { id: 'coding-agents', label: 'Coding agents', synonyms: ['runner', 'runners', 'claude', 'claude code', 'codex', 'copilot', 'cursor agent', 'model', 'effort'], description: 'Which coding agents workers can run on, and each one\'s model and effort.', tab: 'workspace', cardId: 'runnersCard', kind: 'setting', change: 'yes' },
  { id: 'auto-compact', label: 'Auto-compact', synonyms: ['compact', 'compaction', 'context', 'context window', 'context full'], description: "How full a worker's context gets before it is compacted, as a percent, for the office and for each coding agent.", tab: 'workspace', cardId: 'autoCompactCard', kind: 'setting', change: 'yes' },
  { id: 'ticket-source', label: 'Tickets from', synonyms: ['jira', 'linear', 'github issues', 'tickets', 'ticket source', 'tracker', 'board', '8090', 'software factory', 'factory'], description: 'Where tickets come from: Jira, Linear, GitHub Issues or the 8090 Software Factory.', tab: 'connectors', cardId: 'ticketsFromCard', kind: 'setting' },
  { id: 'figma', label: 'Figma', synonyms: ['figma', 'designs', 'frames', 'figma token'], description: 'Lets workers read Figma files and comments as your Figma account.', tab: 'connectors', cardId: 'figmaCard', kind: 'setting' },
  { id: 'repos', label: 'Repos', synonyms: ['repo', 'repository', 'repositories', 'add repo', 'github account', 'github accounts', 'automatic qa', 'auto development', 'automation'], description: 'The repos workers work in, their GitHub accounts, and Automatic QA and Auto-development.', tab: 'repos', cardId: 'reposCard', kind: 'setting' },
  { id: 'saved-logins', label: 'Saved logins', synonyms: ['login', 'logins', 'password', 'passwords', 'saved login', 'saved password', 'sign in', 'preview login', 'credentials'], description: 'Logins saved from Preview, for every repo: each site and username, never the password. Edit a login, including its site, or delete it.', tab: 'logins', cardId: 'savedLoginsCard', kind: 'setting', since: '0.16.0' },
  { id: 'memory', label: 'Memory', synonyms: ['lessons', 'memories', 'remember', 'what workers learned'], description: 'Lessons workers learn, kept per repo, to read, correct and add to.', tab: 'memory', kind: 'feature' },
  { id: 'library', label: 'Toolkit', synonyms: ['library', 'skills', 'agents', 'personas', 'subagents'], description: 'Skills and agents your workers can use.', tab: 'library', kind: 'feature' },
  { id: 'mcps', label: 'MCP servers', synonyms: ['mcp', 'mcps', 'mcp server', 'tools', 'integrations'], description: 'MCP servers your workers can use, in the Toolkit.', tab: 'library', kind: 'feature' },
  { id: 'office-style', label: 'Office style', synonyms: ['room', 'theme', 'skin', 'art style', 'look', 'manga', 'storybook', 'cards view'], description: 'How the office looks: the room and its art style. Saved in this browser only.', tab: 'perks', cardId: 'officeStyleCard', kind: 'setting' },
  { id: 'items', label: 'Items', synonyms: ['perks', 'unlocks', 'decorations', 'pets', 'seasonal', 'halloween', 'level up'], description: 'Items unlocked by levelling up, each shown or hidden in the office.', tab: 'perks', cardId: 'perksCard', kind: 'feature' },
  { id: 'profile', label: 'Profile', synonyms: ['username', 'avatar', 'picture', 'photo', 'leaderboard name', 'terms of service'], description: 'Your public username and picture for the leaderboard and showcase.', tab: 'profile', cardId: 'profileCard', kind: 'setting' },
  { id: 'share', label: 'Share & Earn', synonyms: ['invite', 'referral', 'invite link', 'share my day', 'earn xp'], description: 'Invite friends with your link, and share your day, for XP.', tab: 'profile', cardId: 'shareCard', kind: 'feature' },
  { id: 'shortcuts', label: 'Keyboard shortcuts', synonyms: ['shortcuts', 'keys', 'hotkeys', 'keybindings', 'keyboard'], description: 'The keys that open panels, turn the room and switch chats, and changing them.', tab: 'shortcuts', cardId: 'shortcutsCard', kind: 'setting' },
  { id: 'spaces', label: 'Spaces', synonyms: ['space', 'spaces', 'new space', 'add a space', 'rename space', 'delete space', 'switch space', 'space strip', 'crew'], description: 'Named groups of workers, each with its own desks and office style, in the space strip beside your level. Pam can list, create, rename, delete and switch them.', kind: 'feature', since: '0.7.8' },
  { id: 'home', label: 'Home', synonyms: ['home', 'quick actions', 'checklist', 'getting to know the office', 'house button'], description: 'Quick actions, Pick your view and a "Getting to know the office" checklist, from the house button beside Hire. Show Home on startup, at its bottom, opens it when the office starts.', kind: 'feature', since: '0.12.0' },
  { id: 'workers-sort', label: 'Sort the Workers panel', synonyms: ['sort workers', 'oldest first', 'newest first', 'needs you first', 'workers order'], description: 'Sort the Workers panel by Oldest first, Newest first or Needs you first; the phone follows the same order.', kind: 'setting', since: '0.12.0', change: 'yes' },
  { id: 'preview-session', label: 'Stay signed in in Preview', synonyms: ['preview session', 'stay signed in', 'clean session', 'shared session'], description: 'Sign in once to a site in Preview and every worker on that repo and account shares the session. Ask for a clean session to start fresh.', kind: 'feature', since: '0.13.0' },
  { id: 'send-now', label: 'Send queued messages now', synonyms: ['send now', 'queued messages', 'stop and send', 'message queue', 'waiting messages'], description: 'Messages typed while a worker is busy wait above the message box, each with Remove and Send now, and join the chat once the worker picks them up.', kind: 'feature', since: '0.14.0' },
  { id: 'right-click', label: 'Right-click menu', synonyms: ['right click', 'context menu', 'show in finder', 'download file', 'copy text'], description: 'Right-click a file for Download and Show in Finder, or selected text to Copy it.', kind: 'feature', since: '0.15.0' },
  { id: 'pick-your-view', label: 'Pick your view', synonyms: ['view', 'views', 'office view', 'cards view', 'classic view', 'switch view', 'show home on startup'], description: 'A card each for Office, Cards and Classic on Home, with Try it to switch; and Show Home on startup.', kind: 'feature', since: '0.17.0' },
  { id: 'pam-settings', label: 'Ask Pam to change settings', synonyms: ['pam settings', 'change a setting', 'what is new', "what's new"], description: 'Ask Pam to change a setting the office saves, manage spaces, or say what is new in recent releases.', kind: 'feature', since: '0.17.0' },
  { id: 'pam-feedback', label: 'Feedback from Pam', synonyms: ['submit feedback', 'file an issue', 'pam feedback'], description: "When Pam can't help, she offers to turn it into a feedback issue you post on GitHub from your own account.", kind: 'feature', since: '0.17.0' },
  { id: 'preview-saved-login', label: 'Workers sign in with saved logins', synonyms: ['worker sign in', 'saved login tool', 'two-step login', 'email first login'], description: 'Workers sign in to a site in Preview with its saved login, including two-step sign-ins, and never see the password.', kind: 'feature', since: '0.17.0' },
  { id: 'stepping-away', label: 'Stepping away', synonyms: ['keep awake', 'keep the mac awake', 'stay awake', 'stepping away', 'prevent sleep', 'caffeinate'], description: 'A switch beside the phone button, and on the phone\'s Me tab, that keeps the Mac awake while you\'re away, with a timer; the screen may still sleep.', kind: 'feature', since: '0.18.0' },
  { id: 'classic-left-pane', label: 'Classic left pane', synonyms: ['left pane', 'hire tab', 'workers tab', 'hide left pane', 'three pane', 'resize pane'], description: 'In Classic, Hire and Workers are tabs of a left pane you can resize, or hide with the title bar toggle or by dragging it in.', kind: 'feature', since: '0.18.0' },
  { id: 'worker-terminal', label: 'Worker terminal', synonyms: ['terminal', 'shell', 'command line', 'console', 'run command', 'worker terminal'], description: 'A terminal panel beside a worker chat for running commands in that worker shell, starting a second shell per worker window if needed.', kind: 'feature', since: '0.19.0' },
  { id: 'classic-right-pane', label: 'Classic right pane', synonyms: ['right pane', 'tools pane', 'hide right pane', 'preview tile', 'terminal tile', 'files tile', 'changes tile'], description: 'In Classic, a right pane stays open beside a worker chat with a tile for Preview, Terminal, Files and Changes, so the chat keeps its width when a tool closes; hide it with the top right toggle or by dragging the chat edge across it.', kind: 'feature', since: '0.21.0' },
  { id: 'hire-no-ticket-source', label: 'No ticket source', synonyms: ['no source', 'no tickets', 'repo without tickets', 'ticket source filter'], description: 'The ticket Source filter in Hire has a No source choice, for repos that do not track tickets.', kind: 'feature', since: '0.21.0' },
  { id: 'classic-style-menu', label: 'Classic look', synonyms: ['classic style', 'classic theme', 'light mode', 'dark mode', 'standard', 'dark', 'light', 'classic menu'], description: 'Hovering the Classic button at the bottom opens a menu with Standard, Dark and Light; picking one switches to Classic in that look.', kind: 'feature', since: '0.22.0' },
  { id: 'hire-repo-filter', label: 'Hire repo filter', synonyms: ['repo filter', 'filter repos', 'github repos', 'ticket repos', 'filter tickets by repo'], description: 'With GitHub as the ticket source, the Hire Filter has a Repo section: tick repos to narrow the ticket list and search to them. Each space remembers its choice.', kind: 'feature', since: '0.22.0' },
  { id: 'skills-import-github', label: 'Import skills from GitHub', synonyms: ['import skills', 'github skills', 'add skills from github', 'skills from repo', 'copy skills'], description: 'In Settings → Toolkit → Skills, Import from GitHub takes a GitHub repo or folder link, lists the skills in it, and copies the ticked ones into General skills or a repo\'s skills.', kind: 'feature', since: '0.23.0' },
  { id: 'home-tickets', label: 'Tickets to pick up on Home', synonyms: ['home tickets', 'newest tickets', 'tickets on home', 'latest tickets'], description: 'Home lists the five newest tickets nobody is working on, filtered as in Hire for the current space.', kind: 'feature', since: '0.23.0' },
  { id: 'missions', label: 'Missions', synonyms: ['mission', 'missions', 'goal', 'multi-task', 'split into tasks', 'several prs', 'plan', 'new mission'], description: 'For work bigger than one ticket, Pam plans a mission: a few tasks across your repos, approved once on a card in her chat. The office then hires workers, runs each repo\'s tasks in order, opens one PR per repo and merges it when checks pass. Follow it in the Missions tab beside Hire and Workers, or press New mission there.', kind: 'feature', since: '0.24.0' },
  { id: 'add-mcp-server', label: 'Add an MCP server', synonyms: ['add mcp server', 'add mcp', 'add a server', 'custom mcp', 'remote mcp', 'mcp url', 'mcp headers', 'edit mcp server', 'remove mcp server'], description: 'In Settings → Toolkit → MCPs, Add server takes a web MCP server\'s name, address and optional headers, such as an API key, without editing a tool\'s config. Edit or remove it there, and turn it on to give it to every worker.', tab: 'library', kind: 'feature', since: '0.25.0' },
  { id: 'hire-ticket-sort', label: 'Sort tickets', synonyms: ['sort tickets', 'ticket order', 'oldest tickets', 'sort by title', 'sort by status'], description: 'The Sort menu below search in Hire\'s tickets orders them by Date, Title or Status, in either direction. Each space remembers its choice, and Home\'s Tickets to pick up follows it.', kind: 'feature', since: '0.24.0' },
];

/** Below zero when release `a` is older than `b`, comparing each part as a number: 0.10.0 is newer than 0.9.0. */
function compareVersions(a: string, b: string): number {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  for (let i = 0; i < 3; i++) if ((x![i] ?? 0) !== (y![i] ?? 0)) return (x![i] ?? 0) - (y![i] ?? 0);
  return 0;
}

/**
 * What arrived after a release, newest first: everything after `since`, or,
 * with none given, everything from the last three releases that brought something.
 */
export function whatsNew(since?: string): Capability[] {
  const dated = CAPABILITIES.filter((c) => c.since).sort((a, b) => compareVersions(b.since!, a.since!));
  if (since) return dated.filter((c) => compareVersions(c.since!, since) > 0);
  const last = [...new Set(dated.map((c) => c.since!))].slice(0, 3);
  return dated.filter((c) => last.includes(c.since!));
}

export function capability(id: string): Capability | undefined {
  return CAPABILITIES.find((c) => c.id === id);
}

/** Words that say nothing about which setting is meant. */
const FILLER = new Set(
  'a an and are can change do does find for get have how i in is it me my of off on open please set setting settings the to turn want what where which with you'.split(' '),
);

const words = (text: string): string[] => text.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(' ').filter(Boolean);

/**
 * The best few capabilities for what a user asked, by keywords: a whole
 * synonym or label in the question counts most, then each word of the
 * question in the label or synonyms, then in the description.
 */
export function findCapabilities(query: string, limit = 5): Capability[] {
  const asked = ` ${words(query).join(' ')} `;
  const keys = words(query).filter((w) => !FILLER.has(w));
  if (!keys.length) return [];
  const scored = CAPABILITIES.map((c) => {
    const names = [c.label, c.id, ...c.synonyms].map((n) => words(n).join(' '));
    const nameWords = new Set(names.flatMap((n) => n.split(' ')));
    const described = new Set(words(c.description));
    let score = 0;
    for (const name of names) if (asked.includes(` ${name} `)) score += 3 * name.split(' ').length;
    for (const w of keys) score += nameWords.has(w) ? 2 : described.has(w) ? 1 : 0;
    return { c, score };
  });
  return scored
    .filter((s) => s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((s) => s.c);
}
