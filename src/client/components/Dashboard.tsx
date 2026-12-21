import { useState, useMemo, useCallback, useEffect, useRef } from 'react';
import type { ReactElement } from 'react';
import {
  BarChart, Bar, Cell, LineChart, Line,
  ComposedChart, AreaChart, Area, PieChart, Pie,
  XAxis, YAxis, CartesianGrid, Tooltip, ResponsiveContainer, Legend,
} from 'recharts';
import { fetchDaily, fetchProjects, fetchBlocks, fetchAgents, fetchAnalytics } from '../api/client.js';
import type { AgentsResponse } from '../api/client.js';
import { useCcusageData } from '../hooks/useCcusageData.js';
import { useLocalStorageState } from '../hooks/useLocalStorageState.js';
import { formatDate, formatTokens, formatPercent, formatProjectName } from '../utils/formatters.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { DismissibleNotice } from './DismissibleNotice.js';
import { useCurrency } from '../hooks/useCurrency.js';
import { cacheHitRate as calculateCacheHitRate } from '../utils/cacheCalculations.js';
import { mergeProjectEntries, modelTokenMode, modelBreakdownTokens } from '../utils/modelAggregation.js';

import { getPricing, PRICING_SOURCE } from '../../shared/modelPricing.js';
import { sshProjectPrefix } from '../../shared/projectNames.js';
import { shortModelName } from '../utils/modelNames.js';
import { AnalyticsSection } from './AnalyticsSection.js';
import { CodexDataSourcesSettings } from './CodexDataSourcesSettings.js';
import { AGENT_LABELS } from '../utils/agentAggregation.js';
import { SessionAnalyticsSection } from './SessionAnalyticsSection.js';
import type { DailyEntry, MetricMode, ModelBreakdown } from '../../shared/types.js';

const C = ['#4f46e5', '#10b981', '#f59e0b', '#ec4899', '#0ea5e9', '#8b5cf6', '#ef4444', '#14b8a6'];

const TIME_RANGES = [
  { key: 'today', days: 1 },
  { key: '7d', days: 7 },
  { key: '30d', days: 30 },
  { key: '60d', days: 60 },
  { key: 'all', days: 0 },
] as const;

type AgentId = 'all' | 'claude' | 'codex' | 'openclaw' | 'opencode' | 'pi' | 'deepseek' | 'antigravity';

function breakdownPricing(model: ModelBreakdown) {
  return getPricing(model.modelName) ?? (model.modelName === 'deepseek-flash' ? getPricing('deepseek-v4.1-flash') : undefined);
}

type TimeRangeKey = typeof TIME_RANGES[number]['key'];

/* ---- Shared UI primitives ---- */

function InsightCard({ label, title, detail, badge }: { label: string; title: string; detail: string; badge?: string }) {
  return (
    <div className="flex flex-col justify-between rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(120,113,108,0.06)] transition-shadow duration-200 hover:shadow-[0_4px_12px_rgba(120,113,108,0.09)]">
      <div className="mb-3 flex items-start justify-between gap-3">
        <p className="text-[12px] font-medium text-stone-400">{label}</p>
        {badge ? <span className="rounded-md bg-indigo-50 px-2 py-0.5 text-[10px] font-semibold tracking-wide text-indigo-600">{badge}</span> : null}
      </div>
      <div>
        <p className="text-2xl font-extrabold tracking-tight text-stone-900">{title}</p>
        <p className="mt-1.5 text-[13px] font-medium leading-relaxed text-stone-500">{detail}</p>
      </div>
    </div>
  );
}

function KPICard({ label, value, sub, insight, accent }: { label: string; value: string; sub?: string; insight?: string; accent?: boolean }) {
  return (
    <div className="flex flex-col gap-1 p-5 rounded-2xl bg-white shadow-[0_1px_3px_rgba(120,113,108,0.06)] transition-shadow duration-200 hover:shadow-[0_4px_12px_rgba(120,113,108,0.09)]">
      <span className="text-[12px] font-medium text-stone-400">{label}</span>
      <span className={`text-3xl font-extrabold tracking-tighter font-mono mt-1 ${accent ? 'text-indigo-600' : 'text-stone-900'}`}>{value}</span>
      {sub && <span className="text-xs font-medium text-stone-400 mt-0.5">{sub}</span>}
      {insight && <div className="mt-2.5 pt-2.5 border-t border-stone-100 text-[12px] font-medium text-stone-500 leading-relaxed">{insight}</div>}
    </div>
  );
}

function Panel({ title, subtitle, children, className = '' }: { title: string; subtitle?: string; children: React.ReactNode; className?: string }) {
  return (
    <div className={`flex flex-col rounded-2xl bg-white p-5 shadow-[0_1px_3px_rgba(120,113,108,0.06)] ${className}`}>
      <div className="mb-5">
        <h3 className="text-[15px] font-semibold text-stone-900 tracking-tight">{title}</h3>
        {subtitle && <p className="text-[13px] font-medium text-stone-400 mt-1">{subtitle}</p>}
      </div>
      <div className="flex-1 min-h-0">
        {children}
      </div>
    </div>
  );
}

function TooltipBox({ active, payload, label, fmt = formatTokens }: { active?: boolean; payload?: Array<{ name: string; value: number; color: string }>; label?: string; fmt?: (v: number) => string }) {
  if (!active || !payload?.length) return null;
  return (
    <div className="bg-white rounded-xl px-3.5 py-3 shadow-[0_8px_30px_rgba(120,113,108,0.12)] text-[11px] border border-stone-200/40">
      {label && <div className="text-stone-400 mb-1.5 font-medium">{label}</div>}
      {payload.map((p, i) => (
        <div key={i} className="flex items-center justify-between gap-5">
          <span className="flex items-center gap-1.5"><span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: p.color }} />{p.name}</span>
          <span className="font-mono text-stone-700">{fmt(p.value)}</span>
        </div>
      ))}
    </div>
  );
}

