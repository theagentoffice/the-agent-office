import type { Store } from '../state/store.js';
import { competitiveRank, rankName, type CompetitiveRankId } from '@shared';
import { $, clear } from './dom.js';
import { competitiveBadge, levelLabel, rankBadge } from './ranks.js';
import { loadLeaderboard, signedInAvatarUrl, signedInUsername } from './auth.js';
import { avatarImg, type AvatarDocument } from './avatar.js';

/** The picture's size in the Settings button: the button's 44px less its border. */
const AVATAR_SIZE = 40;

/**
 * The Settings button shows the signed-in user's picture, or their default
 * bot, and draws it again whenever the profile changes: a new username, a
 * new picture or a reset to the bot. The button keeps its "Settings" label,
 * so the picture itself is decorative.
 */
export function mountProfileButton(
  button: Pick<HTMLElement, 'replaceChildren'>,
  read: () => { url: string | null; seed: string },
  events: Pick<EventTarget, 'addEventListener'> = window,
  doc: AvatarDocument = document,
): void {
  const draw = (): void => {
    const { url, seed } = read();
    button.replaceChildren(avatarImg(url, seed, AVATAR_SIZE, doc));
  };
  draw();
  events.addEventListener('profile-changed', draw);
}

/** The XP beside the bar: progress through the level, or the total once past the levels into a competitive rank. */
export function xpText(game: { xp: number; xpIntoLevel: number; xpPerLevel: number }, competitive: CompetitiveRankId | null): string {
  return competitive ? `${game.xp.toLocaleString()} xp` : `${game.xpIntoLevel} / ${game.xpPerLevel} xp`;
}

/** Top bar: level, rank and XP progress, and the user's picture on the Settings button. */
export function mountHud(store: Store): void {
  mountProfileButton($('openSettings'), () => ({ url: signedInAvatarUrl(), seed: signedInUsername() }));
  let badgeLevel = 0;
  let competitive: CompetitiveRankId | null = null;
  const drawIdentity = (level: number): void => {
    const name = competitive ? competitiveRank(competitive).name : rankName(level);
    const label = levelLabel(level, competitive);
    $('sLevel').textContent = label ?? '';
    $('sLevel').hidden = !label;
    $('sRank').textContent = name;
    $('rankChip').setAttribute('aria-label', `${competitive ? '' : `Level ${level}, `}${name}. Show progress, ranks and leaderboard`);
    clear($('sBadge'));
    $('sBadge').appendChild(competitive ? competitiveBadge(competitive) : rankBadge(level));
  };
  store.subscribe((state) => {
    if (badgeLevel !== state.game.level) {
      badgeLevel = state.game.level;
      drawIdentity(badgeLevel);
    }
    $('sBar').style.width = `${Math.round((state.game.xpIntoLevel / state.game.xpPerLevel) * 100)}%`;
    $('sXp').textContent = xpText(state.game, competitive);
  });
  window.addEventListener('competitive-rank', (event) => {
    competitive = (event as CustomEvent<CompetitiveRankId | null>).detail;
    drawIdentity(store.state.game.level);
    $('sXp').textContent = xpText(store.state.game, competitive);
  });
  // Sent as the event so Progress and Ranks know the rank before the Leaderboard tab is opened.
  void loadLeaderboard('all_time').then((rows) => {
    window.dispatchEvent(new CustomEvent('competitive-rank', { detail: rows.find((row) => row.is_me)?.competitive_rank ?? null }));
  }).catch(() => { /* The local level rank remains available offline. */ });
}
