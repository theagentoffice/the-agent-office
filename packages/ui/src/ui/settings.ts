import {
  DEFAULT_PERKS,
  FIGMA_PERMISSIONS,
  NO_FIGMA,
  type Editor,
  type FigmaSettings,
  type Perk,
  type RepoChoice,
  TRACKERS,
  type TrackerId,
  type TrackerProjectSetting,
  type TrackerSettings,
  type Settings,
  type MessageStyle,
  type WorkerInstruction,
  type WorkerInstructionId,
  type ToolkitKind,
  type SettingsTab,
  XP,
  capability,
} from '@shared';
import { api } from '../net/client.js';
import { CLASSIC_NAMES, CLASSIC_STYLES, ROOM_NAMES, ROOM_PICKS, baseRoom, type Store } from '../state/store.js';
import { roomPreview } from '../scene/preview.js';
import { RENDER_NAMES, RENDER_STYLES, pickRenderStyle, pickedRenderStyle } from '../scene/shading.js';
import { RENDER } from '../scene/skin.js';
import { $, clear, el } from './dom.js';
import { setupControls } from './setup.js';
import { githubAccountsList } from './github-accounts.js';
import { automationList } from './automation.js';
import { settingCard, settingLine, subSetting } from './setting-card.js';
import { setSoundPrefs, soundPrefs, type SoundPrefs } from './sound.js';
import { versionSection } from './update.js';
import { openLibraryItem, openLibraryTab, showLibrary } from './library.js';
import { recordTracking, setShareErrorDetails, shareErrorDetails } from './tracking.js';
import { buildFeedbackUrl, getAppVersion, getMacOsVersion, runnerDisplayName } from './feedback.js';
import { accessToken, fetchPerkOverrides, getEmailOptOut, getInviteLink, getInviteStats, openTermsOfService, resetAvatar, saveUsername, sendFeedback, setEmailOptOut, signedInAvatarUrl, signedInEmail, signedInUserId, signedInUsername, signOut, uploadAvatar, usernameAvailable } from './auth.js';
import { avatarImg } from './avatar.js';
import { AVATAR_TYPES, avatarFileError, encodeAvatar, encodedAvatarError } from './avatar-upload.js';
import { bindUsernameAvailability, normalizeUsername } from './username.js';
import { loadEnabledPerks, saveEnabledPerks } from '../state/perks.js';
import { inWindow, listedSeasons, seasonalEnabled, setSeasonalEnabled, startsOn, type Season } from '../state/season.js';
import { petsEnabled, setPetsEnabled } from '../state/pets.js';
import { isDayPrerender, isDayTitles, setDayPrerender, setDayTitles } from './day.js';
import { isStandupEnabled, setStandupEnabled } from './standup.js';
import { yourDaySection } from './your-day.js';
import { onboardingSection } from './tour-settings.js';
import { bindLive, officesSection } from './offices.js';
import { roomUnlockLevels } from './room-locks.js';
import { runnersCard } from './runners.js';
import { autoCompactCard } from './auto-compact.js';
import { connectionStatus, type ConnectionStatus } from './connection-status.js';
import { shortcutsSection } from './shortcuts.js';
import { savedLoginsSection } from './saved-logins.js';
import { hasDesktop } from './voice-logic.js';
import { voiceSection } from './voice-settings.js';
import { remoteSection } from './remote-settings.js';
import { slackSection } from './slack-settings.js';
import { readAloudSection } from './readout.js';
import { reviewerLines } from './review-settings.js';

let ticketSourceTab: 'tracker' | 'factory' = 'tracker';

export function mountSettings(store: Store): void {
  const panel = $<HTMLElement>('settingsPanel');
  const body = $<HTMLElement>('settingsBody');
  // Hire and Workers stay open beneath Settings, so keep Tab, clicks and screen readers out of them meanwhile.
  const beneath = [$<HTMLElement>('ticketPanel'), $<HTMLElement>('workersPanel')];
  let wasOpen = false;
  // The error is part of it, so a source that stops answering shows that here too.
  const trackerKey = (h: Store['state']['health']) => JSON.stringify([h.tracker.id, h.tracker.status, h.tracker.error]);
  const factoryKey = (h: Store['state']['health']) => JSON.stringify([h.factory, h.factoryError]);
  let lastTrackerHealth = trackerKey(store.state.health);
  let lastFactoryHealth = factoryKey(store.state.health);
  let lastModelMenu = JSON.stringify(store.state.health.modelMenu);
  let tab: SettingsTab = 'general';
  /**
   * Opens Settings on a tab, and on one card of it when given, picked out by a
   * short glow. Every part of the office that opens a setting comes here.
   */
  const openSetting = (next: SettingsTab, cardId?: string): void => {
    tab = next;
    showTab();
    // Loaded below, so the subscription doesn't load it a second time.
    wasOpen = true;
    if (next === 'memory') store.openMemory(null);
    else store.patch({ settingsOpen: true, ideasOpen: false, messagesOpen: false, memoryOpen: false });
    void load().then(() => {
      if (!cardId) return;
      const card = document.getElementById(cardId);
      card?.classList.add('settings-focus');
      card?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    });
  };
  /** A capability's screen, by its id: from Pam's open_screen, or an office://settings/ link. */
  const openCapability = (id: string): void => {
    const found = capability(id);
    if (!found) return;
    if (found.id === 'mcps') window.dispatchEvent(new CustomEvent('open-library-mcps'));
    else if (found.tab) openSetting(found.tab, found.cardId);
  };
  window.addEventListener('open-setting', (e) => openCapability((e as CustomEvent<string>).detail));
  store.onUiOpen(openCapability);
  // Changed by Pam: the tab showing it is drawn again, with what was saved.
  store.onSettingsChanged((id) => {
    if (store.state.settingsOpen && capability(id)?.tab === tab) void load();
  });
  window.addEventListener('open-workspace-tickets', (e) => {
    // Opened from a source's error card: on that source's own settings.
    const source = (e as CustomEvent<{ source?: string } | null>).detail?.source;
    if (source) ticketSourceTab = source === '8090' ? 'factory' : 'tracker';
    openSetting('connectors', 'ticketsFromCard');
  });
  window.addEventListener('open-workspace-repos', () => openSetting('repos', 'reposCard'));
  window.addEventListener('open-runner-settings', () => openSetting('workspace', 'runnersCard'));
  window.addEventListener('open-standup-settings', () => openSetting('general', 'standupCard'));
  window.addEventListener('open-voice-settings', () => openSetting('general', 'voiceCard'));
  window.addEventListener('open-remote-settings', () => openSetting('connectors', 'remoteCard'));
  window.addEventListener('open-profile-settings', () => openSetting('profile'));
  window.addEventListener('open-library', () => openSetting('library'));
  // A Toolkit item, as from the toolbox beside a worker's name.
  window.addEventListener('open-library-item', (e) => {
    const { kind, itemKey } = (e as CustomEvent<{ kind: ToolkitKind; itemKey: string }>).detail;
    openLibraryItem(kind, itemKey);
    openSetting('library');
  });
  window.addEventListener('open-library-mcps', () => {
    openLibraryTab('mcps');
    openSetting('library');
  });

  $('openSettings').addEventListener('click', () => {
    const opening = !store.state.settingsOpen;
    // Settings opens on the tab it was left on, the Memory tab included.
    store.patch({ settingsOpen: opening, ideasOpen: false, messagesOpen: false, memoryOpen: opening && tab === 'memory' });
  });
  $('closeSettings').addEventListener('click', () => store.patch({ settingsOpen: false, memoryOpen: false }));

  const showTab = (): void => {
    $('sGeneral').setAttribute('aria-selected', String(tab === 'general'));
    $('sInstructions').setAttribute('aria-selected', String(tab === 'instructions'));
    $('sLibrary').setAttribute('aria-selected', String(tab === 'library'));
    $('sWorkspace').setAttribute('aria-selected', String(tab === 'workspace'));
    $('sConnectors').setAttribute('aria-selected', String(tab === 'connectors'));
    $('sRepos').setAttribute('aria-selected', String(tab === 'repos'));
    $('sLogins').setAttribute('aria-selected', String(tab === 'logins'));
    $('sMemory').setAttribute('aria-selected', String(tab === 'memory'));
    $('sShortcuts').setAttribute('aria-selected', String(tab === 'shortcuts'));
    $('sPerks').setAttribute('aria-selected', String(tab === 'perks'));
    $('sProfile').setAttribute('aria-selected', String(tab === 'profile'));
    $('settingsSub').textContent = TAB_SUB[tab];
    body.classList.toggle('library-body', tab === 'library');
    // The Memory tab draws itself into its own view; see memory.ts.
    body.hidden = tab === 'memory';
  };
  showTab();

  const load = async () => {
    clear(body);
    if (tab === 'memory') return;
    if (tab === 'library') {
      const host = el('div', 'library-host');
      body.appendChild(host);
      showLibrary(host);
      return;
    }
    if (tab === 'profile') {
      body.appendChild(profileSection());
      body.appendChild(shareSection(store));
      return;
    }
    if (tab === 'shortcuts') {
      body.appendChild(shortcutsSection());
      return;
    }
    if (tab === 'logins') {
      const cols = el('div', 'settings-list');
      cols.appendChild(savedLoginsSection(store));
      body.appendChild(cols);
      return;
    }
    body.appendChild(el('div', 'empty', 'Loading…'));
    try {
      render(store, body, await api.settings(), tab, load);
    } catch (err) {
      clear(body);
      body.appendChild(el('div', 'error-box', (err as Error).message));
    }
  };

  for (const [id, next] of [['sGeneral', 'general'], ['sInstructions', 'instructions'], ['sLibrary', 'library'], ['sWorkspace', 'workspace'], ['sConnectors', 'connectors'], ['sRepos', 'repos'], ['sLogins', 'logins'], ['sMemory', 'memory'], ['sShortcuts', 'shortcuts'], ['sPerks', 'perks'], ['sProfile', 'profile']] as const) {
    $(id).addEventListener('click', () => {
      if (tab === next) return;
      tab = next;
      showTab();
      void load();
      // The store says whether the Memory tab is up, so the book beside a worker's name can open it.
      if (next === 'memory') store.openMemory(null);
      else if (store.state.memoryOpen) store.patch({ memoryOpen: false });
    });
  }
  const nav = $<HTMLElement>('settingsNav');
  nav.addEventListener('keydown', (e) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    const items = [...nav.querySelectorAll<HTMLButtonElement>('[role="tab"]')];
    const at = items.indexOf(document.activeElement as HTMLButtonElement);
    if (at < 0) return;
    e.preventDefault();
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]!.focus();
  });

  store.subscribe((state) => {
    panel.hidden = !state.settingsOpen;
    for (const under of beneath) under.inert = state.settingsOpen;
    // Opened on the Memory tab from elsewhere, as by the book beside a worker's name.
    if (state.settingsOpen && state.memoryOpen && tab !== 'memory') {
      tab = 'memory';
      showTab();
      clear(body);
    }
    const trackerHealth = trackerKey(state.health);
    const trackerChanged = trackerHealth !== lastTrackerHealth;
    lastTrackerHealth = trackerHealth;
    const factoryHealth = factoryKey(state.health);
    const factoryChanged = factoryHealth !== lastFactoryHealth;
    lastFactoryHealth = factoryHealth;
    const menu = JSON.stringify(state.health.modelMenu);
    const menuChanged = menu !== lastModelMenu;
    lastModelMenu = menu;
    // The library does not read these, and a reload would drop focus from a skill being typed.
    const healthChanged = tab !== 'library' && (trackerChanged || factoryChanged || menuChanged);
    if (state.settingsOpen && (!wasOpen || healthChanged)) void load();
    wasOpen = state.settingsOpen;
  });
}

