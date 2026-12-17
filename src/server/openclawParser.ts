import { pricingVersion } from './pricingVersion.js';
import './appSettings.js';
import { modelCostWithFallback } from '../shared/modelPricing.js';
import { readFileSync, readdirSync, statSync, accessSync, constants } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { DailyEntry, DailyResponse, ProjectsResponse, BlockEntry, BlocksResponse } from '../shared/types.js';
import { type BlockGranularity } from './claudeJsonlParser.js';

// ---------------------------------------------------------------------------
// OpenClaw JSONL format
//
// Each line in a session .jsonl file is one of:
//   { type: "model_change", provider: "anthropic", modelId: "claude-opus-4-6" }
//   { type: "custom", customType: "model-snapshot", data: { provider, modelId } }
//   { type: "message", message: { role, usage: { input, output, cacheRead, cacheWrite, cost: { total } }, timestamp (ms), model, provider } }
//
// sessions.json index:
//   { "<key>": { sessionId: "...", sessionFile?: "..." }, ... }
// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface OpenClawTokenEvent {
  timestampMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: number;
  model: string;
}

interface OpenClawSession {
  id: string;
  agentId: string;
  tokenEvents: OpenClawTokenEvent[];
}

interface TokenAccumulator {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: number;
}

// ---------------------------------------------------------------------------
// Directory helpers
// ---------------------------------------------------------------------------

/** All directories OpenClaw may have used (current + legacy names). */
function getOpenClawDirs(): string[] {
  const home = homedir();
  return [
    join(home, '.openclaw'),
    join(home, '.clawdbot'),   // legacy name 1
    join(home, '.moltbot'),    // legacy name 2
    join(home, '.moldbot'),    // legacy name 3
  ];
}

export function isOpenClawAccessible(): boolean {
  for (const dir of getOpenClawDirs()) {
    try {
      accessSync(join(dir, 'agents'), constants.R_OK);
      return true;
    } catch {
      // try next
    }
  }
  return false;
}

// ---------------------------------------------------------------------------
// Session scanning
// ---------------------------------------------------------------------------

interface SessionRef {
  sessionId: string;
  sessionFile: string; // absolute path to .jsonl
  agentId: string;
}

/** Scan all OpenClaw agent dirs and collect session file references. */
export function scanOpenClawSessions(): SessionRef[] {
  const refs: SessionRef[] = [];

  for (const baseDir of getOpenClawDirs()) {
    const agentsDir = join(baseDir, 'agents');
    let agentEntries: string[];
    try {
      agentEntries = readdirSync(agentsDir);
    } catch {
      continue;
    }

    for (const agentEntry of agentEntries) {
      const sessionsDir = join(agentsDir, agentEntry, 'sessions');
      const indexedPaths = new Set<string>();

      // Try sessions.json index first
      const indexPath = join(sessionsDir, 'sessions.json');
      try {
        const raw = readFileSync(indexPath, 'utf-8');
        const index = JSON.parse(raw) as Record<string, { sessionId?: string; sessionFile?: string }>;
        for (const entry of Object.values(index)) {
          if (!entry.sessionId) continue;
          let sessionPath: string;
          if (entry.sessionFile) {
            const filePath = entry.sessionFile;
            if (filePath.startsWith('/')) {
              // Validate absolute path stays within an OpenClaw directory
              if (!getOpenClawDirs().some(dir => filePath.startsWith(dir))) continue;
              sessionPath = filePath;
            } else {
              sessionPath = join(sessionsDir, filePath);
            }
          } else {
            sessionPath = join(sessionsDir, `${entry.sessionId}.jsonl`);
          }
          indexedPaths.add(sessionPath);
          refs.push({ sessionId: entry.sessionId, sessionFile: sessionPath, agentId: agentEntry });
        }
      } catch {
        // No sessions.json — will scan .jsonl files below
      }

      // Scan for .jsonl files not already covered by the index
      let files: string[];
      try {
        files = readdirSync(sessionsDir);
      } catch {
        continue;
      }
      for (const f of files) {
        if (!f.endsWith('.jsonl')) continue;
        const fullPath = join(sessionsDir, f);
        if (indexedPaths.has(fullPath)) continue;
        const sessionId = f.replace(/\.jsonl.*$/, '');
        refs.push({ sessionId, sessionFile: fullPath, agentId: agentEntry });
      }
    }
  }

  return refs;
}

