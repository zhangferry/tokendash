import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { sshHost } from './appSettings.js';

const MAX_BYTES = 256 * 1024;
const MAX_ALIASES = 256;

// Suggestions are literal Host names only. Never resolve Include, Match exec,
// HostName, or other directives by evaluating the config or invoking SSH.
function aliasesFromConfig(text: string): string[] {
  const aliases = new Map<string, string>();
  for (const line of text.split(/\r?\n/)) {
    const args = /^\s*Host(?:\s*=\s*|\s+)(.*)$/i.exec(line)?.[1];
    if (!args) continue;
    for (const token of args.match(/"[^"]*"|'[^']*'|\S+/g) ?? []) {
      if (token.startsWith('#')) break;
      const name = token.replace(/^(["'])(.*)\1$/, '$2');
      if (/[@!*?]/.test(name) || name.trim() !== name || !sshHost.safeParse(name).success) continue;
      const key = name.toLowerCase();
      if (!aliases.has(key)) aliases.set(key, name);
      if (aliases.size === MAX_ALIASES) return [...aliases.values()];
    }
  }
  return [...aliases.values()];
}

export async function listSshAliases(): Promise<string[]> {
  try {
    const file = await open(join(homedir(), '.ssh', 'config'),
      constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || !stat.size || stat.size > MAX_BYTES) return [];
      const buffer = Buffer.alloc(stat.size);
      // Older Node 20 releases can read zero bytes when length is omitted.
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      return bytesRead === stat.size ? aliasesFromConfig(buffer.toString('utf8')) : [];
    } finally {
      await file.close();
    }
  } catch {
    // Alias suggestions are optional. Users can always enter an SSH destination.
    return [];
  }
}
