// ─── Tab lifecycle status ────────────────────────────────────────────────────

export type TabStatus = 'active' | 'dormant' | 'forgotten';
export type FilterStatus = 'all' | TabStatus | 'archived' | 'workspaces' | 'sessions' | 'stats' | 'closed';

// ─── Live tab record ─────────────────────────────────────────────────────────

/**
 * Por qué no se pudo leer la página para resumirla. Un resumen hecho sin el
 * contenido de la página sería title + URL presentado como si fuera del texto,
 * así que no se genera: se guarda la causa y se muestra.
 */
export type SummaryFailure = 'no-permission' | 'not-injectable' | 'injection-failed';

export interface TabRecord {
  id: number;
  title: string;
  url: string;
  favIconUrl?: string;
  windowId: number;
  status: TabStatus;
  lastAccessed: number;
  visitCount: number;
  summary?: string;
  /** Por qué no se pudo resumir. Excluyente con `summary`. */
  summaryError?: SummaryFailure;
  pinned: boolean;
  groupId?: number;
  tags: string[];
  workspaceId?: string;
}

// ─── Archived tab ────────────────────────────────────────────────────────────

export interface ArchivedTab {
  id: string;
  title: string;
  url: string;
  favIconUrl?: string;
  archivedAt: number;
  lastAccessed: number;
  summary?: string;
  tags: string[];
}

// ─── Aggregated stats ────────────────────────────────────────────────────────

export interface TabStats {
  total: number;
  active: number;
  dormant: number;
  forgotten: number;
  archived: number;
}

// ─── AI provider ─────────────────────────────────────────────────────────────

export type AiProvider = 'anthropic' | 'openrouter' | 'gemini' | 'deepseek';

// ─── User settings ───────────────────────────────────────────────────────────

export interface Settings {
  aiProvider: AiProvider;
  anthropicApiKey: string;
  openrouterApiKey: string;
  googleApiKey: string;
  deepseekApiKey: string;
  activeThresholdMinutes: number;
  dormantThresholdHours: number;
  autoArchiveForgotten: boolean;
  summaryEnabled: boolean;
  summaryModel: string;
  productiveSites: string[];
  distractionSites: string[];
  tabCountAlert: boolean;
  tabCountAlertThreshold: number;
  /** Tope de tabs archivadas. Al pasarlo se podan las más viejas. */
  archiveLimit: number;
}

// ─── Closed tab history ──────────────────────────────────────────────────────

export interface ClosedTab {
  id: string;
  title: string;
  url: string;
  favIconUrl?: string;
  closedAt: number;
}

// ─── Tags (Feature 5) ────────────────────────────────────────────────────────

export interface TagDef {
  id: string;
  name: string;
  color: string;
}

// ─── Duplicate Detection (Feature 1) ─────────────────────────────────────────

export interface DuplicateGroup {
  type: 'exact' | 'similar';
  tabIds: number[];
}

// ─── Sessions (Feature 4) ────────────────────────────────────────────────────

interface SessionTab {
  url: string;
  title: string;
  favIconUrl?: string;
  summary?: string;
}

export interface SavedSession {
  id: string;
  name: string;
  tabs: SessionTab[];
  createdAt: number;
  tabCount: number;
}

// ─── Workspaces (Feature 3) ──────────────────────────────────────────────────

export interface Workspace {
  id: string;
  name: string;
  color: string;
  domains: string[];
}

// ─── Focus Mode (Feature 6) ──────────────────────────────────────────────────

export interface FocusState {
  active: boolean;
  /** Lifecycle guard against double teardown. Legacy states without it read as 'active'. */
  phase: 'active' | 'ending' | 'ended';
  /** When the current teardown claimed the session; refreshed as it makes progress. */
  endingSince?: number;
  allowedUrls: string[];
  savedTabUrls: string[];
  startedAt: number;
  durationMinutes: number;
  pomodoroEnabled: boolean;
}

// ─── Time Tracking (Feature 7) ───────────────────────────────────────────────

export interface TimeEntry {
  domain: string;
  seconds: number;
  date: string; // "YYYY-MM-DD"
}

/**
 * The tab currently being timed. Persisted (not module state) because the MV3
 * service worker dies after ~30s idle — anything in memory is lost time.
 */
export interface ActiveSession {
  tabId: number;
  url: string;
  domain: string;
  startedAt: number;
}

// ─── Chrome storage shape ────────────────────────────────────────────────────

export interface StorageData {
  tabs: Record<number, TabRecord>;
  archivedTabs: ArchivedTab[];
  settings: Settings;
  lastSync: number;
  duplicates: DuplicateGroup[];
  sessions: SavedSession[];
  urlTags: Record<string, string[]>;
  tagDefinitions: TagDef[];
  workspaces: Workspace[];
  focusState: FocusState | null;
  timeTracking: TimeEntry[];
  activeSession: ActiveSession | null;
  /** Last instant the browser was proven alive. Watermark for time crediting. */
  lastSeenAt: number;
  tabNotes: Record<string, string>;
  closedTabs: ClosedTab[];
  /** Versión del esquema con la que se escribió. Ver lib/migrations.ts. */
  schemaVersion: number;
}

// ─── Messages popup ↔ background ────────────────────────────────────────────

export type BgMessage =
  | { type: 'SYNC_NOW' }
  | { type: 'GENERATE_SUMMARY'; tabId: number }
  | { type: 'FOCUS_TAB'; tabId: number; windowId: number }
  | { type: 'ARCHIVE_TAB'; tabId: number }
  | { type: 'CLOSE_DUPLICATES'; keepId: number; closeIds: number[] }
  | { type: 'START_FOCUS'; allowedTabIds: number[]; durationMinutes: number; pomodoroEnabled: boolean }
  | { type: 'END_FOCUS' }
  | { type: 'BULK_ARCHIVE'; tabIds: number[] }
  // El popup no escribe archivedTabs ni closedTabs: son del background. Estas
  // cuatro existen para que la partición de lib/storageKeys.ts se cumpla sin
  // que el popup pierda ninguna operación. Ver DECISIONS.md.
  | { type: 'DELETE_ARCHIVED'; id: string }
  | { type: 'RESTORE_ARCHIVED'; id: string }
  | { type: 'CLEAR_ARCHIVE' }
  | { type: 'RENAME_ARCHIVED'; id: string; title: string }
  | { type: 'CLEAR_CLOSED' }
  // Las seis keys que la UI escribía directo. El side panel es por ventana, así
  // que dos ventanas serían dos escritores de las mismas keys sin lock entre
  // ellos. Ahora escribe sólo el background. Ver DECISIONS.md.
  | { type: 'SAVE_SETTINGS'; patch: Partial<Settings> }
  | { type: 'SAVE_WORKSPACES'; workspaces: Workspace[] }
  | { type: 'SAVE_SESSIONS'; sessions: SavedSession[] }
  | { type: 'SAVE_URL_TAGS'; urlTags: Record<string, string[]> }
  | { type: 'SAVE_TAG_DEFS'; tagDefinitions: TagDef[] }
  | { type: 'SAVE_TAB_NOTES'; tabNotes: Record<string, string> };

