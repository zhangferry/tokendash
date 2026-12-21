import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SSH_COLLECTOR } from '../../server/sshCollector.js';

let home: string;
const timestamp = '2026-12-20T12:00:00.000Z';
const secret = 'private-input-must-stay-on-host';
const usage = { input_tokens: 10, output_tokens: 2, cached_input_tokens: 8, reasoning_output_tokens: 1, total_tokens: 12 };
const token = { type: 'event_msg', timestamp, payload: { type: 'token_count', info: { total_token_usage: usage } } };

beforeEach(() => { home = mkdtempSync(join(tmpdir(), 'ssh-collector-')); });
afterEach(() => rmSync(home, { force: true, recursive: true }));

function write(path: string, rows: unknown[]) {
  const file = join(home, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, rows.map(row => JSON.stringify(row)).join('\n') + '\n{"usage": "token_count"');
  return file;
}

function collect(overrides: Record<string, string> = {}) {
  const raw = execFileSync('python3', ['-I', '-B', '-'], {
    input: SSH_COLLECTOR,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, ...overrides },
  });
  expect(raw).not.toContain(secret);
  return JSON.parse(raw).files;
}

describe('SSH collector', () => {
  it('does not send encoded Claude project paths when cwd is missing', () => {
    const row = { type: 'assistant', timestamp, message: { usage: { input_tokens: 3 } } };
    write('.claude/projects/-Users-' + secret + '-demo/a.jsonl', [row]);
    write('.claude/projects/C--Users-' + secret + '-demo/b.jsonl', [row]);
    expect(collect().map((file: { project: string }) => file.project)).toEqual(['unknown', 'unknown']);
  });

  it('skips unchanged history and notices appended records', () => {
    const run = (previous: string) => JSON.parse(execFileSync('python3', ['-I', '-B', '-'], {
      input: 'PREVIOUS = "' + previous + '"\n' + SSH_COLLECTOR,
      encoding: 'utf8', env: { PATH: process.env.PATH, HOME: home },
    }));
    const path = '.codex/sessions/one.jsonl';
    const meta = { type: 'session_meta', payload: { id: 'one' } };
    write(path, [meta, token]);
    const first = run('');
    expect(first.files).toHaveLength(1);
    expect(run(first.source)).toEqual({ source: first.source, unchanged: true });
    write(path, [meta, token, token]);
    expect(run(first.source).files[0].lines).toHaveLength(3);
  });

  it('keeps Codex counters and model changes in order without transferring source paths or conversations', () => {
    const meta = { type: 'session_meta', payload: { id: 's', timestamp, cwd: '/' + secret + '/demo/',
      source: { subagent: { thread_spawn: { parent_thread_id: secret } } }, instructions: secret } };
    const context = { type: 'turn_context', payload: { model: 'gpt-5', cwd: secret, instructions: secret } };
    write('.codex/sessions/2026/12/20/' + secret + '.jsonl', [
      meta, context, context,
      { type: 'response_item', payload: { content: secret } },
      { ...token, payload: { type: 'token_count', rate_limits: secret, info: {
        total_token_usage: { ...usage, notes: secret }, last_token_usage: { input_tokens: 9, output_tokens: { secret } },
      } } },
      { type: 'turn_context', payload: { model: 'gpt-5-mini' } }, token,
    ]);
    write('.codex/archived_sessions/old.jsonl', [{ type: 'session_meta', payload: { id: 'old' } }, token]);
    expect(collect()).toEqual([
      { agent: 'codex', project: 'demo', lines: [
        { type: 'session_meta', payload: { id: 's', timestamp, cwd: 'demo', forked_from_id: 'fork' } },
        { type: 'turn_context', payload: { model: 'gpt-5' } },
        { ...token, payload: { type: 'token_count', info: { total_token_usage: usage, last_token_usage: { input_tokens: 9 } } } },
        { type: 'turn_context', payload: { model: 'gpt-5-mini' } }, token,
      ] },
      { agent: 'codex', project: 'unknown', lines: [{ type: 'session_meta', payload: { id: 'old', cwd: 'unknown' } }, token] },
    ]);
  });

  it('uses configured homes and only sends Claude assistant usage, IDs and cache billing fields', () => {
    const counts = { input_tokens: 5, output_tokens: 4, cache_creation_input_tokens: 3, cache_read_input_tokens: 2 };
    const row = { type: 'assistant', timestamp, session_id: 's', requestId: 'r', cwd: '/' + secret + '/project-name',
      message: { id: 'msg', model: 'claude-sonnet', content: secret, usage: {
        ...counts, cache_creation: { ephemeral_1h_input_tokens: 1, notes: secret }, metadata: secret,
      } } };
    write('alt/projects/encoded/subagents/a.jsonl', [row, { ...row, type: 'user' }]);
    write('alt/projects/fallback/b.jsonl', [{ type: 'assistant', timestamp, message: { usage: counts } }]);
    const codex = [{ type: 'session_meta', payload: { id: 'archive', cwd: 'demo' } }, token];
    write('other/sessions/rollout.jsonl', codex);
    write('.codex/sessions/ignore.jsonl', codex);
    expect(collect({ CLAUDE_CONFIG_DIR: join(home, 'alt'), CODEX_HOME: join(home, 'other') })).toEqual([
      { agent: 'codex', project: 'demo', lines: codex },
      { agent: 'claude', project: 'project-name', lines: [
        { type: 'assistant', timestamp, sessionId: 's', requestId: 'r', message: { id: 'msg', model: 'claude-sonnet',
          usage: { ...counts, cache_creation: { ephemeral_1h_input_tokens: 1 } } } },
      ] },
      { agent: 'claude', project: 'fallback', lines: [{ type: 'assistant', timestamp, message: { usage: counts } }] },
    ]);
  });

  it('ignores symlinks, non-session files, and missing or empty usage', () => {
    const data = [{ type: 'session_meta', payload: { id: secret } }, token];
    const target = write('outside/secret.jsonl', data);
    write('.codex/sessions/missing.jsonl', [data[0], { type: 'event_msg', payload: { type: 'token_count', info: null } }]);
    write('.codex/sessions/ignore.txt', data);
    write('.claude/projects/empty/a.jsonl', [null, { type: 'assistant', timestamp, message: { usage: { input_tokens: false } } }]);
    symlinkSync(target, join(home, '.codex/sessions/file.jsonl'));
    symlinkSync(dirname(target), join(home, '.codex/sessions/directory'));
    symlinkSync(dirname(target), join(home, '.codex/archived_sessions'));
    expect(collect()).toEqual([]);
  });
});
