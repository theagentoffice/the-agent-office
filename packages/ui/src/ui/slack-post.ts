/**
 * Post in Slack (issue #574): a button beside Mark done on a worker whose PR
 * is ready, to tell a channel about the work. It opens a box with the
 * channel picker, the channel used last for the repo already picked, and the
 * exact words and pictures the office would post, which the owner approves
 * before anything goes out. Nothing is remembered as a standing permission.
 */

import { NO_SLACK, offersMarkDone, type Agent, type Attachment, type SlackPostDraft, type SlackSettings } from '@shared';
import { el } from './dom.js';

/**
 * The workspace that covers a repo, by the same rule the office uses: the
 * one picked for the repo in Settings → Slack; failing that the default
 * workspace, unless it covers only the repos picked for it. Null when none
 * does, or the repo was taken out of Slack.
 */
export function coveringWorkspace(slack: SlackSettings, repoPath: string | null): string | null {
  if (!slack.workspaces.length) return null;
  const choice = repoPath ? slack.repos.find((r) => r.repoPath === repoPath)?.workspaceId : undefined;
  if (choice === NO_SLACK) return null;
  const picked = slack.workspaces.find((w) => w.id === choice);
  if (picked) return picked.id;
  const fallback = slack.workspaces.find((w) => w.id === slack.defaultId) ?? slack.workspaces[0]!;
  return fallback.scope === 'picked' ? null : fallback.id;
}

/** Post in Slack shows exactly when Mark done does, for a worker whose repo a linked workspace covers. */
export function offersSlackPost(agent: Agent, slack: SlackSettings): boolean {
  return offersMarkDone(agent) && !!agent.repoPath && coveringWorkspace(slack, agent.repoPath) !== null;
}

interface DraftState {
  draft?: SlackPostDraft;
  error?: string;
  sending?: boolean;
  /** The channel picked, kept when the panel draws again. */
  channel?: string;
  /** Why the last try did not go out, shown by the Post button. */
  problem?: string;
  /** Where it went, once it did. */
  sent?: string;
}

/** What the box knows per worker, across redraws. */
const drafts = new Map<string, DraftState>();
/** The worker whose box is open, if any. */
let openFor: string | null = null;

export function slackPostOpen(agentId: string): boolean {
  return openFor === agentId;
}

export function toggleSlackPost(agentId: string): void {
  if (openFor === agentId) {
    openFor = null;
    drafts.delete(agentId);
  } else {
    openFor = agentId;
  }
}

export interface SlackPostDeps {
  draft(agentId: string): Promise<SlackPostDraft>;
  send(agentId: string, channel: string): Promise<{ ok: boolean; message: string }>;
  /** Pictures as the chat shows them. */
  files(agentId: string, attachments: Attachment[]): HTMLElement;
  /** Draws the panel again, once the draft or the outcome is in. */
  redraw(): void;
}

/** The box under the worker's buttons: the draft as it would go out, a channel to pick, and Post. */
export function slackPostBox(agent: Agent, deps: SlackPostDeps): HTMLElement {
  const box = el('div', 'ask slack-post');
  const state = drafts.get(agent.id) ?? {};
  if (!drafts.has(agent.id)) {
    drafts.set(agent.id, state);
    void deps
      .draft(agent.id)
      .then((draft) => {
        state.draft = draft;
      })
      .catch((err: Error) => {
        state.error = err.message;
      })
      .finally(() => deps.redraw());
  }
  box.appendChild(el('b', null, `Post ${agent.name}'s work in Slack`));
  if (state.sent) {
    box.appendChild(el('span', 'sub', state.sent));
    return box;
  }
  if (state.error) {
    box.appendChild(el('span', 'sub', state.error));
    return box;
  }
  const { draft } = state;
  if (!draft) {
    box.appendChild(el('span', 'sub', 'Drafting the post…'));
    return box;
  }

  const pick = el('label', 'slack-post-channel');
  pick.appendChild(el('span', 'settings-label', 'Channel'));
  const select = el('select', 'ask-repo');
  select.setAttribute('aria-label', 'Slack channel');
  const none = el('option', null, draft.channels.length ? 'Pick a channel' : 'No channels to post in');
  none.value = '';
  select.appendChild(none);
  const chosen = state.channel ?? draft.channel;
  for (const c of draft.channels) {
    const option = el('option', null, `#${c.name}${c.private ? ' (private)' : ''}`);
    option.value = c.id;
    if (c.id === chosen) option.selected = true;
    select.appendChild(option);
  }
  pick.appendChild(select);
  box.appendChild(pick);

  const text = el('div', 'detail plan');
  text.textContent = draft.text;
  box.appendChild(text);
  if (draft.attachments.length) {
    box.appendChild(deps.files(agent.id, draft.attachments));
    if (!draft.canShare) box.appendChild(el('span', 'sub', 'Add to Slack again in Settings to post the pictures; for now the words go alone.'));
  }
  box.appendChild(el('span', 'sub', `Posted as ${agent.name}, named for your office. Only this once: nothing is remembered.`));
  if (state.problem) box.appendChild(el('div', 'error-box', state.problem));

  const buttons = el('div', 'actions');
  const post = el('button', 'btn small primary', state.sending ? 'Posting…' : 'Post');
  post.disabled = !!state.sending || !select.value;
  select.addEventListener('change', () => {
    state.channel = select.value;
    state.problem = undefined;
    post.disabled = !!state.sending || !select.value;
  });
  post.addEventListener('click', async () => {
    const channel = select.value;
    if (!channel) return;
    state.sending = true;
    state.problem = undefined;
    post.disabled = true;
    post.textContent = 'Posting…';
    // Turned down, the box stays with the reason, so the owner can pick another channel or try again.
    try {
      const said = await deps.send(agent.id, channel);
      if (said.ok) state.sent = said.message;
      else state.problem = said.message;
    } catch (err) {
      state.problem = (err as Error).message;
    } finally {
      state.sending = false;
      deps.redraw();
    }
  });
  const cancel = el('button', 'btn small', 'Cancel');
  cancel.addEventListener('click', () => {
    toggleSlackPost(agent.id);
    deps.redraw();
  });
  buttons.append(post, cancel);
  box.appendChild(buttons);
  return box;
}

/** Forgets a worker's box, as when it leaves. */
export function dropSlackPost(agentId: string): void {
  if (openFor === agentId) openFor = null;
  drafts.delete(agentId);
}

/** For tests. */
export function resetSlackPost(): void {
  openFor = null;
  drafts.clear();
}
