import { useEffect, useRef, useState } from 'react';
import { getActiveApiKey, semanticSearch, type SearchableTab } from '../lib/ai';
import type { ArchivedTab, Settings, TabRecord } from '../types';

const SYNONYMS: Record<string, string[]> = {
  'base de datos': ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'redis', 'sqlite', 'database', 'prisma', 'neon', 'planetscale', 'cockroachdb', 'airtable', 'notion'],
  'base de dato':  ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'redis', 'sqlite', 'database', 'prisma'],
  'bd':            ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'database'],
  'db':            ['mongodb', 'mysql', 'postgresql', 'postgres', 'supabase', 'firebase', 'database'],
  'frontend':      ['react', 'vue', 'angular', 'svelte', 'nextjs', 'next.js', 'vite', 'tailwind', 'css', 'html'],
  'backend':       ['node', 'express', 'fastapi', 'django', 'rails', 'laravel', 'spring', 'nestjs', 'api'],
  'deploy':        ['vercel', 'netlify', 'heroku', 'railway', 'render', 'aws', 'gcp', 'azure', 'cloudflare'],
  'nube':          ['aws', 'gcp', 'azure', 'vercel', 'netlify', 'heroku', 'railway', 'render', 'cloudflare'],
  'ia':            ['openai', 'anthropic', 'claude', 'chatgpt', 'gemini', 'huggingface', 'replicate', 'groq', 'perplexity'],
  'inteligencia artificial': ['openai', 'anthropic', 'claude', 'chatgpt', 'gemini', 'huggingface'],
  'codigo':        ['github', 'gitlab', 'bitbucket', 'stackoverflow', 'codepen', 'codesandbox', 'stackblitz'],
  'código':        ['github', 'gitlab', 'bitbucket', 'stackoverflow', 'codepen', 'codesandbox', 'stackblitz'],
  'video':         ['youtube', 'vimeo', 'twitch', 'loom'],
  'diseño':        ['figma', 'canva', 'dribbble', 'behance', 'framer'],
  'diseno':        ['figma', 'canva', 'dribbble', 'behance', 'framer'],
  'docs':          ['documentation', 'docs', 'readme', 'wiki', 'notion', 'confluence'],
  'documentacion': ['documentation', 'docs', 'readme', 'wiki', 'notion', 'confluence'],
  'documentación': ['documentation', 'docs', 'readme', 'wiki', 'notion', 'confluence'],
  'redes sociales':['twitter', 'instagram', 'facebook', 'linkedin', 'tiktok', 'reddit'],
  'email':         ['gmail', 'outlook', 'mail', 'inbox', 'hotmail'],
  'correo':        ['gmail', 'outlook', 'mail', 'inbox', 'hotmail'],
  'musica':        ['spotify', 'soundcloud', 'youtube music', 'apple music'],
  'música':        ['spotify', 'soundcloud', 'youtube music', 'apple music'],
  'compras':       ['amazon', 'mercadolibre', 'ebay', 'aliexpress', 'shopify'],
  'noticias':      ['reddit', 'hackernews', 'techcrunch', 'ycombinator'],
};

function matchesLocal(q: string, tab: { title: string; url: string; summary?: string }): boolean {
  const lq = q.toLowerCase().trim();
  const text = `${tab.title} ${tab.url} ${tab.summary ?? ''}`.toLowerCase();

  if (text.includes(lq)) return true;

  const aliases = SYNONYMS[lq];
  if (aliases) {
    return aliases.some((alias) => text.includes(alias));
  }

  return false;
}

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
    return tabs.filter((t) => matchesLocal(q, t));
  })();

  const filteredArchived: ArchivedTab[] = (() => {
    const q = query.trim();
    if (!q) return archivedTabs;
    return archivedTabs.filter((t) => matchesLocal(q, t));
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
