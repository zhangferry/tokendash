import { describe, expect, it } from 'vitest';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readOpenCodeTranscripts } from '../../server/sessionTranscripts.js';

// node:sqlite needs Node >= 22.5 (the daemon prefers it; CI runs Node 24).
let DatabaseSync: new (path: string) => { exec(sql: string): void; close(): void } | undefined;
try { ({ DatabaseSync } = await import('node:sqlite') as unknown as { DatabaseSync: typeof DatabaseSync }); } catch { /* optional */ }

describe.skipIf(!DatabaseSync)('OpenCode transcripts without session_v2', () => {
  it('parses session_message when the later session_v2 migration has not run yet', () => {
    const dir = mkdtempSync(join(tmpdir(), 'opencode-nov2-'));
    const db = new DatabaseSync!(join(dir, 'opencode.db'));
    try {
      db.exec(`CREATE TABLE session_message (id TEXT PRIMARY KEY, session_id TEXT, time_created INTEGER, seq INTEGER, data TEXT);
        INSERT INTO session_message VALUES ('m1', 's1', 1700000000000, 0, '{"role":"assistant","time":{"created":1700000000000},"modelID":"model-a","content":[]}');`);
    } finally { db.close(); }
    try {
      const messages = readOpenCodeTranscripts(join(dir, 'opencode.db'));
      expect(messages).toHaveLength(1);
      expect(messages[0]!.role).toBe('assistant');
      expect(messages[0]!.model).toBe('model-a');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
