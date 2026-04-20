import type { FocusState, Settings } from '../types';
import { getDomain } from '../lib/utils';

export function isSiteBlocked(url: string, focusState: FocusState, settings: Settings): boolean {
  if (!focusState.active) return false;
  // If this specific URL is explicitly allowed, don't block
  if (focusState.allowedUrls.includes(url)) return false;
  const domain = getDomain(url);
  return settings.distractionSites.some((s) => domain.includes(s));
}

export function focusMinutesRemaining(focusState: FocusState): number {
  const elapsed = Math.floor((Date.now() - focusState.startedAt) / 60_000);
  return Math.max(0, focusState.durationMinutes - elapsed);
}

export function focusElapsedMinutes(focusState: FocusState): number {
  return Math.floor((Date.now() - focusState.startedAt) / 60_000);
}

export function formatFocusTimer(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, '0')}m`;
  return `${m}m`;
}
