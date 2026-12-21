import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { homedir } from 'node:os';
import { isCodexSessionDirAccessible } from './codexDataSources.js';
import { isOpenClawAccessible } from './openclawParser.js';
import { isOpencodeAccessible } from './opencodeParser.js';
import { isPiAccessible } from './piParser.js';
import { isDeepseekAccessible } from './deepseekParser.js';
import { isAntigravityAccessible } from './antigravityParser.js';
import { activeSnapshots } from './sshStore.js';

const CLAUDE_PROJECTS_DIR = join(homedir(), '.claude', 'projects');

export function isClaudeCodeAvailable(): boolean {
  if (!existsSync(CLAUDE_PROJECTS_DIR)) return false;
  try {
    const dirs = readdirSync(CLAUDE_PROJECTS_DIR, { withFileTypes: true });
    return dirs.some(d => d.isDirectory());
  } catch {
    return false;
  }
}

export function isCodexAvailable(): boolean {
  return isCodexSessionDirAccessible();
}

export function isOpencodeAvailable(): boolean {
  return isOpencodeAccessible();
}

export interface AvailableAgents {
  claude: boolean;
  codex: boolean;
  openclaw: boolean;
  opencode: boolean;
  pi: boolean;
  deepseek: boolean;
  antigravity: boolean;
}

export function detectAvailableAgents(): AvailableAgents {
  const remote = activeSnapshots();
  return {
    claude: isClaudeCodeAvailable() || remote.some(snapshot => snapshot.claude.length > 0),
    codex: isCodexAvailable() || remote.some(snapshot => snapshot.codex.length > 0),
    openclaw: isOpenClawAccessible(),
    opencode: isOpencodeAvailable(),
    pi: isPiAccessible(),
    deepseek: isDeepseekAccessible(),
    antigravity: isAntigravityAccessible(),
  };
}
