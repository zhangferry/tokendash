import { pricingVersion } from './pricingVersion.js';
import './appSettings.js';
import { modelCostWithFallback } from '../shared/modelPricing.js';
import { existsSync, statSync } from 'node:fs';
import { openSqliteReader } from './sqliteReader.js';
import { join } from 'node:path';
import { homedir } from 'node:os';
import type { DailyEntry, DailyResponse, ProjectsResponse, BlockEntry, BlocksResponse } from '../shared/types.js';
import { type BlockGranularity } from './claudeJsonlParser.js';

// ---------------------------------------------------------------------------
// OpenCode SQLite 格式
//
// 数据库：~/.local/share/opencode/opencode.db
// 新版表 session_message（type 列区分消息类型），旧版表 message（data.role）。
// assistant 行 data 结构：
//   {
//     "time": { "created": <ms>, "completed": <ms> },
//     "model": { "id": "step-5-preview-free", "providerID": "opencode", "variant": "medium" },
//     "tokens": { "input": N, "output": N, "reasoning": N, "cache": { "read": N, "write": N } },
//     "cost": N
//   }
// 项目目录来自 session_v2.directory（按 session_id 关联），旧版回退 data.path.cwd。
// ---------------------------------------------------------------------------

const OPENCODE_DB = join(homedir(), '.local', 'share', 'opencode', 'opencode.db');

// ---------------------------------------------------------------------------
// Detection
// ---------------------------------------------------------------------------

