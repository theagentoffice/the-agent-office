/**
 * A worker's Preview popped out (issue #697): the office's page showing only
 * that worker's Preview, filling the window. It hears the office's news as
 * the office does, for the worker's app; the office keeps everything else.
 */

import { api, connect } from './net/client.js';
import { Store, loadClassicStyle, loadRoom, loadView } from './state/store.js';
import { markColour, pageColour } from './state/colour.js';
import { requireSignIn } from './ui/auth.js';
import { mountPreviewPanel } from './ui/preview.js';
import { popOutPage } from './ui/preview-popout.js';
import { showError } from './ui/toasts.js';
import { mountTooltips } from './ui/tooltip.js';

const page = popOutPage(location.search)!;
markColour(pageColour({ room: loadRoom(), view: loadView(), classicStyle: loadClassicStyle() }));
document.body.classList.add('popout');
await requireSignIn();

const store = new Store();
store.onErrorShown((code, text) => showError(text, code));
mountPreviewPanel(store, page);
mountTooltips();

async function refetch(): Promise<void> {
  try {
    store.applySnapshot(await api.state());
  } catch (err) {
    store.patch({ connected: false });
    store.fail('connect', err);
  }
}

connect({
  onEvent: (event) => store.apply(event),
  onStatus: (connected) => store.patch({ connected }),
  onGap: () => void refetch(),
});
await refetch();
document.getElementById('startup')?.classList.add('done');
