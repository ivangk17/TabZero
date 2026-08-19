import { migrate, pendingMigrations, SCHEMA_VERSION } from './migrations';
import type {
  ActiveSession,
  ArchivedTab,
  ClosedTab,
  DuplicateGroup,
  FocusState,
  SavedSession,
  Settings,
  SummaryFailure,
  StorageData,
  TabRecord,
  TagDef,
  TimeEntry,
  Workspace,
} from '../types';

export const DEFAULT_SETTINGS: Settings = {
  aiProvider: 'anthropic',
  anthropicApiKey: '',
  openrouterApiKey: '',
  googleApiKey: '',
  deepseekApiKey: '',
  activeThresholdMinutes: 30,
  dormantThresholdHours: 48,
  autoArchiveForgotten: false,
  summaryEnabled: true,
  summaryModel: 'claude-haiku-4-5-20251001',
  productiveSites: [
    'github.com', 'stackoverflow.com', 'docs.google.com', 'notion.so',
    'figma.com', 'gitlab.com', 'linear.app', 'vercel.com', 'localhost',
    'developer.mozilla.org', 'npmjs.com', 'mongodb.com', 'supabase.com',
    'postgresql.org', 'prisma.io', 'railway.app', 'render.com',
  ],
  distractionSites: [
    'youtube.com', 'instagram.com', 'twitter.com', 'x.com', 'reddit.com',
    'tiktok.com', 'facebook.com', 'netflix.com', 'twitch.tv',
  ],
  tabCountAlert: false,
  tabCountAlertThreshold: 30,
};

export const PRESET_TAG_DEFS: TagDef[] = [
  { id: 'read-later',  name: 'leer después',   color: '#4A9EFF' },
  { id: 'urgent',      name: 'urgente',         color: '#FF4A4A' },
  { id: 'share',       name: 'para compartir',  color: '#4AFF7A' },
  { id: 'reference',   name: 'referencia',      color: '#A855F7' },
];

export const DEFAULT_WORKSPACES: Workspace[] = [
  {
    id: 'work',
    name: 'Trabajo',
    color: '#4DFFD2',
    domains: ['github.com', 'gitlab.com', 'linear.app', 'figma.com', 'notion.so', 'slack.com', 'docs.google.com', 'jira.atlassian.com', 'vercel.com'],
  },
  {
    id: 'study',
    name: 'Estudio',
    color: '#4A9EFF',
    domains: ['wikipedia.org', 'scholar.google.com', 'coursera.org', 'udemy.com', 'developer.mozilla.org', 'stackoverflow.com'],
  },
  {
    id: 'social',
    name: 'Social',
    color: '#A855F7',
    domains: ['instagram.com', 'twitter.com', 'x.com', 'facebook.com', 'web.whatsapp.com', 'discord.com'],
  },
  {
    id: 'shopping',
    name: 'Compras',
    color: '#FF9500',
    domains: ['mercadolibre.com', 'amazon.com', 'tiendanube.com', 'ebay.com'],
  },
  {
    id: 'fun',
    name: 'Entretenimiento',
    color: '#FF4A4A',
    domains: ['youtube.com', 'netflix.com', 'twitch.tv', 'spotify.com', 'reddit.com', 'tiktok.com'],
  },
];

const ALL_KEYS = [
  'tabs', 'archivedTabs', 'settings', 'lastSync',
  'duplicates', 'sessions', 'urlTags', 'tagDefinitions',
  'workspaces', 'focusState', 'timeTracking',
  'activeSession', 'lastSeenAt',
  'tabNotes', 'closedTabs',
  'schemaVersion',
] as const;

// ─── Migraciones ─────────────────────────────────────────────────────────────

// Una vez por contexto alcanza: después del primer write la versión ya está en
// storage y migrate() corta en la comparación. El flag sólo evita que una
// ráfaga de lecturas concurrentes al arrancar escriba el mismo patch N veces.
let schemaChecked = false;