const TAB_SUB: Record<SettingsTab, string> = {
  general: 'The IDE, permissions, what new hires start as, sound, feedback, updates, and account',
  instructions: 'What every new worker is told before it starts',
  perks: 'Office skins and items you unlock as you level up',
  workspace: 'Coding agents and auto-compact for the office',
  connectors: 'Ticket sources, Slack, Figma and your phone, connected to the office',
  repos: 'Repositories, their GitHub accounts, and Automatic QA and Auto-development',
  logins: 'Logins saved from Preview, for every repo',
  memory: 'Lessons workers learn, kept per repo, to read, correct and add to',
  library: 'Skills, agents and MCPs your workers can use',
  profile: 'Your public username and picture, and the account you are signed in with',
  shortcuts: 'The keys that open panels, turn the room and switch chats',
};

function render(store: Store, body: HTMLElement, settings: Settings, tab: SettingsTab, reload: () => Promise<void>): void {
  clear(body);
  if (tab === 'workspace') {
    const cols = el('div', 'settings-cols workspace-settings');
    const runners = runnersCard(store);
    bindLive(store, runners.node, runners.redraw);
    cols.appendChild(runners.node);
    const compact = autoCompactCard(store);
    bindLive(store, compact.node, compact.redraw);
    cols.appendChild(compact.node);
    body.appendChild(cols);
    return;
  }
  if (tab === 'connectors') {
    const cols = el('div', 'settings-list');
    cols.appendChild(trackerSection(store, settings, reload));
    cols.appendChild(remoteSection(store));
    cols.appendChild(slackSection(store));
    cols.appendChild(figmaSection(store, settings.figma));
    body.appendChild(cols);
    return;
  }
  if (tab === 'repos') {
    const cols = el('div', 'settings-cols workspace-settings');
    cols.appendChild(reposSection(store, settings));
    body.appendChild(cols);
    return;
  }
  if (tab === 'instructions') {
    const cols = el('div', 'settings-list');
    cols.appendChild(workerInstructionsSection(settings));
    body.appendChild(cols);
    return;
  }
  if (tab === 'perks') {
    const cols = el('div', 'settings-cols');
    cols.appendChild(officeStyleSection(store));
    cols.appendChild(perksSection(store));
    body.appendChild(cols);
    return;
  }
  const cols = el('div', 'settings-list');
  cols.appendChild(onboardingSection(store));
  cols.appendChild(editorSection(settings, reload));
  cols.appendChild(messageStyleSection(settings, reload));
  cols.appendChild(permissionsSection(store, settings, reload));
  cols.appendChild(autoReviewSection(store, settings, reload));
  cols.appendChild(prFooterSection(settings, reload));
  cols.appendChild(autoWatchSection(settings, reload));
  cols.appendChild(newWorkersSection(store, settings));
  cols.appendChild(soundSection());
  cols.appendChild(readAloudSection());
  cols.appendChild(standupSection());
  // The microphone is the desktop app's; the browser office has no voice input.
  if (hasDesktop()) cols.appendChild(voiceSection(store));
  const version = versionSection();
  if (version) cols.appendChild(version);
  cols.appendChild(privacySection());
  cols.appendChild(feedbackSection());
  cols.appendChild(accountSection());
  body.appendChild(cols);
}

function profileSection(): HTMLElement {
  const card = el('div', 'ticket settings-card');
  card.id = 'profileCard';
  card.appendChild(el('b', null, 'Profile'));
  card.appendChild(avatarSetting());

  card.appendChild(el('span', 'settings-label', 'Username'));
  card.appendChild(el('span', 'm', 'Shown publicly on the leaderboard. Use 3–20 letters, numbers, or underscores.'));
  const form = el('form', 'settings-row');
  const input = el('input', 'ask-repo');
  input.type = 'text';
  input.autocomplete = 'username';
  input.minLength = 3;
  input.maxLength = 20;
  input.pattern = '[A-Za-z0-9_]+';
  input.required = true;
  input.value = signedInUsername();
  input.setAttribute('aria-label', 'Username');
  const save = el('button', 'btn small primary', 'Save');
  save.type = 'submit';
  form.append(input, save);
  card.appendChild(form);
  const status = el('span', 'msg-line m');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  card.appendChild(status);
  const availability = bindUsernameAvailability(input, status, save, {
    current: signedInUsername(),
    allowUnchanged: false,
    check: usernameAvailable,
  });

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const username = normalizeUsername(input.value);
    save.disabled = true;
    const error = await saveUsername(username);
    status.className = error ? 'msg-line why' : 'msg-line m';
    status.textContent = error ?? 'Saved. Your leaderboard name is updated.';
    if (!error) {
      availability.setCurrent(username);
      const [userId, token] = [signedInUserId(), await accessToken()];
      if (userId && token) void api.selectAccount(userId, token, username).catch(() => {});
    } else save.disabled = false;
  });

  card.appendChild(el('span', 'settings-label', 'Email'));
  card.appendChild(el('span', 'm', signedInEmail() ?? 'unknown'));
  const terms = el('button', 'btn ghost small', 'Terms of Service');
  terms.type = 'button';
  terms.addEventListener('click', () => openTermsOfService('terms'));
  card.appendChild(terms);
  return card;
}

/**
 * The profile picture: the current one (the default blocky bot until one is
 * uploaded), Upload/Change and Reset to default. A picked image is checked,
 * cropped to its centre square and shown before anything is sent.
 */
function avatarSetting(): HTMLElement {
  const box = el('div', 'avatar-setting');
  box.appendChild(el('span', 'settings-label', 'Picture'));
  box.appendChild(el('span', 'm', 'Shown beside your username on the leaderboard and the showcase. PNG, JPEG or WebP, cropped to a square.'));
  const row = el('div', 'avatar-edit');
  const frame = el('div', 'avatar-frame');
  const actions = el('div', 'avatar-actions');
  row.append(frame, actions);
  box.appendChild(row);
  const status = el('span', 'msg-line m');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  box.appendChild(status);

  const picker = el('input');
  picker.type = 'file';
  picker.accept = AVATAR_TYPES.join(',');
  picker.hidden = true;
  picker.setAttribute('aria-label', 'Choose a profile picture');
  box.appendChild(picker);

  const say = (text: string, error = false): void => {
    status.className = error ? 'msg-line why' : 'msg-line m';
    status.textContent = text;
  };
  const action = (label: string, cls: string, run: () => void): HTMLButtonElement => {
    const b = el('button', cls, label);
    b.type = 'button';
    b.addEventListener('click', run);
    return b;
  };

  let preview: { blob: Blob; url: string } | null = null;
  const dropPreview = (): void => {
    if (preview) URL.revokeObjectURL(preview.url);
    preview = null;
  };

  const draw = (): void => {
    const current = signedInAvatarUrl();
    const img = preview ? avatarImg(null, signedInUsername(), 72) : avatarImg(current, signedInUsername(), 72);
    if (preview) img.src = preview.url;
    img.alt = preview ? 'Preview of your new picture' : 'Your profile picture';
    frame.replaceChildren(img);
    if (preview) {
      actions.replaceChildren(
        action('Save picture', 'btn small primary', () => void save()),
        action('Cancel', 'btn small ghost', () => {
          dropPreview();
          say('');
          draw();
        }),
      );
      return;
    }
    const pick = action(current ? 'Change' : 'Upload', 'btn small', () => picker.click());
    const reset = action('Reset to default', 'btn small ghost', () => void resetToDefault());
    reset.hidden = !current;
    actions.replaceChildren(pick, reset);
  };

  const busy = (on: boolean): void => {
    for (const b of actions.querySelectorAll('button')) b.disabled = on;
  };

  picker.addEventListener('change', async () => {
    const file = picker.files?.[0];
    picker.value = '';
    if (!file) return;
    const problem = avatarFileError(file);
    if (problem) return say(problem, true);
    busy(true);
    say('Resizing…');
    try {
      const blob = await encodeAvatar(file);
      const tooBig = encodedAvatarError(blob);
      if (tooBig) {
        busy(false);
        return say(tooBig, true);
      }
      dropPreview();
      preview = { blob, url: URL.createObjectURL(blob) };
      say('This is how it will look. Save it to use it.');
      draw();
    } catch (err) {
      busy(false);
      say((err as Error).message, true);
    }
  });

  const save = async (): Promise<void> => {
    if (!preview) return;
    busy(true);
    say('Uploading…');
    try {
      await uploadAvatar(preview.blob);
      dropPreview();
      say('Saved. Your picture is updated.');
      draw();
    } catch (err) {
      busy(false);
      say((err as Error).message, true);
    }
  };

  const resetToDefault = async (): Promise<void> => {
    busy(true);
    say('Resetting…');
    try {
      await resetAvatar();
      say('Back to the default bot.');
      draw();
    } catch (err) {
      busy(false);
      say((err as Error).message, true);
    }
  };

  draw();
  return box;
}

