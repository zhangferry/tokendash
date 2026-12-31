import { z } from 'zod';
import type { CodexResetAnnouncement, CodexResetWatch } from './types.js';

type ResetNews = CodexResetAnnouncement | CodexResetWatch;

const STATUS_URL = 'https://gpt-resets.com/api/v1/status';
const REFRESH_MS = 15 * 60_000;
const MAX_BYTES = 64 * 1024;

// A monitored post without a time can trigger a notification. The statistical
// forecast, banked credits and unconfirmed past deadlines are not announcements.
const instant = z.iso.datetime({ offset: true });
const feed = z.object({
  data: z.object({
    scheduled_reset: z.unknown().optional(),
    active_watch: z.unknown().optional(),
  }),
});
const fullReset = z.object({ reset_type: z.literal('full'), tweet_url: z.string() });
const schedule = fullReset.extend({ status: z.literal('pending'), scheduled_for: instant });
const watch = fullReset.extend({
  level: z.enum(['elevated', 'strong']),
  observed_at: instant,
  expires_at: instant,
});
const sourcePost = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(thsottiaux|OpenAI|OpenAIDevs|sama)\/status\/([1-9]\d{0,19})\/?$/i;

function parseFeed(value: unknown): ResetNews | undefined {
  const result = feed.safeParse(value);
  if (!result.success) return;
  const { scheduled_reset, active_watch } = result.data.data;
  const parsed = scheduled_reset != null ? schedule.safeParse(scheduled_reset) : watch.safeParse(active_watch);
  if (!parsed.success) return;
  const event = parsed.data;
  const post = sourcePost.exec(event.tweet_url);
  if (!post) return;
  const [, author, id] = post;
  if ('observed_at' in event) {
    if (Date.parse(event.observed_at) > Date.now()) return;
    return {
      id,
      observedAt: new Date(event.observed_at).toISOString(),
      expiresAt: new Date(event.expires_at).toISOString(),
    };
  }
  return {
    id,
    scheduledAt: new Date(event.scheduled_for).toISOString(),
    sourceUrl: `https://x.com/${author}/status/${id}`,
  };
}

async function download(): Promise<ResetNews | undefined> {
  // No account, usage data, token, or client-specific URL parameters.
  const response = await fetch(STATUS_URL, {
    credentials: 'omit', redirect: 'error', signal: AbortSignal.timeout(2_500),
  });
  if (!response.ok || !response.body || Number(response.headers.get('content-length')) > MAX_BYTES) {
    await response.body?.cancel();
    return;
  }
  // Bound decoded bytes even when the body is compressed or chunked.
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > MAX_BYTES) {
      await reader.cancel();
      return;
    }
    chunks.push(value);
  }
  return parseFeed(JSON.parse(Buffer.concat(chunks).toString('utf8')));
}

let cache: { expiresAt: number; read: Promise<ResetNews | undefined> } | undefined;

export async function getCodexAnnouncement(): Promise<ResetNews | undefined> {
  if (process.env.TOKENDASH_DISABLE_RESET_FEED === '1') return;
  const now = Date.now();
  if (!cache || now >= cache.expiresAt) {
    // Share ongoing requests and cache misses/failures, including on manual refresh.
    cache = { expiresAt: now + REFRESH_MS, read: download().catch(() => undefined) };
  }
  const item = await cache.read;
  if (!item) return;
  const until = 'scheduledAt' in item ? item.scheduledAt : item.expiresAt;
  return Date.parse(until) > Date.now() ? item : undefined;
}
