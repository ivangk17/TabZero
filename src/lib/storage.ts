import { migrate, MIGRATIONS, pendingMigrations, SCHEMA_VERSION } from './migrations';
import {
  getStorageUsage as usage,
  read,
  registerHydrators,
  update,
  write,
} from './storageCore';

// Reexportadas: son la API de escritura de la app, y el enforcement de
// partición vive adentro de write(). Nadie debería tocar chrome.storage.local
// directo — si aparece un chrome.storage.local.set fuera de storageCore, es un bug.
export { write, onStorageError, StorageError, PartitionError } from './storageCore';
export type { StorageUsage } from './storageCore';
import type { StorageKey } from './storageKeys';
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
  archiveLimit: 500,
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

export const ALL_KEYS = [
  'tabs', 'archivedTabs', 'settings', 'lastSync',
  'duplicates', 'sessions', 'urlTags', 'tagDefinitions',
  'workspaces', 'focusState', 'timeTracking',
  'activeSession', 'lastSeenAt',
  'tabNotes', 'closedTabs', 'schemaVersion',
] as const satisfies readonly StorageKey[];

// ─── Hidratación por key ─────────────────────────────────────────────────────

// `settings` se mergea y no se reemplaza: un usuario viejo tiene guardadas las
// claves que existían entonces, y las nuevas tienen que aparecer con su default
// sin pisar las suyas. Por eso el hidratador es una función y no un valor.
registerHydrators({
  tabs:           (r) => (r as StorageData['tabs'])           ?? {},
  archivedTabs:   (r) => (r as StorageData['archivedTabs'])   ?? [],
  settings:       (r) => ({ ...DEFAULT_SETTINGS, ...((r as Partial<Settings> | undefined) ?? {}) }),
  lastSync:       (r) => (r as number)                        ?? 0,
  duplicates:     (r) => (r as StorageData['duplicates'])     ?? [],
  sessions:       (r) => (r as StorageData['sessions'])       ?? [],
  urlTags:        (r) => (r as StorageData['urlTags'])        ?? {},
  tagDefinitions: (r) => (r as StorageData['tagDefinitions']) ?? PRESET_TAG_DEFS,
  workspaces:     (r) => (r as StorageData['workspaces'])     ?? DEFAULT_WORKSPACES,
  focusState:     (r) => (r as StorageData['focusState'])     ?? null,
  timeTracking:   (r) => (r as StorageData['timeTracking'])   ?? [],
  activeSession:  (r) => (r as StorageData['activeSession'])  ?? null,
  lastSeenAt:     (r) => (r as number)                        ?? 0,
  tabNotes:       (r) => (r as StorageData['tabNotes'])       ?? {},
  closedTabs:     (r) => (r as StorageData['closedTabs'])     ?? [],
  schemaVersion:  (r) => (r as number)                        ?? SCHEMA_VERSION,
});

// ─── Migraciones ─────────────────────────────────────────────────────────────

// Una sola vez por contexto. La promesa compartida evita que una ráfaga de
// lecturas al arrancar dispare N veces el mismo chequeo; las migraciones son
// idempotentes igual, porque el popup y el worker migran sin coordinarse.
let migrationCheck: Promise<void> | null = null;

export function ensureMigrated(): Promise<void> {
  return (migrationCheck ??= (async () => {
    // Sólo las keys que las migraciones declaran, más la versión. Antes esto
    // leía el storage entero, que era el patrón que esta capa vino a sacar.
    const needed = new Set<StorageKey>(['schemaVersion']);
    for (const migration of MIGRATIONS) for (const key of migration.keys) needed.add(key);

    const raw = await read([...needed]);
    const result = migrate(raw as Record<string, unknown>);
    if (!result) return;

    console.info(
      `[TabZero] storage: migrando v${result.from} a v${SCHEMA_VERSION}`,
      pendingMigrations(result.from).map((m) => m.describe),
    );
    await write(result.patch as Partial<StorageData>);
  })());
}

// ─── Lectura ─────────────────────────────────────────────────────────────────

/** Lectura parcial. Migra una sola vez antes de la primera lectura del contexto. */
export async function readKeys<K extends StorageKey>(
  keys: readonly K[],
): Promise<Pick<StorageData, K>> {
  await ensureMigrated();
  return read(keys);
}

/** Una sola key, sin destructuring en el call site. */
export async function readKey<K extends StorageKey>(key: K): Promise<StorageData[K]> {
  return (await readKeys([key]))[key];
}

/**
 * Todo el storage. Sólo para el export y el diagnóstico.
 *
 * Ningún camino de la app debería llamarla: leer 16 keys para usar una es
 * exactamente lo que esta capa vino a sacar. Si aparece adentro de una
 * operación, es un bug.
 */
export function readAll(): Promise<StorageData> {
  return readKeys(ALL_KEYS);
}

/** Uso de cuota, desglosado por key. */
export function getStorageUsage() {
  return usage(ALL_KEYS);
}

