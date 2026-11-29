import { readdirSync, realpathSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import type { SourceError } from '../shared/types.js';

export interface AntigravitySource {
  id: string;
  root: string;
  database?: string;
  transcript?: string;
  legacy?: string;
}
export function getAntigravityRoots(): string[] {
  const custom = process.env.TOKENDASH_ANTIGRAVITY_DIRS;
  if (custom !== undefined) {
    const roots: unknown = JSON.parse(custom);
    if (!Array.isArray(roots) || roots.some(root => typeof root !== 'string' || !root)) throw new Error('TOKENDASH_ANTIGRAVITY_DIRS must be a JSON array of directories');
    return [...new Set(roots as string[])];
  }
  return ['antigravity', 'antigravity-ide', 'antigravity-cli'].map(name => join(homedir(), '.gemini', name));
}
export function antigravityFingerprint(paths: (string | undefined)[]): string {
  return paths.filter((path): path is string => !!path).map(path => {
    try { const stat = statSync(path); return `${path}:${stat.ino}:${stat.mtimeMs}:${stat.size}`; }
    catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return `${path}:missing`; throw error; }
  }).join('|');
}
export function scanAntigravitySources(): { sources: AntigravitySource[]; errors: SourceError[]; failedRoots: string[] } {
  const sources: AntigravitySource[] = []; const errors: SourceError[] = []; const failedRoots: string[] = []; const seen = new Set<string>();
  for (const root of getAntigravityRoots()) {
    let normalized: string;
    try { normalized = realpathSync(root); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') { errors.push({ agent: 'antigravity', message: 'An Antigravity data directory could not be read.' }); failedRoots.push(root); }
      continue;
    }
    if (seen.has(normalized)) continue; seen.add(normalized);
    const sessions = new Map<string, AntigravitySource>();
    const session = (id: string) => {
      let value = sessions.get(id); if (!value) { value = { id, root: normalized }; sessions.set(id, value); } return value;
    };
    try {
      let conversations: string[] = [];
      try { conversations = readdirSync(join(normalized, 'conversations')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      for (const filename of conversations) {
        if (/^[\w-]+\.db$/.test(filename)) session(filename.slice(0, -3)).database = join(normalized, 'conversations', filename);
        if (/^[\w-]+\.pb$/.test(filename)) session(filename.slice(0, -3)).legacy = join(normalized, 'conversations', filename);
      }
      let brain: string[] = [];
      try { brain = readdirSync(join(normalized, 'brain')); }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
      for (const id of brain) {
        if (!/^[\w-]+$/.test(id)) continue;
        const logs = join(normalized, 'brain', id, '.system_generated', 'logs');
        for (const filename of ['transcript_full.jsonl', 'transcript.jsonl']) {
          const path = join(logs, filename);
          try { if (statSync(path).isFile()) { session(id).transcript = path; break; } }
          catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT' && (error as NodeJS.ErrnoException).code !== 'ENOTDIR') throw error; }
        }
      }
      sources.push(...sessions.values());
    } catch {
      sources.push(...sessions.values()); failedRoots.push(normalized);
      errors.push({ agent: 'antigravity', message: 'An Antigravity data directory could not be fully scanned; coverage is incomplete.' });
    }
  }
  return { sources, errors, failedRoots };
}
export function isAntigravityAccessible(): boolean {
  try { const { sources, failedRoots } = scanAntigravitySources(); return sources.length > 0 || failedRoots.length > 0; }
  catch { return false; }
}