function shareSection(store: Store): HTMLElement {
  const card = el('div', 'ticket settings-card');
  card.id = 'shareCard';
  card.appendChild(el('b', null, 'Share & Earn'));
  card.appendChild(el('span', 'm', `Invite friends to The Agent Office. When they sign up with your link, you earn ${XP.invite} XP. Share your day and earn ${XP.shareDay} XP.`));

  const linkRow = el('div', 'settings-row');
  const linkInput = el('input', 'ask-repo');
  linkInput.type = 'text';
  linkInput.readOnly = true;
  linkInput.value = 'Loading…';
  linkInput.setAttribute('aria-label', 'Your invite link');
  const copyBtn = el('button', 'btn small primary', 'Copy');
  copyBtn.type = 'button';
  copyBtn.disabled = true;
  linkRow.append(linkInput, copyBtn);
  card.appendChild(linkRow);

  const shareActions = el('div', 'share-actions');
  const xBtn = el('button', 'btn small share-btn');
  xBtn.type = 'button';
  xBtn.disabled = true;
  xBtn.setAttribute('aria-label', 'Share invite link on X');
  xBtn.append(el('span', 'share-icon share-icon-x', '𝕏'), document.createTextNode('Share on X'));
  const emailBtn = el('button', 'btn small share-btn');
  emailBtn.type = 'button';
  emailBtn.disabled = true;
  emailBtn.setAttribute('aria-label', 'Share invite link by email');
  const emailIcon = el('span', 'share-icon share-icon-email');
  emailIcon.setAttribute('aria-hidden', 'true');
  emailIcon.innerHTML = '<svg viewBox="0 0 16 16" focusable="false"><rect x="1.5" y="3" width="13" height="10" rx="1.5"></rect><path d="m2.5 4.5 5.5 4 5.5-4"></path></svg>';
  emailBtn.append(emailIcon, document.createTextNode('Share by email'));
  shareActions.append(xBtn, emailBtn);
  card.appendChild(shareActions);

  const statsLine = el('span', 'm');
  statsLine.textContent = '';
  card.appendChild(statsLine);

  const status = el('span', 'msg-line m');
  status.setAttribute('role', 'status');
  card.appendChild(status);

  // Load invite stats asynchronously
  getInviteStats().then((stats) => {
    if (!stats) {
      linkInput.value = '';
      linkInput.placeholder = 'Could not load invite link';
      return;
    }
    const link = getInviteLink(stats.inviteCode);
    linkInput.value = link;
    copyBtn.disabled = false;
    xBtn.disabled = false;
    emailBtn.disabled = false;

    if (stats.signupCount > 0) {
      statsLine.textContent = `${stats.signupCount} ${stats.signupCount === 1 ? 'person has' : 'people have'} signed up with your link (+${stats.totalXpEarned} XP earned).`;
    } else {
      statsLine.textContent = 'No one has signed up with your link yet. Share it to earn XP!';
    }
  }).catch(() => {
    linkInput.value = '';
    linkInput.placeholder = 'Could not load invite link';
  });

  copyBtn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(linkInput.value);
      status.className = 'msg-line m';
      status.textContent = 'Copied to clipboard!';
      setTimeout(() => { status.textContent = ''; }, 2000);
    } catch {
      status.className = 'msg-line why';
      status.textContent = 'Could not copy. Select the link and copy manually.';
    }
  });

  const shareText = 'I’m running coding agents in parallel with The Agent Office. Join me and earn XP:';
  const openExternal = (url: string): void => {
    const desktop = (window as unknown as { desktop?: { openExternal?: (externalUrl: string) => Promise<void> } }).desktop;
    if (desktop?.openExternal) {
      void desktop.openExternal(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  xBtn.addEventListener('click', () => {
    const url = linkInput.value;
    if (!url) return;
    openExternal(`https://x.com/intent/post?text=${encodeURIComponent(shareText)}&url=${encodeURIComponent(url)}`);
  });

  emailBtn.addEventListener('click', () => {
    const url = linkInput.value;
    if (!url) return;
    const subject = 'Join me in The Agent Office';
    const body = `${shareText}\n\n${url}`;
    openExternal(`mailto:?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`);
  });

  // Yesterday's timelapse, also on the standup card: here it's always to hand.
  card.appendChild(yourDaySection(store));
  return card;
}

function accountSection(): HTMLElement {
  const out = el('button', 'btn small', 'Sign out');
  out.type = 'button';
  out.addEventListener('click', () => {
    out.disabled = true;
    void signOut();
  });
  const card = settingCard('Account', `Signed in as ${signedInEmail() ?? 'unknown'}.`, [out]);
  card.id = 'accountCard';
  card.appendChild(productEmailSetting());
  return card;
}

/** "Email me product updates": the same opt-out an email's unsubscribe link sets. */
function productEmailSetting(): HTMLElement {
  const slot = el('span', 'email-opt-in');
  const status = el('span', 'msg-line m', 'Loading…');
  slot.appendChild(status);
  const line = subSetting(
    'Email me product updates',
    'News and announcements from The Agent Office team. Turning this off stops the emails only; messages still arrive in your inbox.',
    [slot],
  );
  line.id = 'productEmailSetting';
  void getEmailOptOut().then(
    (optedOut) => {
      slot.replaceChildren(onOff('Email me product updates', !optedOut, (on) => {
        status.remove();
        setEmailOptOut(!on).catch((err: Error) => {
          status.className = 'msg-line why';
          status.textContent = err.message;
          slot.appendChild(status);
        });
      }));
    },
    (err: Error) => {
      status.className = 'msg-line why';
      status.textContent = err.message;
    },
  );
  return line;
}

function feedbackSection(): HTMLElement {
  const bugButton = el('button', 'btn small', 'Report a bug');
  bugButton.type = 'button';
  const featureButton = el('button', 'btn small', 'Request a feature');
  featureButton.type = 'button';

  const openExternal = (url: string): void => {
    const desktop = (window as unknown as { desktop?: { openExternal?: (externalUrl: string) => Promise<void> } }).desktop;
    if (desktop?.openExternal) {
      void desktop.openExternal(url);
      return;
    }
    window.open(url, '_blank', 'noopener,noreferrer');
  };

  const openFeedbackUrl = async (template: 'bug_report' | 'feature_request'): Promise<void> => {
    const version = await getAppVersion();
    const macos = getMacOsVersion();
    // Runner is stored in localStorage by the store
    const runner = localStorage.getItem('runner') ?? '';
    const url = buildFeedbackUrl({
      template,
      version,
      runner: runnerDisplayName(runner),
      macos,
    });
    openExternal(url);
  };

  bugButton.addEventListener('click', () => void openFeedbackUrl('bug_report'));
  featureButton.addEventListener('click', () => void openFeedbackUrl('feature_request'));
  const card = settingCard(
    'Feedback and bug reports',
    'Report bugs and request features publicly so others can follow along. No logs or sensitive info.',
    [bugButton, featureButton],
  );
  card.id = 'feedbackCard';

  // Private feedback form
  card.appendChild(subSetting('Private feedback', 'For anything with logs or sensitive details. Sends privately to feedbacks@theagentoffice.app.'));

  const input = el('textarea', 'ask-input');
  input.rows = 5;
  input.placeholder = 'What happened? What did you expect to happen?';
  input.setAttribute('aria-label', 'Private feedback or bug report');
  card.appendChild(input);

  const attachRow = el('label', 'settings-check');
  const attach = el('input');
  attach.type = 'checkbox';
  attach.checked = true;
  attachRow.append(attach, document.createTextNode('Attach logs'));

  const status = el('span', 'msg-line m');
  status.setAttribute('role', 'status');
  const send = async (): Promise<void> => {
    sendButton.disabled = true;
    try {
      const message = input.value.trim();
      if (!message) throw new Error('Write some feedback first.');
      const diagnostics = attach.checked ? (await api.diagnostics()).report : '';
      await sendFeedback(message, diagnostics);
      recordTracking({ name: 'feedback_sent', choice: attach.checked ? 'with_logs' : 'without_logs', result: 'success' });
      input.value = '';
      status.className = 'msg-line m';
      status.textContent = attach.checked
        ? 'Thanks — your feedback and attached logs were sent.'
        : 'Thanks — your feedback was sent.';
    } catch (err) {
      status.className = 'msg-line why';
      status.textContent = `Could not send feedback: ${(err as Error).message}`;
    } finally {
      sendButton.disabled = false;
    }
  };

  const sendButton = el('button', 'btn small primary', 'Send feedback');
  sendButton.type = 'button';
  sendButton.addEventListener('click', () => void send());
  card.append(settingLine(attachRow, [], [sendButton]), status);
  return card;
}

const EDITORS: Array<{ value: Editor; label: string }> = [
  { value: 'vscode', label: 'VS Code' },
  { value: 'cursor', label: 'Cursor' },
  { value: 'jetbrains', label: 'JetBrains' },
];

function editorSection(settings: Settings, reload: () => Promise<void>): HTMLElement {
  const card = settingCard(
    'IDE',
    "VS Code, Cursor or JetBrains. A worker's Open in IDE button opens its worktree in this one.",
    choiceTabs('IDE', EDITORS, settings.editor, api.saveEditor, reload),
  );
  card.id = 'editorCard';
  return card;
}

/** What a new hire starts as. Saved the moment a dropdown changes. */
const MESSAGE_STYLES: Array<{ value: MessageStyle; label: string }> = [
  { value: 'technical', label: 'Technical' },
  { value: 'plain', label: 'Plain' },
];

/** How the office talks about what workers do: one choice for every worker and every message. */

/**
 * The office's room style, with a picture of each. Kept in this browser, like
 * the Office or Cards switch at the bottom of the screen.
 * Respects admin-configured unlock levels for skins.
 */
function officeStyleSection(store: Store): HTMLElement {
  const card = el('div', 'ticket settings-card');
  card.id = 'officeStyleCard';
  const head = el('div', 'row');
  head.appendChild(el('b', null, 'Office style'));
  card.appendChild(head);
  card.appendChild(el('span', 'm', 'How the office looks. Cards and Classic, at the bottom of the screen, show workers without a room.'));

  const artStyle = subSetting(
    'Art style',
    'How every room is drawn. Storybook and Smooth 3D are previews. Manga is always drawn in its own black and white ink. Saved in this browser only.',
    [localTabs(
      'Art style',
      RENDER_STYLES.map((style) => ({ value: style, label: RENDER_NAMES[style] })),
      pickedRenderStyle() ?? RENDER[baseRoom(store.state.room, store.state.offices)],
      pickRenderStyle,
    )],
  );
  artStyle.classList.add('stacked');
  card.appendChild(artStyle);

  // Picked, it shows: as a room picked takes the office to the room, a style takes it to Classic.
  const classicStyle = subSetting(
    'Classic style',
    'How the Classic view looks: Standard, in the office\'s own colours, or IDE, like a code editor. Saved in this browser only.',
    [localTabs(
      'Classic style',
      CLASSIC_STYLES.map((style) => ({ value: style, label: CLASSIC_NAMES[style] })),
      store.state.classicStyle,
      (style) => store.patch({ classicStyle: style, view: 'classic' }),
    )],
  );
  classicStyle.classList.add('stacked');
  card.appendChild(classicStyle);

  const grid = el('div', 'room-picks');
  grid.setAttribute('role', 'radiogroup');
  grid.setAttribute('aria-label', 'Office style');
  card.appendChild(grid);

  // Fetch perk overrides and render with lock states
  void roomUnlockLevels().then((unlockAt) => {
    const userLevel = store.state.game.level;

    const picks = ROOM_PICKS.map((room) => {
      const unlockLevel = unlockAt(room);
      const unlocked = userLevel >= unlockLevel;

      const pick = el('button', `room-pick${unlocked ? '' : ' locked'}`);
      pick.type = 'button';
      pick.setAttribute('role', 'radio');
      pick.disabled = !unlocked;
      const img = el('img', 'room-pic');
      img.alt = '';
      const nameSpan = el('span', 'room-name', ROOM_NAMES[room]);
      if (!unlocked) {
        const lock = el('span', 'perk-lock', `Lvl ${unlockLevel}`);
        nameSpan.appendChild(lock);
      }
      pick.append(img, nameSpan);
      roomPreview(room)
        .then((url) => (img.src = url))
        .catch(() => pick.classList.add('no-pic'));
      if (unlocked) {
        pick.addEventListener('click', () => {
          store.pickRoom(room);
          recordTracking({ name: 'office_style_changed', choice: room });
          show();
        });
      }
      grid.appendChild(pick);
      return { pick, room, unlocked };
    });

    const show = (): void =>
      picks.forEach(({ pick, room, unlocked }) => {
        const on = room === store.state.room;
        pick.setAttribute('aria-checked', String(on && unlocked));
        pick.classList.toggle('on', on && unlocked);
      });
    show();
    // A user office picked elsewhere (its own card, the showcase) must un-mark these.
    bindLive(store, card, show);
  });

  card.appendChild(officesSection(store));
  return card;
}


/**
 * Perks section: shows unlockable items and skins as toggles. Items where
 * the user's level is below the unlock level are shown but grayed out.
 * Fetches admin-configured unlock levels from Supabase.
 */
function perksSection(store: Store): HTMLElement {
  const card = el('div', 'ticket settings-card');
  card.id = 'perksCard';
  const head = el('div', 'row');
  head.appendChild(el('b', null, 'Items'));
  card.appendChild(head);
  card.appendChild(el('span', 'm', 'Unlock items as you level up. Toggle them on or off to show them in your office.'));

  const content = el('div', 'perk-content');
  content.appendChild(el('span', 'm', 'Loading...'));
  card.appendChild(content);
  // Pets unlock nothing, so they need not wait for the unlock levels to load.
  card.appendChild(el('span', 'settings-label', 'Pets'));
  const pets = el('div', 'perk-list');
  pets.appendChild(petToggle());
  card.appendChild(pets);

  // Fetch perk overrides from Supabase and render
  void fetchPerkOverrides().then((overrides) => {
    clear(content);
    const enabled = loadEnabledPerks();
    const userLevel = store.state.game.level;

    // Merge defaults with overrides
    const perks: Perk[] = DEFAULT_PERKS.map((p) => {
      const override = overrides.get(p.id);
      return override !== undefined ? { ...p, unlockLevel: override } : p;
    });

    const itemPerks = perks.filter((p) => p.category === 'item');
    if (itemPerks.length > 0) {
      const itemGrid = el('div', 'perk-list');
      for (const perk of itemPerks) {
        itemGrid.appendChild(perkToggle(perk, userLevel, enabled, () => saveEnabledPerks(enabled)));
      }
      content.appendChild(itemGrid);
    }

    // One switch covers every season, so only the season on now is listed with it, and the next one to come.
    const seasonalPerks = listedSeasons().flatMap((s) => perks.filter((p) => p.category === 'seasonal' && p.id === s.id).map((p) => [p, s] as const));
    if (seasonalPerks.length > 0) {
      content.appendChild(el('span', 'settings-label', 'Limited time'));
      const grid = el('div', 'perk-list');
      for (const [perk, season] of seasonalPerks) grid.appendChild(seasonalToggle(perk, season));
      content.appendChild(grid);
    }
  });

  return card;
}

/**
 * A season's row. Unlike an item, it is on by itself while its window is open
 * — the switch is how to turn it off, and it turns off every season, not just
 * this one. The next season to come is listed under it, greyed, with the day
 * it starts and no switch of its own.
 */
function seasonalToggle(perk: Perk, season: Season): HTMLElement {
  const running = inWindow(season, new Date());
  const row = el('div', `perk-row${running ? '' : ' locked'}`);

  const info = el('div', 'perk-info');
  const nameRow = el('div', 'perk-name-row');
  nameRow.appendChild(el('span', 'perk-name', perk.name));
  nameRow.appendChild(el('span', 'perk-limited', running ? 'On now' : `Starts ${startsOn(season)}`));
  info.appendChild(nameRow);
  const every = running ? ' The switch covers every season.' : '';
  info.appendChild(el('span', 'perk-desc', `${perk.description ?? ''}. ${season.window}.${every}`));
  row.appendChild(info);
  if (!running) return row;

  const toggle = el('label', 'perk-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = seasonalEnabled();
  input.setAttribute('aria-label', 'Seasonal decorations');
  input.addEventListener('change', () => setSeasonalEnabled(input.checked));
  toggle.append(input, el('span', 'perk-slider'));
  row.appendChild(toggle);

  return row;
}

/**
 * Byte the cat's row. Like a season, it is on by itself, and the switch is
 * how to send the cat home; the office lets it in or out at once.
 */
function petToggle(): HTMLElement {
  const row = el('div', 'perk-row');
  const info = el('div', 'perk-info');
  const nameRow = el('div', 'perk-name-row');
  nameRow.appendChild(el('span', 'perk-name', 'Byte the cat'));
  info.appendChild(nameRow);
  info.appendChild(el('span', 'perk-desc', 'The office cat: roams the room, naps in the sun and loafs on the desks. Click Byte to say hello.'));
  row.appendChild(info);

  const toggle = el('label', 'perk-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = petsEnabled();
  input.setAttribute('aria-label', 'Byte the cat');
  input.addEventListener('change', () => setPetsEnabled(input.checked));
  toggle.append(input, el('span', 'perk-slider'));
  row.appendChild(toggle);

  return row;
}

function perkToggle(
  perk: Perk,
  userLevel: number,
  enabled: Set<string>,
  onSave: () => void,
): HTMLElement {
  const unlocked = userLevel >= perk.unlockLevel;
  const row = el('div', `perk-row${unlocked ? '' : ' locked'}`);

  const info = el('div', 'perk-info');
  const nameRow = el('div', 'perk-name-row');
  nameRow.appendChild(el('span', 'perk-name', perk.name));
  if (!unlocked) {
    nameRow.appendChild(el('span', 'perk-lock', `Level ${perk.unlockLevel}`));
  }
  info.appendChild(nameRow);
  if (perk.description) {
    info.appendChild(el('span', 'perk-desc', perk.description));
  }

  const toggle = el('label', 'perk-toggle');
  const input = el('input');
  input.type = 'checkbox';
  input.checked = enabled.has(perk.id);
  input.disabled = !unlocked;
  input.addEventListener('change', () => {
    if (input.checked) {
      enabled.add(perk.id);
    } else {
      enabled.delete(perk.id);
    }
    onSave();
  });
  const slider = el('span', 'perk-slider');
  toggle.append(input, slider);

  row.append(info, toggle);
  return row;
}

function messageStyleSection(settings: Settings, reload: () => Promise<void>): HTMLElement {
  const card = settingCard(
    'Message style',
    settings.messageStyle === 'plain'
      ? 'Plain: workers and their steps are described in everyday words, for people who do not read code. The exact command is always one click away, and stays visible on anything you are asked to approve.'
      : 'Technical: steps show the exact commands and files. Plain describes them in everyday words instead, for people who do not read code.',
    choiceTabs('Message style', MESSAGE_STYLES, settings.messageStyle, async (style) => {
      const saved = await api.saveMessageStyle(style);
      recordTracking({ name: 'message_style_changed', choice: style });
      return saved;
    }, reload),
  );
  card.id = 'messageStyleCard';
  return card;
}

function newWorkersSection(store: Store, settings: Settings): HTMLElement {
  const status = el('span', 'msg-line m');
  const controls = setupControls(settings.workerDefaults, store.state.health.modelMenu, async (setup) => {
    try {
      const saved = await api.saveWorkerDefaults({ permission: setup.permission });
      store.patch({ workerDefaults: saved });
      status.className = 'msg-line m';
      status.textContent = 'Saved.';
    } catch (err) {
      status.className = 'msg-line why';
      status.textContent = (err as Error).message;
    }
  }, { model: false });
  const card = settingCard(
    'New workers',
    "How much a new hire may do without asking. Each coding agent's model and effort is in Agents → Coding agents. You can change both when hiring, and any worker's own from the Workers list.",
    [controls.node, status],
  );
  card.id = 'newWorkersCard';
  return card;
}

/** What each worker instruction box is for, when workers see it, and an edit to try. */
const INSTRUCTION_HELP: Record<WorkerInstructionId, { title: string; about: string; example: string; tags: string }> = {
  houseRules: {
    title: 'House rules',
    about: "Every worker gets these in its first message, on every hire: tickets, requests and Discuss hires alike. One rule per line. A researcher gets only the line about QUESTION:. The office adds who you are, the PR footer and the GitHub signature by itself.",
    example: 'Example: add the line "Ask me one question at a time, and wait for my answer before the next."',
    tags: 'No tags: each line is used as it is.',
  },
  discuss: {
    title: 'First step for a Discuss hire',
    about: 'Ends the first message of a worker you hire with Discuss: read the job, tell you how it reads it, and ask its questions before any plan. Keep the START_WORK: line, which is how the office knows a plan is ready for you to approve. A worker you already approved a plan for does not see it.',
    example: 'Example: change "ask the questions you would want answered" to "ask your questions one at a time, waiting for each answer".',
    tags: '{job} becomes "ticket" or "request". {baseBranch} becomes the branch new work starts from, such as main.',
  },
  start: {
    title: 'First step for a normal hire',
    about: 'Ends the first message of a worker hired without Discuss: read the job and the code, then answer, or come back with a START_WORK: plan for you to approve. Keep the START_WORK: line. A worker you already approved a plan for does not see it.',
    example: 'Example: add the line "- Before the plan, list anything the ticket leaves unclear."',
    tags: '{job} becomes "ticket" or "request". {baseBranch} becomes the branch new work starts from, such as main.',
  },
};

/**
 * The texts every worker starts from: the house rules and the first step for
 * each kind of hire. A lesson in Memory still wins over them, and the brief says so.
 */
function workerInstructionsSection(settings: Settings): HTMLElement {
  const card = settingCard(
    'Worker instructions',
    'What every new worker is told before it starts. A change reaches the next hire, not workers already at a desk. If a lesson in Memory says otherwise, workers follow the lesson.',
  );
  card.id = 'workerInstructionsCard';
  for (const id of ['houseRules', 'discuss', 'start'] as const) {
    card.appendChild(workerInstructionBox(id, settings.workerInstructions[id]));
  }
  return card;
}

function workerInstructionBox(id: WorkerInstructionId, initial: WorkerInstruction): HTMLElement {
  const help = INSTRUCTION_HELP[id];
  const box = subSetting(help.title, [el('span', 'm', help.about), el('span', 'm', help.example)]);
  let current = initial;
  const text = el('textarea', 'ask-input worker-instruction-text');
  text.rows = id === 'houseRules' ? 8 : 11;
  text.spellcheck = false;
  text.value = current.text;
  text.setAttribute('aria-label', help.title);
  const status = el('span', 'msg-line m');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  const save = el('button', 'btn small primary', 'Save');
  save.type = 'button';
  const reset = el('button', 'btn small ghost', 'Reset to default');
  reset.type = 'button';
  const actions = el('div', 'avatar-actions');
  actions.append(save, reset);

  const draw = (): void => {
    text.value = current.text;
    reset.hidden = current.text === current.default;
  };
  const send = async (value: string, done: string): Promise<void> => {
    save.disabled = reset.disabled = true;
    try {
      current = (await api.saveWorkerInstruction(id, value))[id];
      draw();
      status.className = 'msg-line m';
      status.textContent = done;
    } catch (err) {
      status.className = 'msg-line why';
      status.textContent = (err as Error).message;
    } finally {
      save.disabled = reset.disabled = false;
    }
  };
  save.addEventListener('click', () => void send(text.value, 'Saved. The next worker you hire gets it.'));
  reset.addEventListener('click', () => void send('', 'Back to the default.'));

  draw();
  box.querySelector('.setting-text')!.append(text, el('span', 'm', help.tags), actions, status);
  return box;
}

type Approval = 'ask' | 'auto';

const APPROVALS: Array<{ value: Approval; label: string }> = [
  { value: 'ask', label: 'Off' },
  { value: 'auto', label: 'On' },
];

function permissionsSection(store: Store, settings: Settings, reload: () => Promise<void>): HTMLElement {
  const card = settingCard(
    'Auto mode',
    settings.autoApprove
      ? "Every worker goes ahead with everything without asking, whatever their own permission level: installs, git push, deletes and network calls included. Each one is still written in their chat."
      : "Off: each worker follows their own permission level. Turning it on puts everyone on full auto at once, whatever their own level says.",
    choiceTabs(
      'Permissions',
      APPROVALS,
      settings.autoApprove ? 'auto' : 'ask',
      async (value) => {
        const saved = await api.saveAutoApprove(value === 'auto');
        // The hire cards and start-work card hide their permission level while it is on.
        store.patch({ autoApprove: saved.enabled });
      },
      reload,
    ),
  );
  card.id = 'permissionsCard';
  return card;
}

type OnOff = 'on' | 'off';

const ON_OFF_CHOICES: Array<{ value: OnOff; label: string }> = [
  { value: 'on', label: 'On' },
  { value: 'off', label: 'Off' },
];

function autoReviewSection(store: Store, settings: Settings, reload: () => Promise<void>): HTMLElement {
  const card = settingCard(
    'Automatic review',
    settings.autoReview
      ? 'When a worker opens a PR with a large diff, sensitive files or changed tests, the office hires a reviewer to check it before it reaches you.'
      : "Workers' PRs go straight to you. You can still ask for a review from a worker's panel.",
    choiceTabs(
      'Automatic review',
      ON_OFF_CHOICES,
      settings.autoReview ? 'on' : 'off',
      (value) => api.saveAutoReview(value === 'on'),
      reload,
    ),
  );
  if (settings.autoReview) {
    card.appendChild(subSetting(
      'Review before the PR',
      settings.reviewBeforePr
        ? "Every worker's finished work is reviewed first. The worker opens its PR only after the reviewer approves."
        : 'Workers open their PR as soon as the work is done, and only risky PRs get a reviewer.',
      choiceTabs(
        'Review before the PR',
        ON_OFF_CHOICES,
        settings.reviewBeforePr ? 'on' : 'off',
        (value) => api.saveReviewBeforePr(value === 'on'),
        reload,
      ),
    ));
  }
  const reviewer = reviewerLines(store, settings);
  card.append(...reviewer.nodes);
  bindLive(store, card, reviewer.redraw);
  card.id = 'autoReviewCard';
  return card;
}

function prFooterSection(settings: Settings, reload: () => Promise<void>): HTMLElement {
  const card = settingCard(
    'PR footer',
    settings.prFooter
      ? 'Every PR a worker opens ends with "Created by The Agent Office", so reviewers know where it came from.'
      : "Workers' PRs end without the office footer, for repos that don't allow one.",
    choiceTabs(
      'PR footer',
      ON_OFF_CHOICES,
      settings.prFooter ? 'on' : 'off',
      (value) => api.savePrFooter(value === 'on'),
      reload,
    ),
  );
  card.id = 'prFooterCard';
  return card;
}

function autoWatchSection(settings: Settings, reload: () => Promise<void>): HTMLElement {
  const card = settingCard(
    'Watch PRs automatically',
    settings.autoWatch
      ? "Each PR a worker opens is watched straight away, so they're sent its failing checks, conflicts and review comments. PRs already open stay as they are."
      : 'A PR is watched only when you turn on Watch PR in the worker\'s chat.',
    choiceTabs(
      'Watch PRs automatically',
      ON_OFF_CHOICES,
      settings.autoWatch ? 'on' : 'off',
      (value) => api.saveAutoWatch(value === 'on'),
      reload,
    ),
  );
  card.id = 'autoWatchCard';
  return card;
}

function soundSection(): HTMLElement {
  const card = settingCard('Sound', 'Background music, and a chime when a worker needs you. Saved in this browser only.');
  card.id = 'soundCard';
  card.appendChild(subSetting('Background music', [], [onOffTabs('Background music', 'music')]));
  card.appendChild(subSetting('Chime when a worker needs you', [], [onOffTabs('Chime when a worker needs you', 'alerts')]));
  return card;
}

function privacySection(): HTMLElement {
  const card = settingCard('Privacy', 'What the office sends to The Agent Office team when something goes wrong. Saved in this browser only.');
  card.id = 'privacyCard';
  card.appendChild(subSetting(
    'Share error details',
    'Sends a short error description with paths, names and secrets removed. Never your code, chats or file contents.',
    [onOff('Share error details', shareErrorDetails(), setShareErrorDetails)],
  ));
  return card;
}

function standupSection(): HTMLElement {
  const card = settingCard(
    'Morning standup',
    "Pam greets you with a standup the first time you open the office each day: what got done, what's blocked, and what's next. Saved in this browser only.",
    [onOff('Morning standup', isStandupEnabled(), setStandupEnabled)],
  );
  card.id = 'standupCard';

  // Your day, the standup's timelapse of yesterday: both off until turned on.
  card.appendChild(subSetting(
    'Your day: pre-render after the standup',
    'Renders yesterday’s clip in the background once the standup shows, so it’s ready when you ask. Desktop app only.',
    [onOff('Pre-render your day', isDayPrerender(), setDayPrerender)],
  ));
  card.appendChild(subSetting(
    'Your day: show ticket titles',
    'Off, the clip shows only workers, desks and counts. On, it shows finished tickets’ titles too, except any with a file name, path or code in it.',
    [onOff('Show ticket titles in your day', isDayTitles(), setDayTitles)],
  ));
  return card;
}

/** Tabs for a setting saved in this browser: one of a few, saved the moment one is picked. */
function localTabs<T>(label: string, options: ReadonlyArray<{ value: T; label: string }>, current: T, save: (value: T) => void): HTMLElement {
  const tabs = el('div', 'tabs source-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', label);
  for (const option of options) {
    const btn = el('button', 'tab', option.label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(current === option.value));
    btn.addEventListener('click', () => {
      save(option.value);
      for (const tab of tabs.querySelectorAll('button')) {
        tab.setAttribute('aria-selected', String(tab === btn));
      }
    });
    tabs.appendChild(btn);
  }
  return tabs;
}

const ON_OFF = [{ value: true, label: 'On' }, { value: false, label: 'Off' }];

/** An On/Off pair of tabs for a setting saved in this browser. */
function onOff(label: string, current: boolean, save: (on: boolean) => void): HTMLElement {
  return localTabs(label, ON_OFF, current, save);
}

function onOffTabs(name: string, key: keyof SoundPrefs): HTMLElement {
  const tabs = el('div', 'tabs source-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', name);
  for (const on of [true, false]) {
    const btn = el('button', 'tab', on ? 'On' : 'Off');
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(soundPrefs()[key] === on));
    btn.addEventListener('click', () => {
      setSoundPrefs({ [key]: on });
      for (const tab of tabs.querySelectorAll('button')) {
        tab.setAttribute('aria-selected', String(tab === btn));
      }
    });
    tabs.appendChild(btn);
  }
  return tabs;
}

/** Tabs for a setting that is one of a few, saved the moment one is picked. */
function choiceTabs<T extends string>(
  name: string,
  options: Array<{ value: T; label: string }>,
  current: T,
  save: (value: T) => Promise<unknown>,
  reload: () => Promise<void>,
): HTMLElement[] {
  const tabs = el('div', 'tabs source-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', name);
  const status = el('span', 'msg-line m');

  for (const option of options) {
    const btn = el('button', 'tab', option.label);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(current === option.value));
    btn.addEventListener('click', async () => {
      if (current === option.value) return;
      for (const tab of tabs.querySelectorAll('button')) tab.disabled = true;
      try {
        await save(option.value);
        await reload();
      } catch (err) {
        status.className = 'msg-line why';
        status.textContent = (err as Error).message;
        for (const tab of tabs.querySelectorAll('button')) tab.disabled = false;
      }
    });
    tabs.appendChild(btn);
  }

  return [tabs, status];
}

/**
 * Where tickets come from: the selected tracker is picked here as the default
 * for new tickets, with its sign-in and settings underneath. Connected trackers
 * can all supply the Hire panel. Trackers not supported yet are shown, faded,
 * so it is clear they are coming.
 */
function trackerSection(store: Store, settings: Settings, reload: () => Promise<void>): HTMLElement {
  const { active, settings: tracker } = settings.tracker;
  const name = TRACKERS.find((t) => t.id === active)?.name ?? active;
  const card = el('div', 'ticket settings-card');
  card.id = 'ticketsFromCard';
  const head = el('div', 'row');
  head.appendChild(el('b', null, 'Tickets from'));
  const on = !!tracker && tracker.connected && tracker.enabled;
  const trackerHealth = store.state.health.trackers[active] ??{ status: 'disabled', error: null };
  connectionLabel(card, head, connectionStatus(on, trackerHealth));

  const tabs = el('div', 'tabs source-tabs tracker-tabs');
  tabs.setAttribute('role', 'tablist');
  tabs.setAttribute('aria-label', 'Ticket tracker');
  const picked = el('span', 'msg-line m');
  const content = el('div', 'ticket-source-content');
  const renderSource = (): void => {
    clear(content);
    if (ticketSourceTab === 'factory') {
      content.appendChild(factorySection(store, settings, reload));
      return;
    }
    if (!tracker) {
      content.appendChild(el('span', 'm', `${name} is not supported yet. Pick another tracker for now.`));
      return;
    }
    trackerSettings(store, content, tracker, name, reload);
  };
  for (const t of TRACKERS) {
    const btn = el('button', 'tab', t.name);
    btn.type = 'button';
    btn.setAttribute('role', 'tab');
    btn.setAttribute('aria-selected', String(ticketSourceTab === 'tracker' && t.id === active));
    if (!t.available) {
      btn.disabled = true;
      btn.classList.add('soon');
      btn.title = `${t.name} is coming soon`;
      btn.appendChild(el('span', 'soon-tag', 'Soon'));
    }
    btn.addEventListener('click', async () => {
      if (!t.available) return;
      if (t.id === active) {
        if (ticketSourceTab === 'tracker') return;
        ticketSourceTab = 'tracker';
        for (const b of tabs.querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-selected', String(b === btn));
        renderSource();
        return;
      }
      ticketSourceTab = 'tracker';
      for (const b of tabs.querySelectorAll('button')) b.disabled = true;
      try {
        await api.saveTracker(t.id);
        await reload();
      } catch (err) {
        picked.className = 'msg-line why';
        picked.textContent = (err as Error).message;
        for (const b of tabs.querySelectorAll<HTMLButtonElement>('button')) b.disabled = b.classList.contains('soon');
      }
    });
    tabs.appendChild(btn);
  }
  const factoryTab = el('button', 'tab', '8090');
  factoryTab.type = 'button';
  factoryTab.setAttribute('role', 'tab');
  factoryTab.setAttribute('aria-selected', String(ticketSourceTab === 'factory'));
  factoryTab.addEventListener('click', () => {
    ticketSourceTab = 'factory';
    for (const b of tabs.querySelectorAll<HTMLButtonElement>('button')) b.setAttribute('aria-selected', String(b === factoryTab));
    renderSource();
  });
  tabs.appendChild(factoryTab);
  card.appendChild(tabs);
  card.appendChild(picked);
  card.appendChild(content);
  renderSource();
  return card;
}

/** A ticket source's status pill in its card's heading, and under it why it can't be reached. */
function connectionLabel(card: HTMLElement, head: HTMLElement, status: ConnectionStatus): void {
  const pill = el('span', `pill ${status.pill}`, status.label);
  if (status.error) pill.title = status.error;
  head.appendChild(pill);
  card.appendChild(head);
  if (status.error) card.appendChild(el('span', 'msg-line connection-error', status.error));
}

/** Opens Settings directly on the ticket-source controls for the first-day guide. */
export function openWorkspaceTickets(_store: Store): void {
  window.dispatchEvent(new CustomEvent('open-workspace-tickets'));
}

export function openWorkspaceRepos(_store: Store): void {
  window.dispatchEvent(new CustomEvent('open-workspace-repos'));
}

/** Opens Settings on the morning standup switch, for the guide's last step. */
export function openStandupSettings(_store: Store): void {
  window.dispatchEvent(new CustomEvent('open-standup-settings'));
}

/** Opens Settings directly on the Library (Toolkit) tab. */
export function openLibrary(_store: Store): void {
  window.dispatchEvent(new CustomEvent('open-library'));
}

/** Opens Settings directly on the Library MCPs tab. */
export function openLibraryMcps(_store: Store): void {
  window.dispatchEvent(new CustomEvent('open-library-mcps'));
}

function trackerSettings(
  store: Store,
  card: HTMLElement,
  tracker: TrackerSettings,
  name: string,
  reload: () => Promise<void>,
): void {
  const id = tracker.id;
  const on = tracker.connected && tracker.enabled;
  const noun = tracker.projectNoun;

  const status = el('span', 'msg-line m');
  const say = (text: string, bad = false) => {
    status.textContent = text;
    status.className = bad ? 'msg-line why' : 'msg-line m';
  };

  if (!on) {
    if (!tracker.connected) {
      card.appendChild(
        el('span', 'm', `Signs in through ${tracker.signInWith} in your browser. Nothing to install and no token to paste.`),
      );
    }
    const connect = el('button', 'btn small primary', `Connect ${name}`);
    connect.addEventListener('click', async () => {
      connect.disabled = true;
      try {
        if (tracker.connected) {
          await api.saveTrackerSettings(id, { enabled: true });
          await reload();
          return;
        }
        const { url } = await api.connectTracker(id, await accessToken());
        if (url) {
          window.open(url, '_blank', 'noopener');
          say('Approve The Agent Office in the tab that opened. This updates once you do.');
        } else {
          await api.saveTrackerSettings(id, { enabled: true });
          await reload();
        }
      } catch (err) {
        say((err as Error).message, true);
      } finally {
        connect.disabled = false;
      }
    });
    card.appendChild(connect);
    card.appendChild(status);
    return;
  }

  if (tracker.site) card.appendChild(el('span', 'm', tracker.site.replace(/^https?:\/\//, '')));
  if (tracker.connectedNote) card.appendChild(el('span', 'm', tracker.connectedNote));

  const projects: TrackerProjectSetting[] = tracker.projects.map((p) => ({ ...p }));
  card.appendChild(label(`${capitalize(noun)}s to follow, and the repo each one works in`));
  card.appendChild(projectChecklist(store, id, noun, projects, tracker.id === 'github'));

  let query: HTMLTextAreaElement | null = null;
  if (tracker.queryLanguage) {
    card.appendChild(label(`Which issues (${tracker.queryLanguage})`));
    query = el('textarea', 'ask-input mono');
    query.rows = 3;
    query.value = tracker.query ?? '';
    query.placeholder = tracker.defaultQuery ?? '';
    card.appendChild(query);
    card.appendChild(el('span', 'm', `Leave empty to use the ${noun}s above.`));
  }

  card.appendChild(label(tracker.statusesAreLabels ? 'Hire adds the label' : 'Hire moves the issue to'));
  const inProgress = textInput(tracker.inProgressStatuses.join(', '));
  card.appendChild(inProgress);
  card.appendChild(label(tracker.statusesAreLabels ? 'Mark done swaps it for the label' : 'Mark done moves it to the first of'));
  const review = textInput(tracker.reviewStatuses.join(', '));
  card.appendChild(review);

  const actions = el('div', 'row');
  const save = el('button', 'btn small primary', 'Save');
  save.addEventListener('click', async () => {
    save.disabled = true;
    try {
      await api.saveTrackerSettings(id, {
        projects,
        ...(query ? { query: query.value.trim() || null } : {}),
        inProgressStatuses: splitList(inProgress.value),
        reviewStatuses: splitList(review.value),
      });
      await reload();
    } catch (err) {
      say((err as Error).message, true);
      save.disabled = false;
    }
  });
  const disconnect = el('button', 'btn small', 'Off');
  disconnect.addEventListener('click', async () => {
    disconnect.disabled = true;
    try {
      await api.disconnectTracker(id);
      await reload();
    } catch (err) {
      say((err as Error).message, true);
      disconnect.disabled = false;
    }
  });
  actions.appendChild(disconnect);
  actions.appendChild(save);
  card.appendChild(actions);
  card.appendChild(status);
}

function capitalize(word: string): string {
  return word.charAt(0).toUpperCase() + word.slice(1);
}

/**
 * Figma for workers, through personal access tokens the user makes in Figma. Each
 * token is one Figma account. Workers use the default account unless their
 * repo has one of its own, or none.
 *
 * A change redraws only this card, from the settings the server answers with.
 * Reloading the panel would jump it to the top and refetch the ticket cards.
 */
function figmaSection(store: Store, figma: FigmaSettings): HTMLElement {
  let card = figmaCard(store, figma, redraw);
  function redraw(next: FigmaSettings): void {
    const fresh = figmaCard(store, next, redraw);
    card.replaceWith(fresh);
    card = fresh;
  }
  return card;
}

function figmaCard(store: Store, figma: FigmaSettings, redraw: (next: FigmaSettings) => void): HTMLElement {
  const { accounts, defaultId } = figma;
  const working = accounts.some((a) => !a.expired);
  const pill = el('span', working ? 'pill pill-ok' : 'pill pill-off', working ? 'Connected' : accounts.length ? 'Token expired' : 'Off');
  const card = settingCard(
    'Figma',
    'Workers read your Figma files, look at frames and read and post comments, as your own Figma account.',
    [pill],
  );
  card.id = 'figmaCard';

  const [status, say] = figmaStatus();
  const change = async (control: HTMLButtonElement | HTMLSelectElement, action: () => Promise<FigmaSettings>): Promise<void> => {
    control.disabled = true;
    try {
      redraw(await action());
    } catch (err) {
      say((err as Error).message, true);
      control.disabled = false;
    }
  };
  const tokenForm = figmaTokenForm(accounts.length > 0, redraw);

  for (const account of accounts) {
    const about: Node[] = [el('span', 'm', account.handle)];
    if (account.expired) {
      about.push(el('span', 'why', 'Figma turned this token down. It ran out or was revoked. Make a new one and click Replace token.'));
    }
    const actions: Node[] = [];
    if (account.id === defaultId) {
      actions.push(el('span', 'pill pill-ok', 'Default'));
    } else {
      const pick = figmaButton('Make default');
      pick.title = 'Workers use this account unless their repo has its own.';
      pick.addEventListener('click', () => void change(pick, () => api.figmaSetDefault(account.id)));
      actions.push(pick);
    }
    const replace = figmaButton('Replace token');
    replace.addEventListener('click', () => tokenForm.open(account.email));
    const remove = figmaButton('Remove');
    remove.addEventListener('click', () => void change(remove, () => api.figmaRemoveAccount(account.id)));
    actions.push(replace, remove);
    card.appendChild(subSetting(account.email, about, actions));
  }

  card.append(tokenForm.node, status);
  if (accounts.length) card.appendChild(figmaRepoChoices(store, figma, change));
  return card;
}

function figmaButton(text: string): HTMLButtonElement {
  const b = el('button', 'btn small', text);
  b.type = 'button';
  return b;
}

function figmaStatus(): [HTMLElement, (text: string, bad?: boolean) => void] {
  const status = el('span', 'msg-line m');
  status.setAttribute('role', 'status');
  status.setAttribute('aria-live', 'polite');
  return [status, (text, bad = false) => {
    status.className = bad ? 'msg-line why' : 'msg-line m';
    status.textContent = text;
  }];
}

/**
 * The token field, with where to get a token. Once there is an account it
 * folds away behind Add another account, and Replace token opens it again.
 */
function figmaTokenForm(hasAccounts: boolean, onAdded: (next: FigmaSettings) => void): { node: HTMLElement; open: (email?: string) => void } {
  const node = el('div', 'figma-add');
  const more = figmaButton('Add another account');
  const moreRow = el('div', 'row');
  moreRow.appendChild(more);
  const box = el('div', 'figma-add-box');
  const help = figmaTokenHelp(!hasAccounts);
  const [status, say] = figmaStatus();
  const form = el('form', 'settings-row');
  const input = el('input', 'ask-repo');
  input.type = 'password';
  input.setAttribute('aria-label', 'Figma personal access token');
  input.autocomplete = 'off';
  input.spellcheck = false;
  const add = el('button', 'btn small primary', 'Add');
  add.type = 'submit';
  form.append(input, add);
  box.append(help, form, status);
  node.append(moreRow, box);

  const show = (on: boolean): void => {
    box.hidden = !on;
    moreRow.hidden = on;
  };
  const open = (email?: string): void => {
    show(true);
    help.open = help.open || !!email;
    input.placeholder = email ? `Paste the new token for ${email}` : hasAccounts ? 'Paste the token for the other account' : 'Paste your Figma token';
    input.focus();
  };
  if (hasAccounts) {
    const cancel = figmaButton('Cancel');
    cancel.addEventListener('click', () => {
      input.value = '';
      say('');
      show(false);
    });
    form.appendChild(cancel);
    more.addEventListener('click', () => open());
  }
  show(!hasAccounts);
  input.placeholder = 'Paste your Figma token';

  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    const token = input.value.trim();
    if (!token) {
      say('Paste the token Figma showed you.', true);
      input.focus();
      return;
    }
    add.disabled = true;
    input.disabled = true;
    add.textContent = 'Checking…';
    say('');
    try {
      onAdded(await api.figmaAddAccount(token));
    } catch (err) {
      say((err as Error).message, true);
      add.textContent = 'Add';
      add.disabled = false;
      input.disabled = false;
      input.select();
    }
  });
  return { node, open };
}

/** Where to get a Figma token, step by step, with Figma's own labels. */
function figmaTokenHelp(open: boolean): HTMLDetailsElement {
  const help = el('details', 'figma-help');
  help.open = open;
  help.appendChild(el('summary', null, 'Where to get a token'));
  const b = (text: string): HTMLElement => el('b', null, text);
  const { fileContent, comments, currentUser } = FIGMA_PERMISSIONS;
  const steps: Array<Array<string | Node>> = [
    ['Open Figma and sign in to the account your workers should use. To add another account, switch to it in Figma first.'],
    ['Click your name at the top left and choose ', b('Settings'), '.'],
    ['Open the ', b('Security'), ' tab and find ', b('Personal access tokens'), '.'],
    ['Click ', b('Generate new token'), ' and name it The Agent Office.'],
    ['Set ', b('Expiration'), ' to the longest choice, 90 days.'],
    [
      'Set ', b(fileContent.label), ` to ${fileContent.level}, `,
      b(comments.label), ` to ${comments.level} and `,
      b(currentUser.label), ` to ${currentUser.level}. Leave the rest at No access.`,
    ],
    ['Click ', b('Generate token'), ' and copy it now. Figma shows it only once.'],
    ['Paste it below and click ', b('Add'), '.'],
  ];
  const list = el('ol', 'figma-steps');
  for (const parts of steps) {
    const item = el('li');
    item.append(...parts);
    list.appendChild(item);
  }
  help.appendChild(list);
  help.appendChild(el('span', 'm', 'A token lasts up to 90 days. When one runs out, its account here says so. Make a new one the same way and click Replace token.'));
  const links = el('div', 'row figma-links');
  const openFigma = el('a', 'btn small', 'Open Figma');
  openFigma.href = 'https://www.figma.com/files';
  const guide = el('a', 'guide-link', "Figma's help on tokens");
  guide.href = 'https://help.figma.com/hc/en-us/articles/8085703771159-Manage-personal-access-tokens';
  for (const a of [openFigma, guide]) {
    a.target = '_blank';
    a.rel = 'noreferrer';
  }
  links.append(openFigma, guide);
  help.appendChild(links);
  return help;
}

/** The repos with their own Figma account, or none, and a row to add one. */
function figmaRepoChoices(
  store: Store,
  figma: FigmaSettings,
  change: (control: HTMLButtonElement | HTMLSelectElement, action: () => Promise<FigmaSettings>) => Promise<void>,
): HTMLElement {
  const wrap = el('div', 'figma-repos');
  wrap.appendChild(subSetting(
    'Repos with their own account',
    'Repos not listed here use the default account. Disconnect keeps Figma out of a repo. Remove puts it back on the default.',
  ));
  const defaultEmail = figma.accounts.find((a) => a.id === figma.defaultId)?.email;
  const nameOf = (path: string): string => store.state.repos.find((r) => r.path === path)?.name ?? path.split('/').pop() ?? path;
  const accountSelect = (selected: string, repoName: string): HTMLSelectElement => {
    const select = el('select', 'dropdown ask-repo');
    select.setAttribute('aria-label', `Figma account for ${repoName}`);
    for (const a of figma.accounts) {
      const opt = el('option', null, a.expired ? `${a.email} (token expired)` : a.email);
      opt.value = a.id;
      select.appendChild(opt);
    }
    const none = el('option', null, 'No Figma');
    none.value = NO_FIGMA;
    select.appendChild(none);
    select.value = selected;
    return select;
  };

  for (const { repoPath, accountId } of figma.repos) {
    const name = nameOf(repoPath);
    const row = el('div', 'figma-repo-row');
    const repo = el('span', 'mono figma-repo-name', name);
    repo.title = repoPath;
    const pick = accountSelect(accountId, name);
    pick.addEventListener('change', () => void change(pick, () => api.figmaSetRepo(repoPath, pick.value)));
    row.append(repo, pick);
    if (accountId !== NO_FIGMA) {
      const disconnect = figmaButton('Disconnect');
      disconnect.title = `Workers in ${name} get no Figma.`;
      disconnect.addEventListener('click', () => void change(disconnect, () => api.figmaSetRepo(repoPath, NO_FIGMA)));
      row.appendChild(disconnect);
    }
    const remove = figmaButton('Remove');
    remove.title = defaultEmail ? `Workers in ${name} use the default account, ${defaultEmail}.` : `Take ${name} off this list.`;
    remove.addEventListener('click', () => void change(remove, () => api.figmaSetRepo(repoPath, null)));
    row.appendChild(remove);
    wrap.appendChild(row);
  }

  const free = store.state.repos.filter((r) => !figma.repos.some((x) => x.repoPath === r.path));
  if (free.length) {
    const row = el('div', 'figma-repo-row');
    const repo = el('select', 'dropdown ask-repo');
    repo.setAttribute('aria-label', 'Repo');
    const placeholder = el('option', null, 'Pick a repo');
    placeholder.value = '';
    repo.appendChild(placeholder);
    for (const r of free) {
      const opt = el('option', null, r.name);
      opt.value = r.path;
      repo.appendChild(opt);
    }
    const other = figma.accounts.find((a) => a.id !== figma.defaultId);
    const account = accountSelect(other?.id ?? NO_FIGMA, 'the picked repo');
    const set = figmaButton('Add');
    set.disabled = true;
    repo.addEventListener('change', () => (set.disabled = !repo.value));
    set.addEventListener('click', () => void change(set, () => api.figmaSetRepo(repo.value, account.value)));
    row.append(repo, account, set);
    wrap.appendChild(row);
  }
  return wrap;
}

function reposSection(store: Store, settings: Settings): HTMLElement {
  const card = el('div', 'ticket settings-card');
  card.id = 'reposCard';
  const head = el('div', 'row repos-head');
  head.appendChild(el('b', null, 'Repos'));
  const count = el('span', 'pill pill-off', `${store.state.repos.length} found`);
  head.appendChild(count);
  const add = el('button', 'btn small primary', 'Add repo…');
  add.type = 'button';
  head.appendChild(add);
  card.appendChild(head);
  const status = el('span', 'msg-line m');
  const say = (text: string, bad = false) => {
    status.className = bad ? 'msg-line why' : 'msg-line m';
    status.textContent = text;
  };
  const showRepos = (repos: RepoChoice[]) => {
    store.patch({ repos });
    count.textContent = `${repos.length} found`;
  };
  // Picked in the Mac's own folder picker, so nobody types a path.
  add.addEventListener('click', () => {
    add.disabled = true;
    api
      .chooseFolder('Pick a repo to add to the office')
      .then(async ({ path }) => {
        if (!path) return;
        const { repo, repos } = await api.addRepo(path);
        showRepos(repos);
        list.reload();
        say(`Added ${repo.name}.`);
      })
      .catch((err) => say((err as Error).message, true))
      .finally(() => (add.disabled = false));
  });

  card.appendChild(label('Clone new repos into (a repo named like owner/repo, or by its GitHub link, lands here)'));
  const cloneInto = textInput(settings.repos.cloneInto);
  cloneInto.setAttribute('aria-label', 'Folder new clones go into');
  // Saved as soon as it changes, on Enter or leaving the box, or when a folder is picked: no Save to forget.
  let saved = settings.repos.cloneInto;
  const saveCloneInto = async () => {
    const value = cloneInto.value.trim();
    if (value === saved) return;
    const before = saved;
    saved = value;
    try {
      // The folders the office looks in are kept as they are; only where clones go is set here.
      const result = await api.saveRepoRoots(settings.repos.roots, value || null);
      saved = result.cloneInto;
      cloneInto.value = result.cloneInto;
      showRepos(result.repos);
      say(`Saved. New clones go into ${result.cloneInto}.`);
    } catch (err) {
      // Let the same value be tried again.
      saved = before;
      say((err as Error).message, true);
    }
  };
  cloneInto.addEventListener('change', () => void saveCloneInto());
  cloneInto.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') void saveCloneInto();
  });
  card.appendChild(withPicker(cloneInto, 'Choose…', 'Pick the folder new clones go into', (path) => {
    cloneInto.value = path;
    void saveCloneInto();
  }, (message) => say(message, true)));
  card.appendChild(status);
  const list = githubAccountsList(accessToken, showRepos);
  card.appendChild(list.element);
  card.appendChild(automationList(store).element);
  return card;
}

/**
 * A folder field with a button that opens the Mac's own folder picker, so
 * nobody has to type a path. `onPick` gets the folder chosen; a cancel does nothing.
 */
function withPicker(
  input: HTMLInputElement,
  text: string,
  prompt: string,
  onPick: (path: string) => void,
  onError: (message: string) => void,
): HTMLElement {
  const row = el('div', 'field-row');
  const pick = el('button', 'btn small', text);
  pick.type = 'button';
  pick.addEventListener('click', () => {
    pick.disabled = true;
    api
      .chooseFolder(prompt)
      .then(({ path }) => {
        if (path) onPick(path);
      })
      .catch((err) => onError((err as Error).message))
      .finally(() => (pick.disabled = false));
  });
  row.append(input, pick);
  return row;
}

function factorySection(store: Store, settings: Settings, reload: () => Promise<void>): HTMLElement {
  const card = el('div', 'ticket settings-card');
  const on = settings.factory.enabled && settings.factory.connected;
  const head = el('div', 'row');
  head.appendChild(el('b', null, '8090 Software Factory'));
  const { factory, factoryError } = store.state.health;
  const noProject: ConnectionStatus = { label: 'Pick a project', pill: 'pill-warn', error: null };
  connectionLabel(card, head, on && !settings.factory.project ? noProject : connectionStatus(on, { status: factory, error: factoryError }));

  const status = el('span', 'msg-line m');
  const say = (text: string, bad = false) => {
    status.textContent = text;
    status.className = bad ? 'msg-line why' : 'msg-line m';
  };

  if (!on) {
    let address: HTMLInputElement | null = null;
    if (!settings.factory.connected) {
      card.appendChild(label('Organization address'));
      address = textInput(settings.factory.mcpUrl ?? '');
      address.placeholder = 'https://api.factory.8090.dev/v3/mcp/org/…';
      address.setAttribute('aria-label', '8090 organization address');
      address.spellcheck = false;
      card.appendChild(address);
      card.appendChild(el('span', 'm', 'Copy it from Software Factory: Settings > MCP Server. Connect then signs in through 8090 in your browser.'));
    }
    const connect = el('button', 'btn small primary', 'Connect');
    connect.addEventListener('click', async () => {
      connect.disabled = true;
      try {
        if (settings.factory.connected) {
          await api.saveFactory(true);
          await reload();
          return;
        }
        // With AGENT_OFFICE_8090_TOKEN set, the address alone connects: there is no browser sign-in.
        if (address && (await api.saveFactoryAddress(address.value)).connected) {
          await api.saveFactory(true);
          await reload();
          return;
        }
        const { url } = await api.connectFactory();
        if (url) {
          window.open(url, '_blank', 'noopener');
          say('Approve The Agent Office in the tab that opened. This updates once you do.');
        } else {
          await api.saveFactory(true);
          await reload();
        }
      } catch (err) {
        say((err as Error).message, true);
      } finally {
        connect.disabled = false;
      }
    });
    card.appendChild(connect);
    card.appendChild(status);
    return card;
  }

  if (settings.factory.mcpUrl) card.appendChild(el('span', 'm mono', settings.factory.mcpUrl.replace(/^https?:\/\//, '')));
  card.appendChild(label('Project'));
  const picked = settings.factory.project;
  const project = el('select', 'dropdown ask-repo');
  project.setAttribute('aria-label', '8090 project');
  const option = (value: string, text: string) => {
    const opt = el('option', null, text);
    opt.value = value;
    project.appendChild(opt);
  };
  option('', picked ? picked.name : 'Loading projects…');
  project.disabled = true;
  card.appendChild(project);
  if (!picked) card.appendChild(el('span', 'm', 'Pick the project whose work orders the board shows.'));
  void api.factoryProjects().then(
    ({ projects }) => {
      clear(project);
      if (!picked) option('', projects.length ? 'Choose a project' : 'No projects on this sign-in');
      for (const p of projects) option(p.id, p.name);
      if (picked && !projects.some((p) => p.id === picked.id)) option(picked.id, picked.name);
      project.value = picked?.id ?? '';
      project.disabled = !projects.length;
    },
    (err: Error) => {
      if (!picked) project.options[0]!.textContent = "Couldn't load projects";
      say(err.message, true);
    },
  );
  project.addEventListener('change', async () => {
    if (!project.value) return;
    project.disabled = true;
    try {
      await api.saveFactoryProject(project.value);
      await reload();
    } catch (err) {
      say((err as Error).message, true);
      project.disabled = false;
    }
  });

  const disconnect = el('button', 'btn small', 'Off');
  disconnect.addEventListener('click', async () => {
    disconnect.disabled = true;
    try {
      await api.disconnectFactory();
      await reload();
    } catch (err) {
      say((err as Error).message, true);
      disconnect.disabled = false;
    }
  });
  card.appendChild(disconnect);
  card.appendChild(status);
  return card;
}

function projectChecklist(
  store: Store,
  tracker: TrackerId,
  noun: string,
  projects: TrackerProjectSetting[],
  github: boolean,
): HTMLElement {
  const wrap = el('div', 'project-picks');
  const filter = textInput('');
  filter.placeholder = `Filter ${noun}s`;
  filter.setAttribute('aria-label', `Filter ${noun}s`);
  const list = el('div', 'project-pick-list');
  list.setAttribute('role', 'group');
  list.setAttribute('aria-label', `${capitalize(noun)}s`);
  const status = el('span', 'msg-line');
  const loading = el('div', 'project-pick-wait');
  const loadingText = el('div', 'project-pick-wait-text');
  loadingText.append(el('span', null, `Loading ${noun}s…`), el('span', 'm', 'This can take a while if you have a lot of them.'));
  loading.append(el('span', 'spinner'), loadingText);
  list.appendChild(loading);
  wrap.append(filter, list, status);

  let choices: Array<{ key: string; name: string }> = [];
  const byKey = new Map(projects.map((p) => [p.key.toLowerCase(), p]));

  const writeBack = (): void => {
    projects.length = 0;
    for (const project of byKey.values()) projects.push(project);
  };

  const draw = (): void => {
    const q = filter.value.trim().toLowerCase();
    clear(list);
    const rows = new Map<string, { key: string; name: string }>();
    for (const choice of choices) rows.set(choice.key.toLowerCase(), choice);
    for (const project of byKey.values()) {
      if (!rows.has(project.key.toLowerCase())) rows.set(project.key.toLowerCase(), { key: project.key, name: project.key });
    }
    const shown = [...rows.values()].filter((row) => {
      const picked = byKey.has(row.key.toLowerCase());
      if (picked) return true;
      return !q || row.key.toLowerCase().includes(q) || row.name.toLowerCase().includes(q);
    });
    shown.sort((a, b) => Number(byKey.has(b.key.toLowerCase())) - Number(byKey.has(a.key.toLowerCase())) || a.key.localeCompare(b.key));
    if (!shown.length) {
      list.appendChild(el('span', 'm', q ? `No ${noun} matches.` : `No ${noun}s found.`));
      return;
    }
    for (const row of shown) {
      const key = row.key.toLowerCase();
      const line = el('label', 'project-pick');
      const box = el('input');
      box.type = 'checkbox';
      box.checked = byKey.has(key);
      box.addEventListener('change', () => {
        if (box.checked) byKey.set(key, byKey.get(key) ?? { key: row.key, repo: null });
        else byKey.delete(key);
        writeBack();
        const picked = byKey.size;
        status.className = 'msg-line m';
        status.textContent = picked
          ? `${picked} checked.`
          : github
            ? 'Nothing checked, so every open issue you can access shows up.'
            : `Nothing checked, so every open issue assigned to you shows up.`;
        draw();
      });
      line.append(box, el('span', 'mono', row.name === row.key ? row.key : `${row.key} — ${row.name}`));
      if (box.checked) {
        const project = byKey.get(key)!;
        line.appendChild(repoSelect(store, project.repo, noun, (repo) => (project.repo = repo)));
      }
      list.appendChild(line);
    }
  };

  filter.addEventListener('input', () => draw());
  void api.trackerProjects(tracker, '').then(({ projects: found }) => {
    choices = found;
    const picked = byKey.size;
    status.textContent = picked
      ? `${picked} checked.`
      : github
        ? 'Nothing checked, so every open issue you can access shows up.'
        : `Nothing checked, so every open issue assigned to you shows up.`;
    draw();
  }).catch((err) => {
    status.textContent = (err as Error).message;
    status.className = 'msg-line why';
    draw();
  });
  return wrap;
}

function repoSelect(store: Store, selected: string | null, noun: string, onChange: (repo: string | null) => void): HTMLElement {
  const select = el('select', 'dropdown ask-repo');
  select.setAttribute('aria-label', `Repo for this ${noun}`);
  const none = el('option', null, 'Pick at hire time');
  none.value = '';
  select.appendChild(none);
  const paths = new Set(store.state.repos.map((r) => r.path));
  if (selected && !paths.has(selected)) {
    const opt = el('option', null, selected);
    opt.value = selected;
    select.appendChild(opt);
  }
  for (const r of store.state.repos) {
    const opt = el('option', null, r.name);
    opt.value = r.path;
    select.appendChild(opt);
  }
  select.value = selected ?? '';
  select.addEventListener('change', () => onChange(select.value || null));
  return select;
}

function textInput(value: string): HTMLInputElement {
  const input = el('input', 'ask-path');
  input.type = 'text';
  input.value = value;
  return input;
}

function label(text: string): HTMLElement {
  return el('span', 'settings-label', text);
}

function splitList(value: string): string[] {
  return value.split(',').map((s) => s.trim()).filter(Boolean);
}
