import type { Request, Response } from 'express';
import { z } from 'zod';
import { UsageReplaySchema } from '../../shared/schemas.js';
import type { UsageReplayResponse } from '../../shared/types.js';
import { getUsageReplaySessions } from '../sessionAnalyticsParser.js';
import { getUsageReplayDevices } from '../usageReplayDevices.js';

const replayQuery = z.object({
  agent: z.enum(['codex', 'claude']),
  date: z.iso.date(),
  hour: z.string().regex(/^(?:[0-9]|1[0-9]|2[0-3])$/).transform(Number).optional(),
  metric: z.enum(['tokens', 'cost']).default('tokens'),
  project: z.string().min(1).optional(),
});

export function getUsageReplay(req: Request, res: Response): void {
  const query = replayQuery.safeParse(req.query);
  if (!query.success) {
    res.status(400).json({ error: 'Invalid replay interval, agent or metric' });
    return;
  }
  const { agent, date, hour, project, metric } = query.data;
  res.set('Cache-Control', 'no-store');
  try {
    const devices = getUsageReplayDevices(agent, date, project);
    const result: UsageReplayResponse = { devices, sessions: [] };
    // Avoid opening local transcripts for a remote-only project or interval.
    if (devices.some(d => !d.host && d.hours.some(h => (hour === undefined || hour === h.hour) && h.tokens > 0))) {
      try {
        result.sessions = getUsageReplaySessions(agent, date, hour, project, metric);
      } catch {
        result.sessionsUnavailable = true;
      }
    }
    res.json(UsageReplaySchema.parse(result));
  } catch {
    res.status(500).json({ error: 'Unable to load usage replay' });
  }
}
