import { resolveRunnerMode, type Config } from '../../config.js';
import { houseRules, nextStep, whereYouAre, type BriefContext, type TicketDetail } from '../work-source.js';

export interface LinearBriefInput extends BriefContext {
  detail: TicketDetail;
}

export function buildLinearBrief(cfg: Config, input: LinearBriefInput): string {
  const { detail, note } = input;
  const { ticket } = detail;
  const facts = [ticket.type, ticket.status && `status ${ticket.status}`, ticket.points != null && `estimate ${ticket.points}`]
    .filter(Boolean)
    .join(', ');

  const parts = [
    `You are picking up Linear issue ${ticket.key}: ${ticket.summary}`,
    '',
    '## Where you are',
    ...whereYouAre(input),
    `- Issue: ${ticket.key}${facts ? ` (${facts})` : ''}${ticket.url ? `, ${ticket.url}` : ''}`,
    ...(resolveRunnerMode(cfg) === 'claude'
      ? ['- Linear: use the `mcp__linear__*` tools, not the claude.ai Linear connector, which is not signed in']
      : []),
    ...(detail.pullRequestUrls.length ? [`- Already linked: ${detail.pullRequestUrls.join(', ')}`] : []),
    '',
    '## The issue, as Linear has it',
    '',
    detail.body ||
      'The issue has no description or comments. Ask the user what done looks like before you change anything.',
  ];

  if (note?.trim()) parts.push('', '## Note from the user', note.trim());

  const rules = houseRules(cfg, input.repoPath);
  if (rules.length) {
    parts.push('', '## House rules', ...rules.map((s) => `- ${s}`));
  }

  parts.push('', nextStep(cfg, input));
  return parts.join('\n');
}
