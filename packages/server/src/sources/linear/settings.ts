import type { TrackerSettings, TrackerSettingsUpdate } from '../../protocol.js';
import { expandPath, saveConfigFields, type Config } from '../../config.js';
import { describeRepo } from '../../git/repos.js';
import type { TicketPoller } from '../poller.js';
import type { TrackerSettingsService } from '../tracker.js';
import { disconnectLinear, finishLinearConnect, linearAuth, startLinearConnect } from './connect.js';
import type { LinearSource } from './linear-source.js';

export class LinearSettingsService implements TrackerSettingsService {
  constructor(
    private readonly cfg: Config,
    private readonly source: LinearSource,
    private readonly poller: TicketPoller,
  ) {}

  enabled(): boolean {
    return this.cfg.linear.enabled;
  }

  async view(): Promise<TrackerSettings> {
    const connected = linearAuth(this.cfg).hasTokens();
    return {
      id: 'linear',
      enabled: this.cfg.linear.enabled,
      connected,
      signInWith: 'Linear',
      projectNoun: 'team',
      site: connected && this.cfg.linear.enabled ? await this.source.workspaceUrl() : null,
      projects: this.cfg.linear.teams.map((t) => ({ key: t.key, repo: t.repo ? expandPath(t.repo.path) : null })),
      queryLanguage: null,
      query: null,
      defaultQuery: null,
      inProgressStatuses: this.cfg.linear.inProgressStatuses,
      reviewStatuses: this.cfg.linear.reviewStatuses,
    };
  }

  async update(patch: TrackerSettingsUpdate): Promise<TrackerSettings> {
    const changed: Partial<Config['linear']> = {};
    if (patch.projects) {
      changed.teams = await Promise.all(
        patch.projects.map(async (p) => {
          const key = p.key.trim().toUpperCase();
          if (!/^[A-Z][A-Z0-9_]*$/.test(key)) throw new Error(`"${p.key}" is not a Linear team key.`);
          const existing = this.cfg.linear.teams.find((e) => e.key === key);
          if (!p.repo) return { ...existing, key, repo: null };
          const repo = await describeRepo(p.repo);
          return { ...existing, key, repo: { path: repo.path, baseBranch: existing?.repo?.baseBranch ?? repo.baseBranch } };
        }),
      );
    }
    if (patch.inProgressStatuses) changed.inProgressStatuses = cleanList(patch.inProgressStatuses, 'In Progress');
    if (patch.reviewStatuses) changed.reviewStatuses = cleanList(patch.reviewStatuses, 'review');
    if (patch.enabled !== undefined) changed.enabled = patch.enabled;

    saveConfigFields('linear', changed);
    this.cfg.linear = { ...this.cfg.linear, ...changed };
    await this.apply();
    return this.view();
  }

  connect(): Promise<{ url: string | null }> {
    return startLinearConnect(this.cfg);
  }

  async finishConnect(code: string, state: string | null): Promise<void> {
    await finishLinearConnect(this.cfg, code, state);
    this.cfg.linear.enabled = true;
    saveConfigFields('linear', { enabled: true });
    await this.apply();
  }

  async disconnect(): Promise<void> {
    disconnectLinear(this.cfg);
    this.cfg.linear.enabled = false;
    saveConfigFields('linear', { enabled: false });
    await this.apply();
  }

  async apply(): Promise<void> {
    await this.source.reset();
    await this.poller.setEnabled(this.cfg.linear.enabled);
  }
}

function cleanList(values: string[], what: string): string[] {
  const list = values.map((v) => v.trim()).filter(Boolean);
  if (!list.length) throw new Error(`Give at least one ${what} status name.`);
  return list;
}
