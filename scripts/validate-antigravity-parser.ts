// Read-only local smoke check. Deliberately prints no conversation IDs, project
// paths, prompts, response IDs, credentials, or raw protobuf payloads.
import { getBlocksResponse, getDailyResponse, getProjectsResponse, parseAntigravityUsage } from '../src/server/antigravityParser.js';

const parsed = parseAntigravityUsage({ force: true });
const daily = getDailyResponse();
const projects = getProjectsResponse();
const blocks = getBlocksResponse({ granularity: 'hour' });
const projectTotal = Object.values(projects.projects).flat().reduce((sum, row) => sum + row.totalTokens, 0);
const blocksTotal = blocks.blocks.reduce((sum, row) => sum + row.totalTokens, 0);
if (projectTotal !== daily.totals.totalTokens || blocksTotal !== daily.totals.totalTokens) throw new Error('Antigravity daily/projects/blocks totals disagree');
console.log(JSON.stringify({
  coverage: parsed.coverage,
  usageEvents: parsed.events.length,
  tokens: { input: daily.totals.inputTokens, output: daily.totals.outputTokens, cacheRead: daily.totals.cacheReadTokens, cacheCreation: daily.totals.cacheCreationTokens, total: daily.totals.totalTokens },
  aggregateTotalsMatch: true,
  diagnostics: parsed.sourceErrors.map(error => error.message),
}, null, 2));