// ---------------------------------------------------------------------------
// Session-level cache (mtime-based invalidation)
// ---------------------------------------------------------------------------

const sessionCache = new Map<string, { mtime: number; result: OpenClawSession | null }>();

// ---------------------------------------------------------------------------
// JSONL parser
// ---------------------------------------------------------------------------

export function parseOpenClawSession(ref: SessionRef): OpenClawSession | null {
  let fileMtimeMs = 0;
  try {
    fileMtimeMs = statSync(ref.sessionFile).mtimeMs;
  } catch { /* ok */ }

  // Return cached result if file hasn't changed
  const cacheKey = `${ref.sessionFile}:${pricingVersion()}`;
  const cached = sessionCache.get(cacheKey);
  if (cached && cached.mtime === fileMtimeMs) {
    return cached.result;
  }

  let content: string;
  try {
    content = readFileSync(ref.sessionFile, 'utf-8');
  } catch {
    return null;
  }

  const tokenEvents: OpenClawTokenEvent[] = [];
  let currentModel = '';
  let currentProvider = '';

  for (const line of content.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = obj.type as string;

    if (type === 'model_change') {
      if (obj.modelId) currentModel = obj.modelId as string;
      if (obj.provider) currentProvider = obj.provider as string;
      continue;
    }

    if (type === 'custom' && (obj.customType as string) === 'model-snapshot') {
      const data = (obj.data as Record<string, unknown>) || {};
      if (data.modelId) currentModel = data.modelId as string;
      if (data.provider) currentProvider = data.provider as string;
      continue;
    }

    if (type === 'message') {
      const msg = (obj.message as Record<string, unknown>) || {};
      if ((msg.role as string) !== 'assistant') continue;

      const usage = (msg.usage as Record<string, unknown>) || {};
      if (!usage) continue;

      // Model: prefer embedded, fall back to tracked state
      const model = ((msg.model as string) || currentModel || '').trim();
      const provider = ((msg.provider as string) || currentProvider || '').trim();
      if (!model) continue; // can't attribute cost without a model

      // Update tracked state
      if (model) currentModel = model;
      if (provider) currentProvider = provider;

      const input = Math.max(0, Number(usage.input) || 0);
      const output = Math.max(0, Number(usage.output) || 0);
      const cacheRead = Math.max(0, Number(usage.cacheRead) || 0);
      const cacheWrite = Math.max(0, Number(usage.cacheWrite) || 0);
      const costObj = (usage.cost as Record<string, unknown>) || {};
      const timestampMs = Number(msg.timestamp ?? fileMtimeMs);
      const reportedCost = costObj.total == null ? undefined : Number(costObj.total);
      const cost = modelCostWithFallback(model, input, output, cacheRead, cacheWrite, timestampMs, reportedCost);

      tokenEvents.push({
        timestampMs,
        inputTokens: input,
        outputTokens: output,
        cacheReadTokens: cacheRead,
        cacheWriteTokens: cacheWrite,
        totalTokens: input + output + cacheRead + cacheWrite,
        cost: Math.max(0, cost),
        model: `${provider}/${model}`,
      });
    }
  }

  if (tokenEvents.length === 0) {
    sessionCache.set(cacheKey, { mtime: fileMtimeMs, result: null });
    return null;
  }

  const result: OpenClawSession = { id: ref.sessionId, agentId: ref.agentId, tokenEvents };
  sessionCache.set(cacheKey, { mtime: fileMtimeMs, result });
  return result;
}

export function parseAllOpenClawSessions(): OpenClawSession[] {
  return scanOpenClawSessions()
    .map(parseOpenClawSession)
    .filter((s): s is OpenClawSession => s !== null);
}

// ---------------------------------------------------------------------------
// Date / timezone helpers (same logic as codexParser)
// ---------------------------------------------------------------------------

const TZ_OFFSETS: Record<string, number> = {
  'Asia/Shanghai': 8,
  'Asia/Tokyo': 9,
  'America/New_York': -5,
  'America/Los_Angeles': -8,
  'Europe/London': 0,
  'UTC': 0,
};

