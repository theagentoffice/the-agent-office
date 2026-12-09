/**
 * How big the office window opens: roomy enough for the Classic view's left
 * pane, chat and right pane side by side, but no bigger than the screen's room
 * for windows, where it fills that room instead.
 */

export const WINDOW_SIZE = { width: 1600, height: 950 };

/** The window's size on a screen with `area` free for windows. */
export function windowSize(area: { width: number; height: number }): { width: number; height: number } {
  return { width: Math.min(WINDOW_SIZE.width, area.width), height: Math.min(WINDOW_SIZE.height, area.height) };
}