function FilterTab({ options, value, onChange }: { options: readonly { key: string; label: string }[]; value: string; onChange: (v: string) => void }) {
  return (
    <div className="flex items-center gap-0.5 p-0.5 bg-stone-100 rounded-lg">
      {options.map(o => (
        <button key={o.key} onClick={() => onChange(o.key)}
          className={`px-3 py-1.5 rounded-md text-[11px] font-semibold tracking-wide transition-all duration-200 ${value === o.key ? 'bg-stone-800 text-white shadow-sm' : 'text-stone-500 hover:text-stone-800 hover:bg-stone-50'}`}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

function ProjectSelect({ projects, value, onChange }: { projects: string[]; value: string; onChange: (v: string) => void }) {
  const { t } = useI18n();
  return (
    <select value={value} onChange={e => onChange(e.target.value)}
      className="bg-white border border-stone-200 rounded-lg px-3 py-1.5 text-[12px] font-semibold text-stone-800 outline-none focus:ring-2 focus:ring-indigo-500/20 focus:border-indigo-500 max-w-[220px]">
      <option value="">{t('nav.allProjects')}</option>
      {projects.map(p => <option key={p} value={p}>{formatProjectName(p, projects)}</option>)}
    </select>
  );
}

/* ---- Aggregation helpers ---- */

function filterByTime<T extends { date?: string; startTime?: string }>(data: T[], rangeKey: TimeRangeKey): T[] {
  if (rangeKey === 'all') return data;
  if (rangeKey === 'today') {
    const now = new Date();
    const todayStr = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    return data.filter(d => {
      const field = d.date || d.startTime || '';
      const dt = new Date(field);
      const fieldStr = dt.getFullYear() + '-' + String(dt.getMonth() + 1).padStart(2, '0') + '-' + String(dt.getDate()).padStart(2, '0');
      return fieldStr === todayStr;
    });
  }
  const range = TIME_RANGES.find(t => t.key === rangeKey);
  const days = range ? range.days : 30;
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - days);
  return data.filter(d => {
    const field = d.date || d.startTime || '';
    return new Date(field) >= cutoff;
  });
}

function filterProjectDaily(projects: Record<string, DailyEntry[]>, project: string, range: TimeRangeKey): DailyEntry[] {
  if (project) return filterByTime(projects[project] || [], range);
  return mergeProjectEntries(Object.values(projects).flatMap((entries) => filterByTime(entries, range)));
}


/* ---- Main Dashboard ---- */

const WEEKDAY_KEYS = ['common.weekday.sun', 'common.weekday.mon', 'common.weekday.tue', 'common.weekday.wed', 'common.weekday.thu', 'common.weekday.fri', 'common.weekday.sat'] as const;

export function Dashboard() {
  const { t, locale, language, setLanguage } = useI18n();
  const [agentsInfo, setAgentsInfo] = useState<AgentsResponse | null>(null);
  const [agentsLoading, setAgentsLoading] = useState(true);

  const [agent, setAgent] = useLocalStorageState<AgentId>('dashboard_agent', 'claude');
  const hasNoAnalytics = agent === 'codex' || agent === 'antigravity';

  const [timeRange, setTimeRange] = useLocalStorageState<TimeRangeKey>('dashboard_timeRange', '30d');
  const [project, setProject] = useLocalStorageState('dashboard_project', '');
  const [showPricing, setShowPricing] = useState(false);
  const [showDataSourceSettings, setShowDataSourceSettings] = useState(() => window.location.hash === '#ssh-devices');
  useEffect(() => {
    const openDevices = () => {
      if (window.location.hash === '#ssh-devices') setShowDataSourceSettings(true);
    };
    window.addEventListener('hashchange', openDevices);
    return () => window.removeEventListener('hashchange', openDevices);
  }, []);
  const [agentMenuOpen, setAgentMenuOpen] = useState(false);
  const [agentMenuFocus, setAgentMenuFocus] = useState(0);
  const [sessionRefreshVersion, setSessionRefreshVersion] = useState(0);
  const agentMenuRef = useRef<HTMLDivElement>(null);
  const agentTriggerRef = useRef<HTMLButtonElement>(null);
  const agentOptionRefs = useRef<Array<HTMLButtonElement | null>>([]);

  // Close pricing popup on outside click
  useEffect(() => {
    if (!showPricing) return;
    const close = () => setShowPricing(false);
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [showPricing]);

  const refreshAgents = useCallback(() => {
    return fetchAgents()
      .then((info) => {
        setAgentsInfo(info);
        // Fallback stored agent if unavailable
        if (agent !== 'all' && info.available.length > 0 && !info.available.includes(agent)) {
          setAgent(info.default as AgentId);
        }
      })
      .catch(() => {})
      .finally(() => setAgentsLoading(false));
  }, [agent, setAgent]);

  useEffect(() => {
    if (!agentMenuOpen) return;
    const closeOnOutside = (event: MouseEvent) => {
      if (!agentMenuRef.current?.contains(event.target as Node)) setAgentMenuOpen(false);
    };
    document.addEventListener('mousedown', closeOnOutside);
    return () => document.removeEventListener('mousedown', closeOnOutside);
  }, [agentMenuOpen]);

  // Detect available agents on mount and after settings changes.
  useEffect(() => {
    void refreshAgents();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const showAgentSwitcher = (agentsInfo?.available.length ?? 0) > 0;

  const dailyData = useCcusageData(useCallback((refresh = false) => fetchDaily(agent, refresh), [agent]));
  const projectsData = useCcusageData(useCallback((refresh = false) => fetchProjects(agent, refresh), [agent]));
  const blocksData = useCcusageData(useCallback((refresh = false) => fetchBlocks(agent, project, refresh), [agent, project]));
  const analyticsData = useCcusageData(useCallback((refresh = false) => fetchAnalytics(agent, project, refresh), [agent, project]));

  // 手动刷新所有数据源
  const handleRefreshAll = useCallback(() => {
    dailyData.refetch();
    projectsData.refetch();
    blocksData.refetch();
    analyticsData.refetch();
    setSessionRefreshVersion(version => version + 1);
  }, [dailyData.refetch, projectsData.refetch, blocksData.refetch, analyticsData.refetch]);

  const handleSettingsSaved = useCallback(() => {
    void refreshAgents();
    handleRefreshAll();
  }, [handleRefreshAll, refreshAgents]);

  // 格式化上次更新时间（HH:mm:ss）
  const lastUpdatedStr = dailyData.lastUpdated
    ? dailyData.lastUpdated.toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit', second: '2-digit' })
    : null;
  const [selectedMetric, setMetric] = useLocalStorageState<MetricMode>('dashboard_metric', 'tokens');
  const metric = agent === 'antigravity' && selectedMetric === 'sessions' ? 'tokens' : selectedMetric;
  const { formatCost, currency, setCurrency, exchangeRate, pricingRevision } = useCurrency();

  const handleAgentChange = (a: AgentId) => {
    setAgent(a);
    setProject('');
    setAgentMenuOpen(false);
    setSessionRefreshVersion(version => version + 1);
  };

  // Progressive loading: only wait for daily data to show the page shell
  const coreLoading = dailyData.loading && !dailyData.data;
  const coreError = dailyData.error && !dailyData.data;
  const isTokens = metric === 'tokens';
  const dataKey = isTokens ? 'tokens' : 'cost';

  const projectList = useMemo(() => Object.keys(projectsData.data?.projects || {}).sort(), [projectsData.data]);

  // Pausing or removing a device can invalidate a saved project filter.
  useEffect(() => {
    if (project && projectsData.data && !projectsData.data.sourceErrors?.length && !projectList.includes(project)) {
      setProject('');
    }
  }, [project, projectsData.data, projectList, setProject]);

  // Filtered daily data: dailyData is canonical for all-project totals.
  // projectsData can be stale independently because the daemon caches each route
  // separately; only use it when the user explicitly selects a project.
  const filteredDaily = useMemo(() => {
    if (project && projectsData.data) {
      return filterProjectDaily(projectsData.data.projects, project, timeRange);
    }
    if (dailyData.data) {
      return filterByTime(dailyData.data.daily, timeRange);
    }
    // Fallback while dailyData is loading: use projectsData if available.
    if (projectsData.data) {
      return filterProjectDaily(projectsData.data.projects, project, timeRange);
    }
    return [];
  }, [projectsData.data, dailyData.data, project, timeRange]);

  const isToday = timeRange === 'today';

  // Hourly model trend data (for today view, built from session blocks)
  const hourlyModelTrendData = useMemo(() => {
    if (!isToday || !blocksData.data) return [];
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const currentHour = now.getHours();
    const buckets: Record<number, Record<string, number>> = {};
    for (let h = 0; h <= currentHour; h++) buckets[h] = {};

    for (const block of blocksData.data.blocks) {
      if (block.isGap) continue;
      const start = new Date(block.startTime);
      const startStr = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
      if (startStr !== todayStr) continue;
      const hour = start.getHours();
      if (hour > currentHour) continue;
      const value = isTokens ? block.totalTokens : block.costUSD;
      const names = block.models.map(shortModelName);
      if (names.length === 0) {
        buckets[hour]['Other'] = (buckets[hour]['Other'] || 0) + value;
      } else {
        const perModel = value / names.length;
        for (const name of names) {
          buckets[hour][name] = (buckets[hour][name] || 0) + perModel;
        }
      }
    }
    return Object.entries(buckets)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([h, models]) => ({ hour: `${h.padStart(2, '0')}:00`, ...models }));
  }, [isToday, blocksData.data, isTokens]);

  // Hourly cache trend data (for today view)
  const hourlyCacheTrendData = useMemo(() => {
    if (!isToday || !blocksData.data) return [];
    const now = new Date();
    const todayStr = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
    const currentHour = now.getHours();
    const buckets: Record<number, { cacheRead: number; input: number }> = {};
    for (let h = 0; h <= currentHour; h++) buckets[h] = { cacheRead: 0, input: 0 };

    for (const block of blocksData.data.blocks) {
      if (block.isGap) continue;
      const start = new Date(block.startTime);
      const startStr = `${start.getFullYear()}-${String(start.getMonth() + 1).padStart(2, '0')}-${String(start.getDate()).padStart(2, '0')}`;
      if (startStr !== todayStr) continue;
      const hour = start.getHours();
      if (hour > currentHour) continue;
      buckets[hour].cacheRead += block.tokenCounts.cacheReadInputTokens;
      buckets[hour].input += block.tokenCounts.inputTokens;
    }
    return Object.entries(buckets)
      .sort(([a], [b]) => Number(a) - Number(b))
      .map(([h, d]) => ({
        hour: `${h.padStart(2, '0')}:00`,
        cacheRead: d.cacheRead,
        input: d.input,
        hitRate: calculateCacheHitRate(d.cacheRead, d.input),
      }));
  }, [isToday, blocksData.data]);

  // Hourly model aggregation for bar definitions (today view)
  const hourlyModelAgg = useMemo(() => {
    if (!isToday) return [];
    const map: Record<string, number> = {};
    for (const entry of hourlyModelTrendData) {
      for (const [key, val] of Object.entries(entry)) {
        if (key === 'hour') continue;
        map[key] = (map[key] || 0) + Number(val);
      }
    }
    return Object.entries(map)
      .map(([name, tokens]) => ({ name, tokens }))
      .sort((a, b) => b.tokens - a.tokens);
  }, [isToday, hourlyModelTrendData]);

  // Totals from filtered data
  const totals = useMemo(() => {
    return filteredDaily.reduce((acc, d) => ({
      inputTokens: acc.inputTokens + d.inputTokens,
      outputTokens: acc.outputTokens + d.outputTokens,
      cacheCreationTokens: acc.cacheCreationTokens + d.cacheCreationTokens,
      cacheReadTokens: acc.cacheReadTokens + d.cacheReadTokens,
      totalTokens: acc.totalTokens + d.totalTokens,
      totalCost: acc.totalCost + d.totalCost,
      costAvailable: acc.costAvailable && d.costAvailable !== false,
      estimatedTokens: acc.estimatedTokens + d.estimatedTokens,
    }), { inputTokens: 0, outputTokens: 0, cacheCreationTokens: 0, cacheReadTokens: 0, totalTokens: 0, totalCost: 0, costAvailable: true, estimatedTokens: 0 });
  }, [filteredDaily]);

  const sourceErrors = [...(dailyData.data?.sourceErrors ?? []), ...(projectsData.data?.sourceErrors ?? []), ...(blocksData.data?.sourceErrors ?? []), ...(analyticsData.data?.sourceErrors ?? [])].filter((error, index, all) => all.findIndex(other => other.agent === error.agent && other.message === error.message) === index);
  const costsIncomplete = !totals.costAvailable || sourceErrors.length > 0 || filterByTime(blocksData.data?.blocks ?? [], timeRange).some(block => block.costAvailable === false);
  const formatDisplayedCost = (value: number, available = !costsIncomplete) => formatCost(value) + (available ? '' : t('dashboard.partialEstimate'));

  const activeDays = useMemo(() => filteredDaily.filter(d => d.totalTokens > 0).length, [filteredDaily]);
  // Avg daily code changes from analytics
  const avgDailyChanges = useMemo(() => {
    if (!analyticsData.data || analyticsData.data.codeChangeTrend.length === 0) return null;
    const trend = analyticsData.data.codeChangeTrend.filter(day => day.linesAdded + day.linesDeleted > 0);
    if (!trend.length) return null;
    const totalLines = trend.reduce((s, d) => s + d.linesAdded + d.linesDeleted, 0);
    return Math.round(totalLines / trend.length);
  }, [analyticsData.data]);
  const cacheHitRate = calculateCacheHitRate(totals.cacheReadTokens, totals.inputTokens);
  const outputRatio = totals.inputTokens > 0 ? (totals.outputTokens / totals.inputTokens) * 100 : 0;

  // Cache Savings Data
  const cacheSavings = useMemo(() => {
    return {
      tokensSaved: totals.cacheReadTokens,
      costSaved: filteredDaily.reduce((sum, day) => sum + day.modelBreakdowns.reduce((value, model) => {
        const pricing = breakdownPricing(model);
        return value + (pricing?.cacheRead !== undefined ? model.cacheReadTokens * (pricing.input - pricing.cacheRead) / 1_000_000 : 0);
      }, 0), 0),
      hitRate: cacheHitRate
    };
  }, [filteredDaily, totals.cacheReadTokens, cacheHitRate, exchangeRate, pricingRevision]);

  // Model aggregation
  const modelAgg = useMemo(() => {
    const map: Record<string, { tokens: number; cost: number; input: number; output: number; cacheRead: number; costAvailable: boolean }> = {};
    for (const d of filteredDaily) {
      const tokenMode = modelTokenMode(d);
      for (const b of d.modelBreakdowns) {
        const name = shortModelName(b.modelName);
        if (!map[name]) map[name] = { tokens: 0, cost: 0, input: 0, output: 0, cacheRead: 0, costAvailable: true };
        map[name].tokens += modelBreakdownTokens(b, tokenMode);
        map[name].cost += b.cost;
        map[name].costAvailable &&= b.costAvailable !== false;
        map[name].input += b.inputTokens;
        map[name].output += b.outputTokens;
        map[name].cacheRead += b.cacheReadTokens;
      }
    }
    return Object.entries(map).map(([name, d]) => ({ name, ...d })).sort((a, b) => b.tokens - a.tokens);
  }, [filteredDaily]);

  // Model trend data (per model per day)
  const modelTrendData = useMemo(() => {
    return filteredDaily.map(d => {
      const entry: Record<string, string | number> = { date: formatDate(d.date, locale) };
      const tokenMode = modelTokenMode(d);
      for (const b of d.modelBreakdowns) {
        const name = shortModelName(b.modelName);
        entry[name] = (entry[name] as number || 0) + (isTokens ? modelBreakdownTokens(b, tokenMode) : b.cost);
      }
      return entry;
    });
  }, [filteredDaily, isTokens]);

  // Project pie data
  const projectPieData = useMemo(() => {
    if (!projectsData.data) return [];
    return Object.entries(projectsData.data.projects)
      .map(([path, entries]) => {
        const filtered = filterByTime(entries, timeRange);
        return {
          name: formatProjectName(path, projectList),
          full: path,
          tokens: filtered.reduce((s, e) => s + e.totalTokens, 0),
          cost: filtered.reduce((s, e) => s + e.totalCost, 0),
          costAvailable: filtered.every(entry => entry.costAvailable !== false),
        };
      })
      .filter(d => d.tokens > 0)
      .sort((a, b) => b.tokens - a.tokens);
  }, [projectsData.data, timeRange, locale]);

  // Project totals already reflect the selected period and cross-device
  // deduplication. Settings shows each host's independent lifetime count.
  const deviceUsage = useMemo(() => {
    const hosts = projectsData.data?.sshHosts;
    if (!hosts?.length || project) return [];
    const usage = new Map(['', ...hosts].map(host => [host, { host, tokens: 0, cost: 0 }]));
    for (const row of projectPieData) {
      const host = hosts.find(name => row.full.startsWith(sshProjectPrefix(name))) ?? '';
      const device = usage.get(host)!;
      device.tokens += row.tokens;
      device.cost += row.cost;
    }
    return Array.from(usage.values());
  }, [projectsData.data, projectPieData, project]);

  // Cache trend data
  const cacheTrendData = useMemo(() => filteredDaily.map(d => ({
    date: formatDate(d.date, locale),
    cacheRead: d.cacheReadTokens,
    input: d.inputTokens,
    hitRate: calculateCacheHitRate(d.cacheReadTokens, d.inputTokens),
  })), [filteredDaily, locale]);

  // Output/Input trend data (for single project view)
  const outputInputTrend = useMemo(() => {
    return filteredDaily.map(d => ({
      date: formatDate(d.date, locale),
      output: d.outputTokens,
      input: d.inputTokens,
      ratio: d.inputTokens > 0 ? (d.outputTokens / d.inputTokens) * 100 : 0,
    }));
  }, [filteredDaily, locale]);

  // Heatmap Data (24h x 7days) — cutoff at day boundary, today only shows past hours
  const heatmapData = useMemo(() => {
    if (!blocksData.data) return null;

    // Day-level cutoff: 7D = today + past 6 days, 30D = today + past 29 days
    const now = new Date();
    const todayStr = now.getFullYear() + '-' + String(now.getMonth() + 1).padStart(2, '0') + '-' + String(now.getDate()).padStart(2, '0');
    let cutoffDate: Date;
    if (timeRange === 'all') {
      cutoffDate = new Date(0); // include everything
    } else {
      const range = TIME_RANGES.find(t => t.key === timeRange);
      const daysBack = range ? range.days - 1 : 29;
      cutoffDate = new Date(now.getFullYear(), now.getMonth(), now.getDate() - daysBack);
    }

    const filteredBlocks = blocksData.data.blocks.filter(b => new Date(b.startTime) >= cutoffDate);

    // Create 7x24 grid
    const grid: number[][] = Array(7).fill(0).map(() => Array(24).fill(0));
    let maxVal = 0;

    for (const b of filteredBlocks) {
      if (b.isGap) continue;
      const date = new Date(b.startTime);
      const day = date.getDay();
      const hour = date.getHours();

      // For today, skip hours that haven't happened yet
      const blockDate = date.getFullYear() + '-' + String(date.getMonth() + 1).padStart(2, '0') + '-' + String(date.getDate()).padStart(2, '0');
      if (blockDate === todayStr && hour > now.getHours()) continue;

      const val = isTokens ? b.totalTokens : b.costUSD;
      grid[day][hour] += val;
      if (grid[day][hour] > maxVal) maxVal = grid[day][hour];
    }
    return { grid, maxVal };
  }, [blocksData.data, timeRange, isTokens]);


  const AGENT_CONFIG: Record<string, { label: string; activeColor: string; icon: ReactElement }> = {
    claude: {
      label: 'Claude Code',
      activeColor: 'text-indigo-600',
      icon: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M13 10V3L4 14h7v7l9-11h-7z" /></svg>,
    },
    codex: {
      label: 'Codex',
      activeColor: 'text-emerald-600',
      icon: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>,
    },
    openclaw: {
      label: 'OpenClaw',
      activeColor: 'text-orange-600',
      icon: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 6V4m0 2a2 2 0 100 4m0-4a2 2 0 110 4m-6 8a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4m6 6v10m6-2a2 2 0 100-4m0 4a2 2 0 110-4m0 4v2m0-6V4" /></svg>,
    },
    opencode: {
      label: 'OpenCode',
      activeColor: 'text-amber-600',
      icon: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M10 20l4-16m4 4l4 4-4 4M6 16l-4-4 4-4" /></svg>,
    },
    antigravity: {
      label: 'Antigravity',
      activeColor: 'text-sky-600',
      icon: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M12 3L4 20m8-17l8 17M8 13h8" /></svg>,
    },
    deepseek: {
      label: 'DeepSeek Harness',
      activeColor: 'text-blue-600',
      icon: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M3 12c3 0 4-5 9-5s6 5 9 5c-3 0-4 5-9 5s-6-5-9-5zm9-5V4m0 13v3" /></svg>,
    },
    pi: {
      label: 'Pi',
      activeColor: 'text-violet-600',
      icon: <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M9.75 3.104v5.714a2.25 2.25 0 01-.659 1.591L5 14.5M9.75 3.104c-.251.023-.501.05-.75.082m.75-.082a24.301 24.301 0 014.5 0m0 0v5.714c0 .597.237 1.17.659 1.591L19.8 15.3M14.25 3.104c.251.023.501.05.75.082M19.8 15.3l-1.57.393A9.065 9.065 0 0112 15a9.065 9.065 0 00-6.23-.693L5 14.5m14.8.8l1.402 1.402c1.232 1.232.65 3.318-1.067 3.611A48.309 48.309 0 0112 21c-2.773 0-5.491-.235-8.135-.687-1.718-.293-2.3-2.379-1.067-3.61L5 14.5" /></svg>,
    },
  };

  const renderAgentSwitcher = () => {
    const availableAgents = ['all', ...(agentsInfo?.available ?? []).filter(a => a in AGENT_CONFIG)];
    const currentIndex = Math.max(0, availableAgents.indexOf(agent));
    const current = agent === 'all' ? { label: t('nav.allAgents') } : AGENT_CONFIG[agent] || AGENT_CONFIG.claude;
    const selectAt = (index: number) => {
      const next = availableAgents[index];
      if (next) handleAgentChange(next as AgentId);
      agentTriggerRef.current?.focus();
    };
    const onTriggerKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault();
        const index = event.key === 'ArrowDown' ? currentIndex : Math.max(0, currentIndex - 1);
        setAgentMenuFocus(index); setAgentMenuOpen(true);
        window.setTimeout(() => agentOptionRefs.current[index]?.focus(), 0);
      } else if (event.key === 'Escape') setAgentMenuOpen(false);
    };
    return (
      <div ref={agentMenuRef} className="relative">
        <button ref={agentTriggerRef} type="button" aria-haspopup="menu" aria-expanded={agentMenuOpen} onKeyDown={onTriggerKeyDown} onClick={() => { setAgentMenuFocus(currentIndex); setAgentMenuOpen(open => !open); }} className="flex h-8 items-center gap-2 rounded-lg border border-stone-200 bg-white px-3 text-[12px] font-semibold text-stone-700 shadow-sm transition hover:border-stone-300 hover:text-stone-900">
          <i className={`h-1.5 w-1.5 rounded-full ${agent === 'codex' ? 'bg-sky-500' : agent === 'openclaw' ? 'bg-emerald-500' : 'bg-indigo-500'}`} />
          {current.label}<span className="ml-0.5 text-stone-400">⌄</span>
        </button>
        {agentMenuOpen && <div role="menu" aria-label={t('nav.availableAgents')} className="absolute right-0 top-[calc(100%+8px)] z-40 w-[196px] rounded-[10px] border border-stone-200/90 bg-white p-1.5 shadow-[0_12px_28px_rgba(41,37,36,.14)]">
        {availableAgents.map((a) => {
          const cfg = a === 'all' ? { label: t('nav.allAgents') } : AGENT_CONFIG[a]!;
          const isActive = agent === a;
          return (
            <button
              key={a}
              ref={element => { agentOptionRefs.current[availableAgents.indexOf(a)] = element; }}
              role="menuitemradio"
              aria-checked={isActive}
              tabIndex={agentMenuFocus === availableAgents.indexOf(a) ? 0 : -1}
              onKeyDown={event => {
                const index = availableAgents.indexOf(a);
                if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); const next = (index + (event.key === 'ArrowDown' ? 1 : -1) + availableAgents.length) % availableAgents.length; setAgentMenuFocus(next); agentOptionRefs.current[next]?.focus(); }
                else if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); selectAt(index); }
                else if (event.key === 'Escape') { setAgentMenuOpen(false); agentTriggerRef.current?.focus(); }
              }}
              onClick={() => selectAt(availableAgents.indexOf(a))}
              className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[12px] font-semibold transition-colors ${isActive ? 'bg-indigo-50 text-indigo-600' : 'text-stone-600 hover:bg-stone-50 hover:text-stone-800'}`}
            >
              <i className={`h-1.5 w-1.5 rounded-full ${a === 'codex' ? 'bg-sky-500' : a === 'openclaw' ? 'bg-emerald-500' : 'bg-indigo-500'}`} />
              {cfg.label}{isActive && <span className="ml-auto font-mono text-[10px] text-stone-400">{t('nav.active')}</span>}
            </button>
          );
        })}
        </div>}
      </div>
    );
  };

  const renderSettingsButton = () => (
    <button
      type="button"
      onClick={() => setShowDataSourceSettings(true)}
      title={t('nav.settings')}
      className="flex items-center justify-center w-8 h-8 rounded-lg text-stone-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
      aria-label={t('nav.settings')}
    >
      <svg className="w-4 h-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" aria-hidden="true"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="m9.75 3-.5 2a7.2 7.2 0 0 0-1.5.87l-2-.57L3.5 9.2 5 10.65a7.2 7.2 0 0 0 0 1.7L3.5 13.8l2.25 3.9 2-.57a7.2 7.2 0 0 0 1.5.87l.5 2h4.5l.5-2a7.2 7.2 0 0 0 1.5-.87l2 .57 2.25-3.9-1.5-1.45a7.2 7.2 0 0 0 0-1.7l1.5-1.45-2.25-3.9-2 .57A7.2 7.2 0 0 0 14.75 5l-.5-2h-4.5Z" /><circle cx="12" cy="11.5" r="3" strokeWidth={2} /></svg>
    </button>
  );

  const renderSettingsModal = () => (
    <>
    <CodexDataSourcesSettings
      open={showDataSourceSettings}
      onClose={() => {
        setShowDataSourceSettings(false);
        if (window.location.hash === '#ssh-devices') {
          history.replaceState(null, '', location.pathname + location.search);
        }
      }}
      onSaved={handleSettingsSaved}
    />
    </>
  );

  if (coreLoading) {
    return (
      <div className="max-w-[1440px] mx-auto px-6 py-10">
        {renderSettingsModal()}
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6 mb-8">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-3xl font-extrabold tracking-tight text-stone-900">TokenDash</h1>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={handleRefreshAll}
              disabled={dailyData.loading}
              title={t('nav.refreshData')}
              className="flex items-center justify-center w-8 h-8 rounded-lg text-stone-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors disabled:opacity-40"
            >
              <svg className={`w-4 h-4 ${dailyData.loading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            </button>
            {renderSettingsButton()}
            {showAgentSwitcher && renderAgentSwitcher()}
          </div>
        </div>
        <div className="skeleton h-8 w-48 rounded-lg mb-2" />
        <div className="skeleton h-4 w-72 rounded-lg mb-8" />
        <div className="grid grid-cols-3 md:grid-cols-6 gap-3 mb-6">{[...Array(6)].map((_, i) => <div key={i} className="skeleton h-20 rounded-2xl" />)}</div>
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4"><div className="skeleton h-72 rounded-2xl" /><div className="skeleton h-72 rounded-2xl" /></div>
      </div>
    );
  }

  if (coreError) return (
    <div className="max-w-[1440px] mx-auto px-6 py-10">
      {renderSettingsModal()}
      <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6 mb-8">
        <div className="flex flex-col gap-1.5">
          <h1 className="text-3xl font-extrabold tracking-tight text-stone-900">TokenDash</h1>
        </div>
        <div className="flex items-center gap-3">
          <button
            onClick={handleRefreshAll}
            disabled={dailyData.loading}
            title={t('nav.refreshData')}
            className="flex items-center justify-center w-8 h-8 rounded-lg text-stone-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors disabled:opacity-40"
          >
            <svg className={`w-4 h-4 ${dailyData.loading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
            </svg>
          </button>
          {renderSettingsButton()}
          {showAgentSwitcher && renderAgentSwitcher()}
        </div>
      </div>
      <div className="rounded-2xl bg-red-50 border border-red-200/60 p-5"><div className="text-red-600 text-sm font-medium">{dailyData.error}</div></div>
    </div>
  );

  if (!dailyData.data) return null;

  return (
    <div className="max-w-[1440px] mx-auto px-6 py-10">
      {renderSettingsModal()}
      {/* Narrative Header & Filter Bar */}
      <div className="mb-8">
        <div className="flex flex-col md:flex-row items-start md:items-center justify-between gap-6 mb-6">
          <div className="flex flex-col gap-1.5">
            <h1 className="text-3xl font-extrabold tracking-tight text-stone-900">TokenDash</h1>
            <p className="text-[14px] font-medium text-stone-500 leading-relaxed">
              {t('dashboard.tagline')}
            </p>
          </div>
          <div className="flex items-center gap-3">
            {/* 自动刷新状态 + 手动刷新按钮 */}
            <div className="flex items-center gap-2">
              {lastUpdatedStr && (
                <span className="text-[11px] font-medium text-stone-400">{t('dashboard.updatedAt', { time: lastUpdatedStr })}</span>
              )}
              <button
                onClick={handleRefreshAll}
                disabled={dailyData.loading}
                title={t('nav.refreshDataAuto')}
                className="flex items-center justify-center w-8 h-8 rounded-lg text-stone-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors disabled:opacity-40 disabled:cursor-not-allowed"
              >
                <svg className={`w-4 h-4 ${dailyData.loading ? 'animate-spin' : ''}`} fill="none" viewBox="0 0 24 24" stroke="currentColor">
                  <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
                </svg>
              </button>
            </div>
            {renderSettingsButton()}
            {showAgentSwitcher && renderAgentSwitcher()}
          </div>
        </div>

        <div className="flex flex-col gap-4">
          <div className="flex flex-wrap items-center gap-6 p-4 bg-white rounded-2xl border border-stone-200/50 shadow-sm w-fit">
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold text-stone-400 uppercase tracking-wider">{t('nav.timeRange')}</span>
              <FilterTab options={TIME_RANGES.map(range => ({ key: range.key, label: t(`nav.range.${range.key}` as const) }))} value={timeRange} onChange={v => setTimeRange(v as TimeRangeKey)} />
            </div>

            {projectList.length > 0 && (
              <>
                <div className="w-px h-10 bg-stone-200/60 hidden sm:block"></div>
                <div className="flex flex-col gap-2">
                  <span className="text-[11px] font-semibold text-stone-400 uppercase tracking-wider">{t('nav.project')}</span>
                  <ProjectSelect projects={projectList} value={project} onChange={setProject} />
                </div>
              </>
            )}

            <div className="w-px h-10 bg-stone-200/60 hidden sm:block"></div>
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold text-stone-400 uppercase tracking-wider">{t('nav.metric')}</span>
              <div className="flex items-center gap-1.5">
                <FilterTab options={[{ key: 'tokens', label: t('nav.tokens') }, { key: 'usd', label: t('nav.cost') }, ...(agent === 'antigravity' ? [] : [{ key: 'sessions', label: t('nav.sessions') }])]} value={metric} onChange={v => setMetric(v as MetricMode)} />
                {!isTokens && modelAgg.length > 0 && (
                  <div className="relative">
                    <button
                      onClick={e => { e.stopPropagation(); setShowPricing(v => !v); }}
                      className="w-6 h-6 rounded-full flex items-center justify-center text-stone-400 hover:text-indigo-600 hover:bg-indigo-50 transition-colors"
                    >
                      <svg className="w-3.5 h-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
                    </button>
                    {showPricing && (
                      <div className="absolute top-full left-1/2 -translate-x-1/2 mt-2 z-50 w-[320px] bg-white rounded-xl shadow-[0_8px_30px_rgba(120,113,108,0.15)] border border-stone-200/60 p-4">
                        <div className="absolute -top-1.5 left-1/2 -translate-x-1/2 w-3 h-3 bg-white border-l border-t border-stone-200/60 rotate-45" />
                        <div className="flex items-center gap-2 mb-2">
                          <a href={PRICING_SOURCE} target="_blank" rel="noreferrer" className="text-[11px] font-bold text-indigo-600">{t('dashboard.pricingReference')}</a>
                        </div>
                        <div className="text-[10px] font-mono text-stone-400 bg-stone-50 rounded-lg px-2.5 py-1.5 mb-2.5 leading-relaxed">
                          {t('dashboard.pricingFormula')}
                        </div>
                        <div className="text-[10px] text-stone-400 mb-1.5 font-semibold">{t('dashboard.pricingNote')}</div>
                        <div className="space-y-1">
                          {modelAgg.slice(0, 4).map((m, i) => {
                            const rawModel = filteredDaily.flatMap(day => day.modelBreakdowns).find(model => shortModelName(model.modelName) === m.name)?.modelName ?? m.name;
                            const rawBreakdown = filteredDaily.flatMap(day => day.modelBreakdowns).find(model => model.modelName === rawModel);
                            const pricing = rawBreakdown ? breakdownPricing(rawBreakdown) : getPricing(rawModel);
                            return (
                              <div key={m.name} className="flex items-center gap-1.5 text-[10px]">
                                <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: C[i % C.length] }} />
                                <span className="font-semibold text-stone-600 w-20 truncate">{m.name}</span>
                                <span className="text-stone-400 font-mono">{pricing ? t('dashboard.pricingLine', { input: formatCost(pricing.input), cacheRead: pricing.cacheRead === undefined ? t('common.unavailable') : formatCost(pricing.cacheRead), output: formatCost(pricing.output) }) : t('dashboard.priceUnavailable')}</span>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            </div>

            <div className="w-px h-10 bg-stone-200/60 hidden sm:block"></div>
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold text-stone-400 uppercase tracking-wider">{t('nav.currency')}</span>
              <div className="flex items-center gap-1.5">
                <FilterTab options={[{ key: 'USD', label: '$ USD' }, { key: 'CNY', label: '¥ CNY' }]} value={currency} onChange={v => setCurrency(v as 'USD' | 'CNY')} />

              </div>
            </div>

            <div className="w-px h-10 bg-stone-200/60 hidden sm:block"></div>
            <div className="flex flex-col gap-2">
              <span className="text-[11px] font-semibold text-stone-400 uppercase tracking-wider">{t('nav.language')}</span>
              <FilterTab options={[{ key: 'en', label: 'English' }, { key: 'zh-CN', label: '简体中文' }]} value={language} onChange={v => setLanguage(v as 'en' | 'zh-CN')} />
            </div>
          </div>
          {metric === 'sessions' && projectsData.data?.sshHosts?.length ? (
            <p className="text-xs text-stone-500">{t('ssh.sessionsLocal')}</p>
          ) : deviceUsage.length > 0 && (
            <section aria-label={t('ssh.byDevice')} className="flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-stone-500">
              <a href="#ssh-devices" className="font-semibold text-indigo-600 hover:underline">{t('ssh.byDevice')}</a>
              {deviceUsage.map(device => (
                <span key={device.host} className="break-all">
                  {device.host || t('ssh.local')}{' '}
                  <strong className="whitespace-nowrap font-semibold tabular-nums text-stone-800">
                    {isTokens ? t('ssh.tokens', { count: device.tokens.toLocaleString(locale) }) : formatDisplayedCost(device.cost)}
                  </strong>
                </span>
              ))}
            </section>
          )}
        </div>
      </div>

      {dailyData.error && dailyData.data && <DismissibleNotice tone="error" message={t('dashboard.refreshFailed', { error: dailyData.error })} />}
      {sourceErrors.length > 0 && <DismissibleNotice message={t('dashboard.sourcesIncomplete', { errors: sourceErrors.map(error => `${AGENT_LABELS[error.agent] || error.agent}: ${error.message}`).join('; ') })} />}
      {metric === 'sessions' ? (
        <SessionAnalyticsSection key={agent + ":" + project + ":" + timeRange} agent={agent} project={project} range={timeRange} refreshVersion={sessionRefreshVersion} />
      ) : <>
      {/* KPI Row */}
      <div className={`grid grid-cols-2 ${avgDailyChanges === null ? 'md:grid-cols-4' : 'md:grid-cols-5'} gap-4 mb-6`}>
        <KPICard
          label={isTokens ? t('dashboard.totalTokens') : t('dashboard.totalCost')}
          value={isTokens ? formatTokens(totals.totalTokens) : formatDisplayedCost(totals.totalCost)}
          sub={isTokens && totals.estimatedTokens > 0 ? t('dashboard.estimatedSub', { tokens: formatTokens(totals.estimatedTokens) }) : undefined}
          accent
          insight={isTokens
            ? (totals.estimatedTokens > 0
              ? t('dashboard.insightTotalTokensEstimated')
              : t('dashboard.insightTotalTokens'))
            : t('dashboard.insightTotalCost')}
        />
        <KPICard
          label={isTokens ? t('dashboard.dailyAvg') : t('dashboard.dailyAvgCost')}
          value={isTokens ? formatTokens(activeDays > 0 ? totals.totalTokens / activeDays : 0) : formatDisplayedCost(activeDays > 0 ? totals.totalCost / activeDays : 0)}
          sub={t(activeDays === 1 ? 'dashboard.activeDaysOne' : 'dashboard.activeDaysOther', { count: activeDays })}
          insight={isTokens ? t('dashboard.insightDailyVolume') : t('dashboard.insightDailySpend')}
        />
        {avgDailyChanges !== null && <KPICard label={t('dashboard.avgDailyChanges')} value={t('dashboard.linesCount', { count: avgDailyChanges.toLocaleString('en-US') })} insight={t('dashboard.insightAvgDailyChanges')} />}
        <KPICard label={t('dashboard.cacheHit')} value={formatPercent(cacheHitRate)} insight={t('dashboard.insightCacheHit')} />
        <KPICard label={t('dashboard.outputInput')} value={formatPercent(outputRatio)} insight={t('dashboard.insightOutputInput')} />
      </div>

      {/* Model Trend (bar) + Cache Efficiency */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
        <Panel title={t('dashboard.modelTrend')} subtitle={isToday ? t('dashboard.modelTrendHourly') : t('dashboard.modelTrendTop')}>
          <ResponsiveContainer width="100%" height={260}>
            <BarChart data={isToday ? hourlyModelTrendData : modelTrendData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
              <XAxis dataKey={isToday ? "hour" : "date"} tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} />
              <YAxis tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => isTokens ? formatTokens(v) : formatCost(v)} />
              <Tooltip content={<TooltipBox fmt={isTokens ? formatTokens : formatDisplayedCost} />} />
              <Legend wrapperStyle={{ fontSize: 11, paddingTop: 12 }} />
              {(isToday ? hourlyModelAgg : modelAgg).slice(0, 6).map((m, i) => (
                <Bar key={m.name} dataKey={m.name} stackId="1" fill={C[i % C.length]} fillOpacity={0.85} />
              ))}
            </BarChart>
          </ResponsiveContainer>
        </Panel>

        <Panel title={t('dashboard.cacheEfficiency')}>
          <div className="flex items-center gap-6 mb-4 px-4 py-3 bg-emerald-50/50 rounded-xl border border-emerald-100/50">
            <div className="flex flex-col">
              <span className="text-[11px] font-bold text-emerald-600/70 uppercase tracking-wider mb-0.5">{t('dashboard.estCostSaved')}</span>
              <span className="text-2xl font-black text-emerald-600 tracking-tight">{formatDisplayedCost(cacheSavings.costSaved)}</span>
            </div>
            <div className="w-px h-8 bg-emerald-200/50"></div>
            <div className="flex flex-col">
              <span className="text-[11px] font-bold text-emerald-600/70 uppercase tracking-wider mb-0.5">{t('dashboard.tokensSaved')}</span>
              <span className="text-lg font-extrabold text-emerald-700/80 tracking-tight font-mono">{formatTokens(cacheSavings.tokensSaved)}</span>
            </div>
            <div className="w-px h-8 bg-emerald-200/50"></div>
            <div className="flex flex-col">
              <span className="text-[11px] font-bold text-emerald-600/70 uppercase tracking-wider mb-0.5">{t('dashboard.avgHitRate')}</span>
              <span className="text-lg font-extrabold text-emerald-700/80 tracking-tight font-mono">{formatPercent(cacheSavings.hitRate)}</span>
            </div>
          </div>
          <ResponsiveContainer width="100%" height={180}>
            <ComposedChart data={isToday ? hourlyCacheTrendData : cacheTrendData}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
              <XAxis dataKey={isToday ? "hour" : "date"} tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} />
              <YAxis yAxisId="left" tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => formatTokens(v)} />
              <YAxis yAxisId="right" orientation="right" tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => `${v.toFixed(0)}%`} />
              <Tooltip content={<TooltipBox />} />
              <Legend wrapperStyle={{ fontSize: 11, paddingTop: 8 }} />
              <Area yAxisId="left" type="monotone" dataKey="cacheRead" stroke={C[5]} fill={C[5]} fillOpacity={0.08} name={t('dashboard.cacheRead')} strokeWidth={1.5} />
              <Line yAxisId="right" type="monotone" dataKey="hitRate" stroke={C[3]} strokeWidth={2} dot={false} name={t('dashboard.hitRate')} />
            </ComposedChart>
          </ResponsiveContainer>
        </Panel>
      </div>

      {/* Non-critical request warnings */}
      {(projectsData.error || blocksData.error) && (
        <div className="mb-4 rounded-xl bg-amber-50 border border-amber-200/60 px-4 py-2.5 flex items-center gap-2 text-[12px] text-amber-700 font-medium">
          <svg className="w-4 h-4 shrink-0" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" /></svg>
          {projectsData.error && <span>{t('dashboard.projectsUnavailable')}</span>}
          {projectsData.error && blocksData.error && <span className="text-amber-400">·</span>}
          {blocksData.error && <span>{t('dashboard.sessionsUnavailable')}</span>}
        </div>
      )}

      {/* Model Distribution + Project Distribution */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 mb-4">
        <Panel title={t('dashboard.modelDistribution')} subtitle={t('dashboard.rankedByVolume')}>
          <ResponsiveContainer width="100%" height={260}>
            <PieChart margin={{ left: 0, right: 0, top: 0, bottom: 0 }}>
              <Pie
                data={modelAgg.slice(0, 6)}
                dataKey={dataKey}
                nameKey="name"
                cx="50%"
                cy="50%"
                innerRadius={60}
                outerRadius={90}
                paddingAngle={2}
              >
                {modelAgg.slice(0, 6).map((_, index) => (
                  <Cell key={index} fill={C[index % C.length]} fillOpacity={0.85} stroke="transparent" />
                ))}
              </Pie>
              <Tooltip content={<TooltipBox fmt={isTokens ? formatTokens : formatDisplayedCost} />} />
              <Legend layout="vertical" verticalAlign="middle" align="right" wrapperStyle={{ fontSize: 11 }} />
            </PieChart>
          </ResponsiveContainer>
        </Panel>

        {!project ? (
          projectsData.loading && !projectsData.data ? (
            <Panel title={t('dashboard.projectDistribution')}>
              <div className="flex items-center justify-center h-64 text-stone-400 text-[13px]">
                <svg className="animate-spin w-4 h-4 mr-2" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
                {t('dashboard.loadingProjectData')}
              </div>
            </Panel>
          ) : (
            <Panel title={t('dashboard.projectDistribution')} subtitle={t('dashboard.topProjects', { metric: t(isTokens ? 'dashboard.metricTokens' : 'dashboard.metricCost') })}>
              <ResponsiveContainer width="100%" height={280}>
                <BarChart data={projectPieData.slice(0, 8)} layout="vertical" margin={{ left: 8, right: 8, top: 0, bottom: 0 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" horizontal={false} />
                  <XAxis type="number" tick={{ fill: '#78716c', fontSize: 11 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => isTokens ? formatTokens(v) : formatCost(v)} />
                  <YAxis type="category" dataKey="name" tick={{ fill: '#57534e', fontSize: 11 }} axisLine={false} tickLine={false} width={110} />
                  <Tooltip content={<TooltipBox fmt={isTokens ? formatTokens : formatDisplayedCost} />} />
                  <Bar dataKey={dataKey} radius={[0, 6, 6, 0]} maxBarSize={24}>
                    {projectPieData.slice(0, 8).map((_, index) => (
                      <Cell key={index} fill={C[index % C.length]} fillOpacity={0.85} />
                    ))}
                  </Bar>
                </BarChart>
              </ResponsiveContainer>
            </Panel>
          )
        ) : project ? (
          <Panel title={t('dashboard.outputInputRatio')} subtitle={t('dashboard.outputInputSubtitle')}>
            <ResponsiveContainer width="100%" height={280}>
              <LineChart data={outputInputTrend}>
                <CartesianGrid strokeDasharray="3 3" stroke="#e7e5e4" vertical={false} />
                <XAxis dataKey="date" tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis yAxisId="tokens" tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => formatTokens(v)} />
                <YAxis yAxisId="ratio" orientation="right" tick={{ fill: '#78716c', fontSize: 10 }} axisLine={false} tickLine={false} tickFormatter={(v: number) => `${v.toFixed(0)}%`} />
                <Tooltip content={<TooltipBox />} />
                <Legend wrapperStyle={{ fontSize: 11, paddingTop: 12 }} />
                <Line yAxisId="tokens" type="monotone" dataKey="output" stroke={C[1]} strokeWidth={2} dot={false} name={t('dashboard.output')} />
                <Line yAxisId="tokens" type="monotone" dataKey="input" stroke={C[0]} strokeWidth={2} dot={false} name={t('dashboard.input')} />
                <Line yAxisId="ratio" type="monotone" dataKey="ratio" stroke={C[3]} strokeWidth={2} strokeDasharray="4 2" dot={false} name={t('dashboard.ratio')} />
              </LineChart>
            </ResponsiveContainer>
          </Panel>
        ) : null}
      </div>

      {/* 24-Hour Activity Heatmap */}
      <div className="mb-4">
        <Panel title={t('dashboard.heatmapTitle')} subtitle={isToday ? t('dashboard.heatmapToday') : t('dashboard.heatmapWeek')}>
          {blocksData.loading && !blocksData.data ? (
            <div className="flex items-center justify-center h-48 text-stone-400 text-[13px]">
              <svg className="animate-spin w-4 h-4 mr-2" fill="none" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4z" /></svg>
              {t('dashboard.loadingSessionData')}
            </div>
          ) : heatmapData ? (
            <div className="flex flex-col w-full pt-1 pb-2">
              <div className="flex w-full gap-2">
                <div className="w-8 shrink-0 flex flex-col justify-around text-[10px] font-medium text-stone-400 pt-0.5 pb-0.5">
                  {isToday
                    ? <div className="h-[44px] flex items-center justify-center rounded bg-stone-800 text-white font-bold text-[9px]">{t('common.today')}</div>
                    : WEEKDAY_KEYS.map((key, i) => <div key={key} className={`h-[22px] flex items-center justify-center rounded ${i === new Date().getDay() ? 'bg-stone-800 text-white font-bold' : ''}`}>{t(key)}</div>)
                  }
                </div>
                <div className="flex-1 flex flex-col gap-1">
                  {(isToday ? [new Date().getDay()] : [0, 1, 2, 3, 4, 5, 6]).map(dayIdx => (
                    <div key={dayIdx} className={`flex gap-1 ${isToday ? 'h-[44px]' : 'h-[22px]'}`}>
                      {heatmapData.grid[dayIdx].map((val, hourIdx) => {
                        const opacity = heatmapData.maxVal > 0 ? 0.15 + (val / heatmapData.maxVal) * 0.85 : 0;
                        return (
                          <div
                            key={hourIdx}
                            className="flex-1 rounded-[3px] relative group transition-all hover:ring-2 hover:ring-emerald-400 hover:ring-offset-1 hover:z-10"
                            style={{ backgroundColor: val > 0 ? `rgba(16, 185, 129, ${opacity})` : '#ebedf0' }}
                          >
                            {val > 0 && (
                              <div className="absolute opacity-0 group-hover:opacity-100 z-20 bg-stone-900 text-white text-[10px] px-2 py-1 rounded bottom-full mb-1.5 left-1/2 -translate-x-1/2 pointer-events-none whitespace-nowrap shadow-lg font-mono">
                                {t('dashboard.hourValue', { hour: hourIdx, value: isTokens ? t('dashboard.tokensCount', { count: formatTokens(val) }) : formatDisplayedCost(val) })}
                              </div>
                            )}
                          </div>
                        )
                      })}
                    </div>
                  ))}
                </div>
              </div>
              <div className="flex ml-10 mt-1.5 text-[10px] font-medium text-stone-400">
                {[...Array(24)].map((_, i) => (
                  <div key={i} className="flex-1 text-center truncate">{i % 2 === 0 ? i : ''}</div>
                ))}
              </div>
            </div>
          ) : (
            <div className="h-48 flex items-center justify-center text-stone-400 text-sm">{t('dashboard.noSessionData')}</div>
          )}
        </Panel>
      </div>

      {/* Section: Code Analytics (Claude Code & OpenClaw only) */}
      {!hasNoAnalytics && analyticsData.data && (
        <AnalyticsSection analytics={analyticsData.data} timeRange={timeRange} />
      )}

      {/* Daily Detail Table */}
      <Panel title={t('dashboard.dailyDetail')} subtitle={t('dashboard.dailyDetailSubtitle')}>
        <div className="overflow-x-auto">
          <table className="w-full text-[11px] whitespace-nowrap">
            <thead>
              <tr className="border-b border-stone-200">
                <th className="text-left py-3 px-4 text-stone-400 font-semibold text-[10px]">{t('common.date')}</th>
                <th className="text-right py-3 px-4 text-stone-400 font-semibold text-[10px]">{t('common.input')}</th>
                <th className="text-right py-3 px-4 text-stone-400 font-semibold text-[10px]">{t('common.output')}</th>
                <th className="text-right py-3 px-4 text-stone-400 font-semibold text-[10px]">{t('common.cacheRead')}</th>
                <th className="text-right py-3 px-4 text-stone-600 font-semibold text-[10px]">{t('dashboard.totalTokens')}</th>
                <th className="text-right py-3 px-4 text-stone-400 font-semibold text-[10px]">{t('nav.cost')}</th>
                <th className="text-left py-3 px-4 text-stone-400 font-semibold text-[10px]">{t('nav.models')}</th>
              </tr>
            </thead>
            <tbody>
              {[...filteredDaily].reverse().slice(0, 30).map(d => (
                <tr key={d.date} className="border-b border-stone-100 hover:bg-stone-50/60 transition-colors">
                  <td className="py-2.5 px-4 text-stone-800 font-semibold">{formatDate(d.date, locale)}</td>
                  <td className="py-2.5 px-4 text-right font-mono text-stone-500">{formatTokens(d.inputTokens)}</td>
                  <td className="py-2.5 px-4 text-right font-mono text-stone-500">{formatTokens(d.outputTokens)}</td>
                  <td className="py-2.5 px-4 text-right font-mono text-indigo-500/70">{formatTokens(d.cacheReadTokens)}</td>
                  <td className="py-2.5 px-4 text-right font-mono font-semibold text-indigo-600" title={d.estimatedTokens > 0 ? t('dashboard.includesEstimated', { tokens: formatTokens(d.estimatedTokens) }) : undefined}>{formatTokens(d.totalTokens)}{d.estimatedTokens > 0 ? ' ≈' : ''}</td>
                  <td className="py-2.5 px-4 text-right font-mono font-medium text-stone-600 bg-stone-50/40">{formatDisplayedCost(d.totalCost, d.costAvailable !== false && !sourceErrors.length)}</td>
                  <td className="py-2.5 px-4 text-stone-500 font-medium truncate max-w-[200px]">{d.modelsUsed.map(shortModelName).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Panel>
      </>}
    </div>
  );
}
