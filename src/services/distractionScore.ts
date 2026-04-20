import type { Settings, TabRecord } from '../types';
import { getDomain } from '../lib/utils';

export type SiteType = 'productive' | 'distraction' | 'neutral';

export function classifySite(url: string, settings: Settings): SiteType {
  const domain = getDomain(url);
  if (!domain) return 'neutral';
  if (settings.productiveSites.some((s) => domain.includes(s))) return 'productive';
  if (settings.distractionSites.some((s) => domain.includes(s))) return 'distraction';
  return 'neutral';
}

export function calcDistractionScore(tabs: TabRecord[], settings: Settings): number {
  if (tabs.length === 0) return 0;
  const distracting = tabs.filter((t) => classifySite(t.url, settings) === 'distraction').length;
  return Math.round((distracting / tabs.length) * 100);
}

export function calcFocusScore(tabs: TabRecord[], settings: Settings): number {
  return 100 - calcDistractionScore(tabs, settings);
}

export function siteTypeColor(type: SiteType): string {
  if (type === 'productive') return '#4AFF7A';
  if (type === 'distraction') return '#FF4A4A';
  return 'transparent';
}
