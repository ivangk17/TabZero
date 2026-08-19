import { useEffect, useRef, useState } from 'react';
import { getActiveApiKey, semanticSearch, type SearchableTab } from '../lib/ai';
import type { ArchivedTab, Settings, TabRecord } from '../types';
import { matchesQuery } from '../lib/search';

export interface ContextSearchResult {
  query: string;
  setQuery: (q: string) => void;
  filteredTabs: TabRecord[];
  filteredArchived: ArchivedTab[];
  isSearching: boolean;
  isAiMode: boolean;
}

export function useContextSearch(
  tabs: TabRecord[],
  archivedTabs: ArchivedTab[],
  settings: Settings | null
): ContextSearchResult {
  const [query, setQuery] = useState('');
  const [aiRanked, setAiRanked] = useState<number[] | null>(null);
  const [isSearching, setIsSearching] = useState(false);
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const searchGenRef = useRef(0);

  const hasAiKey = Boolean(settings && getActiveApiKey(settings));
  const aiEligible = hasAiKey && query.trim().length >= 3;

  useEffect(() => {
    if (timerRef.current) clearTimeout(timerRef.current);

    if (!aiEligible) {
      setAiRanked(null);
      setIsSearching(false);
      return;
    }

    timerRef.current = setTimeout(async () => {
      const gen = ++searchGenRef.current;
      setIsSearching(true);
      try {
        const searchable: SearchableTab[] = tabs.map((t, i) => ({
          index: i,
          title: t.title,
          url: t.url,
          summary: t.summary,
        }));
        const ranked = await semanticSearch(query.trim(), searchable, settings!);
        if (searchGenRef.current === gen) {
          setAiRanked(ranked.length > 0 ? ranked : null);
        }
      } catch {
        if (searchGenRef.current === gen) setAiRanked(null);
      } finally {
        if (searchGenRef.current === gen) setIsSearching(false);
      }
    }, 600);

    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [query, aiEligible, settings]);

  // Drop stale AI results when the tab list shrinks (tabs closed/archived)
  const tabCount = tabs.length;
  useEffect(() => {
    searchGenRef.current++;
    setAiRanked(null);
  }, [tabCount]);

  const filteredTabs: TabRecord[] = (() => {
    const q = query.trim();
    if (!q) return tabs;
    if (aiRanked !== null) {
      return aiRanked.map((i) => tabs[i]).filter((t): t is TabRecord => t !== undefined);
    }
    return tabs.filter((t) => matchesQuery(q, t));
  })();

  const filteredArchived: ArchivedTab[] = (() => {
    const q = query.trim();
    if (!q) return archivedTabs;
    return archivedTabs.filter((t) => matchesQuery(q, t));
  })();

  return {
    query,
    setQuery,
    filteredTabs,
    filteredArchived,
    isSearching,
    isAiMode: aiEligible,
  };
}
