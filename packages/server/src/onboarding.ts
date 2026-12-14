import { QUESTS, XP, type HintId, type Onboarding, type QuestId } from './protocol.js';
import type { EventBus } from './bus.js';
import type { Repositories } from './db/index.js';
import type { Game } from './game/index.js';
import { emitTracking } from './tracking/emit.js';

/** Whether each quest's step is done, read from the office as it is now. */
export type QuestChecks = Record<QuestId, () => boolean | Promise<boolean>>;

/** Pam, for her introduction once the first day is over (issue #602). */
export interface PamIntro {
  /** She is at reception and the user has never written to her. */
  canIntroducePam(): boolean;
  introducePam(): Promise<void>;
}

/**
 * The first day: three setup steps, each a quest that pays its XP once, the
 * first time the office sees the step done.
 *
 * Nothing is ticked by hand. Each check reads the real state (the agent CLI
 * answers, a repo is on disk, a worker was hired), so the XP cannot be
 * farmed, and someone who did a step before quests existed is paid for it
 * the first time the office looks.
 */
export class OnboardingService {
  private checking: Promise<void> | null = null;
  private again = false;

  constructor(
    private readonly repos: Repositories,
    private readonly bus: EventBus,
    private readonly game: Game,
    private readonly checks: QuestChecks,
    private readonly pam: PamIntro | null = null,
  ) {}

  state(): Onboarding {
    return this.repos.getOnboarding();
  }

  /** Pays the account's referral-question reward once, including across restarts. */
  completeReferral(): { awarded: boolean } {
    const awarded = this.repos.completeOnboardingReward(
      'referral',
      () => this.game.award(XP.referral, 'answered referral question'),
    );
    return { awarded };
  }

  /**
   * Looks at every unfinished quest and pays for any now done. Calls that
   * arrive mid-check run once more afterwards rather than in parallel, so a
   * quest is never paid twice.
   */
  check(): Promise<void> {
    return this.startCheck(() => this.run());
  }

  /** Re-check only the badge-in step; other quests must wait for their own step. */
  checkPower(): Promise<void> {
    return this.startCheck(() => this.run(['power']));
  }

  private startCheck(run: () => Promise<void>): Promise<void> {
    if (this.checking) {
      this.again = true;
      return this.checking;
    }
    this.checking = run().finally(() => {
      this.checking = null;
      if (this.again) {
        this.again = false;
        void this.check();
      }
    });
    return this.checking;
  }

  /** Continue past one active quest without awarding its XP. */
  skipQuest(id: QuestId): Onboarding {
    return this.skip([id]);
  }

  private skip(ids: QuestId[]): Onboarding {
    const replaying = this.state().tourReplay !== null;
    let changed = false;
    for (const id of ids) {
      if (!this.repos.markQuest(id, 'skipped')) continue;
      changed = true;
      if (!replaying) this.trackStep(id, 'skipped');
    }
    if (changed) this.publish();
    this.introducePam();
    return this.state();
  }

  setTourDismissed(dismissed: boolean): Onboarding {
    // Sending a replay away ends the replay, which is no first day finishing.
    const before = this.state();
    const replaying = before.tourReplay !== null;
    this.repos.setTourDismissed(dismissed);
    this.publish();
    if (dismissed && !before.tourDismissed && !replaying) this.trackDismissed(before);
    if (!replaying) this.introducePam();
    return this.state();
  }

  /**
   * Pam introduces herself once per account, when every step is done or
   * skipped and the guide was sent away, never in a replay. Someone who
   * finished the first day before she did, and has never written to her,
   * hears it the first time the office looks.
   */
  introducePam(): void {
    const s = this.state();
    if (!this.pam || !s.tourDismissed || s.tourReplay !== null) return;
    const finished = new Set<QuestId>([...s.done, ...s.skipped]);
    if (!QUESTS.every((quest) => finished.has(quest.id)) || !this.pam.canIntroducePam()) return;
    if (!this.repos.completeOnboardingReward('pam_intro', () => {})) return;
    void this.pam.introducePam().catch((err: Error) => console.warn('[onboarding] Pam could not introduce herself:', err.message));
  }

  restartTour(): Onboarding {
    return this.repos.restartTour(QUESTS[0]!.id);
  }

  /** Marks a one-time hint as seen. Returns the updated state. */
  markHintSeen(hintId: HintId): Onboarding {
    if (this.repos.markHintSeen(hintId)) {
      this.publish();
    }
    return this.state();
  }


  private async run(only?: QuestId[]): Promise<void> {
    const before = this.state();
    const replaying = before.tourReplay !== null;
    const finished = new Set<QuestId>([...before.done, ...before.skipped]);
    for (const quest of QUESTS) {
      if (only && !only.includes(quest.id)) continue;
      if (finished.has(quest.id)) continue;
      let done: boolean;
      try {
        done = await this.checks[quest.id]();
      } catch {
        done = false;
      }
      if (done && this.repos.markQuest(quest.id, 'done')) {
        if (!replaying) {
          this.game.award(quest.xp, `quest: ${quest.title}`);
          this.trackStep(quest.id, 'done');
        }
        // Told at once, not after the slower checks behind it: signing in turns the lights on.
        this.publish();
      }
    }
    if (!replaying) this.introducePam();
  }

  private trackStep(id: QuestId, result: 'done' | 'skipped'): void {
    emitTracking(this.bus, this.repos, { name: 'onboarding_step', choice: id, result });
  }

  /** The step the guide was on when sent away, or done when every step was finished. */
  private trackDismissed(s: Onboarding): void {
    const finished = new Set<QuestId>([...s.done, ...s.skipped]);
    const at = QUESTS.find((quest) => !finished.has(quest.id));
    emitTracking(this.bus, this.repos, at
      ? { name: 'onboarding_dismissed', choice: at.id, result: 'in_progress' }
      : { name: 'onboarding_dismissed', result: 'done' });
  }

  private publish(): void {
    this.bus.emit({ type: 'onboarding', onboarding: this.state() });
  }
}
