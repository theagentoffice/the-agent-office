import assert from 'node:assert/strict';
import test from 'node:test';
import { sideToggle } from './side-pane.js';

test('the toggle hides whichever of Hire and Workers is open', () => {
  assert.deepEqual(sideToggle({ ticketPanelOpen: true, workersOpen: false }, 'workers'), { ticketPanelOpen: false, workersOpen: false });
  assert.deepEqual(sideToggle({ ticketPanelOpen: false, workersOpen: true }, 'tickets'), { ticketPanelOpen: false, workersOpen: false });
});

test('the toggle brings back the tab shown last', () => {
  assert.deepEqual(sideToggle({ ticketPanelOpen: false, workersOpen: false }, 'tickets'), { ticketPanelOpen: true, workersOpen: false });
  assert.deepEqual(sideToggle({ ticketPanelOpen: false, workersOpen: false }, 'workers'), { ticketPanelOpen: false, workersOpen: true });
});
