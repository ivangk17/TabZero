import type { Settings, TimeEntry } from '../types';
import { getDomain, todayString, formatDuration } from '../lib/utils';

export { formatDuration };

export function accumulateTime(
  entries: TimeEntry[],
  domain: string,
  seconds: number,
  date: string
): TimeEntry[] {
  const existing = entries.find((e) => e.domain === domain && e.date === date);
  if (existing) {
    return entries.map((e) =>
      e.domain === domain && e.date === date
        ? { ...e, seconds: e.seconds + seconds }
        : e
    );
  }
  return [...entries, { domain, seconds, date }];
}

export function purgeOldEntries(entries: TimeEntry[], keepDays = 30): TimeEntry[] {
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - keepDays);
  const cutoffStr = cutoff.toISOString().slice(0, 10);
  return entries.filter((e) => e.date >= cutoffStr);
}

export function getTodayStats(entries: TimeEntry[]): Map<string, number> {
  const today = todayString();
  const map = new Map<string, number>();
  for (const e of entries) {
    if (e.date === today) {
      map.set(e.domain, (map.get(e.domain) ?? 0) + e.seconds);
    }
  }
  return map;
}

export function getTopSites(entries: TimeEntry[], limit = 5): Array<{ domain: string; seconds: number }> {
  const stats = getTodayStats(entries);
  return [...stats.entries()]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([domain, seconds]) => ({ domain, seconds }));
}

export function getWeeklyStats(entries: TimeEntry[]): Array<{ date: string; productive: number; distraction: number; neutral: number }> {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days.map((date) => {
    const dayEntries = entries.filter((e) => e.date === date);
    return {
      date,
      productive: 0,
      distraction: 0,
      neutral: dayEntries.reduce((s, e) => s + e.seconds, 0),
    };
  });
}

export function getWeeklyStatsWithClassification(
  entries: TimeEntry[],
  settings: Settings
): Array<{ date: string; productive: number; distraction: number; neutral: number }> {
  const days: string[] = [];
  for (let i = 6; i >= 0; i--) {
    const d = new Date();
    d.setDate(d.getDate() - i);
    days.push(d.toISOString().slice(0, 10));
  }
  return days.map((date) => {
    const dayEntries = entries.filter((e) => e.date === date);
    let productive = 0, distraction = 0, neutral = 0;
    for (const e of dayEntries) {
      if (settings.productiveSites.some((s) => e.domain.includes(s))) productive += e.seconds;
      else if (settings.distractionSites.some((s) => e.domain.includes(s))) distraction += e.seconds;
      else neutral += e.seconds;
    }
    return { date, productive, distraction, neutral };
  });
}

export function getDomainSecondsToday(domain: string, entries: TimeEntry[]): number {
  const today = todayString();
  return entries
    .filter((e) => e.domain === domain && e.date === today)
    .reduce((s, e) => s + e.seconds, 0);
}

export function getDomainFromUrl(url: string): string {
  return getDomain(url);
}
