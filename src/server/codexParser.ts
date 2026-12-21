import { activeSnapshots, usageVersion } from './sshStore.js';
import { readFileSync, readdirSync, statSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { DailyEntry, DailyResponse, ProjectsResponse, BlockEntry, BlocksResponse, ModelBreakdown } from '../shared/types.js';
import { calculateCost, isLongContextCodexRequest, normalizeCodexModelName } from './codexPricing.js';
import { isPriceable } from '../shared/modelPricing.js';
import { type BlockGranularity } from './claudeJsonlParser.js';
import { buildUsageFileIndex } from './usageFileIndex.js';
import { getCodexSessionDirs, isCodexSessionDirAccessible } from './codexDataSources.js';

// ---------------------------------------------------------------------------
// Zod schemas for JSONL event validation (format change detector)
// ---------------------------------------------------------------------------

const TokenUsageSchema = z.object({
  input_tokens: z.number().default(0),
  cached_input_tokens: z.number().default(0),
  output_tokens: z.number().default(0),
  reasoning_output_tokens: z.number().default(0),
  total_tokens: z.number().default(0),
});

const TokenCountInfoSchema = z.object({
  // Only the cumulative count has a default. A missing per-turn count
  // tells the parser to derive the delta from successive snapshots.
  total_token_usage: TokenUsageSchema.prefault({}),
  last_token_usage: TokenUsageSchema.optional(),
}).nullable().default(null);

const TokenCountPayloadSchema = z.object({
  type: z.literal('token_count'),
  info: TokenCountInfoSchema,
});

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface ParsedTokenEvent {
  timestamp: string;
  model?: string;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  /** Cumulative total_token_usage identity used to merge overlapping files. */
  usageSnapshotKey?: string;
  longContextInputTokens?: number;
  longContextCachedInputTokens?: number;
  longContextOutputTokens?: number;
}

export interface ParsedSession {
  id: string;
  cwd: string;
  model: string;
  createdAt: string;
  tokenEvents: ParsedTokenEvent[];
}

export interface AggregateOptions {
  groupBy: 'day' | 'hour' | 'onemin' | 'month' | 'session' | 'project';
  project?: string | null;
  since?: Date | null;
  until?: Date | null;
  timezone?: string;
}

interface TokenAccumulator {
  costUSD: number;
  inputTokens: number;
  cachedInputTokens: number;
  outputTokens: number;
  reasoningOutputTokens: number;
  totalTokens: number;
  longContextInputTokens: number;
  longContextCachedInputTokens: number;
  longContextOutputTokens: number;
}

interface AggregateBucket {
  acc: TokenAccumulator;
  models: Map<string, TokenAccumulator>;
}

const CODEX_INDEX_VERSION = 'codex-session-v7-1min';
const DEFAULT_TZ = 'Asia/Shanghai';

interface SerializedAggregateBucket {
  acc: TokenAccumulator;
  models: Record<string, TokenAccumulator>;
}

interface CodexFileAggregate {
  daily: Record<string, SerializedAggregateBucket>;
  projects: Record<string, Record<string, SerializedAggregateBucket>>;
  blocks: Record<string, SerializedAggregateBucket>;
  projectBlocks: Record<string, Record<string, SerializedAggregateBucket>>;
}

let responseBundleCache: {
  signature: string;
  responses: { daily: DailyResponse; projects: ProjectsResponse; blocks: BlocksResponse };
} | null = null;

function subtractTokenUsage(
  current: z.infer<typeof TokenUsageSchema>,
  previous: z.infer<typeof TokenUsageSchema> | null,
): ParsedTokenEvent {
  return {
    timestamp: '',
    inputTokens: Math.max(0, current.input_tokens - (previous?.input_tokens ?? 0)),
    cachedInputTokens: Math.max(0, current.cached_input_tokens - (previous?.cached_input_tokens ?? 0)),
    outputTokens: Math.max(0, current.output_tokens - (previous?.output_tokens ?? 0)),
    reasoningOutputTokens: Math.max(0, current.reasoning_output_tokens - (previous?.reasoning_output_tokens ?? 0)),
    totalTokens: Math.max(0, current.total_tokens - (previous?.total_tokens ?? 0)),
  };
}

function usageSnapshotKey(usage: z.infer<typeof TokenUsageSchema>): string {
  return [
    usage.input_tokens,
    usage.cached_input_tokens,
    usage.output_tokens,
    usage.reasoning_output_tokens,
    usage.total_tokens,
  ].join(':');
}

function sameUsage(a: ParsedTokenEvent, b: ParsedTokenEvent): boolean {
  return a.inputTokens === b.inputTokens
    && a.cachedInputTokens === b.cachedInputTokens
    && a.outputTokens === b.outputTokens
    && a.reasoningOutputTokens === b.reasoningOutputTokens
    && a.totalTokens === b.totalTokens;
}

function chooseCodexUsageEvent(
  lastUsage: z.infer<typeof TokenUsageSchema> | undefined,
  totalUsage: z.infer<typeof TokenUsageSchema>,
  previousTotalUsage: z.infer<typeof TokenUsageSchema> | null,
): ParsedTokenEvent {
  const deltaFromTotal = subtractTokenUsage(totalUsage, previousTotalUsage);
  if (!lastUsage) return deltaFromTotal;

  const lastEvent = subtractTokenUsage(lastUsage, null);
  // Stable Codex logs expose last_token_usage as a per-request delta. Some
  // GPT-5.6 logs instead mirror total_token_usage, which must be converted to
  // a delta or every status snapshot will be counted again.
  if (sameUsage(lastEvent, subtractTokenUsage(totalUsage, null)) && previousTotalUsage && totalUsage.total_tokens > previousTotalUsage.total_tokens) {
    return deltaFromTotal;
  }
  return lastEvent;
}

function withLongContextUsage(ev: ParsedTokenEvent): ParsedTokenEvent {
  if (!isLongContextCodexRequest(ev.inputTokens, ev.model)) return ev;
  return {
    ...ev,
    longContextInputTokens: ev.inputTokens,
    longContextCachedInputTokens: ev.cachedInputTokens,
    longContextOutputTokens: ev.outputTokens,
  };
}

function displayInputTokens(inputTokens: number, cachedInputTokens: number): number {
  return Math.max(0, inputTokens - cachedInputTokens);
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Return every Codex transcript directory whose JSONL usage should be counted. */
function getSessionDirs(): string[] {
  return getCodexSessionDirs();
}

/**
 * Codex subagent rollout files replay the parent history before appending the
 * subagent's own events. ccusage identifies that replay by the repeated first
 * token-count second; preserve the cumulative baseline but do not count it.
 */
function detectReplaySecond(content: string): string | null {
  const prefix = content.slice(0, 16 * 1024);
  if (!prefix.includes('thread_spawn') && !prefix.includes('forked_from_id')) return null;

  let firstSecond: string | null = null;
  for (const line of content.split('\n')) {
    if (!line.trim()) continue;
    try {
      const obj = JSON.parse(line) as Record<string, unknown>;
      if (obj.type !== 'event_msg') continue;
      const payload = (obj.payload as Record<string, unknown>) || {};
      if (payload.type !== 'token_count') continue;
      const info = (payload.info as Record<string, unknown>) || {};
      if (!info.last_token_usage && !info.total_token_usage) continue;
      const timestamp = (obj.timestamp as string) || '';
      const second = timestamp.slice(0, 19);
      if (!second) continue;
      if (!firstSecond) {
        firstSecond = second;
      } else if (second === firstSecond) {
        return firstSecond;
      } else {
        return null;
      }
    } catch {
      continue;
    }
  }
  return null;
}

export function isSessionsDirAccessible(): boolean {
  return isCodexSessionDirAccessible();
}

/**
 * Recursively find all .jsonl files under the live and archived Codex session
 * directories. Codex moves completed transcripts to archived_sessions, but
 * usage history must remain cumulative after that lifecycle transition.
 */
export function scanCodexSessions(): string[] {
  const results: string[] = [];
  const seen = new Set<string>();

  function addResult(path: string): void {
    let canonical = path;
    try {
      canonical = realpathSync(path);
    } catch {
      // Keep the original path if the file disappeared between stat and realpath.
    }
    if (seen.has(canonical)) return;
    seen.add(canonical);
    results.push(path);
  }

  function walk(dir: string): void {
    let entries;
    try {
      entries = readdirSync(dir);
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = join(dir, entry);
      let st: ReturnType<typeof statSync>;
      try {
        st = statSync(full);
      } catch {
        continue;
      }
      if (st.isDirectory()) {
        walk(full);
      } else if (entry.endsWith('.jsonl')) {
        addResult(full);
      }
    }
  }

  for (const dir of getSessionDirs()) {
    walk(dir);
  }
  return results.sort();
}

/**
 * Parse a single Codex session JSONL file.
 *
 * Codex can emit duplicate token_count events for the same turn, with identical
 * total_token_usage and last_token_usage snapshots a few seconds apart. These
 * are repeated status updates, not separate billable usage records, so only the
 * first occurrence of each cumulative total_token_usage snapshot should count.
 */
export function parseCodexSession(filepath: string): ParsedSession | null {
  let content: string;
  try {
    content = readFileSync(filepath, 'utf-8');
  } catch {
    return null;
  }
  return parseCodexContent(content, filepath);
}

export function parseCodexContent(content: string, filepath: string): ParsedSession | null {
  const lines = content.split('\n');
  let sessionId = '';
  let cwd = '';
  let model = '';
  let currentModel = '';
  let createdAt = '';
  const tokenEvents: ParsedTokenEvent[] = [];
  let previousTotalUsage: z.infer<typeof TokenUsageSchema> | null = null;
  const seenTotalUsageSnapshots = new Set<string>();
  const seenUsageEvents = new Set<string>();
  const replaySecond = detectReplaySecond(content);
  let skippingReplay = replaySecond !== null;

  for (const line of lines) {
    const trimmed = line.trim();
    if (!trimmed) continue;

    let obj: Record<string, unknown>;
    try {
      obj = JSON.parse(trimmed) as Record<string, unknown>;
    } catch {
      continue;
    }

    const type = obj.type as string;

    if (type === 'session_meta') {
      const payload = (obj.payload as Record<string, unknown>) || {};
      sessionId = (payload.id as string) || '';
      cwd = (payload.cwd as string) || '';
      createdAt = (payload.timestamp as string) || '';
    }

    if (type === 'turn_context') {
      const payload = (obj.payload as Record<string, unknown>) || {};
      if (payload.model) {
        currentModel = payload.model as string;
        if (!model) model = currentModel;
      }
    }

    // Extract token counts from event_msg with nested token_count payload.
    if (type === 'event_msg') {
      const payload = (obj.payload as Record<string, unknown>) || {};
      if (payload.type === 'token_count') {
        const timestamp = (obj.timestamp as string) || '';
        const parseResult = TokenCountPayloadSchema.safeParse(payload);
        if (!parseResult.success) {
          console.warn(`[codexParser] Schema validation failed in ${filepath}:`, parseResult.error.message);
          continue;
        }
        const info = parseResult.data.info;
        if (!info) continue;
        if (skippingReplay && timestamp.slice(0, 19) === replaySecond) {
          previousTotalUsage = info.total_token_usage;
          continue;
        }
        skippingReplay = false;
        const totalUsageKey = usageSnapshotKey(info.total_token_usage);
        if (seenTotalUsageSnapshots.has(totalUsageKey)) continue;
        seenTotalUsageSnapshots.add(totalUsageKey);

        const rawEvent = chooseCodexUsageEvent(info.last_token_usage, info.total_token_usage, previousTotalUsage);
        previousTotalUsage = info.total_token_usage;

        if (rawEvent.inputTokens === 0 && rawEvent.cachedInputTokens === 0 && rawEvent.outputTokens === 0 && rawEvent.reasoningOutputTokens === 0) {
          continue;
        }

        const event = withLongContextUsage({
          ...rawEvent,
          timestamp,
          model: currentModel || model || undefined,
          usageSnapshotKey: totalUsageKey,
          cachedInputTokens: Math.min(rawEvent.cachedInputTokens, rawEvent.inputTokens),
        });
        const eventKey = [
          timestamp,
          event.model || '',
          event.inputTokens,
          event.cachedInputTokens,
          event.outputTokens,
          event.reasoningOutputTokens,
          event.totalTokens,
        ].join(':');
        if (seenUsageEvents.has(eventKey)) {
          continue;
        }
        seenUsageEvents.add(eventKey);
        tokenEvents.push(event);
      }
    }
  }

  if (!sessionId) return null;

  return { id: sessionId, cwd, model, createdAt, tokenEvents };
}

/** Parse all Codex sessions. */
export function parseAllSessions(): ParsedSession[] {
  // The session inspector requires a local transcript. SSH only supplies usage.
  return loadIndexedSessions(false).sessions;
}

function fallbackEventKey(ev: ParsedTokenEvent): string {
  return [
    ev.timestamp,
    ev.model || '',
    ev.inputTokens,
    ev.cachedInputTokens,
    ev.outputTokens,
    ev.reasoningOutputTokens,
    ev.totalTokens,
  ].join(':');
}

/** Merge rollout files that contain overlapping snapshots of the same session. */
export function deduplicateParsedSessions(
  sessions: ParsedSession[],
  seenBySession = new Map<string, Set<string>>(),
): ParsedSession[] {
  const merged = new Map<string, ParsedSession>();

  for (const session of sessions) {
    const seen = seenBySession.get(session.id) ?? new Set<string>();
    seenBySession.set(session.id, seen);
    const target = merged.get(session.id) ?? { ...session, tokenEvents: [] };
    merged.set(session.id, target);

    for (const event of session.tokenEvents) {
      const key = event.usageSnapshotKey || fallbackEventKey(event);
      if (seen.has(key)) continue;
      seen.add(key);
      target.tokenEvents.push(event);
    }
  }

  return [...merged.values()].map(session => ({
    ...session,
    tokenEvents: session.tokenEvents.sort((a, b) => a.timestamp.localeCompare(b.timestamp)),
  }));
}

function loadIndexedSessions(includeRemote = true): { sessions: ParsedSession[]; signature: string } {
  const result = buildUsageFileIndex<ParsedSession | null, { path: string }>({
    cacheName: 'codex-sessions',
    parserVersion: CODEX_INDEX_VERSION,
    files: scanCodexSessions().map(path => ({ path })),
    parseFile: file => parseCodexSession(file.path),
  });
  const seen = new Map<string, Set<string>>();
  const local = result.values.filter((session): session is ParsedSession => session !== null);
  const sessions = deduplicateParsedSessions(local, seen);
  if (includeRemote) {
    // Share snapshot identities, but keep the source project for new turns
    // when a copied session continues on a second device.
    for (const snapshot of activeSnapshots()) {
      for (const session of deduplicateParsedSessions(snapshot.codex, seen)) {
        if (session.tokenEvents.length) sessions.push(session);
      }
    }
  }
  return {
    sessions,
    signature: usageVersion('codex') + ':' + result.signature,
  };
}

function summarizeCodexSession(session: ParsedSession | null): CodexFileAggregate | null {
  if (!session) return null;
  const summary: CodexFileAggregate = { daily: {}, projects: {}, blocks: {}, projectBlocks: {} };
  const projectName = extractProjectName(session.cwd);

  for (const ev of session.tokenEvents) {
    const model = ev.model || session.model;
    const dayKey = getDateKey(ev.timestamp, DEFAULT_TZ);
    const bucketKey = getMinuteKey(ev.timestamp, DEFAULT_TZ);

    addAccToSerializedBucket(bucketFor(summary.daily, dayKey), ev, model);
    addAccToSerializedBucket(bucketFor(summary.blocks, bucketKey), ev, model);

    if (!summary.projects[projectName]) summary.projects[projectName] = {};
    addAccToSerializedBucket(bucketFor(summary.projects[projectName], dayKey), ev, model);

    if (!summary.projectBlocks[projectName]) summary.projectBlocks[projectName] = {};
    addAccToSerializedBucket(bucketFor(summary.projectBlocks[projectName], bucketKey), ev, model);
  }

  return summary;
}

function loadIndexedAggregates(): { summaries: CodexFileAggregate[]; signature: string } {
  const { sessions, signature } = loadIndexedSessions();
  return {
    summaries: sessions
      .map(session => summarizeCodexSession(session))
      .filter((summary): summary is CodexFileAggregate => summary !== null),
    signature,
  };
}

// ---------------------------------------------------------------------------
// Date/timezone helpers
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
  return TZ_OFFSETS[tz] ?? 8; // Default Asia/Shanghai
}

function toLocalISO(ts: string, tz: string): Date {
  const d = new Date(ts);
  return new Date(d.getTime() + getTzOffsetHours(tz) * 3600_000);
}

function getDateKey(ts: string, tz: string): string {
  return toLocalISO(ts, tz).toISOString().slice(0, 10);
}

function getHourKey(ts: string, tz: string): string {
  const local = toLocalISO(ts, tz);
  return local.toISOString().slice(0, 13).replace('T', ' ') + ':00';
}

// Re-declared locally (same values as the Claude parser) to avoid a runtime
// dependency beyond the type-only import above.
const GRANULARITY_MINUTES: Record<BlockGranularity, number> = { hour: 60, '15m': 15, '5m': 5, '1m': 1 };

/** Bucket key at a fixed 5-minute granularity ('yyyy-MM-dd HH:mm'), the fine base the index layer always stores. */
export function getMinuteKey(ts: string, tz: string): string {
  const offset = (TZ_OFFSETS[tz] ?? 8) * 3_600_000;
  const d = new Date(new Date(ts).getTime() + offset);
  const yyyy = d.getUTCFullYear();
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const minute = String(d.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} ${hh}:${minute}`;
}

/** Coarsen a 5-min bucket key ('yyyy-MM-dd HH:mm') up to the requested granularity ('hour' yields 'yyyy-MM-dd HH'). */
export function coarsenBucketKey(key: string, granularity: BlockGranularity): string {
  if (granularity === '1m') return key;
  if (granularity === 'hour') return key.slice(0, 13);   // 'yyyy-MM-dd HH'
  const minutes = GRANULARITY_MINUTES[granularity];
  const minute = String(Math.floor(Number(key.slice(14, 16)) / minutes) * minutes).padStart(2, '0');
  return `${key.slice(0, 14)}${minute}`;
}

function getMonthKey(ts: string, tz: string): string {
  return getDateKey(ts, tz).slice(0, 7);
}

function extractProjectName(cwd: string): string {
  if (!cwd) return 'unknown';
  const parts = cwd.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || 'unknown';
}

// ---------------------------------------------------------------------------
// Core aggregation
// ---------------------------------------------------------------------------

function emptyAcc(): TokenAccumulator {
  return {
    costUSD: 0,
    inputTokens: 0,
    cachedInputTokens: 0,
    outputTokens: 0,
    reasoningOutputTokens: 0,
    totalTokens: 0,
    longContextInputTokens: 0,
    longContextCachedInputTokens: 0,
    longContextOutputTokens: 0,
  };
}

function addAcc(a: TokenAccumulator, ev: ParsedTokenEvent, model: string): void {
  a.costUSD += calculateCost(ev, new Set([model]));
  a.inputTokens += ev.inputTokens;
  a.cachedInputTokens += ev.cachedInputTokens;
  a.outputTokens += ev.outputTokens;
  a.reasoningOutputTokens += ev.reasoningOutputTokens;
  a.totalTokens += ev.totalTokens;
  a.longContextInputTokens += ev.longContextInputTokens ?? 0;
  a.longContextCachedInputTokens += ev.longContextCachedInputTokens ?? 0;
  a.longContextOutputTokens += ev.longContextOutputTokens ?? 0;
}

function displayAcc(acc: TokenAccumulator): TokenAccumulator {
  return {
    ...acc,
    inputTokens: displayInputTokens(acc.inputTokens, acc.cachedInputTokens),
  };
}

function mergeAcc(a: TokenAccumulator, b: TokenAccumulator): void {
  a.costUSD += b.costUSD;
  a.inputTokens += b.inputTokens;
  a.cachedInputTokens += b.cachedInputTokens;
  a.outputTokens += b.outputTokens;
  a.reasoningOutputTokens += b.reasoningOutputTokens;
  a.totalTokens += b.totalTokens;
  a.longContextInputTokens += b.longContextInputTokens ?? 0;
  a.longContextCachedInputTokens += b.longContextCachedInputTokens ?? 0;
  a.longContextOutputTokens += b.longContextOutputTokens ?? 0;
}

function addAccToBucket(bucket: AggregateBucket, ev: ParsedTokenEvent, model: string): void {
  addAcc(bucket.acc, ev, model);
  const normalizedModel = normalizeCodexModelName(model) || 'unknown';
  if (!bucket.models.has(normalizedModel)) bucket.models.set(normalizedModel, emptyAcc());
  addAcc(bucket.models.get(normalizedModel)!, ev, model);
}

function emptySerializedBucket(): SerializedAggregateBucket {
  return { acc: emptyAcc(), models: {} };
}

function bucketFor(map: Record<string, SerializedAggregateBucket>, key: string): SerializedAggregateBucket {
  if (!map[key]) map[key] = emptySerializedBucket();
  return map[key];
}

function addAccToSerializedBucket(bucket: SerializedAggregateBucket, ev: ParsedTokenEvent, model: string): void {
  addAcc(bucket.acc, ev, model);
  const normalizedModel = normalizeCodexModelName(model) || 'unknown';
  if (!bucket.models[normalizedModel]) bucket.models[normalizedModel] = emptyAcc();
  addAcc(bucket.models[normalizedModel], ev, model);
}

function mergeSerializedBucket(target: SerializedAggregateBucket, source: SerializedAggregateBucket): void {
  mergeAcc(target.acc, source.acc);
  for (const [model, modelAcc] of Object.entries(source.models)) {
    if (!target.models[model]) target.models[model] = emptyAcc();
    mergeAcc(target.models[model], modelAcc);
  }
}

function toAggregateBucket(bucket: SerializedAggregateBucket): AggregateBucket {
  return {
    acc: bucket.acc,
    models: new Map(Object.entries(bucket.models)),
  };
}

function mergeAggregateBucket(target: AggregateBucket, source: AggregateBucket): void {
  mergeAcc(target.acc, source.acc);
  for (const [model, modelAcc] of source.models) {
    if (!target.models.has(model)) target.models.set(model, emptyAcc());
    mergeAcc(target.models.get(model)!, modelAcc);
  }
}

function accToEntry(date: string, acc: TokenAccumulator, modelAccs: Map<string, TokenAccumulator>): DailyEntry {
  const display = displayAcc(acc);
  const modelNames = [...modelAccs.keys()];
  const modelBreakdowns = buildModelBreakdowns(modelAccs);
  const totalCost = modelBreakdowns.reduce((sum, model) => sum + model.cost, 0);
  // 未识别模型按 gpt-6.1-sol 兜底计价，费用始终可用。
  const costAvailable = isPriceable('');
  return {
    date,
    inputTokens: display.inputTokens,
    outputTokens: display.outputTokens,
    cacheCreationTokens: 0,
    cacheReadTokens: display.cachedInputTokens,
    totalTokens: display.totalTokens,
    totalCost,
    modelsUsed: modelNames,
    modelBreakdowns,
    estimatedTokens: 0,
    costAvailable,
  };
}

function buildModelBreakdowns(modelAccs: Map<string, TokenAccumulator>): ModelBreakdown[] {
  return [...modelAccs.entries()].map(([modelName, acc]) => {
    const display = displayAcc(acc);
    return {
      modelName,
      inputTokens: display.inputTokens,
      outputTokens: display.outputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens: display.cachedInputTokens,
      cost: acc.costUSD,
      estimatedTokens: 0,
    };
  });
}

type GroupKey = string;

function groupSessions(
  sessions: ParsedSession[],
  options: AggregateOptions,
): Map<GroupKey, AggregateBucket> {
  const tz = options.timezone || 'Asia/Shanghai';
  const grouped = new Map<GroupKey, AggregateBucket>();

  for (const session of sessions) {
    if (options.project && extractProjectName(session.cwd) !== options.project) continue;

    for (const ev of session.tokenEvents) {
      const evDate = new Date(ev.timestamp);
      if (options.since && evDate < options.since) continue;
      if (options.until && evDate > options.until) continue;

      let key: string;
      switch (options.groupBy) {
        case 'hour':   key = getHourKey(ev.timestamp, tz); break;
        case 'onemin': key = getMinuteKey(ev.timestamp, tz); break;
        case 'month':  key = getMonthKey(ev.timestamp, tz); break;
        case 'session': key = session.id; break;
        case 'project': key = extractProjectName(session.cwd); break;
        default:       key = getDateKey(ev.timestamp, tz); break;
      }

      if (!grouped.has(key)) {
        grouped.set(key, { acc: emptyAcc(), models: new Map() });
      }
      addAccToBucket(grouped.get(key)!, ev, ev.model || session.model);
    }
  }

  return grouped;
}

// ---------------------------------------------------------------------------
// Public API — response builders for route handlers
// ---------------------------------------------------------------------------

export function buildCodexResponsesFromSessions(
  sessions: ParsedSession[],
  options?: Partial<AggregateOptions>,
): { daily: DailyResponse; projects: ProjectsResponse; blocks: BlocksResponse } {
  return {
    daily: buildDailyResponse(sessions, options),
    projects: buildProjectsResponse(sessions, options),
    blocks: buildBlocksResponse(sessions, options),
  };
}

function buildDailyResponseFromSummaries(summaries: CodexFileAggregate[]): DailyResponse {
  const dailyBuckets: Record<string, SerializedAggregateBucket> = {};
  const totalsAcc = emptyAcc();
  const totalModels = new Map<string, TokenAccumulator>();

  for (const summary of summaries) {
    for (const [date, bucket] of Object.entries(summary.daily)) {
      mergeSerializedBucket(bucketFor(dailyBuckets, date), bucket);
      mergeAcc(totalsAcc, bucket.acc);
      for (const [model, modelAcc] of Object.entries(bucket.models)) {
        if (!totalModels.has(model)) totalModels.set(model, emptyAcc());
        mergeAcc(totalModels.get(model)!, modelAcc);
      }
    }
  }

  const daily = Object.entries(dailyBuckets)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([date, bucket]) => {
      const { acc, models } = toAggregateBucket(bucket);
      return accToEntry(date, acc, models);
    });
  const totalCost = buildModelBreakdowns(totalModels).reduce((sum, model) => sum + model.cost, 0);

  return {
    daily,
    totals: {
      inputTokens: displayInputTokens(totalsAcc.inputTokens, totalsAcc.cachedInputTokens),
      outputTokens: totalsAcc.outputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens: totalsAcc.cachedInputTokens,
      totalTokens: totalsAcc.totalTokens,
      totalCost,
      estimatedTokens: 0,
      costAvailable: isPriceable(''),
    },
  };
}

function buildProjectsResponseFromSummaries(summaries: CodexFileAggregate[]): ProjectsResponse {
  const projectBuckets: Record<string, Record<string, SerializedAggregateBucket>> = {};

  for (const summary of summaries) {
    for (const [projectName, dailyBuckets] of Object.entries(summary.projects)) {
      if (!projectBuckets[projectName]) projectBuckets[projectName] = {};
      for (const [date, bucket] of Object.entries(dailyBuckets)) {
        mergeSerializedBucket(bucketFor(projectBuckets[projectName], date), bucket);
      }
    }
  }

  const projects: Record<string, DailyEntry[]> = {};
  for (const [projectName, dailyBuckets] of Object.entries(projectBuckets)) {
    projects[projectName] = Object.entries(dailyBuckets)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, bucket]) => {
        const { acc, models } = toAggregateBucket(bucket);
        return accToEntry(date, acc, models);
      });
  }

  return { projects };
}

function buildBlocksResponseFromSummaries(
  summaries: CodexFileAggregate[],
  project?: string | null,
  granularity: BlockGranularity = 'hour',
): BlocksResponse {
  const blockBuckets: Record<string, SerializedAggregateBucket> = {};

  for (const summary of summaries) {
    const source = project ? summary.projectBlocks[extractProjectName(project)] || {} : summary.blocks;
    for (const [key, bucket] of Object.entries(source)) {
      mergeSerializedBucket(bucketFor(blockBuckets, coarsenBucketKey(key, granularity)), bucket);
    }
  }

  const granMinutes = GRANULARITY_MINUTES[granularity];
  // 1-minute responses cover only the trailing 15 minutes — the realtime tab
  // polls every 60s and must not pull the full minute-level history.
  const windowStartKey = granularity === '1m'
    ? getMinuteKey(new Date(Date.now() - 15 * 60_000).toISOString(), DEFAULT_TZ)
    : '';
  const blocks: BlockEntry[] = Object.entries(blockBuckets)
    .filter(([key]) => !windowStartKey || key >= windowStartKey)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, bucket], idx) => {
      const { acc, models } = toAggregateBucket(bucket);
      const cost = buildModelBreakdowns(models).reduce((sum, model) => sum + model.cost, 0);
      const [datePart, timePart] = key.split(' ');
      const hour = timePart.slice(0, 2);
      return {
        id: `codex-${granularity}-${idx}`,
        startTime: granularity === 'hour' ? `${datePart}T${hour}:00:00` : `${datePart}T${timePart}:00`,
        endTime: granularity === 'hour'
          ? `${datePart}T${hour}:59:59`
          : `${datePart}T${timePart.slice(0, 3)}${String(Number(timePart.slice(3, 5)) + granMinutes - 1).padStart(2, '0')}:59`,
        actualEndTime: null,
        isActive: false,
        isGap: false,
        entries: acc.totalTokens > 0 ? 1 : 0,
        tokenCounts: {
          inputTokens: displayInputTokens(acc.inputTokens, acc.cachedInputTokens),
          outputTokens: acc.outputTokens,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: acc.cachedInputTokens,
        },
        totalTokens: acc.totalTokens,
        costUSD: cost,
        models: [...models.keys()],
      };
    });

  return { blocks };
}

function usesDefaultBundleOptions(options?: Partial<AggregateOptions>): boolean {
  return !options || (
    !options.project
    && !options.since
    && !options.until
    && (!options.timezone || options.timezone === DEFAULT_TZ)
  );
}

export function getCodexResponses(options?: Partial<AggregateOptions>): {
  daily: DailyResponse;
  projects: ProjectsResponse;
  blocks: BlocksResponse;
} {
  const { summaries, signature } = loadIndexedAggregates();
  if (usesDefaultBundleOptions(options)) {
    if (responseBundleCache?.signature === signature) {
      return responseBundleCache.responses;
    }
    const responses = {
      daily: buildDailyResponseFromSummaries(summaries),
      projects: buildProjectsResponseFromSummaries(summaries),
      blocks: buildBlocksResponseFromSummaries(summaries),
    };
    responseBundleCache = { signature, responses };
    return responses;
  }
  const { sessions } = loadIndexedSessions();
  return buildCodexResponsesFromSessions(sessions, options);
}

function buildDailyResponse(sessions: ParsedSession[], options?: Partial<AggregateOptions>): DailyResponse {
  const grouped = groupSessions(sessions, { groupBy: 'day', ...options });

  const daily: DailyEntry[] = [];
  const totalsAcc = emptyAcc();

  const totalModels = new Map<string, TokenAccumulator>();
  for (const [date, { acc, models }] of grouped) {
    daily.push(accToEntry(date, acc, models));
    mergeAcc(totalsAcc, acc);
    for (const [model, modelAcc] of models) {
      if (!totalModels.has(model)) totalModels.set(model, emptyAcc());
      mergeAcc(totalModels.get(model)!, modelAcc);
    }
  }

  daily.sort((a, b) => a.date.localeCompare(b.date));

  const totalCost = buildModelBreakdowns(totalModels).reduce((sum, model) => sum + model.cost, 0);

  return {
    daily,
    totals: {
      inputTokens: displayInputTokens(totalsAcc.inputTokens, totalsAcc.cachedInputTokens),
      outputTokens: totalsAcc.outputTokens,
      cacheCreationTokens: 0,
      cacheReadTokens: totalsAcc.cachedInputTokens,
      totalTokens: totalsAcc.totalTokens,
      totalCost,
      estimatedTokens: 0,
      costAvailable: isPriceable(''),
    },
  };
}

function buildProjectsResponse(sessions: ParsedSession[], options?: Partial<AggregateOptions>): ProjectsResponse {
  const tz = options?.timezone || 'Asia/Shanghai';
  const projectGroups = new Map<string, Map<string, AggregateBucket>>();

  for (const session of sessions) {
    const projectName = extractProjectName(session.cwd);
    if (options?.project && projectName !== options.project) continue;
    if (!projectGroups.has(projectName)) projectGroups.set(projectName, new Map());
    const dailyMap = projectGroups.get(projectName)!;

    for (const ev of session.tokenEvents) {
      const evDate = new Date(ev.timestamp);
      if (options?.since && evDate < options.since) continue;
      if (options?.until && evDate > options.until) continue;

      const dayKey = getDateKey(ev.timestamp, tz);
      if (!dailyMap.has(dayKey)) {
        dailyMap.set(dayKey, { acc: emptyAcc(), models: new Map() });
      }
      addAccToBucket(dailyMap.get(dayKey)!, ev, ev.model || session.model);
    }
  }

  const projects: Record<string, DailyEntry[]> = {};
  for (const [projectName, dailyMap] of projectGroups) {
    projects[projectName] = [...dailyMap.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([date, { acc, models }]) => accToEntry(date, acc, models));
  }

  return { projects };
}

function buildBlocksResponse(
  sessions: ParsedSession[],
  options?: Partial<AggregateOptions> & { granularity?: BlockGranularity },
): BlocksResponse {
  const granularity = options?.granularity ?? 'hour';
  const grouped = groupSessions(sessions, { groupBy: 'onemin', ...options });

  const blockBuckets = new Map<string, AggregateBucket>();
  for (const [key, bucket] of grouped) {
    const coarseKey = coarsenBucketKey(key, granularity);
    if (!blockBuckets.has(coarseKey)) blockBuckets.set(coarseKey, { acc: emptyAcc(), models: new Map() });
    mergeAggregateBucket(blockBuckets.get(coarseKey)!, bucket);
  }

  const granMinutes = GRANULARITY_MINUTES[granularity];
  // 1-minute responses cover only the trailing 15 minutes — the realtime tab
  // polls every 60s and must not pull the full minute-level history.
  const windowStartKey = granularity === '1m'
    ? getMinuteKey(new Date(Date.now() - 15 * 60_000).toISOString(), DEFAULT_TZ)
    : '';
  const blocks: BlockEntry[] = [...blockBuckets.entries()]
    .filter(([key]) => !windowStartKey || key >= windowStartKey)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([key, { acc, models }], idx) => {
      const cost = buildModelBreakdowns(models).reduce((sum, model) => sum + model.cost, 0);
      const [datePart, timePart] = key.split(' ');
      const hour = timePart.slice(0, 2);

      return {
        id: `codex-${granularity}-${idx}`,
        startTime: granularity === 'hour' ? `${datePart}T${hour}:00:00` : `${datePart}T${timePart}:00`,
        endTime: granularity === 'hour'
          ? `${datePart}T${hour}:59:59`
          : `${datePart}T${timePart.slice(0, 3)}${String(Number(timePart.slice(3, 5)) + granMinutes - 1).padStart(2, '0')}:59`,
        actualEndTime: null,
        isActive: false,
        isGap: false,
        entries: acc.totalTokens > 0 ? 1 : 0,
        tokenCounts: {
          inputTokens: displayInputTokens(acc.inputTokens, acc.cachedInputTokens),
          outputTokens: acc.outputTokens,
          cacheCreationInputTokens: 0,
          cacheReadInputTokens: acc.cachedInputTokens,
        },
        totalTokens: acc.totalTokens,
        costUSD: cost,
        models: [...models.keys()],
      };
    });

  return { blocks };
}

/** Aggregate and return DailyResponse format (for /daily?agent=codex) */
export function getDailyResponse(options?: Partial<AggregateOptions>): DailyResponse {
  return getCodexResponses(options).daily;
}

/** Aggregate and return ProjectsResponse format (for /projects?agent=codex) */
export function getProjectsResponse(options?: Partial<AggregateOptions>): ProjectsResponse {
  return getCodexResponses(options).projects;
}

/** Aggregate and return BlocksResponse format (hourly, for /blocks?agent=codex) */
export function getBlocksResponse(options?: Partial<AggregateOptions> & { granularity?: BlockGranularity }): BlocksResponse {
  const granularity = options?.granularity ?? 'hour';
  if (granularity === 'hour' && usesDefaultBundleOptions(options)) {
    return getCodexResponses(options).blocks;
  }
  if (!options?.since && !options?.until && (!options?.timezone || options.timezone === DEFAULT_TZ)) {
    return buildBlocksResponseFromSummaries(loadIndexedAggregates().summaries, options?.project, granularity);
  }
  return buildBlocksResponse(loadIndexedSessions().sessions, { ...options, granularity });
}
