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
