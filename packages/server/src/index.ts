import { CLAUDE_MODEL_MENU, RUNNER_CHOICES, runnerLabel, type Health, type RunnerChoice, type RunnerHealth } from './protocol.js';
import { accountDbPath, adoptSharedState, configPath, enabledRunners, loadConfig, reloadConfig, resolveRunnerChoice, setActiveAccount, STATE_DIR } from './config.js';
import { adoptEnabledRunners, adoptRunnerDefaults, runnerDefault, runnerSettings } from './agents/runner-settings.js';
import { openDb, Repositories } from './db/index.js';
import { EventBus } from './bus.js';
import { Game } from './game/index.js';
import { FactoryWorkSource } from './sources/factory/factory-source.js';
import { JiraSource } from './sources/jira/jira-source.js';
import { TicketPoller } from './sources/poller.js';
import { WorkSources } from './sources/work-source.js';
import { JiraSettingsService } from './sources/jira/settings.js';
import { LinearSource } from './sources/linear/linear-source.js';
import { LinearSettingsService } from './sources/linear/settings.js';
import { GitHubSource } from './sources/github/github-source.js';
import { GitHubSettingsService } from './sources/github/settings.js';
import { GitHubAuth, GITHUB_LOGIN_HINT } from './sources/github/oauth.js';
import { Trackers } from './sources/tracker.js';
import { AgentManager } from './agents/manager.js';
import { buildServer } from './http/server.js';
import { OnboardingService } from './onboarding.js';
import { ClaudeSignIn } from './agents/sign-in.js';
import { ensureSessionToken } from './session.js';
import { forgetRepoCache, listRepos } from './git/repos.js';
import { GitHubAccounts } from './git/github-accounts.js';
import { RepoGitHub } from './git/repo-github.js';
import { writeGeneralAgents } from './skills/general-agents.js';
import { syncAllSkillsToAllTools } from './skills/sync.js';
import { RemoteBridge } from './remote/bridge.js';
import { setSteppingAway, tellDesktopSteppingAway } from './stepping-away.js';
import { MobileAdapter } from './remote/mobile/mobile-adapter.js';
import { SlackService } from './remote/slack.js';
import { oneShot } from './agents/one-shot.js';
import { TELEGRAM_NOTICE, retireTelegram } from './remote/telegram-notice.js';
import { trustSystemCertificates } from './system-ca.js';
import { emitTracking } from './tracking/emit.js';
import { noteCrash } from './tracking/crashes.js';

