import type { Settings, TabRecord } from '../types';
import { classifySite, type SiteType } from '../lib/classifier';

// La clasificación vive en lib/classifier.ts. Se reexporta para no reescribir
// cada import, pero acá no queda ninguna copia del predicado.
export { classifySite };
export type { SiteType };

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
