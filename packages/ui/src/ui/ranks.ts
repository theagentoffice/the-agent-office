import {
  COMPETITIVE_MIN_PLAYERS,
  COMPETITIVE_RANKS,
  RANKS,
  competitiveRank,
  rankIndex,
  rankName,
  xpForLevel,
  type CompetitiveRankId,
} from '@shared';
import type { Store } from '../state/store.js';
import { $, clear, el } from './dom.js';
import { cloudProgress, progressView } from './tracking.js';
import { LEADERBOARD_TOP, loadLeaderboard, type LeaderboardPeriod, type LeaderboardRow } from './auth.js';
import { avatarImg, type AvatarDocument } from './avatar.js';
import { BADGE_ART, INK, TILES } from './rank-art.js';

const SVG_NS = 'http://www.w3.org/2000/svg';
const CEREMONY_MS = 8000;
const CONFETTI = 28;

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>): SVGElementTagNameMap[K] {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, String(v));
  return node;
}

function badgeAt(index: number, size: number): SVGSVGElement {
  const root = svg('svg', { viewBox: '0 0 40 40', width: size, height: size, 'aria-hidden': 'true', class: 'rank-badge' });
  root.appendChild(svg('rect', { x: 1, y: 1, width: 38, height: 38, rx: 9, fill: TILES[Math.floor(index / 4)] as string, stroke: INK, 'stroke-width': 2 }));
  const art = svg('g', { stroke: INK, 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' });
  for (const [tag, attrs] of BADGE_ART[index] ?? []) art.appendChild(svg(tag, attrs));
  root.appendChild(art);
  return root;
}

export function rankBadge(level: number, size = 28): SVGSVGElement {
  return badgeAt(rankIndex(level), size);
}

export function competitiveBadge(rank: CompetitiveRankId, size = 28): SVGSVGElement {
  return badgeAt(competitiveRank(rank).badgeIndex, size);
}

export function leaderboardRankName(row: Pick<LeaderboardRow, 'competitive_rank' | 'level'>): string {
  return row.competitive_rank ? competitiveRank(row.competitive_rank).name : rankName(row.level);
}

/** "Lv N", or null for a player whose competitive rank stands in for their level. */
export function levelLabel(level: number, competitive: CompetitiveRankId | null): string | null {
  return competitive ? null : `Lv ${level}`;
}

/** The Progress tab's subtitle: level and rank progress, or just the xp total once a competitive rank applies. */
export function progressSubtitle(
  { xp, level, xpIntoLevel, xpPerLevel }: { xp: number; level: number; xpIntoLevel: number; xpPerLevel: number },
  competitive: CompetitiveRankId | null,
): string {
  const total = `${xp.toLocaleString()} xp total`;
  if (competitive) return total;
  const barXp = `Level ${level} · ${xpIntoLevel.toLocaleString()} / ${xpPerLevel.toLocaleString()} xp to next level · ${total}`;
  const next = RANKS.findIndex((_, i) => i + 1 > level);
  return next === -1
    ? `${barXp} · top rank reached`
    : `${barXp} · ${(xpForLevel(next + 1) - xp).toLocaleString()} xp to ${RANKS[next]}`;
}

/** The picture beside a leaderboard name: theirs, or the default bot when there is none or it fails to load. */
export function leaderboardAvatar(row: Pick<LeaderboardRow, 'avatar_url' | 'username'>, doc?: AvatarDocument): HTMLImageElement {
  return avatarImg(row.avatar_url, row.username, 28, doc);
}

export function leaderboardLeaders(rows: LeaderboardRow[], visible = LEADERBOARD_TOP): LeaderboardRow[] {
  return rows.filter((row) => row.position <= visible);
}

export function pinnedLeaderboardRow(rows: LeaderboardRow[], visible = LEADERBOARD_TOP): LeaderboardRow | null {
  return rows.find((row) => row.is_me && row.position > visible) ?? null;
}

/** The ranks list behind the HUD's level chip, and the promotion ceremony. */
export function mountRanks(
  store: Store,
  leaderboardLoader: (period: LeaderboardPeriod) => Promise<LeaderboardRow[]> = loadLeaderboard,
): void {
  const dialog = $<HTMLDialogElement>('ranksDialog');
  const list = $<HTMLElement>('ranksList');
  const sub = $<HTMLElement>('ranksSub');
  const ceremony = $<HTMLElement>('levelUp');
  let ceremonyTimer: number | undefined;
  let returnFocus: HTMLElement | null = null;
  let period: LeaderboardPeriod = 'all_time';
  let leaderboardRequest = 0;
  let currentCompetitive: CompetitiveRankId | null = null;

  const screens = {
    progress: $<HTMLElement>('progressScreen'),
    ranks: $<HTMLElement>('ranksScreen'),
    leaderboard: $<HTMLElement>('leaderboardScreen'),
  };
  const tabs = {
    progress: $<HTMLButtonElement>('showProgress'),
    ranks: $<HTMLButtonElement>('showRanks'),
    leaderboard: $<HTMLButtonElement>('showLeaderboard'),
  };

  const show = (name: keyof typeof screens): void => {
    for (const key of Object.keys(screens) as Array<keyof typeof screens>) {
      screens[key].hidden = key !== name;
      tabs[key].setAttribute('aria-selected', String(key === name));
    }
    $('ranksTitle').textContent = name === 'leaderboard' ? 'Leaderboard' : name === 'ranks' ? 'Ranks' : 'Progress';
  };

  const drawProgress = (view: ReturnType<typeof progressView>): void => {
    const box = $<HTMLElement>('progressSummary');
    clear(box);
    const totals = el('div', 'progress-totals');
    for (const [value, label] of [
      [view.totals.xp.toLocaleString(), 'total xp'],
      [view.totals.workersHired.toLocaleString(), 'hired'],
      [view.totals.completedWork.toLocaleString(), 'finished'],
      [view.totals.completedPrs.toLocaleString(), 'pull requests'],
      [view.totals.streak.toLocaleString(), 'day streak'],
      ...(currentCompetitive ? [] : [[String(view.totals.level), 'level'] as const]),
    ] as const) {
      const cell = el('div', 'progress-total');
      cell.append(el('b', null, value), el('span', null, label));
      totals.appendChild(cell);
    }
    box.appendChild(totals);
    const max = Math.max(1, ...view.days.map((day) => day.hired + day.completed));
    const days = el('div', 'progress-days');
    for (const day of view.days) {
      const column = el('div', 'progress-day');
      const bar = el('i');
      bar.style.height = `${Math.max(2, Math.round(((day.hired + day.completed) / max) * 36))}px`;
      bar.title = `${day.hired} hired, ${day.completed} finished`;
      column.append(bar, el('span', null, day.day.slice(8)));
      days.appendChild(column);
    }
    box.appendChild(days);
    box.appendChild(el('span', 'progress-source', view.source === 'cloud' ? 'Saved to your account' : 'This office, on this machine'));
  };

  const renderProgress = () => {
    sub.textContent = progressSubtitle(store.state.game, currentCompetitive);

    drawProgress(progressView(store.state.game, null, []));
    void cloudProgress(store.state.game).then((view) => {
      if (dialog.open) drawProgress(view);
    });
  };

  const renderRanks = () => {
    const { level } = store.state.game;
    sub.textContent = `Competitive ranks unlock at Eng Manager, then follow your leaderboard position. They refresh hourly once there are ${COMPETITIVE_MIN_PLAYERS} active players; otherwise your level rank applies.`;
    clear(list);
    RANKS.forEach((name, i) => {
      const rankLevel = i + 1;
      const current = rankIndex(level) === i;
      const state = current ? (currentCompetitive ? 'earned' : 'current') : rankLevel < level ? 'earned' : 'locked';
      const row = el('li', `rank-row ${state}`);
      if (current && !currentCompetitive) row.setAttribute('aria-current', 'true');
      row.appendChild(rankBadge(rankLevel, 32));
      const text = el('div', 'rank-text');
      text.appendChild(el('b', null, name));
      text.appendChild(el('span', 'sub', current && !currentCompetitive ? `Level ${rankLevel} · you are here` : `Level ${rankLevel}`));
      row.appendChild(text);
      row.appendChild(el('span', 'rank-xp', `${xpForLevel(rankLevel).toLocaleString()} xp`));
      list.appendChild(row);
    });
    for (const rank of COMPETITIVE_RANKS) {
      const current = currentCompetitive === rank.id;
      const row = el('li', `rank-row competitive${current ? ' current' : ''}`);
      if (current) row.setAttribute('aria-current', 'true');
      row.appendChild(competitiveBadge(rank.id, 32));
      const text = el('div', 'rank-text');
      text.append(el('b', null, rank.name), el('span', 'sub', `${rank.label} on the leaderboard`));
      row.append(text);
      list.appendChild(row);
    }
  };

  const leaderboardRow = (item: LeaderboardRow): HTMLLIElement => {
    const row = el('li', `leaderboard-row${item.is_me ? ' current' : ''}`);
    if (item.is_me) row.setAttribute('aria-current', 'true');
    row.appendChild(el('b', 'leaderboard-position', `#${item.position}`));
    row.appendChild(item.competitive_rank ? competitiveBadge(item.competitive_rank, 32) : rankBadge(item.level, 32));
    const who = el('div', 'leaderboard-who');
    const identity = el('div', 'leaderboard-identity');
    identity.append(el('b', null, item.username), el('span', 'sub', leaderboardRankName(item)));
    who.append(leaderboardAvatar(item), identity);
    row.appendChild(who);
    const level = levelLabel(item.level, item.competitive_rank);
    if (level) row.appendChild(el('span', 'leaderboard-level', level));
    row.appendChild(el('strong', 'leaderboard-xp', `${item.xp.toLocaleString()} xp`));
    return row;
  };

  const renderLeaderboard = async (): Promise<void> => {
    const request = ++leaderboardRequest;
    const state = $<HTMLElement>('leaderboardState');
    const board = $<HTMLElement>('leaderboardList');
    const own = $<HTMLElement>('leaderboardMe');
    $('leaderboardAll').classList.toggle('selected', period === 'all_time');
    $('leaderboardWeek').classList.toggle('selected', period === 'this_week');
    clear(board); clear(own);
    state.className = 'leaderboard-state loading';
    state.textContent = 'Loading the frozen leaderboard…';
    try {
      const rows = await leaderboardLoader(period);
      if (request !== leaderboardRequest) return;
      state.className = 'leaderboard-state';
      if (rows.length === 0) {
        state.textContent = period === 'this_week' ? 'No one has earned competitive XP this week yet.' : 'The first leaderboard snapshot is not ready yet.';
        return;
      }
      const population = rows[0]?.population ?? 0;
      const stamp = new Date(rows[0]!.captured_at);
      state.textContent = population < COMPETITIVE_MIN_PLAYERS
        ? `${population} of ${COMPETITIVE_MIN_PLAYERS} active players — level ranks apply until the field grows.`
        : `${population.toLocaleString()} active players · frozen ${stamp.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })}`;
      for (const item of leaderboardLeaders(rows)) board.appendChild(leaderboardRow(item));
      const pinned = pinnedLeaderboardRow(rows);
      if (pinned) {
        const pinnedList = el('ol', 'leaderboard-list');
        pinnedList.appendChild(leaderboardRow(pinned));
        own.append(el('span', 'leaderboard-you-label', 'Your position'), pinnedList);
      }
      if (period === 'all_time') {
        currentCompetitive = rows.find((row) => row.is_me)?.competitive_rank ?? null;
        window.dispatchEvent(new CustomEvent('competitive-rank', { detail: currentCompetitive }));
      }
    } catch (error) {
      if (request !== leaderboardRequest) return;
      state.className = 'leaderboard-state error';
      state.textContent = error instanceof Error ? error.message : 'Could not load the leaderboard.';
    }
  };

  tabs.progress.addEventListener('click', () => { show('progress'); renderProgress(); });
  tabs.ranks.addEventListener('click', () => { show('ranks'); renderRanks(); });
  tabs.leaderboard.addEventListener('click', () => {
    show('leaderboard');
    sub.textContent = 'Positions and competitive ranks update once an hour.';
    void renderLeaderboard();
  });
  $('leaderboardAll').addEventListener('click', () => { period = 'all_time'; void renderLeaderboard(); });
  $('leaderboardWeek').addEventListener('click', () => { period = 'this_week'; void renderLeaderboard(); });
  window.addEventListener('competitive-rank', (event) => {
    currentCompetitive = (event as CustomEvent<CompetitiveRankId | null>).detail;
    if (!dialog.open) return;
    if (!screens.progress.hidden) renderProgress();
    else if (!screens.ranks.hidden) renderRanks();
  });

  $('rankChip').addEventListener('click', () => {
    show('progress');
    renderProgress();
    dialog.showModal();
  });
  $('closeRanks').addEventListener('click', () => dialog.close());
  dialog.addEventListener('click', (e) => {
    if (e.target === dialog) dialog.close();
  });
  store.subscribe(() => {
    if (!dialog.open) return;
    if (!screens.progress.hidden) renderProgress();
    else if (!screens.ranks.hidden) renderRanks();
  });

  const closeCeremony = () => {
    if (ceremony.hidden) return;
    window.clearTimeout(ceremonyTimer);
    ceremony.hidden = true;
    returnFocus?.focus();
  };

  store.onToast((toast) => {
    if (toast.kind !== 'levelup') return;
    const { level } = store.state.game;
    const badge = $('levelUpBadge');
    clear(badge);
    badge.appendChild(rankBadge(level, 132));
    $('levelUpRank').textContent = rankName(level);
    $('levelUpLevel').textContent = `Level ${level}`;

    const confetti = $('levelUpConfetti');
    clear(confetti);
    for (let i = 0; i < CONFETTI; i++) {
      const bit = el('i');
      bit.style.left = `${Math.random() * 100}%`;
      bit.style.animationDelay = `${Math.random() * 0.8}s`;
      bit.style.background = ['#f2a93b', '#4f7fe0', '#3e9a5c', '#c8553d', '#ffe08a'][i % 5] as string;
      confetti.appendChild(bit);
    }

    if (ceremony.hidden) returnFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    ceremony.hidden = false;
    $('levelUpOk').focus();
    window.clearTimeout(ceremonyTimer);
    ceremonyTimer = window.setTimeout(closeCeremony, CEREMONY_MS);
  });
  ceremony.addEventListener('click', closeCeremony);

  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (!ceremony.hidden) closeCeremony();
    else if (dialog.open) dialog.close();
    else return;
    e.preventDefault();
    e.stopPropagation();
  }, true);
}
