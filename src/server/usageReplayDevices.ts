import { sshProjectPrefix } from '../shared/projectNames.js';
import type { UsageReplayDevice } from '../shared/types.js';
import { claudeUsageForReplay } from './claudeJsonlParser.js';
import { codexUsageForReplay } from './codexParser.js';
import { listSshDevices } from './sshSync.js';

/** Use the same project attribution as By device, without initiating an SSH sync. */
export function getUsageReplayDevices(
  agent: 'codex' | 'claude', date: string, project?: string,
): UsageReplayDevice[] {
  const local: UsageReplayDevice = { host: '', hours: [] };
  const remote: UsageReplayDevice[] = listSshDevices()
    .filter(device => device.enabled && device.agents.includes(agent))
    .map(({ host, lastSync, error }) => ({
      host, hours: [],
      ...(lastSync && { lastSync }),
      ...(error && { error: 'sync_failed' }),
    }));
  const deviceFor = (name: string) => remote.find(device => name.startsWith(sshProjectPrefix(device.host))) ?? local;
  const devices = project ? [deviceFor(project)] : [local, ...remote];

  // Derive the next calendar midnight even on 23- and 25-hour days.
  const start = new Date(date + 'T00:00:00');
  const end = new Date(start.getFullYear(), start.getMonth(), start.getDate() + 1);
  const usage = agent === 'codex' ? codexUsageForReplay : claudeUsageForReplay;
  for (const row of usage(start.getTime(), end.getTime(), project)) {
    const { hours } = deviceFor(row.project);
    const hour = new Date(row.timestamp).getHours();
    const bucket = hours[hour] ??= { hour, tokens: 0, cost: 0 };
    bucket.tokens += row.tokens;
    bucket.cost += row.cost;
  }
  return devices.map(device => ({ ...device, hours: device.hours.filter(Boolean) }));
}
