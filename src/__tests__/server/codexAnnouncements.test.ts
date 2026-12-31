import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const now = Date.parse('2026-12-27T01:24:00Z');
const post = {
  status: 'pending',
  reset_type: 'full',
  scheduled_for: '2026-12-27T16:00:00-08:00',
  tweet_url: 'https://twitter.com/thsottiaux/status/2136995950824673692',
  text: 'Holiday\n  reset\u202E at 4pm. https://t.co/short',
};
const watch = {
  reset_type: 'full', level: 'elevated', tweet_url: post.tweet_url,
  observed_at: '2026-12-27T09:20:00+08:00', expires_at: '2026-12-27T01:30:00Z',
  text: 'Unverified text', episode_hints: [],
};
const response = (scheduled: unknown) => Response.json({
  data: { scheduled_reset: scheduled, active_watch: post, forecast: post, latest_reset: post },
});
const request = vi.fn<typeof fetch>();
let getCodexAnnouncement: typeof import('../../server/quota/codexAnnouncements.js').getCodexAnnouncement;

beforeEach(async () => {
  vi.resetModules();
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(now);
  vi.stubEnv('TOKENDASH_DISABLE_RESET_FEED', undefined);
  vi.stubGlobal('fetch', request.mockReset());
  ({ getCodexAnnouncement } = await import('../../server/quota/codexAnnouncements.js'));
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('public Codex reset schedule', () => {
  it('requests only the anonymous status URL, coalesces readers and normalizes the post', async () => {
    request.mockResolvedValueOnce(response(post));
    const timeout = vi.spyOn(AbortSignal, 'timeout');
    const results = await Promise.all([getCodexAnnouncement(), getCodexAnnouncement()]);
    expect(request).toHaveBeenCalledTimes(1);
    expect(timeout).toHaveBeenCalledWith(2_500);
    expect(request).toHaveBeenCalledWith('https://gpt-resets.com/api/v1/status', {
      credentials: 'omit', redirect: 'error', signal: expect.any(AbortSignal),
    });
    expect(results[0]).toEqual({
      id: '2136995950824673692',
      scheduledAt: '2026-12-28T00:00:00.000Z',
      sourceUrl: 'https://x.com/thsottiaux/status/2136995950824673692',
    });
    expect(results[1]).toEqual(results[0]);
  });

  it('hides the cached event at its deadline and refreshes the feed after 15 minutes', async () => {
    request.mockResolvedValueOnce(response({ ...post, scheduled_for: new Date(now + 30_000).toISOString() }))
      .mockResolvedValueOnce(response(post));
    expect(await getCodexAnnouncement()).toBeDefined();
    vi.setSystemTime(now + 30_000);
    expect(await getCodexAnnouncement()).toBeUndefined();
    expect(request).toHaveBeenCalledTimes(1);
    vi.setSystemTime(now + 15 * 60_000);
    expect(await getCodexAnnouncement()).toBeDefined();
    expect(request).toHaveBeenCalledTimes(2);
  });

  it.each([
    null, { ...post, status: 'awaiting_confirmation' }, { ...post, reset_type: 'banked' },
    { ...post, reset_type: 'partial' }, { ...post, scheduled_for: '2026-12-28' },
    { ...post, scheduled_for: '2026-12-25T00:00:00Z' },
    { ...post, scheduled_for: '2026-12-28T00:00:00' },
  ])('ignores ambiguous, expired and non-automatic events without a valid watch (%#)', async event => {
    request.mockResolvedValueOnce(response(event));
    expect(await getCodexAnnouncement()).toBeUndefined();
  });

  it.each(['elevated', 'strong'])('sends a notification-only %s watch without inventing a scheduled time', async level => {
    request.mockResolvedValueOnce(Response.json({ data: { scheduled_reset: level === 'strong' ? null : undefined, active_watch: { ...watch, level } } }));
    expect(await getCodexAnnouncement()).toEqual({
      id: '2136995950824673692', observedAt: '2026-12-27T01:20:00.000Z', expiresAt: '2026-12-27T01:30:00.000Z',
    });
    vi.setSystemTime(Date.parse(watch.expires_at));
    expect(await getCodexAnnouncement()).toBeUndefined();
    expect(request).toHaveBeenCalledOnce();
  });

  it('prefers an explicit deadline and never turns an elapsed schedule back into a hint', async () => {
    request.mockResolvedValueOnce(Response.json({ data: { scheduled_reset: post, active_watch: watch } }));
    expect(await getCodexAnnouncement()).toHaveProperty('scheduledAt');
    vi.setSystemTime(now + 900_000);
    request.mockResolvedValueOnce(Response.json({ data: {
      scheduled_reset: { ...post, status: 'awaiting_confirmation' },
      active_watch: { ...watch, expires_at: post.scheduled_for },
    } }));
    expect(await getCodexAnnouncement()).toBeUndefined();
  });

  it.each([
    { reset_type: 'banked' }, { level: 'weak' }, { tweet_url: 'https://x.com/unknown/status/123' },
    { observed_at: '2026-12-27T01:25:00Z' }, { expires_at: '2026-12-27T01:24:00Z' },
    { observed_at: null }, { expires_at: '2026-12-29' },
  ])('does not notify for a stale, incomplete or unrelated watch (%#)', async fields => {
    request.mockResolvedValueOnce(Response.json({ data: { active_watch: { ...watch, ...fields }, forecast: watch } }));
    expect(await getCodexAnnouncement()).toBeUndefined();
  });

  it.each([
    'https://x.com.evil.test/thsottiaux/status/123', 'https://evil.test@x.com/thsottiaux/status/123',
    'https://x.com/thsottiaux/status/123?tracking=secret', 'https://x.com/thsottiaux/status/123#track',
    'https://x.com/other/status/123', 'http://x.com/thsottiaux/status/123', 'javascript:alert(1)',
  ])('rejects an untrusted source %s', async tweet_url => {
    request.mockResolvedValueOnce(response({ ...post, tweet_url }));
    expect(await getCodexAnnouncement()).toBeUndefined();
  });

  it('only passes the schedule and source, never the post text or unrelated fields', async () => {
    request.mockResolvedValueOnce(response({ ...post, text: '<img src=example>', extra: 'not public' }));
    expect(Object.keys((await getCodexAnnouncement())!).sort()).toEqual(['id', 'scheduledAt', 'sourceUrl']);
  });

  it('fails quietly and caches failures, invalid JSON and oversized responses', async () => {
    request.mockRejectedValueOnce(new Error('Offline'))
      .mockResolvedValueOnce(new Response('not JSON'))
      .mockResolvedValueOnce(new Response('rate limited', { status: 429 }))
      .mockResolvedValueOnce(response({ ...post, text: 'a'.repeat(65536) }))
      .mockResolvedValueOnce(response(post));
    for (let i = 0; i < 4; i++) {
      vi.setSystemTime(now + i * 15 * 60_000);
      expect(await getCodexAnnouncement()).toBeUndefined();
      expect(await getCodexAnnouncement()).toBeUndefined();
      expect(request).toHaveBeenCalledTimes(i + 1);
    }
    vi.setSystemTime(now + 60 * 60_000);
    expect(await getCodexAnnouncement()).toBeDefined();
  });

  it('allows opting out without fetching any public feed data', async () => {
    vi.stubEnv('TOKENDASH_DISABLE_RESET_FEED', '1');
    expect(await getCodexAnnouncement()).toBeUndefined();
    expect(request).not.toHaveBeenCalled();
  });
});
