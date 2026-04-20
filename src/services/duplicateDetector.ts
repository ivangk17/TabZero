import type { DuplicateGroup, TabRecord } from '../types';
import { getDomain } from '../lib/utils';

function normalizeUrl(url: string): string {
  try {
    const u = new URL(url);
    // Strip hash and trailing slash from pathname
    u.hash = '';
    u.pathname = u.pathname.replace(/\/$/, '') || '/';
    return u.toString();
  } catch {
    return url;
  }
}

function urlWithoutQuery(url: string): string {
  try {
    const u = new URL(url);
    u.search = '';
    u.hash = '';
    u.pathname = u.pathname.replace(/\/$/, '') || '/';
    return u.toString();
  } catch {
    return url;
  }
}

/** Jaccard similarity on word tokens (0–1). */
function tokenSimilarity(a: string, b: string): number {
  const tokA = new Set(a.toLowerCase().split(/\W+/).filter(Boolean));
  const tokB = new Set(b.toLowerCase().split(/\W+/).filter(Boolean));
  if (tokA.size === 0 && tokB.size === 0) return 1;
  const intersection = [...tokA].filter((t) => tokB.has(t)).length;
  const union = new Set([...tokA, ...tokB]).size;
  return union === 0 ? 0 : intersection / union;
}

export function detectDuplicates(tabs: TabRecord[]): DuplicateGroup[] {
  const groups: DuplicateGroup[] = [];
  const usedIds = new Set<number>();

  // Pass 1: exact URL duplicates (normalized)
  const byNormUrl = new Map<string, TabRecord[]>();
  for (const tab of tabs) {
    const key = normalizeUrl(tab.url);
    const existing = byNormUrl.get(key) ?? [];
    existing.push(tab);
    byNormUrl.set(key, existing);
  }
  for (const group of byNormUrl.values()) {
    if (group.length > 1) {
      groups.push({ type: 'exact', tabIds: group.map((t) => t.id) });
      group.forEach((t) => usedIds.add(t.id));
    }
  }

  // Pass 2: similar tabs (same domain + path root, >70% title similarity)
  const remaining = tabs.filter((t) => !usedIds.has(t.id));
  const byDomain = new Map<string, TabRecord[]>();
  for (const tab of remaining) {
    const domain = getDomain(tab.url);
    if (!domain) continue;
    const existing = byDomain.get(domain) ?? [];
    existing.push(tab);
    byDomain.set(domain, existing);
  }

  for (const domainTabs of byDomain.values()) {
    if (domainTabs.length < 2) continue;

    const clusterUsed = new Set<number>();
    for (let i = 0; i < domainTabs.length; i++) {
      if (clusterUsed.has(domainTabs[i]!.id)) continue;
      const cluster: TabRecord[] = [domainTabs[i]!];

      for (let j = i + 1; j < domainTabs.length; j++) {
        if (clusterUsed.has(domainTabs[j]!.id)) continue;
        const pathA = urlWithoutQuery(domainTabs[i]!.url);
        const pathB = urlWithoutQuery(domainTabs[j]!.url);
        const titleSim = tokenSimilarity(domainTabs[i]!.title, domainTabs[j]!.title);
        const urlSim = tokenSimilarity(pathA, pathB);
        if (titleSim > 0.7 || urlSim > 0.7) {
          cluster.push(domainTabs[j]!);
          clusterUsed.add(domainTabs[j]!.id);
        }
      }

      if (cluster.length > 1) {
        clusterUsed.add(domainTabs[i]!.id);
        groups.push({ type: 'similar', tabIds: cluster.map((t) => t.id) });
      }
    }
  }

  return groups;
}