function getTzOffsetHours(tz: string): number {
  return TZ_OFFSETS[tz] ?? 8;
}

function msToLocalDate(ms: number, tz: string): Date {
  return new Date(ms + getTzOffsetHours(tz) * 3_600_000);
}

function getDateKey(ms: number, tz: string): string {
  return msToLocalDate(ms, tz).toISOString().slice(0, 10);
}

function getHourKey(ms: number, tz: string): string {
  const d = msToLocalDate(ms, tz);
  return d.toISOString().slice(0, 13).replace('T', ' ') + ':00';
}

/** Bucket key floored to an arbitrary minute granularity ('yyyy-MM-dd HH:mm'). */
function getGranularityKey(ms: number, tz: string, minutes: number): string {
  const offset = (TZ_OFFSETS[tz] ?? 8) * 3_600_000;
  const d = new Date(ms + offset);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const minute = String(Math.floor(d.getUTCMinutes() / minutes) * minutes).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${minute}`;
}

function getMonthKey(ms: number, tz: string): string {
  return getDateKey(ms, tz).slice(0, 7);
}

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------

function emptyAcc(): TokenAccumulator {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, cost: 0 };
}

function addUsage(acc: TokenAccumulator, ev: TokenAccumulator): void {
  acc.inputTokens += ev.inputTokens;
  acc.outputTokens += ev.outputTokens;
  acc.cacheReadTokens += ev.cacheReadTokens;
  acc.cacheWriteTokens += ev.cacheWriteTokens;
  acc.totalTokens += ev.totalTokens;
  acc.cost += ev.cost;
}

type DailyBuckets = Map<string, { acc: TokenAccumulator; models: Map<string, TokenAccumulator> }>;

function addToDay(days: DailyBuckets, date: string, ev: OpenClawTokenEvent): void {
  if (!days.has(date)) days.set(date, { acc: emptyAcc(), models: new Map() });
  const { acc, models } = days.get(date)!;
  addUsage(acc, ev);
  if (!models.has(ev.model)) models.set(ev.model, emptyAcc());
  addUsage(models.get(ev.model)!, ev);
}

function accToEntry(date: string, acc: TokenAccumulator, models: Map<string, TokenAccumulator>): DailyEntry {
  return {
    date,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    cacheCreationTokens: acc.cacheWriteTokens,
    cacheReadTokens: acc.cacheReadTokens,
    totalTokens: acc.totalTokens,
    totalCost: acc.cost,
    modelsUsed: [...models.keys()],
    modelBreakdowns: [...models].map(([modelName, usage]) => ({
      modelName,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      cacheCreationTokens: usage.cacheWriteTokens,
      cacheReadTokens: usage.cacheReadTokens,
      totalTokens: usage.totalTokens,
      cost: usage.cost,
      estimatedTokens: 0,
    })),
    estimatedTokens: 0,
  };
}

// ---------------------------------------------------------------------------
// Public API — mirrors codexParser's response builders
// ---------------------------------------------------------------------------

export interface OpenClawAggregateOptions {
  groupBy?: 'day' | 'hour' | 'month' | 'session';
  since?: Date | null;
  until?: Date | null;
  timezone?: string;
  project?: string | null; // maps to agentId
}

export function getDailyResponse(options?: OpenClawAggregateOptions): DailyResponse {
  const sessions = parseAllOpenClawSessions();
  const tz = options?.timezone || 'Asia/Shanghai';

  const grouped: DailyBuckets = new Map();
  const totalsAcc = emptyAcc();

  for (const session of sessions) {
    if (options?.project && session.agentId !== options.project) continue;

    for (const ev of session.tokenEvents) {
      if (options?.since && ev.timestampMs < options.since.getTime()) continue;
      if (options?.until && ev.timestampMs > options.until.getTime()) continue;

      addToDay(grouped, getDateKey(ev.timestampMs, tz), ev);
    }
  }

  const daily: DailyEntry[] = [];
  for (const [date, { acc, models }] of grouped) {
    daily.push(accToEntry(date, acc, models));
    addUsage(totalsAcc, acc);
  }
  daily.sort((a, b) => a.date.localeCompare(b.date));

  return {
    daily,
    totals: {
      inputTokens: totalsAcc.inputTokens,
      outputTokens: totalsAcc.outputTokens,
      cacheCreationTokens: totalsAcc.cacheWriteTokens,
      cacheReadTokens: totalsAcc.cacheReadTokens,
      totalTokens: totalsAcc.totalTokens,
      totalCost: totalsAcc.cost,
      estimatedTokens: 0,
    },
  };
}

export function getProjectsResponse(options?: OpenClawAggregateOptions): ProjectsResponse {
  const sessions = parseAllOpenClawSessions();
  const tz = options?.timezone || 'Asia/Shanghai';
  const grouped = new Map<string, DailyBuckets>();

  for (const session of sessions) {
    const projectName = session.agentId;
    if (options?.project && projectName !== options.project) continue;
    if (!grouped.has(projectName)) grouped.set(projectName, new Map());
    const days = grouped.get(projectName)!;

    for (const ev of session.tokenEvents) {
      if (options?.since && ev.timestampMs < options.since.getTime()) continue;
      if (options?.until && ev.timestampMs > options.until.getTime()) continue;

      addToDay(days, getDateKey(ev.timestampMs, tz), ev);
    }
  }

  const projects = Object.fromEntries([...grouped].map(([projectName, days]) => [
    projectName,
    [...days].map(([date, { acc, models }]) => accToEntry(date, acc, models))
      .sort((a, b) => a.date.localeCompare(b.date)),
  ]));
  return { projects };
}

export function getBlocksResponse(options?: OpenClawAggregateOptions & { granularity?: BlockGranularity }): BlocksResponse {
  const sessions = parseAllOpenClawSessions();
  const tz = options?.timezone || 'Asia/Shanghai';
  const granularity = options?.granularity ?? 'hour';
  const granMinutes = granularity === 'hour' ? 60 : granularity === '15m' ? 15 : granularity === '5m' ? 5 : 1;

  // No persistent index here — sessions are re-parsed per request, so bucket
  // directly at the target granularity.
  const grouped = new Map<string, { acc: TokenAccumulator; models: Set<string> }>();

  for (const session of sessions) {
    if (options?.project && session.agentId !== options.project) continue;

    for (const ev of session.tokenEvents) {
      if (options?.since && ev.timestampMs < options.since.getTime()) continue;
      if (options?.until && ev.timestampMs > options.until.getTime()) continue;

      const key = granularity === 'hour'
        ? getHourKey(ev.timestampMs, tz)
        : getGranularityKey(ev.timestampMs, tz, granMinutes);
      if (!grouped.has(key)) grouped.set(key, { acc: emptyAcc(), models: new Set() });
      addUsage(grouped.get(key)!.acc, ev);
      grouped.get(key)!.models.add(ev.model);
    }
  }

  // 1-minute responses cover only the trailing 15 minutes for the realtime tab.
  const windowStartMs = granularity === '1m' ? Date.now() - 15 * 60_000 : 0;
  const blocks: BlockEntry[] = [];
  let idx = 0;

  for (const [bucketKey, { acc, models }] of grouped) {
    if (windowStartMs && Date.parse(`${bucketKey.replace(' ', 'T')}:00`) < windowStartMs) continue;
    const [datePart, timePart] = bucketKey.split(' ');
    const hour = timePart.slice(0, 2);
    blocks.push({
      id: `openclaw-${granularity}-${idx}`,
      startTime: granularity === 'hour' ? `${datePart}T${hour}:00:00` : `${datePart}T${timePart}:00`,
      endTime: granularity === 'hour'
        ? `${datePart}T${hour}:59:59`
        : `${datePart}T${timePart.slice(0, 3)}${String(Number(timePart.slice(3, 5)) + granMinutes - 1).padStart(2, '0')}:59`,
      actualEndTime: null,
      isActive: false,
      isGap: false,
      entries: acc.totalTokens > 0 ? 1 : 0,
      tokenCounts: {
        inputTokens: acc.inputTokens,
        outputTokens: acc.outputTokens,
        cacheCreationInputTokens: acc.cacheWriteTokens,
        cacheReadInputTokens: acc.cacheReadTokens,
      },
      totalTokens: acc.totalTokens,
      costUSD: acc.cost,
      models: [...models],
    });
    idx++;
  }

  blocks.sort((a, b) => a.startTime.localeCompare(b.startTime));
  return { blocks };
}
