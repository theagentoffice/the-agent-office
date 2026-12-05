/**
 * Settings → Slack (issue #546): Add to Slack, the linked workspace and
 * Slack name, and how Pam posts in a thread the owner sends the office, or
 * in a channel picked with # in a chat (issue #564).
 * Linking finishes in the browser; the card updates when the office hears.
 */
import { NO_SLACK, type SlackSettings } from '@shared';
import { api } from '../net/client.js';
import type { Store } from '../state/store.js';
import { el } from './dom.js';
import { bindLive } from './offices.js';
import { settingCard, subSetting } from './setting-card.js';

export function repoToggle(
  slack: Pick<SlackSettings, 'workspaces' | 'defaultId' | 'repos'>,
  workspaceId: string,
  repoPath: string,
): { checked: boolean; tick: string | null; untick: string | null; note: string | null } {
  const choice = slack.repos.find((r) => r.repoPath === repoPath)?.workspaceId ?? null;
  const elsewhere = slack.workspaces.find((w) => w.id === choice && w.id !== workspaceId);
  const note = choice === NO_SLACK ? 'No Slack' : elsewhere ? `in ${elsewhere.team || elsewhere.id}` : null;
  const all = workspaceId === slack.defaultId && slack.workspaces.find((w) => w.id === workspaceId)?.scope === 'all';
  if (all) return { checked: choice !== NO_SLACK && !elsewhere, tick: null, untick: NO_SLACK, note };
  return { checked: choice === workspaceId, tick: workspaceId, untick: null, note };
}

