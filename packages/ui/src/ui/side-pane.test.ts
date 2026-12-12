import assert from 'node:assert/strict';
import test from 'node:test';
import { sideToggle } from './side-pane.js';

const NONE = { ticketPanelOpen: false, workersOpen: false, goalsOpen: false };

test('the toggle hides whichever of Hire, Workers and Goals is open', () => {
  assert.deepEqual(sideToggle({ ...NONE, ticketPanelOpen: true }, 'workers'), NONE);
  assert.deepEqual(sideToggle({ ...NONE, workersOpen: true }, 'tickets'), NONE);
  assert.deepEqual(sideToggle({ ...NONE, goalsOpen: true }, 'tickets'), NONE);
});

test('the toggle brings back the tab shown last', () => {
  assert.deepEqual(sideToggle(NONE, 'tickets'), { ...NONE, ticketPanelOpen: true });
  assert.deepEqual(sideToggle(NONE, 'workers'), { ...NONE, workersOpen: true });
  assert.deepEqual(sideToggle(NONE, 'goals'), { ...NONE, goalsOpen: true });
});
