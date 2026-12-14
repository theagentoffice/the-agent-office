/**
 * Utilities for the public repo's issues, where feedback goes.
 */

import type { FeedbackDraft } from '@shared';

/** The public repo whose issues take feedback (owner/repo format). */
export const FEEDBACK_REPO = 'theagentoffice/the-agent-office';

/** The full URL to the public repo. */
export const FEEDBACK_REPO_URL = `https://github.com/${FEEDBACK_REPO}`;

/** Extracts macOS version from the user agent, e.g. "15.0" from "Mac OS X 15_0". */
export function getMacOsVersion(): string {
  const match = navigator.userAgent.match(/Mac OS X (\d+[._]\d+(?:[._]\d+)?)/);
  if (!match?.[1]) return '';
  return match[1].replace(/_/g, '.');
}

/** Gets the app version from the desktop bridge if available. */
export async function getAppVersion(): Promise<string> {
  const desktop = (window as unknown as { desktop?: { updateState?: () => Promise<{ current: string } | null> } }).desktop;
  if (!desktop?.updateState) return '';
  try {
    const state = await desktop.updateState();
    return state?.current ?? '';
  } catch {
    return '';
  }
}

/** Runner display name for the feedback form. */
export function runnerDisplayName(runner: string): string {
  switch (runner) {
    case 'claude': return 'Claude Code';
    case 'acp': return 'Cursor';
    case 'codex': return 'Codex';
    case 'copilot': return 'Copilot';
    default: return runner;
  }
}

export interface FeedbackUrlParams {
  template: 'bug_report' | 'feature_request';
  version?: string;
  runner?: string;
  macos?: string;
  /** The issue's title, and its description where the repo has no form, as on Pam's feedback card (issue #822). */
  title?: string;
  body?: string;
  /** The form's boxes by id, such as what-happened, filled in once the repo has the forms. */
  fields?: Record<string, string>;
}

/** The longest link the new issue opens from. */
export const FEEDBACK_URL_MAX = 8000;

/** The version, agent and macOS lines under a description. */
export function feedbackDetails(params: Pick<FeedbackUrlParams, 'version' | 'runner' | 'macos'>): string {
  return [
    params.version && `App version: ${params.version}`,
    params.runner && `Agent: ${params.runner}`,
    params.macos && `macOS: ${params.macos}`,
  ].filter(Boolean).join('\n');
}

/** Builds a GitHub issue URL with pre-filled fields. */
export function buildFeedbackUrl(params: FeedbackUrlParams): string {
  const url = new URL(`https://github.com/${FEEDBACK_REPO}/issues/new`);
  url.searchParams.set('template', `${params.template}.yml`);
  if (params.version) url.searchParams.set('version', params.version);
  if (params.runner) url.searchParams.set('runner', params.runner);
  if (params.macos) url.searchParams.set('macos', params.macos);
  if (params.title) url.searchParams.set('title', params.title);
  if (params.body) url.searchParams.set('body', params.body);
  for (const [id, text] of Object.entries(params.fields ?? {})) if (text) url.searchParams.set(id, text);
  return url.toString();
}

/** The link for the Settings bug and feature buttons, with the details in the description since the repo has no forms. */
export function feedbackSettingsUrl(params: Pick<FeedbackUrlParams, 'template' | 'version' | 'runner' | 'macos'>): string {
  return buildFeedbackUrl({ ...params, body: feedbackDetails(params) });
}

/** The two required boxes of each form, by id and label, which Pam's card shows as `problem` and `wanted`. */
export const FEEDBACK_FORMS = {
  bug: { template: 'bug_report', boxes: [{ id: 'what-happened', label: 'What happened?' }, { id: 'expected', label: 'What did you expect?' }] },
  feature: { template: 'feature_request', boxes: [{ id: 'problem', label: 'What problem does this solve?' }, { id: 'solution', label: 'How would you want it to work?' }] },
} as const;

/** What Pam's card adds under the description. */
export function feedbackDraftDetails(draft: FeedbackDraft): Pick<FeedbackUrlParams, 'version' | 'runner' | 'macos'> {
  return { version: draft.version ?? '', runner: draft.runner, macos: draft.macos ?? '' };
}

/**
 * The link for Pam's card, with its title and two boxes as the user edited
 * them: each box in its form, and both under their labels, with the details,
 * as the description where the repo has no form yet. Never cut: a draft too
 * long for the link is one the card won't open (feedbackDraftTooLong).
 */
export function feedbackDraftUrl(draft: FeedbackDraft, title: string, texts: readonly [string, string]): string {
  const form = FEEDBACK_FORMS[draft.kind];
  const details = feedbackDraftDetails(draft);
  const boxes = texts.map((t) => t.trim());
  return buildFeedbackUrl({
    template: form.template,
    ...details,
    title: title.trim(),
    body: [...form.boxes.map((b, i) => boxes[i] && `### ${b.label}\n\n${boxes[i]}`), feedbackDetails(details)].filter(Boolean).join('\n\n'),
    fields: Object.fromEntries(form.boxes.map((b, i) => [b.id, boxes[i] ?? ''])),
  });
}

/** Whether the draft as edited makes a link longer than GitHub takes, so the card asks for it shorter. */
export function feedbackDraftTooLong(draft: FeedbackDraft, title: string, texts: readonly [string, string]): boolean {
  return feedbackDraftUrl(draft, title, texts).length > FEEDBACK_URL_MAX;
}