// ─── Tabs ────────────────────────────────────────────────────────────────────

export function upsertTabRecord(tab: TabRecord): Promise<void> {
  return update(['tabs'], ({ tabs }) => ({
    tabs: { ...tabs, [tab.id]: tab },
    lastSync: Date.now(),
  }));
}

export function removeTabRecord(tabId: number): Promise<void> {
  return update(['tabs'], ({ tabs }) => {
    if (!tabs[tabId]) return null;
    const next = { ...tabs };
    delete next[tabId];
    return { tabs: next, lastSync: Date.now() };
  });
}

export function updateTabSummary(tabId: number, summary: string): Promise<void> {
  return update(['tabs'], ({ tabs }) => {
    const tab = tabs[tabId];
    if (!tab) return null;
    const next = { ...tab, summary };
    delete next.summaryError; // un resumen bueno pisa el fallo anterior
    return { tabs: { ...tabs, [tabId]: next } };
  });
}

export function setTabSummaryError(tabId: number, error: SummaryFailure): Promise<void> {
  return update(['tabs'], ({ tabs }) => {
    const tab = tabs[tabId];
    if (!tab || tab.summaryError === error) return null;
    return { tabs: { ...tabs, [tabId]: { ...tab, summaryError: error } } };
  });
}

// ─── Archivo ─────────────────────────────────────────────────────────────────

export const ARCHIVE_LIMIT_DEFAULT = 500;

/** Fracción del tope a partir de la cual conviene avisar, antes de perder nada. */
export const ARCHIVE_WARN_RATIO = 0.9;

function toArchived(tab: TabRecord): ArchivedTab {
  return {
    id:           crypto.randomUUID(),
    title:        tab.title,
    url:          tab.url,
    favIconUrl:   tab.favIconUrl,
    archivedAt:   Date.now(),
    lastAccessed: tab.lastAccessed,
    summary:      tab.summary,
    tags:         tab.tags,
  };
}

/**
 * Poda LRU: se van los de `archivedAt` más viejo.
 *
 * Pura y exportada para testearla sin chrome. No asume que la lista venga
 * ordenada — el orden natural es "más nuevo primero", pero una lista importada
 * o editada a mano puede venir de cualquier forma, y cortar por posición ahí
 * borraría entradas nuevas.
 */
export function pruneArchive(
  archived: ArchivedTab[],
  limit: number,
): { kept: ArchivedTab[]; pruned: number } {
  if (limit <= 0) return { kept: [], pruned: archived.length };
  if (archived.length <= limit) return { kept: archived, pruned: 0 };
  const kept = [...archived].sort((a, b) => b.archivedAt - a.archivedAt).slice(0, limit);
  return { kept, pruned: archived.length - limit };
}

/**
 * Archiva N tabs en UNA operación: una lectura, una escritura.
 *
 * El singular es el plural de uno. La versión anterior se llamaba dentro de un
 * bucle desde BULK_ARCHIVE y desde el auto-archivado de syncAllTabs, y cada
 * iteración leía el storage entero y reescribía el mapa `tabs` completo.
 *
 * Devuelve cuántas entradas podó, para que el llamador pueda avisar.
 */
export function archiveTabs(list: TabRecord[]): Promise<{ pruned: number; total: number }> {
  let pruned = 0;
  let total = 0;
  return update(['tabs', 'archivedTabs', 'settings'], ({ tabs, archivedTabs, settings }) => {
    if (list.length === 0) return null;

    const nextTabs = { ...tabs };
    const entries: ArchivedTab[] = [];
    for (const tab of list) {
      delete nextTabs[tab.id];
      entries.push(toArchived(tab));
    }

    const limit = settings.archiveLimit ?? ARCHIVE_LIMIT_DEFAULT;
    const result = pruneArchive([...entries, ...archivedTabs], limit);
    pruned = result.pruned;
    total = result.kept.length;

    return { tabs: nextTabs, archivedTabs: result.kept, lastSync: Date.now() };
  }).then(() => ({ pruned, total }));
}

export function archiveTab(tab: TabRecord): Promise<{ pruned: number; total: number }> {
  return archiveTabs([tab]);
}

export function deleteArchivedTab(id: string): Promise<void> {
  return update(['archivedTabs'], ({ archivedTabs }) => ({
    archivedTabs: archivedTabs.filter((t) => t.id !== id),
  }));
}

export async function restoreArchivedTab(id: string): Promise<string | null> {
  let url: string | null = null;
  await update(['archivedTabs'], ({ archivedTabs }) => {
    const tab = archivedTabs.find((t) => t.id === id);
    if (!tab) return null;
    url = tab.url;
    return { archivedTabs: archivedTabs.filter((t) => t.id !== id) };
  });
  return url;
}

export function clearArchive(): Promise<void> {
  return write({ archivedTabs: [] });
}

