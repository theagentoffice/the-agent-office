import type { ClassicStyle, RoomChoice, View } from './store.js';

/**
 * The colour the whole app is drawn in, which comes with the room. The
 * Manga office style is the office drawn in black and white, and with
 * it the bubbles over it, the chat and every panel; every other room keeps
 * its colours, and the app with it. The Classic view's Dark and Light styles
 * bring colours of their own, a code editor's, and while it is on screen they
 * are the whole app's, over Manga's too.
 *
 * The page carries them as `data-colour="mono"`, and `data-classic="ide"` with
 * `data-theme` dark or light, on <html>, and styles.css does the rest: for Manga
 * black ink on white paper, the room lit pale, whether the Mac is set to light
 * or dark; for the editor its dark or light colours, whatever the Mac is set to.
 */
export type Colour = 'full' | 'mono' | 'ide-dark' | 'ide-light';

/** The colour a room draws the app in: black and white for Manga, full colour for every other room. */
export function colourOf(room: RoomChoice): Colour {
  return room === 'mono' ? 'mono' : 'full';
}

/** The colour the app is drawn in for what is on screen: the Classic view's Dark or Light style while it shows, else the room's. */
export function pageColour(state: { room: RoomChoice; view: View; classicStyle: ClassicStyle }): Colour {
  return state.view === 'classic' && state.classicStyle !== 'standard' ? `ide-${state.classicStyle}` : colourOf(state.room);
}

/** Marks the page as drawn in `colour`, which is all styles.css needs to draw it so. */
export function markColour(colour: Colour, root: Pick<Element, 'setAttribute' | 'removeAttribute'> = document.documentElement): void {
  if (colour === 'mono') root.setAttribute('data-colour', 'mono');
  else root.removeAttribute('data-colour');
  if (colour === 'ide-dark' || colour === 'ide-light') {
    root.setAttribute('data-classic', 'ide');
    root.setAttribute('data-theme', colour === 'ide-dark' ? 'dark' : 'light');
  } else {
    root.removeAttribute('data-classic');
    root.removeAttribute('data-theme');
  }
}
