/**
 * What the app offers when the office server fails: an update, when there is
 * one, since a newer version may be what the office's data needs; otherwise
 * only Quit. The first button is the update's, when there is one. An update
 * already on its way, started from the office, is left to finish.
 */

export interface CrashUpdate {
  status: string;
  latest: string | null;
  canInstall: boolean;
}

export type CrashChoice =
  | { action: 'wait'; buttons: [] }
  | { action: 'quit'; buttons: ['Quit'] }
  | { action: 'install' | 'download'; buttons: [string, 'Quit'] };

/** The buttons for the failure dialog, given the update check's result and whether the release has a page to download from. */
export function crashChoice(update: CrashUpdate, hasPage: boolean): CrashChoice {
  if (update.status === 'downloading' || update.status === 'installing') return { action: 'wait', buttons: [] };
  if (update.status !== 'available' || !update.latest) return { action: 'quit', buttons: ['Quit'] };
  if (update.canInstall) return { action: 'install', buttons: [`Update to ${update.latest} and restart`, 'Quit'] };
  if (hasPage) return { action: 'download', buttons: [`Download ${update.latest}`, 'Quit'] };
  return { action: 'quit', buttons: ['Quit'] };
}
