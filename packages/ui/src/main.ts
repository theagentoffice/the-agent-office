import { popOutPage } from './ui/preview-popout.js';

// A worker's Preview popped out into its own window (issue #697) runs only that; otherwise this is the office.
await (popOutPage(location.search) ? import('./popout.js') : import('./office.js'));