export function autoPrSwitch(on: boolean, onChange: (on: boolean) => void): HTMLElement {
  const toggle = el('label', 'perk-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = on;
  input.setAttribute('aria-label', 'Create PR automatically');
  input.addEventListener('change', () => onChange(input.checked));
  toggle.append(input, el('span', 'perk-slider'));
  return toggle;
}

export function slackSection(store: Store): HTMLElement {
  const card = el('div', 'slack-card');
  let note: string | null = null;
  let busy = false;

  const act = async (work: () => Promise<unknown>): Promise<void> => {
    busy = true;
    note = null;
    draw(store.state.slack);
    try {
      await work();
    } catch (err) {
      note = (err as Error).message;
    } finally {
      busy = false;
      draw(store.state.slack);
    }
  };

  const button = (label: string, className: string, onClick: () => void): HTMLButtonElement => {
    const b = el('button', className, label);
    b.type = 'button';
    b.addEventListener('click', onClick);
    return b;
  };

  const connect = () => void act(async () => {
    const { url } = await api.slackConnect();
    window.open(url, '_blank', 'noopener');
    note = 'Finish in your browser. This card updates once Slack is linked.';
  });

  let openFor: string | null = null;
  let focusRepo: string | null = null;
  const outside = (e: PointerEvent): void => {
    const target = e.target as Element | null;
    if (!(target && card.contains(target) && target.closest('.repo-multi'))) setOpen(null);
  };
  const setOpen = (id: string | null): void => {
    openFor = id;
    focusRepo = null;
    for (const pop of card.querySelectorAll<HTMLElement>('.repo-multi-pop')) pop.hidden = pop.dataset.workspace !== id;
    for (const b of card.querySelectorAll<HTMLElement>('.repo-multi-btn')) b.setAttribute('aria-expanded', String(b.dataset.workspace === id));
    if (id) document.addEventListener('pointerdown', outside);
    else document.removeEventListener('pointerdown', outside);
  };

  const repoPicker = (slack: SlackSettings, workspace: SlackSettings['workspaces'][number], who: string): HTMLElement => {
    const anchor = el('div', 'repo-multi');
    const all = workspace.id === slack.defaultId && workspace.scope === 'all';
    const states = store.state.repos.map((repo) => ({ repo, ...repoToggle(slack, workspace.id, repo.path) }));
    const ticked = states.filter((s) => s.checked).map((s) => s.repo.name);
    const left = states.filter((s) => !s.checked).map((s) => s.repo.name);
    const summary = all ? (left.length ? `All repos except ${left.join(', ')}` : 'All repos') : ticked.length ? ticked.join(', ') : 'No repos';
    const pick = el('button', 'dropdown ask-repo repo-multi-btn', summary);
    pick.type = 'button';
    pick.dataset.workspace = workspace.id;
    pick.setAttribute('aria-haspopup', 'true');
    pick.setAttribute('aria-expanded', String(openFor === workspace.id));
    pick.setAttribute('aria-label', `Repos for ${who}`);
    pick.addEventListener('click', () => setOpen(openFor === workspace.id ? null : workspace.id));
    const pop = el('div', 'repo-multi-pop');
    pop.dataset.workspace = workspace.id;
    pop.setAttribute('role', 'group');
    pop.setAttribute('aria-label', `Repos for ${who}`);
    pop.hidden = openFor !== workspace.id;
    if (workspace.id === slack.defaultId) {
      for (const [scope, text] of [['all', 'Every repo not picked for another workspace'], ['picked', 'Only the repos ticked']] as const) {
        const label = el('label', 'check');
        const radio = el('input');
        radio.type = 'radio';
        radio.name = `slack-scope-${workspace.id}`;
        radio.checked = workspace.scope === scope;
        radio.dataset.repo = `scope:${scope}`;
        radio.addEventListener('change', () => {
          focusRepo = radio.dataset.repo!;
          void act(() => api.slackSetScope(workspace.id, scope));
        });
        label.append(radio, el('span', null, text));
        pop.appendChild(label);
      }
    }
    for (const { repo, checked, tick, untick, note } of states) {
      const label = el('label', 'check');
      label.title = repo.path;
      const box = el('input');
      box.type = 'checkbox';
      box.checked = checked;
      box.dataset.repo = repo.path;
      box.addEventListener('change', () => {
        focusRepo = repo.path;
        void act(() => api.slackSetRepo(repo.path, box.checked ? tick : untick));
      });
      label.append(box, el('span', null, repo.name));
      if (note) label.appendChild(el('span', 'repo-multi-main', note));
      pop.appendChild(label);
    }
    anchor.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape' || pop.hidden) return;
      e.stopPropagation();
      setOpen(null);
      pick.focus();
    });
    anchor.append(pick, pop);
    return anchor;
  };

  const draw = (slack: SlackSettings): void => {
    const top = settingCard(
      'Slack',
      'Send any Slack thread to Pam from ⋯ → Send to my office: she summarizes it, saves it as an idea or makes a ticket and starts work on it. Mention @TheAgentOffice to ask her anything about the office. Only you can ask her; your coworkers just see her answers. Type # in a chat to have Pam or a worker post in one of your channels; you approve every post.',
      [button('Add to Slack', 'btn small primary', connect)],
    );
    top.id = 'slackCard';
    const parts: HTMLElement[] = [];
    for (const workspace of slack.workspaces) {
      const who = [workspace.team, workspace.name].filter(Boolean).join(' · ') || 'Your Slack workspace';
      const actions: Node[] = [];
      if (workspace.id === slack.defaultId) actions.push(el('span', 'pill pill-ok', 'Default'));
      else {
        const pick = button('Make default', 'btn small', () => void act(() => api.slackSetDefault(workspace.id)));
        pick.title = 'Repos not listed below go to this workspace.';
        actions.push(pick);
      }
      actions.push(button('Disconnect', 'btn small danger', () => void act(() => api.slackDisconnect(workspace.id))));
      if (workspace.needsRelink) actions.unshift(button('Add to Slack again', 'btn small primary', connect));
      const about: Node[] = [repoPicker(slack, workspace, who)];
      if (workspace.needsRelink) about.unshift(el('span', 'm', 'Linked before the office could post in channels or share screenshots. Add to Slack again to pick this workspace’s channels with # in a chat and have Pam post screenshots in a thread.'));
      parts.push(subSetting(who, about, actions));
    }
    if (slack.workspaces.length) {
      parts.push(subSetting(
        'Repos',
        'Pick the repos each workspace covers. A repo belongs to one workspace: picking it in one takes it out of the others. The default workspace can instead cover every repo not picked elsewhere; then unticking a repo there keeps it out of Slack. In each workspace Pam answers only about its repos and makes tickets only for them.',
      ));
      parts.push(subSetting(
        'Create PR automatically',
        'When a worker on a Slack job finishes, it opens the PR without waiting to be asked, and the link goes to the thread.',
        [autoPrSwitch(slack.autoPr, (on) => void act(() => api.slackSetAutoPr(on)))],
      ));
    }
    if (note) {
      const line = el('span', 'msg-line why', note);
      line.setAttribute('role', 'status');
      parts.push(line);
    }
    if (busy) for (const b of [top, ...parts].flatMap((n) => [...n.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input')])) b.disabled = true;
    top.append(...parts);
    card.replaceChildren(top);
    if (openFor && focusRepo) {
      const pop = [...card.querySelectorAll<HTMLElement>('.repo-multi-pop')].find((p) => p.dataset.workspace === openFor);
      [...(pop?.querySelectorAll<HTMLInputElement>('input') ?? [])].find((i) => i.dataset.repo === focusRepo)?.focus();
    }
  };

  let shown = store.state.slack;
  let shownRepos = store.state.repos;
  draw(shown);
  if (!shownRepos.length) void store.loadRepos();
  bindLive(store, card, () => {
    if (busy || (store.state.slack === shown && store.state.repos === shownRepos)) return;
    // Linked from the browser: the "finish in your browser" note has done its job.
    if (store.state.slack.workspaces.length > shown.workspaces.length) note = null;
    shown = store.state.slack;
    shownRepos = store.state.repos;
    draw(shown);
  });
  return card;
}
