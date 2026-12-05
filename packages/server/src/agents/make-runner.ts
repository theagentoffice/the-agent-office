import type { RunnerMode } from '../protocol.js';
import { AcpRunner, claudeAgent, codexAgent, copilotAgent, cursorAgent } from './acp-runner.js';
import { PrintRunner } from './print-runner.js';
import type { AgentRunner, RunnerOptions } from './runner.js';

/** The one place a runner mode becomes a process: workers and one-shot prompts all come here. */
export function runnerFor(mode: RunnerMode, opts: RunnerOptions): AgentRunner {
  switch (mode) {
    case 'claude':
      return new AcpRunner(opts, claudeAgent(opts));
    case 'copilot':
      return new AcpRunner(opts, copilotAgent(opts));
    case 'codex':
      return new AcpRunner(opts, codexAgent(opts));
    case 'print':
      return new PrintRunner(opts);
    case 'acp':
      return new AcpRunner(opts, cursorAgent(opts));
  }
}
