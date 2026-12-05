/**
 * Type definitions for the Skills Library.
 *
 * Skills follow the Agent Skills SKILL.md standard: a folder with a SKILL.md
 * whose frontmatter has name and description. The library links them into
 * each tool's skill folder via symlinks.
 */

/** Tool configurations for skill linking. */
export interface ToolPathConfig {
  id: string;
  name: string;
  /** User-level skills folder, e.g. ~/.claude/skills */
  userSkills: string;
  /** Repo-level skills folder relative to repo root, e.g. .claude/skills */
  repoSkills: string;
  /** Every repo-level folder the tool reads skills from, its own first. */
  reads: string[];
  /** Whether this tool follows symlinked skill folders. */
  followsSymlinks: boolean;
  /** Frontmatter key for disabling model invocation, or null if uses separate config. */
  disableInvocationKey: string | null;
  /** Path to tool's config file for settings that aren't in SKILL.md, or null. */
  configPath: string | null;
}

/** All supported tools and their skill paths. */
export const TOOL_PATHS: Record<string, ToolPathConfig> = {
  claude: {
    id: 'claude',
    name: 'Claude Code',
    userSkills: '~/.claude/skills',
    repoSkills: '.claude/skills',
    reads: ['.claude/skills'],
    followsSymlinks: true,
    disableInvocationKey: 'disable-model-invocation',
    configPath: null,
  },
  codex: {
    id: 'codex',
    name: 'Codex',
    userSkills: '~/.agents/skills',
    repoSkills: '.agents/skills',
    reads: ['.agents/skills'],
    followsSymlinks: true,
    disableInvocationKey: null,
    configPath: '~/.codex/config.json',
  },
  cursor: {
    id: 'cursor',
    name: 'Cursor',
    userSkills: '~/.cursor/skills',
    repoSkills: '.cursor/skills',
    reads: ['.cursor/skills', '.agents/skills', '.claude/skills'],
    followsSymlinks: true,
    disableInvocationKey: null,
    configPath: null,
  },
  copilot: {
    id: 'copilot',
    name: 'Copilot',
    userSkills: '~/.copilot/skills',
    repoSkills: '.github/skills',
    reads: ['.github/skills', '.claude/skills', '.agents/skills'],
    followsSymlinks: true,
    configPath: null,
    disableInvocationKey: null,
  },
};

/** Where a skill lives: in the library (global or repo) or in a tool. */
export type SkillScope = 'global' | 'repo' | 'tool';

/** The source of a skill when discovered from a tool. */
export interface ToolSkillSource {
  toolId: string;
  path: string;
}

/** SKILL.md frontmatter fields. */
export interface SkillFrontmatter {
  name: string;
  description: string;
  /** Disable automatic invocation by the model. */
  'disable-model-invocation'?: boolean;
  /** Other frontmatter fields. */
  [key: string]: unknown;
}

/** A skill in the library. */
export interface Skill {
  /** Unique id, derived from folder name. */
  id: string;
  /** Human-readable name from frontmatter. */
  name: string;
  /** Description from frontmatter. */
  description: string;
  /** Where the skill lives. */
  scope: SkillScope;
  /** Repo name when scope is 'repo', null otherwise. */
  repo: string | null;
  /** Full path to the skill folder. */
  path: string;
  /** Raw SKILL.md content. */
  content: string;
  /** Parsed frontmatter. */
  frontmatter: SkillFrontmatter;
  /** Other files in the skill folder. */
  files: string[];
  /** Whether this skill is from a committed repo (read-only). */
  fromRepo: boolean;
  /** Whether this skill is marked as required. */
  required: boolean;
  /** Whether this skill should only be used when explicitly asked. */
  onlyWhenAsked: boolean;
  /** Last modified time of the SKILL.md file. */
  modifiedAt: string;
}

