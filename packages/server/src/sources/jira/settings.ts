import type { TrackerSettings, TrackerSettingsUpdate } from '../../protocol.js';
import { expandPath, saveConfigFields, type Config } from '../../config.js';
import { describeRepo } from '../../git/repos.js';
import type { TicketPoller } from '../poller.js';
import type { TrackerSettingsService } from '../tracker.js';
import { disconnectJira, finishJiraConnect, jiraAuth, startJiraConnect } from './connect.js';
import type { JiraSource } from './jira-source.js';

export class JiraSettingsService implements TrackerSettingsService {
  constructor(
    private readonly cfg: Config,
    private readonly source: JiraSource,
    private readonly poller: TicketPoller,
  ) {}

  enabled(): boolean {
    return this.cfg.jira.enabled;
  }

  async view(): Promise<TrackerSettings> {
    const connected = jiraAuth(this.cfg).hasTokens();
    return {
      id: 'jira',
      enabled: this.cfg.jira.enabled,
      connected,
      signInWith: 'Atlassian',
      projectNoun: 'project',
      site: connected && this.cfg.jira.enabled ? await this.source.siteUrl() : null,
      projects: this.cfg.jira.projects.map((p) => ({ key: p.key, repo: p.repo ? expandPath(p.repo.path) : null })),
      queryLanguage: 'JQL',
      query: this.cfg.jira.jql,
      defaultQuery: this.source.defaultQuery(),
      inProgressStatuses: this.cfg.jira.inProgressStatuses,
      reviewStatuses: this.cfg.jira.reviewStatuses,
    };
  }

  async update(patch: TrackerSettingsUpdate): Promise<TrackerSettings> {
    const changed: Partial<Config['jira']> = {};
    if (patch.projects) {
      changed.projects = await Promise.all(
        patch.projects.map(async (p) => {
          const key = p.key.trim().toUpperCase();
          if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`"${p.key}" is not a Jira project key.`);
          const existing = this.cfg.jira.projects.find((e) => e.key === key);
          if (!p.repo) return { ...existing, key, repo: null };
          const repo = await describeRepo(p.repo);
          return { ...existing, key, repo: { path: repo.path, baseBranch: existing?.repo?.baseBranch ?? repo.baseBranch } };
        }),
      );
    }
    if (patch.query !== undefined) changed.jql = patch.query?.trim() || null;
    if (patch.inProgressStatuses) changed.inProgressStatuses = cleanList(patch.inProgressStatuses, 'In Progress');
    if (patch.reviewStatuses) changed.reviewStatuses = cleanList(patch.reviewStatuses, 'review');
    if (patch.enabled !== undefined) changed.enabled = patch.enabled;

    saveConfigFields('jira', changed);
    this.cfg.jira = { ...this.cfg.jira, ...changed };
    await this.apply();
    return this.view();
  }

  connect(): Promise<{ url: string | null }> {
    return startJiraConnect(this.cfg);
  }

  async finishConnect(code: string, state: string | null): Promise<void> {
    await finishJiraConnect(this.cfg, code, state);
    this.cfg.jira.enabled = true;
    saveConfigFields('jira', { enabled: true });
    await this.apply();
  }

  async disconnect(): Promise<void> {
    disconnectJira(this.cfg);
    this.cfg.jira.enabled = false;
    saveConfigFields('jira', { enabled: false });
    await this.apply();
  }

  async apply(): Promise<void> {
    await this.source.reset();
    await this.poller.setEnabled(this.cfg.jira.enabled);
  }
}

function cleanList(values: string[], what: string): string[] {
  const list = values.map((v) => v.trim()).filter(Boolean);
  if (!list.length) throw new Error(`Give at least one ${what} status name.`);
  return list;
}
