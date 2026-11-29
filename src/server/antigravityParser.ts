import './appSettings.js';
import { readFileSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { BlockGranularity } from './claudeJsonlParser.js';
import type { BlocksResponse, DailyEntry, DailyResponse, ModelBreakdown, ProjectsResponse, SourceDiagnostics, SourceError } from '../shared/types.js';
import { modelCost, modelCostWithFallback } from '../shared/modelPricing.js';
import { openSqliteReader } from './sqliteReader.js';
import { antigravityFingerprint, scanAntigravitySources, type AntigravitySource } from './antigravityDataSources.js';
import { parseAntigravityMetadata, usageSignature, type AntigravityUsage } from './antigravityProto.js';

export { isAntigravityAccessible } from './antigravityDataSources.js';
interface UsageEvent extends AntigravityUsage {
  sessionId: string;
  key: string;
  timestamp: string;
  model: string;
  project: string;
  stepIndices: number[];
  sourceFormat: 'generation' | 'step' | 'jsonl';
}
interface Snapshot { fingerprint?: string; events: UsageEvent[]; errors: SourceError[]; notes: string[]; root: string; discoveryRoot?: string }
const snapshots = new Map<string, Snapshot>();
const DEFAULT_TZ = 'Asia/Shanghai';
const MINUTES: Record<BlockGranularity, number> = { hour: 60, '15m': 15, '5m': 5, '1m': 1 };
const issue = (message: string): SourceError => ({ agent: 'antigravity', message });
export function clearAntigravityCache(): void { for (const snapshot of snapshots.values()) snapshot.fingerprint = undefined; }
export function resetAntigravityCache(): void { snapshots.clear(); }

function projectOf(value: unknown): string {
  if (typeof value !== 'string' || !value) return 'unknown';
  let values: unknown;
  try { values = JSON.parse(value); } catch { values = value; }
  const uri = Array.isArray(values) ? values.find(item => typeof item === 'string' && item) : values;
  if (typeof uri !== 'string') return 'unknown';
  try { return (uri.startsWith('file://') ? fileURLToPath(uri) : uri).replace(/[\\/]+$/, '') || 'unknown'; }
  catch { return 'unknown'; }
}
function readProjects(root: string): Map<string, string> {
  const path = join(root, 'conversation_summaries.db');
  if (antigravityFingerprint([path]).endsWith(':missing')) return new Map();
  const db = openSqliteReader(path);
  try {
    const tables = db.all("SELECT name FROM sqlite_master WHERE type='table'");
    if (!tables.some(row => row.name === 'conversation_summaries')) {
      if (tables.length) throw new Error('Unsupported Antigravity summary schema');
      return new Map();
    }
    return new Map(db.all('SELECT conversation_id, workspace_uris FROM conversation_summaries').flatMap(row => typeof row.conversation_id === 'string' ? [[row.conversation_id, projectOf(row.workspace_uris)] as const] : []));
  } finally { db.close(); }
}
function databaseEvents(source: AntigravitySource, project: string, transcriptTimes: Map<number, string>): { events: UsageEvent[]; errors: SourceError[]; notes: string[] } {
  const db = openSqliteReader(source.database!);
  let rows: Record<string, unknown>[];
  try {
    const tables = new Set(db.all("SELECT name FROM sqlite_master WHERE type='table'").map(row => row.name));
    if (!tables.has('gen_metadata') && !tables.has('steps')) throw new Error('Unsupported Antigravity SQLite schema');
    // One SELECT shares a read snapshot even when SqliteReader uses a CLI process
    // per query. hex() has the same shape in node:sqlite and sqlite3 -json.
    const queries = [];
    if (tables.has('gen_metadata')) queries.push("SELECT 'generation' AS kind, idx, hex(data) AS data FROM gen_metadata");
    if (tables.has('steps')) queries.push("SELECT 'step' AS kind, idx, hex(metadata) AS data FROM steps");
    rows = db.all(queries.join(' UNION ALL '));
  } finally { db.close(); }
  const errors: SourceError[] = []; const events: UsageEvent[] = []; const notes: string[] = [];
  const parsed = rows.flatMap(row => {
    if ((row.kind !== 'generation' && row.kind !== 'step') || !Number.isSafeInteger(row.idx) || Number(row.idx) < 0 || typeof row.data !== 'string') {
      errors.push(issue('Some Antigravity database records have unsupported metadata; coverage is incomplete.')); return [];
    }
    try { return [{ kind: row.kind as 'generation' | 'step', idx: Number(row.idx), metadata: parseAntigravityMetadata(row.data, row.kind) }]; }
    catch { errors.push(issue('Some Antigravity database records could not be decoded; coverage is incomplete.')); return []; }
  });
  const steps = parsed.filter(row => row.kind === 'step');
  const generations = parsed.filter(row => row.kind === 'generation');
  const covered = new Map<string, string[][]>(); const identityTimes = new Map<string, string>();
  for (const row of parsed) if (row.metadata.timestamp) for (const used of row.metadata.usages) for (const id of used.identities) identityTimes.set(id, row.metadata.timestamp);
  const model = [...generations].reverse().find(row => row.metadata.model)?.metadata.model ?? 'unknown';
  for (const row of [...generations, ...steps]) {
    const indices = row.kind === 'step' ? [row.idx] : row.metadata.stepIndices;
    if (row.kind === 'generation' && !row.metadata.usages.length) notes.push('Some Antigravity generations have no recorded token usage; token coverage is incomplete.');
    for (const [attempt, used] of row.metadata.usages.entries()) {
      const signature = usageSignature(used);
      if (row.kind === 'step') {
        const candidates = covered.get(`${row.idx}:${signature}`) ?? [];
        const mirror = candidates.findIndex(identities => !identities.length || !used.identities.length || identities.some(id => used.identities.includes(id)));
        if (mirror >= 0) { candidates.splice(mirror, 1); continue; }
      } else for (const index of indices) {
        const anchor = `${index}:${signature}`; const candidates = covered.get(anchor) ?? [];
        candidates.push(used.identities); covered.set(anchor, candidates);
      }
      const timestamp = row.metadata.timestamp
        ?? used.identities.map(id => identityTimes.get(id)).find((value): value is string => !!value)
        ?? steps.find(step => indices.includes(step.idx))?.metadata.timestamp
        ?? indices.map(index => transcriptTimes.get(index)).find((value): value is string => !!value);
      if (!timestamp) { errors.push(issue('Some Antigravity usage has no reliable event timestamp and was excluded.')); continue; }
      // The root generation UUID can be shared by several distinct gen_metadata
      // rows. idx identifies the row; response IDs distinguish paid attempts.
      events.push({ ...used, sessionId: source.id, key: `${row.kind}:${row.idx}:${row.metadata.generationId ?? ''}:${attempt}`,
        timestamp, model: row.metadata.model ?? model, project, stepIndices: indices, sourceFormat: row.kind });
    }
  }
  return { events, errors, notes };
}
function transcriptEvents(source: AntigravitySource, project: string): { events: UsageEvent[]; errors: SourceError[]; notes: string[]; timestamps: Map<number, string> } {
  const text = readFileSync(source.transcript!, 'utf8');
  const rows = new Map<number, UsageEvent>(); const timestamps = new Map<number, string>(); let invalid = false; let missing = false;
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      const row = JSON.parse(line) as Record<string, unknown>;
      if (row.type !== 'PLANNER_RESPONSE') continue;
      const date = typeof row.created_at === 'string' ? new Date(row.created_at) : undefined;
      if (Number.isSafeInteger(row.step_index) && Number(row.step_index) >= 0 && date && Number.isFinite(date.getTime())) timestamps.set(Number(row.step_index), date.toISOString());
      if (![row.input_tokens, row.output_tokens, row.cache_read_tokens, row.cache_write_tokens].some(value => value !== undefined)) { missing = true; continue; }
      const read = (key: string) => {
        const value = row[key] ?? 0;
        if (!Number.isSafeInteger(value) || Number(value) < 0) throw new Error('Invalid token counter'); return Number(value);
      };
      const inputTokens = read('input_tokens'); const outputTokens = read('output_tokens'); const cacheReadTokens = read('cache_read_tokens');
      const cacheWriteTokens = read('cache_write_tokens'); const totalTokens = inputTokens + outputTokens + cacheReadTokens + cacheWriteTokens;
      if (!Number.isSafeInteger(totalTokens) || !Number.isSafeInteger(row.step_index) || Number(row.step_index) < 0 || typeof row.created_at !== 'string') throw new Error('Invalid Antigravity transcript');
      if (!date || !Number.isFinite(date.getTime())) throw new Error('Invalid timestamp');
      const index = Number(row.step_index);
      rows.set(index, { sessionId: source.id, key: `jsonl:${index}`, timestamp: date.toISOString(),
        model: typeof row.model_id === 'string' ? row.model_id : typeof row.model === 'string' ? row.model : 'unknown',
        project, stepIndices: [index], sourceFormat: 'jsonl', identities: [], mirrorIdentities: [], inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, totalTokens });
    } catch { invalid = true; }
  }
  return { events: [...rows.values()], timestamps, errors: [
    ...(invalid ? [issue('Some Antigravity transcript records are malformed or incomplete and were excluded.')] : []),
  ], notes: [
    ...(missing ? ['Some Antigravity model responses have no recorded token usage; coverage is incomplete.'] : []),
  ] };
}
function deduplicate(events: UsageEvent[]): UsageEvent[] {
  const result: UsageEvent[] = []; const ids = new Map<string, number>(); const slots = new Map<string, number>(); const databaseSteps = new Set<string>();
  const priority = { generation: 0, step: 1, jsonl: 2 };
  for (const event of events.sort((a, b) => priority[a.sourceFormat] - priority[b.sourceFormat])) {
    const prefix = `${event.sessionId}:`; const slot = prefix + event.key;
    if (event.sourceFormat === 'jsonl' && event.stepIndices.some(index => databaseSteps.has(prefix + index))) continue;
    const strong = event.identities.map(id => prefix + id);
    if (event.sourceFormat !== 'jsonl') for (const step of event.stepIndices) databaseSteps.add(prefix + step);
    const byIdentity = strong.map(id => ids.get(id)).find((value): value is number => value !== undefined);
    const bySlot = slots.get(slot);
    const slotCompatible = bySlot !== undefined && (!strong.length || !result[bySlot].identities.length || strong.some(id => result[bySlot].identities.some(previous => prefix + previous === id)));
    const existing = byIdentity ?? (slotCompatible ? bySlot : undefined);
    if (existing !== undefined) {
      for (const id of strong) ids.set(id, existing);
      // SQLite identity is authoritative; migration copies can fill missing metadata.
      if (result[existing].project === 'unknown' && event.project !== 'unknown') result[existing] = { ...result[existing], project: event.project };
      continue;
    }
    const index = result.length; result.push(event); slots.set(slot, index); for (const id of strong) ids.set(id, index);
  }
  return result.sort((a, b) => a.timestamp.localeCompare(b.timestamp));
}
function retainFailedRecords(previous: UsageEvent[], current: UsageEvent[]): UsageEvent[] {
  // A partial parse cannot prove that a previously valid record was deleted.
  // Replace decoded slots, retaining missing slots until a complete read succeeds.
  return [...new Map([...previous, ...current].map(event => [event.key, event])).values()];
}
export function parseAntigravityUsage(options?: { force?: boolean }): { events: UsageEvent[]; sourceErrors: SourceError[]; coverageNotes: string[]; coverage: { sessions: number; sqliteSessions: number; legacySessions: number; meteredSessions: number } } {
  if (options?.force) clearAntigravityCache();
  const scan = scanAntigravitySources(); const errors = [...scan.errors]; const notes: string[] = []; const collected: UsageEvent[] = []; const active = new Set<string>();
  const projects = new Map<string, Map<string, string>>();
  for (const source of scan.sources) {
    const key = `${source.root}:${source.id}`; active.add(key);
    const summary = join(source.root, 'conversation_summaries.db');
    try {
      const fingerprint = antigravityFingerprint([source.database, source.database && `${source.database}-wal`, source.transcript, summary, `${summary}-wal`]);
      const previous = snapshots.get(key);
      if (previous?.fingerprint === fingerprint) { collected.push(...previous.events); errors.push(...previous.errors); notes.push(...previous.notes); continue; }
      let project = 'unknown'; const nextErrors: SourceError[] = []; const nextNotes: string[] = [];
      if (!projects.has(source.root)) {
        try { projects.set(source.root, readProjects(source.root)); }
        catch { projects.set(source.root, new Map()); nextErrors.push(issue('Antigravity project metadata could not be read; projects may be unassigned.')); }
      }
      project = projects.get(source.root)?.get(source.id) ?? 'unknown';
      let events: UsageEvent[] = [];
      let transcript: ReturnType<typeof transcriptEvents> | undefined;
      if (source.transcript) {
        try { transcript = transcriptEvents(source, project); }
        catch { nextErrors.push(issue('An Antigravity transcript could not be read; showing any last successful usage snapshot.')); }
      }
      if (source.database) {
        try {
          const parsed = databaseEvents(source, project, transcript?.timestamps ?? new Map());
          events.push(...(parsed.errors.length ? retainFailedRecords(previous?.events.filter(event => event.sourceFormat !== 'jsonl') ?? [], parsed.events) : parsed.events));
          nextErrors.push(...parsed.errors); nextNotes.push(...parsed.notes);
        }
        catch {
          events.push(...(previous?.events.filter(event => event.sourceFormat !== 'jsonl') ?? []));
          nextErrors.push(issue(previous ? 'An Antigravity database could not be read; showing its last successful usage snapshot.' : 'An Antigravity database could not be read; coverage is incomplete.'));
        }
      }
      if (source.transcript) {
        if (transcript) {
          const fallbackEvents = transcript.events.map(event => event.model === 'unknown' ? { ...event, model: events[0]?.model ?? 'unknown' } : event);
          events.push(...(transcript.errors.length ? retainFailedRecords(previous?.events.filter(event => event.sourceFormat === 'jsonl') ?? [], fallbackEvents) : fallbackEvents));
          nextErrors.push(...transcript.errors); nextNotes.push(...transcript.notes);
        } else events.push(...(previous?.events.filter(event => event.sourceFormat === 'jsonl') ?? []));
      }
      // Failed reads are deliberately not cached as successful revisions. Notes do not block caching.
      snapshots.set(key, { fingerprint: nextErrors.length ? undefined : fingerprint, events, errors: nextErrors, notes: nextNotes, root: source.root, discoveryRoot: source.discoveryRoot });
      collected.push(...events); errors.push(...nextErrors); notes.push(...nextNotes);
    } catch {
      const previous = snapshots.get(key); if (previous) collected.push(...previous.events);
      errors.push(issue('Antigravity source metadata could not be read; showing any last successful usage snapshot.'));
    }
  }
  for (const [key, previous] of snapshots) if (!active.has(key)) {
    const unreadable = scan.failedRoots.some(parent => [previous.root, previous.discoveryRoot].some(root => {
      if (!root) return false;
      const path = relative(parent, root);
      return path === '' || (!isAbsolute(path) && path !== '..' && !path.startsWith(`..${sep}`));
    }));
    if (unreadable) collected.push(...previous.events);
    else snapshots.delete(key);
  }
  const sessionIds = new Set(scan.sources.map(source => source.id));
  const sqliteIds = new Set(scan.sources.filter(source => source.database).map(source => source.id));
  const readable = new Set(scan.sources.filter(source => source.database || source.transcript).map(source => source.id));
  const legacyIds = new Set(scan.sources.filter(source => source.legacy && !readable.has(source.id)).map(source => source.id));
  if (legacyIds.size) notes.push(`${legacyIds.size} legacy Antigravity .pb conversation(s) cannot be read offline; historical token coverage is incomplete.`);
  const events = deduplicate(collected);
  return { events, sourceErrors: [...new Map(errors.map(error => [error.message, error])).values()], coverageNotes: [...new Set(notes)],
    coverage: { sessions: sessionIds.size, sqliteSessions: sqliteIds.size, legacySessions: legacyIds.size, meteredSessions: new Set(events.filter(event => event.totalTokens > 0).map(event => event.sessionId)).size } };
}