/**
 * Deja el storage crudo en la versión de este build. Devuelve el crudo ya
 * migrado, para que quien llamó no lea la forma vieja que acaba de reemplazar.
 */
async function applyMigrations(raw: Record<string, unknown>): Promise<Record<string, unknown>> {
  if (schemaChecked) return raw;
  const result = migrate(raw);
  schemaChecked = true;
  if (!result) return raw;

  console.info(
    `[TabZero] storage: migrando v${result.from} → v${SCHEMA_VERSION}`,
    pendingMigrations(result.from).map((m) => m.describe),
  );
  await set(result.patch as Partial<StorageData>);
  return { ...raw, ...result.patch };
}

// ─── Read ────────────────────────────────────────────────────────────────────

export function getStorage(): Promise<StorageData> {
  return new Promise((resolve) => {
    chrome.storage.local.get([...ALL_KEYS], async (raw) => {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any -- storage crudo:
      // la forma la imponen los ?? de abajo, igual que antes de las migraciones.
      const result = (await applyMigrations(raw as Record<string, unknown>)) as Record<string, any>;
      resolve({
        tabs:           result['tabs']           ?? {},
        archivedTabs:   result['archivedTabs']   ?? [],
        settings:       { ...DEFAULT_SETTINGS, ...(result['settings'] ?? {}) },
        lastSync:       result['lastSync']       ?? 0,
        duplicates:     result['duplicates']     ?? [],
        sessions:       result['sessions']       ?? [],
        urlTags:        result['urlTags']        ?? {},
        tagDefinitions: result['tagDefinitions'] ?? PRESET_TAG_DEFS,
        workspaces:     result['workspaces']     ?? DEFAULT_WORKSPACES,
        focusState:     result['focusState']     ?? null,
        timeTracking:   result['timeTracking']   ?? [],
        activeSession:  result['activeSession']  ?? null,
        lastSeenAt:     result['lastSeenAt']     ?? 0,
        tabNotes:       result['tabNotes']       ?? {},
        closedTabs:     result['closedTabs']     ?? [],
        schemaVersion:  (result['schemaVersion'] as number | undefined) ?? SCHEMA_VERSION,
      });
    });
  });
}

// ─── Generic set ─────────────────────────────────────────────────────────────

function set(data: Partial<StorageData>): Promise<void> {
  return new Promise((resolve) => chrome.storage.local.set(data, resolve));
}

// ─── Tabs ────────────────────────────────────────────────────────────────────

export async function upsertTabRecord(tab: TabRecord): Promise<void> {
  const { tabs } = await getStorage();
  tabs[tab.id] = tab;
  await set({ tabs, lastSync: Date.now() });
}

export async function removeTabRecord(tabId: number): Promise<void> {
  const { tabs } = await getStorage();
  delete tabs[tabId];
  await set({ tabs, lastSync: Date.now() });
}

export async function archiveTab(tab: TabRecord): Promise<void> {
  const { tabs, archivedTabs } = await getStorage();
  const entry: ArchivedTab = {
    id:           crypto.randomUUID(),
    title:        tab.title,
    url:          tab.url,
    favIconUrl:   tab.favIconUrl,
    archivedAt:   Date.now(),
    lastAccessed: tab.lastAccessed,
    summary:      tab.summary,
    tags:         tab.tags,
  };
  delete tabs[tab.id];
  archivedTabs.unshift(entry);
  await set({ tabs, archivedTabs, lastSync: Date.now() });
}

export async function deleteArchivedTab(id: string): Promise<void> {
  const { archivedTabs } = await getStorage();
  await set({ archivedTabs: archivedTabs.filter((t) => t.id !== id) });
}

export async function restoreArchivedTab(id: string): Promise<string | null> {
  const { archivedTabs } = await getStorage();
  const tab = archivedTabs.find((t) => t.id === id);
  if (!tab) return null;
  await set({ archivedTabs: archivedTabs.filter((t) => t.id !== id) });
  return tab.url;
}

