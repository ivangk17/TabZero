import type { FocusState, Settings } from '../types';

/** Extract hostname from a URL, stripping www. prefix. */
export function getDomain(url: string): string {
  try {
    const { hostname } = new URL(url);
    return hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Today's date as "YYYY-MM-DD". */
export function todayString(): string {
  return new Date().toISOString().slice(0, 10);
}

/** Format seconds as "Xh Ym" or "Ym" or "Xs". */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

/**
 * True if `url` must be blocked under the current focus session.
 *
 * Matching is host-or-subdomain, never a substring or a raw suffix. A blunter
 * check hands anyone a bypass by registering the right domain:
 * `youtube.com.evil.net` contains "youtube.com" and `evil-youtube.com` ends
 * with it, and neither has anything to do with YouTube.
 */
export function isSiteBlocked(url: string, focusState: FocusState, settings: Settings): boolean {
  if (!focusState.active) return false;
  // An explicitly allowed URL stays reachable even on a distraction domain.
  if (focusState.allowedUrls.includes(url)) return false;

  const host = getDomain(url);
  if (!host) return false;

  return settings.distractionSites.some((site) => {
    const domain = site.trim().toLowerCase().replace(/^www\./, '');
    return domain !== '' && (host === domain || host.endsWith(`.${domain}`));
  });
}