export function isOpencodeAccessible(): boolean {
  return existsSync(OPENCODE_DB);
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface OpenCodeTokenEvent {
  timestampMs: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  totalTokens: number;
  cost: number;
  model: string;
  project: string;
  sessionId: string;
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
// SQLite 查询
// ---------------------------------------------------------------------------

interface RawEventRow {
  data: string;
  directory?: string | null;
  session_id?: string | null;
}

function queryOpenCodeRows(): RawEventRow[] {
  const db = openSqliteReader(OPENCODE_DB);
  try {
    const tables = new Set(db.all("SELECT name FROM sqlite_master WHERE type = 'table'").map(row => row.name));
    if (tables.has('session_message')) {
      // `session_v2` arrived in a later OpenCode migration; a database caught
      // mid-upgrade (or a very recent `session_message` without it) must still
      // parse, so only join the directory table when it exists.
      const directory = tables.has('session_v2')
        ? 'LEFT JOIN session_v2 s ON s.id = m.session_id'
        : '';
      const directoryColumn = tables.has('session_v2') ? 's.directory AS directory' : 'NULL AS directory';
      return db.all(
        `SELECT m.data AS data, m.session_id AS session_id, ${directoryColumn}
         FROM session_message m
         ${directory}
         WHERE m.type = 'assistant'`,
      ) as unknown as RawEventRow[];
    }
    if (tables.has('message')) {
      return db.all(
        `SELECT data, session_id FROM message WHERE json_extract(data, '$.role') = 'assistant'`,
      ) as unknown as RawEventRow[];
    }
    return [];
  } finally {
    db.close();
  }
}

// ---------------------------------------------------------------------------
// Parse all token events from message table
// ---------------------------------------------------------------------------

interface OpenCodeEventCache {
  fingerprint: string;
  events: OpenCodeTokenEvent[];
}

let openCodeEventCache: OpenCodeEventCache | null = null;

function sourceFingerprint(): string | null {
  try {
    const db = statSync(OPENCODE_DB);
    let walMtimeMs = 0;
    let walSize = 0;
    try {
      const wal = statSync(`${OPENCODE_DB}-wal`);
      walMtimeMs = wal.mtimeMs;
      walSize = wal.size;
    } catch {
      // SQLite may checkpoint and remove the WAL between reads.
    }
    return `${db.mtimeMs}:${db.size}:${walMtimeMs}:${walSize}`;
  } catch {
    return null;
  }
}

export function clearOpenCodeEventCache(): void {
  openCodeEventCache = null;
}

export function parseAllOpenCodeEvents(project?: string | null): OpenCodeTokenEvent[] {
  const source = sourceFingerprint();
  const fingerprint = source === null ? null : `${source}:${pricingVersion()}`;
  if (fingerprint === null) return [];

  if (openCodeEventCache?.fingerprint === fingerprint) {
    return project
      ? openCodeEventCache.events.filter(event => event.project === project)
      : openCodeEventCache.events;
  }

  let rows: RawEventRow[];
  try {
    rows = queryOpenCodeRows();
  } catch {
    return [];
  }

  const events: OpenCodeTokenEvent[] = [];

  for (const row of rows) {
    let data: Record<string, unknown>;
    try {
      data = JSON.parse(row.data) as Record<string, unknown>;
    } catch {
      continue;
    }

    const tokens = (data.tokens as Record<string, unknown>) || {};
    const cache = (tokens.cache as Record<string, unknown>) || {};
    const time = (data.time as Record<string, unknown>) || {};
    const path = (data.path as Record<string, unknown>) || {};
    const model = (data.model as Record<string, unknown>) || {};

    const input = Number(tokens.input ?? 0);
    const reasoning = Number(tokens.reasoning ?? 0);
    const output = Number(tokens.output ?? 0) + reasoning;
    const cacheRead = Number(cache.read ?? 0);
    const cacheWrite = Number(cache.write ?? 0);

    if (input === 0 && output === 0 && cacheRead === 0 && cacheWrite === 0) continue;

    const projectDir = row.directory ?? path.cwd ?? '';

    events.push({
      timestampMs: Number(time.created ?? 0),
      inputTokens: Math.max(0, input),
      outputTokens: Math.max(0, output),
      cacheReadTokens: Math.max(0, cacheRead),
      cacheWriteTokens: Math.max(0, cacheWrite),
      totalTokens: Math.max(0, input + output + cacheRead + cacheWrite),
      cost: modelCostWithFallback(String(model.id ?? data.modelID ?? 'unknown'), input, output, cacheRead, cacheWrite,
        Number(time.created ?? 0), data.cost == null ? undefined : Number(data.cost)),
      model: String(model.id ?? data.modelID ?? 'unknown'),
      project: String(projectDir ?? ''),
      sessionId: String(row.session_id ?? ''),
    });
  }

  openCodeEventCache = { fingerprint, events };
  return project ? events.filter(event => event.project === project) : events;
}

// ---------------------------------------------------------------------------
// Date / timezone helpers (same logic as openclawParser)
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

// ---------------------------------------------------------------------------
// Aggregation helpers
// ---------------------------------------------------------------------------

function emptyAcc(): TokenAccumulator {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, cost: 0 };
}

function addEvent(acc: TokenAccumulator, ev: OpenCodeTokenEvent): void {
  acc.inputTokens += ev.inputTokens;
  acc.outputTokens += ev.outputTokens;
  acc.cacheReadTokens += ev.cacheReadTokens;
  acc.cacheWriteTokens += ev.cacheWriteTokens;
  acc.totalTokens += ev.totalTokens;
  acc.cost += ev.cost;
}

// ---------------------------------------------------------------------------
// Public API — mirrors openclawParser's response builders
// ---------------------------------------------------------------------------

export interface OpenCodeAggregateOptions {
  project?: string | null;
  timezone?: string;
}

export function getDailyResponse(options?: OpenCodeAggregateOptions): DailyResponse {
  const events = parseAllOpenCodeEvents(options?.project);
  const tz = options?.timezone || 'Asia/Shanghai';

  // Track per-day, per-model accumulators for correct breakdowns
  interface ModelAcc { inputTokens: number; outputTokens: number; cacheCreationTokens: number; cacheReadTokens: number; cost: number; }
  interface DayGroup { totals: TokenAccumulator; models: Map<string, ModelAcc>; }
  const grouped = new Map<string, DayGroup>();

  for (const ev of events) {
    const key = getDateKey(ev.timestampMs, tz);
    if (!grouped.has(key)) grouped.set(key, { totals: emptyAcc(), models: new Map() });
    const g = grouped.get(key)!;
    addEvent(g.totals, ev);

    if (!g.models.has(ev.model)) {
      g.models.set(ev.model, { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, cost: 0 });
    }
    const m = g.models.get(ev.model)!;
    m.inputTokens += ev.inputTokens;
    m.outputTokens += ev.outputTokens;
    m.cacheCreationTokens += ev.cacheWriteTokens;
    m.cacheReadTokens += ev.cacheReadTokens;
    m.cost += ev.cost;
  }

  const totalsAcc = emptyAcc();
  const daily: DailyEntry[] = [];
  for (const [date, g] of grouped) {
    mergeAcc(totalsAcc, g.totals);
    const modelList = [...g.models.keys()];
    daily.push({
      date,
      inputTokens: g.totals.inputTokens,
      outputTokens: g.totals.outputTokens,
      cacheCreationTokens: g.totals.cacheWriteTokens,
      cacheReadTokens: g.totals.cacheReadTokens,
      totalTokens: g.totals.totalTokens,
      totalCost: g.totals.cost,
      modelsUsed: modelList,
      modelBreakdowns: modelList.map(name => {
        const m = g.models.get(name)!;
        return {
          modelName: name,
          inputTokens: m.inputTokens,
          outputTokens: m.outputTokens,
          cacheCreationTokens: m.cacheCreationTokens,
          cacheReadTokens: m.cacheReadTokens,
          cost: m.cost,
          estimatedTokens: 0,
        };
      }),
      estimatedTokens: 0,
    });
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

function mergeAcc(a: TokenAccumulator, b: TokenAccumulator): void {
  a.inputTokens += b.inputTokens;
  a.outputTokens += b.outputTokens;
  a.cacheReadTokens += b.cacheReadTokens;
  a.cacheWriteTokens += b.cacheWriteTokens;
  a.totalTokens += b.totalTokens;
  a.cost += b.cost;
}

export function getProjectsResponse(options?: OpenCodeAggregateOptions): ProjectsResponse {
  const events = parseAllOpenCodeEvents();
  const tz = options?.timezone || 'Asia/Shanghai';
  const projects: Record<string, DailyEntry[]> = {};

  for (const ev of events) {
    const projectName = ev.project || 'unknown';
    const dayKey = getDateKey(ev.timestampMs, tz);

    if (!projects[projectName]) projects[projectName] = [];

    // Find or create entry for this date in this project
    let dayEntry = projects[projectName].find(d => d.date === dayKey);
    if (!dayEntry) {
      dayEntry = {
        date: dayKey,
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        totalTokens: 0,
        totalCost: 0,
        modelsUsed: [],
        modelBreakdowns: [],
        estimatedTokens: 0,
      };
      projects[projectName].push(dayEntry);
    }

    dayEntry.inputTokens += ev.inputTokens;
    dayEntry.outputTokens += ev.outputTokens;
    dayEntry.cacheCreationTokens += ev.cacheWriteTokens;
    dayEntry.cacheReadTokens += ev.cacheReadTokens;
    dayEntry.totalTokens += ev.totalTokens;
    dayEntry.totalCost += ev.cost;

    if (!dayEntry.modelsUsed.includes(ev.model)) {
      dayEntry.modelsUsed.push(ev.model);
    }

    // Update or add model breakdown
    let breakdown = dayEntry.modelBreakdowns.find(b => b.modelName === ev.model);
    if (!breakdown) {
      breakdown = {
        modelName: ev.model,
        inputTokens: 0,
        outputTokens: 0,
        cacheCreationTokens: 0,
        cacheReadTokens: 0,
        cost: 0,
        estimatedTokens: 0,
      };
      dayEntry.modelBreakdowns.push(breakdown);
    }
    breakdown.inputTokens += ev.inputTokens;
    breakdown.outputTokens += ev.outputTokens;
    breakdown.cacheCreationTokens += ev.cacheWriteTokens;
    breakdown.cacheReadTokens += ev.cacheReadTokens;
    breakdown.cost += ev.cost;
  }

  for (const key of Object.keys(projects)) {
    projects[key].sort((a, b) => a.date.localeCompare(b.date));
  }

  return { projects };
}

export function getBlocksResponse(options?: OpenCodeAggregateOptions & { granularity?: BlockGranularity }): BlocksResponse {
  const events = parseAllOpenCodeEvents(options?.project);
  const tz = options?.timezone || 'Asia/Shanghai';
  const granularity = options?.granularity ?? 'hour';
  const granMinutes = granularity === 'hour' ? 60 : granularity === '15m' ? 15 : granularity === '5m' ? 5 : 1;

  // No persistent index here — events are re-parsed per request, so bucket
  // directly at the target granularity.
  const grouped = new Map<string, { acc: TokenAccumulator; models: Set<string> }>();

  for (const ev of events) {
    const key = granularity === 'hour'
      ? getHourKey(ev.timestampMs, tz)
      : getGranularityKey(ev.timestampMs, tz, granMinutes);
    if (!grouped.has(key)) grouped.set(key, { acc: emptyAcc(), models: new Set() });
    addEvent(grouped.get(key)!.acc, ev);
    grouped.get(key)!.models.add(ev.model);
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
      id: `opencode-${granularity}-${idx}`,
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
