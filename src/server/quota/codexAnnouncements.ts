import { z } from 'zod';
import type { CodexResetAnnouncement } from './types.js';

const STATUS_URL = 'https://gpt-resets.com/api/v1/status';
const REFRESH_MS = 15 * 60_000;
const MAX_BYTES = 64 * 1024;

// Only an explicit, scheduled full reset is actionable. A prediction, hint,
// banked credit or unconfirmed past deadline must not change the plan.
const feed = z.object({
  data: z.object({
    scheduled_reset: z.object({
      reset_type: z.literal('full'),
      status: z.literal('pending'),
      scheduled_for: z.iso.datetime({ offset: true }),
      tweet_url: z.string(),
    }),
  }),
});
const sourcePost = /^https:\/\/(?:www\.)?(?:x|twitter)\.com\/(thsottiaux|OpenAI|OpenAIDevs|sama)\/status\/([1-9]\d{0,19})\/?$/i;

function parseFeed(value: unknown): CodexResetAnnouncement | undefined {
  const result = feed.safeParse(value);
  if (!result.success) return;
  const event = result.data.data.scheduled_reset;
  const post = sourcePost.exec(event.tweet_url);
  if (!post) return;
  const [, author, id] = post;
  return {
    id,
    scheduledAt: new Date(event.scheduled_for).toISOString(),
    sourceUrl: `https://x.com/${author}/status/${id}`,
  };
}

async function download(): Promise<CodexResetAnnouncement | undefined> {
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

let cache: { expiresAt: number; read: Promise<CodexResetAnnouncement | undefined> } | undefined;

export async function getCodexAnnouncement(): Promise<CodexResetAnnouncement | undefined> {
  if (process.env.TOKENDASH_DISABLE_RESET_FEED === '1') return;
  const now = Date.now();
  if (!cache || now >= cache.expiresAt) {
    // Share ongoing requests and cache misses/failures, including on manual refresh.
    cache = { expiresAt: now + REFRESH_MS, read: download().catch(() => undefined) };
  }
  const item = await cache.read;
  return item && Date.parse(item.scheduledAt) > Date.now() ? item : undefined;
}