async function main(): Promise<void> {
  // Watches without changing what a crash does; a rejection Node treats as uncaught lands here too.
  process.on('uncaughtExceptionMonitor', (err) => noteCrash(STATE_DIR, 'server', new Date(), err));
  trustSystemCertificates();
  const cfg = loadConfig();
  adoptRunnerDefaults(cfg);
  const token = ensureSessionToken();

  let db = openDb();
  const repos = new Repositories(db);
  repos.purgeToolkitUsage();
  const bus = new EventBus();
  const game = new Game(repos, bus);

  const factory = new FactoryWorkSource(cfg);
  const jira = new JiraSource(cfg);
  const linear = new LinearSource(cfg);
  const githubAuth = new GitHubAuth(cfg);
  const github = new GitHubSource(cfg, githubAuth);
  const sources = new WorkSources([jira, linear, github, factory]);
  const agents = new AgentManager(cfg, repos, sources, bus, game);
  agents.restoreFromDb();
  // Lessons saved while the model couldn't load have no embedding, so they can't be matched by meaning.
  void repos.memory.reembedAll().catch(() => {});

  /** Toasts for the next window to connect, such as one raised while it was signing in. */
  const heldToasts: string[] = [];

  // Slack rides the relay link too, so a linked office keeps it open with the remote control off.
  const slack: SlackService = new SlackService(cfg, {
    send: (frame) => remote.sendRelay(frame),
    ask: (prompt) => oneShot(cfg, resolveRunnerChoice(cfg), prompt),
    note: (text) => agents.notePam(text),
    changed: (view) => bus.emit({ type: 'slack', slack: view }),
  });
  // Connects once the signed-in window sends a session token.
  const remote = new MobileAdapter(cfg, bus, {
    track: (name, result) => emitTracking(bus, repos, { name, result }),
    keepOpen: () => slack.wantsRelay,
    // Back on the relay: a job's posts it never answered go again (issue #574).
    onOpen: () => slack.reconnected(),
    onFrame: (frame) => {
      if (frame.t === 'slack') void slack.handle(frame).catch((err) => console.error('[slack] could not answer:', (err as Error).message));
      else if (frame.t === 'slack.link') void slack.link(frame).then(() => remote.refresh());
      else if (frame.t === 'slack.posted' || frame.t === 'slack.upload.url') slack.posted(frame);
      else if (frame.t === 'slack.unlink') {
        slack.forget(typeof frame.team === 'string' ? frame.team : undefined);
        void remote.refresh();
      }
    },
  });
  agents.attachSlack(slack);
  const remoteBridge = new RemoteBridge(bus, repos, agents, remote, {
    repos: () => listRepos(cfg),
    personas: () => cfg.personas,
    health: () => health(),
    enabledRunners: () => enabledRunners(cfg),
    defaultRunner: () => resolveRunnerChoice(cfg),
    defaultPermission: () => cfg.agents.permission,
    autoApprove: () => cfg.agents.autoApprove === true,
    runnerDefault: (id) => runnerDefault(cfg, id),
    workersSort: () => cfg.workersSort,
    steppingAway: () => cfg.steppingAway,
    setSteppingAway: (on) => setSteppingAway(cfg, bus, on),
  });
  remoteBridge.start();
  tellDesktopSteppingAway(cfg, bus);

  const checking = (): RunnerHealth => ({ status: 'checking', error: null, version: null });
  let cliHealth: Pick<Health, 'runners' | 'modelMenu'> = {
    runners: Object.fromEntries(RUNNER_CHOICES.map((id) => [id, checking()])) as Record<RunnerChoice, RunnerHealth>,
    modelMenu: CLAUDE_MODEL_MENU,
  };
  /** The lights and the first-day sign-in follow the default agent for new hires. */
  const defaultReady = () => cliHealth.runners[resolveRunnerChoice(cfg)].status === 'ok';
  /** Shows these agents being checked until they answer, so the page can say so straight away. */
  const markChecking = (ids: readonly RunnerChoice[]) => {
    // Its dropdowns keep the models from its last check while it is checked again.
    const again = (id: RunnerChoice): RunnerHealth => ({ ...checking(), modelMenu: cliHealth.runners[id].modelMenu ?? null });
    cliHealth = { ...cliHealth, runners: { ...cliHealth.runners, ...Object.fromEntries(ids.map((id) => [id, again(id)])) } };
    bus.emit({ type: 'health', health: health() });
  };

  const onUpdate = () => {
    const tickets = repos.listTickets();
    bus.emit({ type: 'ticket.list', tickets, health: health() });
    // Seat anyone already working: a ticket in progress with a worktree on
    // disk should show up at a desk without the user having to hire it again.
    void agents.adoptWorktrees(tickets);
  };
  const factoryPoller = new TicketPoller(
    factory, repos, cfg.factory.pollSeconds,
    '8090 is not connected. Connect it in Settings.', onUpdate,
  );
  const jiraPoller = new TicketPoller(
    jira, repos, cfg.jira.pollSeconds, 'Jira is not connected. Connect it in Settings.', onUpdate,
  );
  const linearPoller = new TicketPoller(
    linear, repos, cfg.linear.pollSeconds, 'Linear is not connected. Connect it in Settings.', onUpdate,
  );
  const githubPoller = new TicketPoller(github, repos, cfg.github.pollSeconds, GITHUB_LOGIN_HINT, onUpdate);
  const pollers = [jiraPoller, linearPoller, githubPoller, factoryPoller];
  const trackers = new Trackers(cfg, [
    { source: jira, poller: jiraPoller, settings: new JiraSettingsService(cfg, jira, jiraPoller) },
    { source: linear, poller: linearPoller, settings: new LinearSettingsService(cfg, linear, linearPoller) },
    { source: github, poller: githubPoller, settings: new GitHubSettingsService(cfg, github, githubPoller, githubAuth) },
  ]);

  const health = (): Health => {
    const f = factoryPoller.getHealth();
    return {
      factory: cfg.factory.enabled ? f.status : 'disabled',
      factoryError: cfg.factory.enabled ? f.error : null,
      factoryLastPoll: f.lastPoll,
      tracker: trackers.health(),
      trackers: trackers.healths(),
      ...cliHealth,
    };
  };

  // Each quest's step, read from the office as it is now.
  const onboarding = new OnboardingService(repos, bus, game, {
    power: defaultReady,
    code: async () => (await listRepos(cfg)).length > 0,
    // Every worker ever hired counts, fired and finished ones included.
    hire: () => repos.countAgents() > 0,
  }, agents);
  bus.subscribe((e) => {
    if (e.type === 'agent.created') void onboarding.check();
  });

  agents.onCliChecked = (mode, result) => {
    const isDefault = mode === resolveRunnerChoice(cfg);
    cliHealth = {
      runners: {
        ...cliHealth.runners,
        [mode]: {
          status: result.ok ? 'ok' : 'error',
          error: result.error,
          version: result.version,
          modelMenu: result.ok && result.hasMenu ? result.modelMenu : (cliHealth.runners[mode].modelMenu ?? null),
        },
      },
      modelMenu: isDefault ? result.modelMenu : cliHealth.modelMenu,
    };
    bus.emit({ type: 'health', health: health() });
    // An office from before the enabled list turns on what passed, once every agent has answered.
    if (adoptEnabledRunners(cfg, cliHealth.runners)) bus.emit({ type: 'runners', ...runnerSettings(cfg) });
    // The first-day sign-in step finishes itself the moment the CLI answers.
    if (isDefault && result.ok) void onboarding.check();
  };

  // The dot has to follow the runner in Settings, not only the one found at launch.
  const refreshCliHealth = () => void agents.checkAgentCli();
  /** Checks every agent, for Settings; the default's check also builds the model menu. */
  const refreshAllRunners = (announce = false) => {
    void agents.checkAllRunners().then((results) => {
      if (!announce) return;
      const id = resolveRunnerChoice(cfg);
      const result = results[id];
      if (result.ok) {
        console.log(`${runnerLabel(id)}: ${result.version}`);
      } else {
        console.warn(
          `${runnerLabel(id)} not usable: ${result.error}\n` +
            '  Agents cannot start until the CLI is installed and signed in on this machine.',
        );
      }
    });
  };
  const recheckRunner = (id: RunnerChoice) => {
    markChecking([id]);
    if (id === resolveRunnerChoice(cfg)) refreshCliHealth();
    else void agents.checkRunner(id);
  };

  // Signing Claude Code in from the office: when it ends, look at the CLI again, which checks the quests.
  const claudeSignIn = new ClaudeSignIn((error) => {
    if (error) bus.toast(`Claude Code sign-in did not finish: ${error}`, 'error', null, 'sign_in');
    // Checking the CLI takes a couple of seconds; say so straight away, so the page can show it.
    recheckRunner('claude');
  });

  // Each repo's PRs are read as the account the repo is worked as, connected
  // in Settings → Repos or signed in to gh, never GitHub Issues' token: that
  // is a ticket source, and plenty of offices track tickets elsewhere.
  const repoGitHub: RepoGitHub = new RepoGitHub(cfg, githubAuth, async (repo): Promise<string | null> => githubAccounts.workersLogin(repo, await listRepos(cfg)));
  const githubAccounts: GitHubAccounts = new GitHubAccounts(cfg, repoGitHub);
  agents.githubEnv = async (repoPath) => githubAccounts.workerEnv(repoPath, await listRepos(cfg));
  agents.attachGitHub({ api: repoGitHub.api(), accounts: async () => githubAccounts.check(await listRepos(cfg)) });

  // Initialize PR watching if enabled. The watcher polls GitHub for PR status
  // on the workers' own PRs the user turned watching on for, and messages them to
  // fix failing checks, conflicts, or review comments. With it off, only goal
  // PRs are watched, to see them merge (issue #72).
  const startPrWatcher = async (): Promise<void> => {
    agents.initPrWatcher(repoGitHub.api());
  };

  let activeAccount: string | null = null;
  /** Returns whether the office moved to another account; signing in again as the same one changes nothing. */
  const switchAccount = async (userId: string): Promise<boolean> => {
    if (activeAccount === userId) return false;
    const nextPath = accountDbPath(userId);
    for (const poller of pollers) poller.stop();
    const next = openDb(nextPath);
    await agents.shutdown();
    await remote.switchAccount();
    // Config, tokens, notes and skills are this user's from here on, not the last one's.
    setActiveAccount(userId);
    adoptSharedState(userId);
    reloadConfig(cfg);
    bus.emit({ type: 'slack', slack: slack.view() });
    // Stepping away is this user's too: the desktop app keeps the Mac awake, or lets it sleep, as they left it.
    bus.emit({ type: 'steppingAway', since: cfg.steppingAway });
    if (retireTelegram()) heldToasts.push(TELEGRAM_NOTICE);
    // The repo picker is cached from the last user's repo list.
    forgetRepoCache();
    repoGitHub.reset();
    repos.switchDatabase(next);
    repos.purgeToolkitUsage();
    void repos.memory.reembedAll().catch(() => {});
    db = next;
    activeAccount = userId;
    // This user's first day is their own: look at their agent again (their config may name
    // another one) and at their steps now, before the slower restarts below, so signing in
    // to the office turns the lights on straight away. Until their agent answers, the last
    // account's answer does not count for them: the sign-in step waits for it.
    markChecking(RUNNER_CHOICES);
    refreshAllRunners();
    void onboarding.check();
    await factory.reset();
    agents.restoreAccount();
    // Pam is at reception again, for an introduction this user is owed.
    onboarding.introducePam();
    // Pick up the workers the last restart, or switching away, cut off. Only here and
    // not at boot: before sign-in the office is on the shared database, and the first
    // sign-in would stop anyone resumed there straight away.
    // Then the goals carry on (issue #72): what became ready while the office was closed starts now.
    void agents.resumeCrashed().then(() => agents.startGoals());
    // The personas are this user's, and may have been edited in config.json while the office was closed.
    writeGeneralAgents(cfg.personas);
    syncAllSkillsToAllTools();
    // Each user's own config decides what polls, not what the last user had running.
    if (cfg.factory.enabled) factoryPoller.start();
    else repos.replaceTickets('8090', []);
    await trackers.start();
    await startPrWatcher();
    bus.emit({ type: 'ticket.list', tickets: repos.listTickets(), health: health() });
    return true;
  };

  const app = await buildServer({
    cfg, repos, bus, game, agents, pollers, factory, factoryPoller, trackers, token, health, refreshCliHealth, recheckRunner, runnerHealth: () => cliHealth.runners, onboarding, switchAccount,
    claudeSignIn,
    onClientConnected: () => {
      for (const text of heldToasts.splice(0)) bus.toast(text, 'info');
    },
    remote,
    slack,
    githubAccounts,
    repoGitHub,
  });

  await startPrWatcher();

  console.log(`\nThe Agent Office is listening on http://127.0.0.1:${cfg.port}`);
  console.log(`Config: ${configPath()}`);
  refreshAllRunners(true);

  let closing = false;
  const shutdown = async (signal: string) => {
    if (closing) return;
    closing = true;
    console.log(`\n${signal}: closing the office.`);
    for (const p of pollers) p.stop();
    claudeSignIn.cancel();
    await agents.shutdown();
    await remote.stop();
    await sources.close();
    await app.close().catch(() => {});
    db.close();
    process.exit(0);
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  console.error(`\nThe Agent Office failed to start: ${(err as Error).message}`);
  if ((err as Error).stack) console.error((err as Error).stack);
  process.exit(1);
});
