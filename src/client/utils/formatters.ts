import { parseLocalDate } from './localDates.js';

export function formatTokens(n: number): string {
  if (n >= 999_950_000) {
    return (n / 1_000_000_000).toFixed(1).replace(/\.0$/, '') + 'B';
  }
  if (n >= 1_000_000) {
    return (n / 1_000_000).toFixed(1) + 'M';
  }
  if (n >= 1_000) {
    return (n / 1_000).toFixed(0) + 'K';
  }
  return n.toLocaleString('en-US', { maximumFractionDigits: 0 });
}

export function formatUSD(n: number): string {
  return new Intl.NumberFormat('en-US', {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(n);
}

/** "Dec 3" in English, "12月3日" in Chinese. */
export function formatDate(dateStr: string, locale = 'en-US'): string {
  const date = parseLocalDate(dateStr);
  return date.toLocaleDateString(locale, locale.startsWith('zh') ? { month: 'long', day: 'numeric' } : {
    month: 'short',
    day: 'numeric',
  });
}

export function formatTime(dateStr: string | number, locale = 'en-US'): string {
  return new Date(dateStr).toLocaleTimeString(locale, { hour: '2-digit', minute: '2-digit' });
}

export function formatDateTime(dateStr: string | number, locale = 'en-US'): string {
  return new Date(dateStr).toLocaleString(locale);
}

export function formatPercent(n: number): string {
  return n.toFixed(1) + '%';
}

export function formatProjectName(project: string, allProjects?: string[]): string {
  if (!project) return '';

  const getParts = (p: string) => p.split(/[\\/]/).filter(Boolean);
  const parts = getParts(project);
  if (parts.length === 0) return project;

  const baseName = parts[parts.length - 1];

  if (allProjects && allProjects.length > 0) {
    const hasDuplicate = allProjects.some(p => {
      if (p === project) return false;
      const otherParts = getParts(p);
      return otherParts.length > 0 && otherParts[otherParts.length - 1] === baseName;
    });

    if (hasDuplicate && parts.length >= 2) {
      return `${parts[parts.length - 2]}/${baseName}`;
    }
  }

  return baseName;
}
