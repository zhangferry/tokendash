import { useEffect, useRef, useState } from 'react';
import type { UsageReplayDevice, UsageReplayResponse, UsageReplaySession } from '../../shared/types.js';
import { fetchUsageReplay } from '../api/client.js';
import { useCurrency } from '../hooks/useCurrency.js';
import { useI18n } from '../i18n/I18nProvider.js';
import { AGENT_LABELS } from '../utils/agentAggregation.js';
import { formatDateTime, formatProjectName, formatTokens } from '../utils/formatters.js';
import { parseLocalDate } from '../utils/localDates.js';
import { shortModelName } from '../utils/modelNames.js';
import { DetailDialog } from './SessionAnalyticsSection.js';

type Interval = { date: string; hour?: number };
interface ReplayProps {
  agent: 'codex' | 'claude';
  metric: 'tokens' | 'cost';
  project: string;
  dates: string[];
  initial: Interval;
  onClose: () => void;
}

const colors = ['#4f46e5', '#10b981', '#f59e0b', '#0ea5e9', '#ec4899', '#8b5cf6', '#14b8a6'];
const hourLabel = (hour: number) => String(hour).padStart(2, '0') + ':00';

function timeline(devices: UsageReplayDevice[], metric: ReplayProps['metric']) {
  const hours = Array.from({ length: 24 }, (_, hour) => ({
    hour, total: 0, segments: devices.map(() => 0),
  }));
  devices.forEach((device, index) => {
    for (const entry of device.hours) {
      hours[entry.hour].segments[index] += entry[metric];
      hours[entry.hour].total += entry[metric];
    }
  });
  return hours;
}