export function updateArchivedTabTitle(id: string, title: string): Promise<void> {
  return update(['archivedTabs'], ({ archivedTabs }) => ({
    archivedTabs: archivedTabs.map((t) => (t.id === id ? { ...t, title } : t)),
  }));
}

// ─── Settings ────────────────────────────────────────────────────────────────

export function updateSettings(patch: Partial<Settings>): Promise<void> {
  return update(['settings'], ({ settings }) => ({ settings: { ...settings, ...patch } }));
}

// ─── Reemplazos totales ──────────────────────────────────────────────────────
// Reciben el valor entero, así que no leen antes: no hay RMW que serializar.

export const saveUrlTags = (urlTags: Record<string, string[]>) => write({ urlTags });
export const saveTagDefinitions = (tagDefinitions: TagDef[]) => write({ tagDefinitions });
export const saveDuplicates = (duplicates: DuplicateGroup[]) => write({ duplicates });
export const saveSessions = (sessions: SavedSession[]) => write({ sessions });
export const saveWorkspaces = (workspaces: Workspace[]) => write({ workspaces });
export const saveFocusState = (focusState: FocusState | null) => write({ focusState });
export const saveTimeTracking = (timeTracking: TimeEntry[]) => write({ timeTracking });

/** RMW sobre timeTracking: purgar y acumular sin leer nada más. */
export function updateTimeTracking(mutate: (current: TimeEntry[]) => TimeEntry[]): Promise<void> {
  return update(['timeTracking'], ({ timeTracking }) => ({ timeTracking: mutate(timeTracking) }));
}
export const saveActiveSession = (activeSession: ActiveSession | null) => write({ activeSession });
export const saveLastSeenAt = (lastSeenAt: number) => write({ lastSeenAt });
export const saveTabNotes = (tabNotes: Record<string, string>) => write({ tabNotes });
export const saveClosedTabs = (closedTabs: ClosedTab[]) => write({ closedTabs });

// ─── Historial de cerradas ───────────────────────────────────────────────────

export const CLOSED_TABS_LIMIT = 30;

export function pushClosedTab(tab: { title: string; url: string; favIconUrl?: string }): Promise<void> {
  return update(['closedTabs'], ({ closedTabs }) => {
    const entry: ClosedTab = {
      id: crypto.randomUUID(),
      title: tab.title,
      url: tab.url,
      favIconUrl: tab.favIconUrl,
      closedAt: Date.now(),
    };
    return { closedTabs: [entry, ...closedTabs].slice(0, CLOSED_TABS_LIMIT) };
  });
}

// ─── Declaración para el test de partición ───────────────────────────────────

/**
 * Qué keys escribe cada mutador exportado.
 *
 * No es documentación: `storage.partition.test.ts` la usa para verificar que
 * ningún archivo del popup importe un mutador de keys del background, y que
 * ningún export de este módulo quede sin clasificar. Agregar un mutador y
 * olvidarse de anotarlo acá rompe la suite.
 */
export const MUTATOR_KEYS = {
  upsertTabRecord:        ['tabs'],
  removeTabRecord:        ['tabs'],
  updateTabSummary:       ['tabs'],
  setTabSummaryError:     ['tabs'],
  archiveTabs:            ['tabs', 'archivedTabs'],
  archiveTab:             ['tabs', 'archivedTabs'],
  deleteArchivedTab:      ['archivedTabs'],
  restoreArchivedTab:     ['archivedTabs'],
  clearArchive:           ['archivedTabs'],
  updateArchivedTabTitle: ['archivedTabs'],
  pushClosedTab:          ['closedTabs'],
  saveClosedTabs:         ['closedTabs'],
  saveDuplicates:         ['duplicates'],
  saveFocusState:         ['focusState'],
  saveTimeTracking:       ['timeTracking'],
  updateTimeTracking:     ['timeTracking'],
  saveActiveSession:      ['activeSession'],
  saveLastSeenAt:         ['lastSeenAt'],
  updateSettings:         ['settings'],
  saveUrlTags:            ['urlTags'],
  saveTabNotes:           ['tabNotes'],
  saveSessions:           ['sessions'],
  saveWorkspaces:         ['workspaces'],
  saveTagDefinitions:     ['tagDefinitions'],
  write:                  [],  // genérica: el chequeo lo hace en runtime
} as const satisfies Record<string, readonly StorageKey[]>;

/** Exports de este módulo que no escriben nada. */
export const NON_MUTATORS = [
  'DEFAULT_SETTINGS', 'PRESET_TAG_DEFS', 'DEFAULT_WORKSPACES', 'ALL_KEYS',
  'ARCHIVE_LIMIT_DEFAULT', 'ARCHIVE_WARN_RATIO', 'CLOSED_TABS_LIMIT',
  'ensureMigrated', 'readKeys', 'readKey', 'readAll', 'getStorageUsage',
  'pruneArchive', 'StorageError', 'PartitionError', 'onStorageError',
] as const;