interface PricedEvent extends UsageEvent { cost: number; costAvailable: boolean }
interface Acc { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number; totalTokens: number; cost: number; costAvailable: boolean; entries: number }
interface Bucket { acc: Acc; models: Map<string, Acc> }
function empty(): Acc { return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, totalTokens: 0, cost: 0, costAvailable: true, entries: 0 }; }
function price(events: UsageEvent[]): PricedEvent[] {
  return events.map(event => ({ ...event,
    cost: modelCostWithFallback(event.model, event.inputTokens, event.outputTokens, event.cacheReadTokens, event.cacheWriteTokens, event.timestamp),
    costAvailable: modelCost(event.model, event.inputTokens, event.outputTokens, event.cacheReadTokens, event.cacheWriteTokens, event.timestamp) !== undefined,
  }));
}
function add(acc: Acc, event: PricedEvent): void {
  for (const key of ['inputTokens', 'outputTokens', 'cacheReadTokens', 'cacheWriteTokens', 'totalTokens', 'cost'] as const) acc[key] += event[key];
  acc.costAvailable &&= event.costAvailable; acc.entries++;
}
const formatters = new Map<string, Intl.DateTimeFormat>();
function dateKey(timestamp: string, timezone: string): string {
  let formatter = formatters.get(timezone);
  if (!formatter) { formatter = new Intl.DateTimeFormat('en-CA', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }); formatters.set(timezone, formatter); }
  const parts = formatter.formatToParts(new Date(timestamp)); const value = (name: string) => parts.find(part => part.type === name)!.value;
  return `${value('year')}-${value('month')}-${value('day')} ${value('hour')}:${value('minute')}`;
}
function group(events: PricedEvent[], key: (event: PricedEvent) => string): Map<string, Bucket> {
  const buckets = new Map<string, Bucket>();
  for (const event of events) {
    const name = key(event); let bucket = buckets.get(name);
    if (!bucket) { bucket = { acc: empty(), models: new Map() }; buckets.set(name, bucket); }
    add(bucket.acc, event); let model = bucket.models.get(event.model);
    if (!model) { model = empty(); bucket.models.set(event.model, model); } add(model, event);
  }
  return buckets;
}
function dailyRows(events: PricedEvent[], timezone: string): DailyEntry[] {
  return [...group(events, event => dateKey(event.timestamp, timezone).slice(0, 10))].sort(([a], [b]) => a.localeCompare(b)).map(([date, bucket]) => {
    const acc = bucket.acc;
    const modelBreakdowns: ModelBreakdown[] = [...bucket.models].map(([modelName, model]) => ({ modelName, inputTokens: model.inputTokens, outputTokens: model.outputTokens,
      cacheCreationTokens: model.cacheWriteTokens, cacheReadTokens: model.cacheReadTokens, totalTokens: model.totalTokens, cost: model.cost, costAvailable: model.costAvailable, estimatedTokens: 0 }));
    return { date, inputTokens: acc.inputTokens, outputTokens: acc.outputTokens, cacheCreationTokens: acc.cacheWriteTokens, cacheReadTokens: acc.cacheReadTokens,
      totalTokens: acc.totalTokens, totalCost: acc.cost, costAvailable: acc.costAvailable, estimatedTokens: 0, modelsUsed: [...bucket.models.keys()], modelBreakdowns };
  });
}
export function getDailyResponse(options?: { timezone?: string; force?: boolean }): DailyResponse {
  const parsed = parseAntigravityUsage(options); const events = price(parsed.events); const totals = empty(); for (const event of events) add(totals, event);
  return { daily: dailyRows(events, options?.timezone ?? DEFAULT_TZ), totals: { inputTokens: totals.inputTokens, outputTokens: totals.outputTokens,
    cacheCreationTokens: totals.cacheWriteTokens, cacheReadTokens: totals.cacheReadTokens, totalTokens: totals.totalTokens, totalCost: totals.cost, costAvailable: totals.costAvailable, estimatedTokens: 0 },
    ...diagnostics(parsed) };
}
export function getProjectsResponse(options?: { timezone?: string; force?: boolean }): ProjectsResponse {
  const parsed = parseAntigravityUsage(options); const events = price(parsed.events); const projects: Record<string, DailyEntry[]> = {};
  for (const project of new Set(events.map(event => event.project))) projects[project] = dailyRows(events.filter(event => event.project === project), options?.timezone ?? DEFAULT_TZ);
  return { projects, ...diagnostics(parsed) };
}
export function getBlocksResponse(options?: { project?: string | null; timezone?: string; granularity?: BlockGranularity; force?: boolean }): BlocksResponse {
  const parsed = parseAntigravityUsage(options); const timezone = options?.timezone ?? DEFAULT_TZ; const granularity = options?.granularity ?? 'hour'; const minutes = MINUTES[granularity];
  const events = price(parsed.events).filter(event => (!options?.project || event.project === options.project) && (granularity !== '1m' || Date.parse(event.timestamp) >= Date.now() - 15 * 60_000));
  return { blocks: [...group(events, event => {
    const key = dateKey(event.timestamp, timezone); return key.slice(0, 14) + String(Math.floor(Number(key.slice(14)) / minutes) * minutes).padStart(2, '0');
  })].sort(([a], [b]) => a.localeCompare(b)).map(([key, { acc, models }]) => ({
    id: `antigravity-${granularity}-${key}`, startTime: key.replace(' ', 'T') + ':00',
    endTime: key.slice(0, 14).replace(' ', 'T') + String(Number(key.slice(14)) + minutes - 1).padStart(2, '0') + ':59',
    actualEndTime: null, isActive: false, isGap: false, entries: acc.entries, tokenCounts: { inputTokens: acc.inputTokens, outputTokens: acc.outputTokens,
      cacheCreationInputTokens: acc.cacheWriteTokens, cacheReadInputTokens: acc.cacheReadTokens }, totalTokens: acc.totalTokens, costUSD: acc.cost, costAvailable: acc.costAvailable, models: [...models.keys()],
  })), ...diagnostics(parsed) };
}
function diagnostics(parsed: { sourceErrors: SourceError[]; coverageNotes: string[] }): SourceDiagnostics {
  return { ...(parsed.sourceErrors.length ? { sourceErrors: parsed.sourceErrors } : {}), ...(parsed.coverageNotes.length ? { coverageNotes: parsed.coverageNotes } : {}) };
}