export async function clearArchive(): Promise<void> {
  await set({ archivedTabs: [] });
}

export async function updateTabSummary(tabId: number, summary: string): Promise<void> {
  const { tabs } = await getStorage();
  if (tabs[tabId]) {
    tabs[tabId]!.summary = summary;
    delete tabs[tabId]!.summaryError; // un resumen bueno pisa el fallo anterior
    await set({ tabs });
  }
}

/** Deja anotado por qué no se pudo resumir. No-op si ya está anotado igual. */
export async function setTabSummaryError(tabId: number, error: SummaryFailure): Promise<void> {
  const { tabs } = await getStorage();
  const tab = tabs[tabId];
  if (!tab || tab.summaryError === error) return;
  tab.summaryError = error;
  await set({ tabs });
}

// ─── Settings ────────────────────────────────────────────────────────────────

export async function updateSettings(patch: Partial<Settings>): Promise<void> {
  const { settings } = await getStorage();
  await set({ settings: { ...settings, ...patch } });
}

// ─── Tags (Feature 5) ────────────────────────────────────────────────────────

export async function saveUrlTags(urlTags: Record<string, string[]>): Promise<void> {
  await set({ urlTags });
}

export async function saveTagDefinitions(tagDefinitions: TagDef[]): Promise<void> {
  await set({ tagDefinitions });
}

// ─── Duplicates (Feature 1) ──────────────────────────────────────────────────

export async function saveDuplicates(duplicates: DuplicateGroup[]): Promise<void> {
  await set({ duplicates });
}

// ─── Sessions (Feature 4) ────────────────────────────────────────────────────

export async function saveSessions(sessions: SavedSession[]): Promise<void> {
  await set({ sessions });
}

// ─── Workspaces (Feature 3) ──────────────────────────────────────────────────

export async function saveWorkspaces(workspaces: Workspace[]): Promise<void> {
  await set({ workspaces });
}

// ─── Focus Mode (Feature 6) ──────────────────────────────────────────────────

export async function saveFocusState(focusState: FocusState | null): Promise<void> {
  await set({ focusState });
}

// ─── Time Tracking (Feature 7) ───────────────────────────────────────────────

export async function saveTimeTracking(timeTracking: TimeEntry[]): Promise<void> {
  await set({ timeTracking });
}

export async function saveActiveSession(activeSession: ActiveSession | null): Promise<void> {
  await set({ activeSession });
}

export async function saveLastSeenAt(lastSeenAt: number): Promise<void> {
  await set({ lastSeenAt });
}

// ─── Tab Notes ───────────────────────────────────────────────────────────────

export async function saveTabNotes(tabNotes: Record<string, string>): Promise<void> {
  await set({ tabNotes });
}

// ─── Closed Tabs History ─────────────────────────────────────────────────────

const CLOSED_TABS_LIMIT = 30;

export async function pushClosedTab(tab: { title: string; url: string; favIconUrl?: string }): Promise<void> {
  const { closedTabs } = await getStorage();
  const entry: ClosedTab = {
    id: crypto.randomUUID(),
    title: tab.title,
    url: tab.url,
    favIconUrl: tab.favIconUrl,
    closedAt: Date.now(),
  };
  const updated = [entry, ...closedTabs].slice(0, CLOSED_TABS_LIMIT);
  await set({ closedTabs: updated });
}

export async function saveClosedTabs(closedTabs: ClosedTab[]): Promise<void> {
  await set({ closedTabs });
}

// ─── Archived tab title edit ─────────────────────────────────────────────────

export async function updateArchivedTabTitle(id: string, title: string): Promise<void> {
  const { archivedTabs } = await getStorage();
  await set({ archivedTabs: archivedTabs.map((t) => t.id === id ? { ...t, title } : t) });
}