export function UsageReplay({ agent, metric, project, initial, dates, onClose }: ReplayProps) {
  const { t, locale } = useI18n();
  const { formatCost } = useCurrency();
  const [{ date, hour }, setPeriod] = useState(initial);
  const [result, setResult] = useState<{ date: string; hour?: number; data: UsageReplayResponse }>();
  const [failed, setFailed] = useState(false);
  const [retry, setRetry] = useState(0);
  const [selected, setSelected] = useState<UsageReplaySession>();
  const dialog = useRef<HTMLDialogElement>(null);
  const lastSession = useRef<string | undefined>(undefined);
  useEffect(() => {
    const el = dialog.current;
    if (!el || selected) return;
    el.showModal();
    el.querySelector<HTMLElement>('#usage-replay-title')?.focus({ preventScroll: true });
    if (lastSession.current) {
      const trigger = Array.from(el.querySelectorAll<HTMLButtonElement>('[data-session]'))
        .find(button => button.dataset.session === lastSession.current);
      trigger?.focus();
    }
    return () => el.close();
  }, [selected]);

  useEffect(() => {
    const request = new AbortController();
    setFailed(false);
    fetchUsageReplay(agent, date, hour, project, metric, request.signal).then(data => {
      if (!request.signal.aborted) setResult({ date, hour, data });
    }).catch(() => { if (!request.signal.aborted) setFailed(true); });
    return () => request.abort();
  }, [agent, date, hour, project, metric, retry]);

  if (selected) return <DetailDialog agent={agent} session={selected.session} initialCallAt={selected.firstCallAt}
    onClose={() => setSelected(undefined)} restoreFocus={() => { lastSession.current = selected.session.id; }} />;

  const data = result?.date === date ? result.data : undefined;
  const ranking = data && result?.hour === hour ? data.sessions : undefined;
  const devices = data?.devices ?? [];
  const hours = timeline(devices, metric);
  const peak = hours.reduce((highest, item) => item.total > highest.total ? item : highest);
  const total = hours.reduce((sum, item) => sum + item.total, 0);
  const active = hour === undefined ? hours : [hours[hour]];
  const localIndex = devices.findIndex(device => !device.host);
  const localTotal = active.reduce((sum, h) => sum + (h.segments[localIndex] ?? 0), 0);
  const partial = metric === 'cost' && devices.some(d => d.hours.some(h =>
    (hour === undefined || h.hour === hour) && h.costAvailable === false));
  const format = (value: number) => metric === 'tokens' ? formatTokens(value) : formatCost(value);
  const fullValue = (value: number) => metric === 'tokens'
    ? t('ssh.tokens', { count: value.toLocaleString(locale) }) : formatCost(value);
  const selectHour = (next: number) => setPeriod({ date, hour: hour === next ? undefined : next });
  const interval = hour === undefined ? t('replay.allDay') : hourLabel(hour) + ' – ' + hourLabel(hour + 1);
  const dateFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });

  return (
    <dialog ref={dialog} aria-labelledby="usage-replay-title" onCancel={onClose}
      onClick={event => { if (event.target === event.currentTarget) onClose(); }}
      className="m-auto max-h-[calc(100dvh-32px)] w-[min(680px,calc(100vw-24px))] max-w-none overflow-y-auto rounded-2xl bg-white text-stone-900 shadow-2xl backdrop:bg-stone-900/35 backdrop:backdrop-blur-[2px]">
      <div>
        <header className="flex items-center gap-3 border-b border-stone-100 px-4 py-4 sm:px-6">
          <div className="min-w-0 flex-1">
            <h2 id="usage-replay-title" tabIndex={-1} className="outline-none text-lg font-semibold tracking-tight">{t('replay.title')}</h2>
            <p className="truncate text-xs text-stone-500">{AGENT_LABELS[agent]}{project && ' · ' + project}</p>
          </div>
          <select aria-label={t('common.date')} value={date} onChange={e => setPeriod({ date: e.target.value })}
            className="h-8 max-w-[48%] rounded-lg border border-stone-200 bg-white px-2 text-xs font-medium outline-indigo-500">
            {dates.map(day => <option key={day} value={day}>{dateFormat.format(parseLocalDate(day))}</option>)}
          </select>
          <button type="button" onClick={onClose} aria-label={t('sessions.closeDialog')}
            className="flex size-8 items-center justify-center rounded-lg text-xl text-stone-500 hover:bg-stone-100">×</button>
        </header>
        <div className="p-4 sm:p-6">
          {data && <>
            <div className="flex items-end justify-between gap-2">
              <div>
                <p className="text-xs font-medium text-stone-500">{interval}</p>
                <p className="mt-1 text-2xl font-bold tracking-tight tabular-nums" title={fullValue(hour === undefined ? total : hours[hour].total)}>
                  {format(hour === undefined ? total : hours[hour].total)}
                  {metric === 'tokens' && <span className="ml-1.5 text-sm font-medium text-stone-500">Tokens</span>}
                  {partial && <span className="text-xs font-normal text-stone-500">{t('dashboard.partialEstimate')}</span>}
                </p>
              </div>
              {hour !== undefined
                ? <button className="rounded-lg bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100" onClick={() => setPeriod({ date })}>{t('replay.showDay')}</button>
                : peak.total > 0 && <button className="rounded-lg bg-indigo-50 px-3 py-2 text-xs font-semibold text-indigo-700 hover:bg-indigo-100" onClick={() => selectHour(peak.hour)}>{t('replay.peak', { time: hourLabel(peak.hour) })}</button>}
            </div>
            <div className="relative mt-5" role="group" aria-label={t('replay.timeline')}>
              <div className="pointer-events-none absolute inset-x-0 top-0 h-28 border-y border-stone-100">
                <div className="h-1/2 border-b border-dashed border-stone-200/80" />
              </div>
              <div className="relative grid grid-cols-24">
                {hours.map(item => {
                  const label = hourLabel(item.hour) + ' · ' + fullValue(item.total);
                  const selectedHour = item.hour === hour;
                  const showTick = selectedHour || (item.hour % 4 === 0 && (hour === undefined || Math.abs(hour - item.hour) > 1));
                  return <button key={item.hour} type="button" data-hour={item.hour} title={label} aria-label={label}
                    aria-pressed={hour === item.hour} disabled={!item.total && hour !== item.hour}
                    onClick={() => selectHour(item.hour)}
                    className={`group flex min-w-0 flex-col items-center rounded-md outline-indigo-500 enabled:cursor-pointer enabled:hover:bg-indigo-50 ${hour === item.hour ? 'bg-indigo-50' : ''}`}>
                    <span className={`flex h-28 w-[72%] flex-col-reverse overflow-hidden rounded-t-[3px] transition-opacity group-hover:opacity-100 ${hour !== undefined && item.hour !== hour ? 'opacity-30' : ''}`}>
                      {item.segments.map((value, i) => value > 0 && <span key={i} style={{
                        height: (value / peak.total * 100) + '%', backgroundColor: colors[i % colors.length], minHeight: 2,
                      }} />)}
                    </span>
                    <span className={`mt-1 h-4 font-mono text-[10px] ${selectedHour ? 'font-bold text-indigo-700' : 'text-stone-500'}`}>{showTick ? hourLabel(item.hour).slice(0, 2) : ''}</span>
                  </button>;
                })}
              </div>
            </div>
            <ul className="mt-3 space-y-2 text-xs">
              {devices.map((device, index) => {
                const value = active.reduce((sum, h) => sum + h.segments[index], 0);
                return <li key={device.host} className="flex items-center justify-between gap-3">
                  <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
                    <span className="flex min-w-0 items-center gap-2 font-medium">
                      <i className="size-2 shrink-0 rounded-full" style={{ backgroundColor: colors[index % colors.length] }} />
                      <span className="truncate">{device.host || t('ssh.local')}</span>
                    </span>
                    {device.host && <span className="text-[11px] text-stone-500">{device.lastSync
                      ? t('ssh.synced', { time: formatDateTime(device.lastSync, locale) }) : t('ssh.never')}</span>}
                    {device.error && <span className="text-[11px] text-amber-700">{t('replay.stale')}</span>}
                  </div>
                  <span className="shrink-0 font-mono font-medium" title={fullValue(value)}>{format(value)}</span>
                </li>;
              })}
            </ul>
            <div className="mt-5 border-t border-stone-100 pt-5">
              <h3 className="text-sm font-semibold">{t(metric === 'tokens' ? 'replay.topTokens' : 'replay.topCost')}</h3>
              {devices.some(d => d.host) && <p className="mt-1 text-xs text-stone-500">{t('replay.localOnly')}</p>}
            </div>
          </>}
          {failed ? <p className="mt-3 text-sm text-rose-700" role="alert">{t('replay.failed')}
            <button className="ml-2 underline" onClick={() => setRetry(n => n + 1)}>{t('common.retry')}</button>
          </p> : !ranking ? <p className="py-6 text-center text-sm text-stone-500" role="status">{t('common.loading')}</p>
            : !ranking.length ? <p className="pt-5 text-sm text-stone-500">{t(data?.sessionsUnavailable ? 'replay.unavailable' : 'replay.empty')}</p>
            : <ol className="mt-2 divide-y divide-stone-100" data-testid="usage-replay-ranking">
              {ranking.map((entry, i) => (
                <li key={entry.session.id}>
                  <button type="button" data-session={entry.session.id} onClick={() => setSelected(entry)}
                    className="group flex w-full items-center gap-3 rounded-lg py-3 text-left transition-colors hover:bg-stone-50">
                    <span className="w-4 shrink-0 text-center font-mono text-xs font-medium text-stone-400">{i + 1}</span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[13px] font-semibold group-hover:text-indigo-600">
                        {entry.session.title || entry.session.id}
                      </span>
                      <span className="mt-1 block truncate text-xs text-stone-500">
                        {[entry.session.project && formatProjectName(entry.session.project), entry.models.map(shortModelName).join(', '),
                          t(entry.calls === 1 ? 'replay.oneCall' : 'replay.calls', { count: entry.calls })].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className="shrink-0 text-right tabular-nums" title={fullValue(entry[metric])}>
                      <span className="block font-mono text-sm font-semibold">{metric === 'cost' && entry.costAvailable === false ? '—' : format(entry[metric])}</span>
                      {localTotal > 0 && !partial && (metric === 'tokens' || entry.costAvailable !== false) && (
                        <span className="block text-[11px] text-stone-500">{t('replay.share', { percent: Math.round(entry[metric] / localTotal * 100) })}</span>
                      )}
                    </span>
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-stone-400 group-hover:text-indigo-600" aria-hidden="true"><path d="m6 3 5 5-5 5" /></svg>
                  </button>
                </li>
              ))}
            </ol>}
        </div>
      </div>
    </dialog>
  );
}
