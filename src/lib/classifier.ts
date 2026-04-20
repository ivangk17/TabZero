import type { Settings, TabStatus } from '../types';

/** Classify a tab based on its last access timestamp and user thresholds. */
export function classifyTab(lastAccessed: number, settings: Settings): TabStatus {
  const diffMs = Date.now() - lastAccessed;
  const diffMinutes = diffMs / 60_000;
  const diffHours = diffMinutes / 60;

  if (diffMinutes <= settings.activeThresholdMinutes) return 'active';
  if (diffHours <= settings.dormantThresholdHours) return 'dormant';
  return 'forgotten';
}

/** CSS color for each status, used both in lib and components. */
export function statusColor(status: TabStatus | 'archived'): string {
  const map: Record<string, string> = {
    active:   '#4DFFD2',
    dormant:  '#5B7FA6',
    forgotten:'#FF5E3A',
    archived: '#8B6FBE',
  };
  return map[status] ?? '#666';
}

/** Human-readable relative time. */
export function formatLastAccessed(ts: number): string {
  const diffMs = Date.now() - ts;
  const m = Math.floor(diffMs / 60_000);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);

  if (m < 1)  return 'just now';
  if (m < 60) return `${m}m ago`;
  if (h < 24) return `${h}h ago`;
  if (d < 7)  return `${d}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}

/** Label for the status, formatted for display. */
export function statusLabel(status: TabStatus): string {
  return status.toUpperCase();
}