/** Status of a skill's link to a specific tool. */
export type SkillLinkStatus =
  | 'linked'      // ✓ properly linked
  | 'conflict'    // ⚠ tool has a different skill with the same name
  | 'missing'     // – not linked
  | 'from_repo'   // 🔒 committed in repo, read-only
  | 'via_repo'    // committed in another tool's folder that this tool also reads
  | 'copied';     // Tool doesn't follow symlinks, so copied instead

/** A skill found in a tool's folder that isn't in the library yet. */
export interface DiscoveredSkill {
  /** Skill folder name (would become the id). */
  id: string;
  name: string;
  description: string;
  /** Which tool it was found in. */
  toolId: string;
  /** Full path to the skill folder. */
  path: string;
  /** Raw SKILL.md content. */
  content: string;
  frontmatter: SkillFrontmatter;
  files: string[];
}

/** Status of a skill in the sync matrix: one cell per skill × tool. */
export interface SkillToolStatus {
  skillId: string;
  toolId: string;
  status: SkillLinkStatus;
  /** Path where the link/copy exists, or would exist. */
  targetPath: string;
  /** For a committed skill, the repo folder the tool gets it from, e.g. `.agents/skills`. */
  via?: string | null;
  /** Error message if there was a problem checking status. */
  error: string | null;
}

/** The full sync matrix: skills × tools. */
export interface SyncMatrix {
  skills: Skill[];
  tools: ToolPathConfig[];
  /** Map of skillId -> toolId -> status. */
  status: Record<string, Record<string, SkillToolStatus>>;
  /** Skills discovered in tools but not in the library. */
  discovered: DiscoveredSkill[];
}

/** Summary of a sync operation. */
export interface SyncSummary {
  /** Skills that were added or updated. */
  updated: Array<{ id: string; name: string; action: 'added' | 'updated' | 'removed' }>;
  /** Per-repo summaries. */
  repos: Array<{ name: string; total: number; added: number; updated: number }>;
  /** Timestamp of this sync. */
  syncedAt: string;
}

/** Health issues with the skills library. */
export interface SkillsHealth {
  /** Broken symlinks that point nowhere. */
  brokenLinks: Array<{ skillId: string; toolId: string; path: string }>;
  /** Name conflicts where a tool has a different skill with the same name. */
  conflicts: Array<{ skillId: string; toolId: string; existingPath: string }>;
  /** Skills with invalid frontmatter. */
  invalidFrontmatter: Array<{ skillId: string; path: string; error: string }>;
  /** Tools that aren't installed on this machine. */
  missingTools: string[];
}

/** State persisted to skills-state.json. */
export interface SkillsState {
  /** Last sync timestamp, or null if never synced. */
  lastSyncedAt: string | null;
  /** Per-repo last sync timestamps. */
  repoSyncedAt: Record<string, string>;
  /** File modification times at last sync, for out-of-date detection. */
  fileTimestamps: Record<string, number>;
  /** Skills marked as required globally. */
  globalRequired: string[];
  /** Skills marked as required per repo. */
  repoRequired: Record<string, string[]>;
  /** Skills marked as only-when-asked globally. */
  globalOnlyWhenAsked: string[];
  /** Skills marked as only-when-asked per repo. */
  repoOnlyWhenAsked: Record<string, string[]>;
  /** Tools the user turned off per skill, keyed by the skill's sync matrix key; Sync skips them. */
  toolsOff?: Record<string, string[]>;
  /** Tools the user linked a committed repo skill to, keyed like `toolsOff`. */
  toolsOn?: Record<string, string[]>;
  /** Paths of the repos the user added to the library's sidebar; none until they add one. */
  libraryRepos?: string[];
}

/** Options for a hire, including which skills to include. */
export interface HireSkillOptions {
  /** Skills to include for this worker. Null means all available. */
  skills: string[] | null;
  /** Additional required skills for this hire. */
  requiredSkills: string[];
}

/** Record of which skills a worker actually loaded during a session. */
export interface WorkerSkillUsage {
  workerId: string;
  /** Skills that were loaded during the session. */
  loadedSkills: string[];
  /** Timestamp when each skill was loaded. */
  loadedAt: Record<string, string>;
}
