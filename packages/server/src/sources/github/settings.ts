import type { TrackerSettings, TrackerSettingsUpdate } from '../../protocol.js';
import { expandPath, saveConfigFields, type Config } from '../../config.js';
import { describeRepo } from '../../git/repos.js';
import type { TicketPoller } from '../poller.js';
import type { TrackerSettingsService } from '../tracker.js';
import type { GitHubSource } from './github-source.js';
import { isRepoName } from './keys.js';
import type { GitHubAuth } from './oauth.js';

export class GitHubSettingsService implements TrackerSettingsService {
  constructor(
    private readonly cfg: Config,
    private readonly source: GitHubSource,
    private readonly poller: TicketPoller,
    private readonly auth: GitHubAuth,
  ) {}

  enabled(): boolean {
    return this.cfg.github.enabled;
  }

  async view(): Promise<TrackerSettings> {
    const connected = this.auth.hasToken();
    const login = connected && this.cfg.github.enabled ? await this.source.login().catch(() => null) : null;
    return {
      id: 'github',
      enabled: this.cfg.github.enabled,
      connected,
      signInWith: 'GitHub',
      connectedNote: 'Missing an organization’s issues? An owner of that organization may need to approve The Agent Office in GitHub.',
      statusesAreLabels: true,
      projectNoun: 'repo',
      site: login ? `https://${this.cfg.github.host}/${login}` : null,
      projects: this.cfg.github.repos.map((r) => ({ key: r.key, repo: r.repo ? expandPath(r.repo.path) : null })),
      queryLanguage: null,
      query: null,
      defaultQuery: null,
      inProgressStatuses: this.cfg.github.inProgressStatuses,
      reviewStatuses: this.cfg.github.reviewStatuses,
    };
  }

  async update(patch: TrackerSettingsUpdate): Promise<TrackerSettings> {
    const changed: Partial<Config['github']> = {};
    if (patch.projects) {
      changed.repos = await Promise.all(
        patch.projects.map(async (p) => {
          const key = p.key.trim();
          if (!isRepoName(key)) throw new Error(`"${p.key}" is not a GitHub repo. Give it as owner/repo.`);
          const existing = this.cfg.github.repos.find((e) => e.key.toLowerCase() === key.toLowerCase());
          if (!p.repo) return { key, repo: null };
          const repo = await describeRepo(p.repo);
          return { key, repo: { path: repo.path, baseBranch: existing?.repo?.baseBranch ?? repo.baseBranch } };
        }),
      );
    }
    if (patch.inProgressStatuses) changed.inProgressStatuses = cleanList(patch.inProgressStatuses, 'in-progress');
    if (patch.reviewStatuses) changed.reviewStatuses = cleanList(patch.reviewStatuses, 'review');
    if (patch.enabled !== undefined) {
      if (patch.enabled && !this.auth.hasToken()) throw new Error('Connect GitHub Issues first.');
      changed.enabled = patch.enabled;
    }

    saveConfigFields('github', changed);
    this.cfg.github = { ...this.cfg.github, ...changed };
    await this.apply();
    return this.view();
  }

  /** GitHub's consent page, opened by the Settings card. The office user's session pays for the code exchange. */
  async connect(opts: { session?: string | null } = {}): Promise<{ url: string | null }> {
    return { url: await this.auth.start(opts.session) };
  }

  async finishConnect(code: string, state: string | null): Promise<void> {
    await this.auth.finish(code, state);
    this.cfg.github.enabled = true;
    saveConfigFields('github', { enabled: true });
    await this.apply();
  }

  async disconnect(): Promise<void> {
    this.auth.forget();
    this.cfg.github.enabled = false;
    saveConfigFields('github', { enabled: false });
    await this.apply();
  }

  async apply(): Promise<void> {
    await this.source.reset();
    await this.poller.setEnabled(this.cfg.github.enabled && this.auth.hasToken());
  }
}

function cleanList(values: string[], what: string): string[] {
  const list = values.map((v) => v.trim()).filter(Boolean);
  if (!list.length) throw new Error(`Give at least one ${what} label.`);
  return list;
}
