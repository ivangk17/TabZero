import { useCallback, useEffect, useState } from 'react';
import {
  archiveTab as archiveTabStorage,

  onStorageError,
  type StorageError,
  readAll,

  saveTabNotes,
  saveTagDefinitions,
  saveSessions,
  saveUrlTags,
  saveWorkspaces,
  updateSettings,
} from '../lib/storage';
import { toggleTag } from '../services/tagManager';
import { createSession, SESSION_LIMIT } from '../services/sessionManager';
import { getWorkspaceTabs } from '../services/workspaceManager';
import { getDomain, matchesAnyDomain } from '../lib/utils';
import type {
  ArchivedTab,
  ClosedTab,
  DuplicateGroup,
  FilterStatus,
  FocusState,
  SavedSession,
  Settings,
  TabRecord,
  TabStats,
  TagDef,
  TimeEntry,
  Workspace,
} from '../types';

interface UseTabsReturn {
  // Core
  tabs: TabRecord[];
  archivedTabs: ArchivedTab[];
  settings: Settings | null;
  loading: boolean;
  filter: FilterStatus;
  stats: TabStats;
  setFilter: (f: FilterStatus) => void;
  archiveTab: (tab: TabRecord) => Promise<void>;
  deleteFromArchive: (id: string) => Promise<void>;
  restoreFromArchive: (id: string) => Promise<void>;
  clearAllArchive: () => Promise<void>;
  focusTab: (tabId: number, windowId: number) => void;
  saveSettings: (patch: Partial<Settings>) => Promise<void>;
  syncNow: () => void;
  reload: () => Promise<void>;
  // Raw tabs (all, unfiltered by status)
  allLiveTabs: TabRecord[];
  // Feature 1: Duplicates
  duplicates: DuplicateGroup[];
  closeDuplicates: (keepId: number, closeIds: number[]) => void;
  // Feature 2: Distraction (settings already has productiveSites/distractionSites)
  // Feature 3: Workspaces
  workspaces: Workspace[];
  workspaceFilter: string | null;
  setWorkspaceFilter: (id: string | null) => void;
  saveWorkspacesData: (ws: Workspace[]) => Promise<void>;
  getTabsForWorkspace: (workspaceId: string) => TabRecord[];
  // Feature 4: Sessions
  sessions: SavedSession[];
  saveCurrentSession: (name: string) => Promise<string | null>;
  restoreSession: (id: string) => Promise<void>;
  deleteSession: (id: string) => Promise<void>;
  // Feature 5: Tags
  urlTags: Record<string, string[]>;
  tagDefinitions: TagDef[];
  toggleUrlTag: (url: string, tagId: string) => Promise<void>;
  saveTagDefs: (defs: TagDef[]) => Promise<void>;
  tagFilter: string | null;
  setTagFilter: (id: string | null) => void;
  // Feature 6: Focus
  focusState: FocusState | null;
  startFocus: (allowedTabIds: number[], durationMinutes: number, pomodoroEnabled: boolean) => void;
  endFocus: () => void;
  // Feature 7: Time Tracking
  timeTracking: TimeEntry[];
  /** Último fallo de escritura, para mostrarlo. null si no hubo. */
  storageError: string | null;
  dismissStorageError: () => void;
  // Feature 8: Notes
  tabNotes: Record<string, string>;
  saveNote: (url: string, note: string) => Promise<void>;
  // Feature 9: Closed tabs history
  closedTabs: ClosedTab[];
  restoreClosedTab: (url: string) => void;
  clearClosedHistory: () => Promise<void>;
  // Feature 10: Bulk archive
  bulkArchive: (tabIds: number[]) => void;
  // Feature 11: Edit archived title
  editArchivedTitle: (id: string, title: string) => Promise<void>;
}

export function useTabs(): UseTabsReturn {
  const [allTabs, setAllTabs]           = useState<Record<number, TabRecord>>({});
  const [archivedTabs, setArchived]     = useState<ArchivedTab[]>([]);
  const [settings, setSettings]         = useState<Settings | null>(null);
  const [loading, setLoading]           = useState(true);
  const [filter, setFilter]             = useState<FilterStatus>('active');
  // Feature 1
  const [duplicates, setDuplicates]     = useState<DuplicateGroup[]>([]);
  // Feature 3
  const [workspaces, setWorkspaces]     = useState<Workspace[]>([]);
  const [workspaceFilter, setWorkspaceFilter] = useState<string | null>(null);
  // Feature 4
  const [sessions, setSessions]         = useState<SavedSession[]>([]);
  // Feature 5
  const [urlTags, setUrlTags]           = useState<Record<string, string[]>>({});
  const [tagDefinitions, setTagDefs]    = useState<TagDef[]>([]);
  const [tagFilter, setTagFilter]       = useState<string | null>(null);
  // Feature 6
  const [focusState, setFocusState]     = useState<FocusState | null>(null);
  // Feature 7
  const [timeTracking, setTimeTracking] = useState<TimeEntry[]>([]);
  // Un write que falla por cuota no puede quedar en la consola: es dato del
  // usuario que no se guardó y sólo él puede liberar espacio.
  const [storageError, setStorageError] = useState<string | null>(null);
  // Feature 8-9
  const [tabNotes, setTabNotes]         = useState<Record<string, string>>({});
  const [closedTabs, setClosedTabs]     = useState<ClosedTab[]>([]);

  useEffect(() => {
    onStorageError((error: StorageError) => {
      setStorageError(
        error.quotaExceeded
          ? 'Se llenó el espacio de la extensión. Lo último no se guardó. Bajá el tope del archivo en Configuración o limpiá el historial.'
          : `No se pudo guardar: ${error.message}`,
      );
    });
  }, []);

  const reload = useCallback(async () => {
    const data = await readAll();
    setAllTabs(data.tabs);
    setArchived(data.archivedTabs);
    setSettings(data.settings);
    setDuplicates(data.duplicates);
    setWorkspaces(data.workspaces);
    setSessions(data.sessions);
    setUrlTags(data.urlTags);
    setTagDefs(data.tagDefinitions);
    setFocusState(data.focusState);
    setTimeTracking(data.timeTracking);
    setTabNotes(data.tabNotes);
    setClosedTabs(data.closedTabs);
    setLoading(false);
  }, []);

  useEffect(() => {
    reload();

    const listener = (changes: Record<string, chrome.storage.StorageChange>) => {
      if (changes['tabs'])           setAllTabs(changes['tabs'].newValue ?? {});
      if (changes['archivedTabs'])   setArchived(changes['archivedTabs'].newValue ?? []);
      if (changes['settings'])       setSettings(changes['settings'].newValue ?? null);
      if (changes['duplicates'])     setDuplicates(changes['duplicates'].newValue ?? []);
      if (changes['workspaces'])     setWorkspaces(changes['workspaces'].newValue ?? []);
      if (changes['sessions'])       setSessions(changes['sessions'].newValue ?? []);
      if (changes['urlTags'])        setUrlTags(changes['urlTags'].newValue ?? {});
      if (changes['tagDefinitions']) setTagDefs(changes['tagDefinitions'].newValue ?? []);
      if (changes['focusState'])     setFocusState(changes['focusState'].newValue ?? null);
      if (changes['timeTracking'])   setTimeTracking(changes['timeTracking'].newValue ?? []);
      if (changes['tabNotes'])       setTabNotes(changes['tabNotes'].newValue ?? {});
      if (changes['closedTabs'])     setClosedTabs(changes['closedTabs'].newValue ?? []);
    };

    chrome.storage.local.onChanged.addListener(listener);
    return () => chrome.storage.local.onChanged.removeListener(listener);
  }, [reload]);

  // ─── Core operations ────────────────────────────────────────────────────────

  const archiveTab = useCallback(async (tab: TabRecord) => {
    await archiveTabStorage(tab);
    await chrome.tabs.remove(tab.id).catch(() => undefined);
    await reload();
  }, [reload]);

  // archivedTabs y closedTabs son del background: el popup pide por mensaje en
  // vez de escribir. Es lo que hace que la partición de lib/storageKeys.ts sea
  // real y no una convención — write() tira si el popup las toca.
  const deleteFromArchive = useCallback(async (id: string) => {
    await chrome.runtime.sendMessage({ type: 'DELETE_ARCHIVED', id }).catch(() => undefined);
    await reload();
  }, [reload]);

  const restoreFromArchive = useCallback(async (id: string) => {
    await chrome.runtime.sendMessage({ type: 'RESTORE_ARCHIVED', id }).catch(() => undefined);
    await reload();
  }, [reload]);

  const clearAllArchive = useCallback(async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_ARCHIVE' }).catch(() => undefined);
    await reload();
  }, [reload]);

  const focusTab = useCallback((tabId: number, windowId: number) => {
    chrome.tabs.update(tabId, { active: true });
    chrome.windows.update(windowId, { focused: true });
  }, []);

  const saveSettings = useCallback(async (patch: Partial<Settings>) => {
    await updateSettings(patch);
    await reload();
  }, [reload]);

  const syncNow = useCallback(() => {
    chrome.runtime.sendMessage({ type: 'SYNC_NOW' }).catch(() => undefined);
  }, []);

  // ─── Feature 1: Duplicates ───────────────────────────────────────────────────

  const closeDuplicates = useCallback((keepId: number, closeIds: number[]) => {
    chrome.runtime.sendMessage({ type: 'CLOSE_DUPLICATES', keepId, closeIds }).catch(() => undefined);
  }, []);

  // ─── Feature 3: Workspaces ───────────────────────────────────────────────────

  const saveWorkspacesData = useCallback(async (ws: Workspace[]) => {
    await saveWorkspaces(ws);
    await reload();
  }, [reload]);

  const getTabsForWorkspace = useCallback((workspaceId: string) => {
    return getWorkspaceTabs(Object.values(allTabs), workspaceId, workspaces);
  }, [allTabs, workspaces]);

  // ─── Feature 4: Sessions ─────────────────────────────────────────────────────

  const saveCurrentSession = useCallback(async (name: string): Promise<string | null> => {
    if (sessions.length >= SESSION_LIMIT) return 'Límite de 20 sesiones alcanzado.';
    const liveTabs = Object.values(allTabs);
    const session = createSession(name, liveTabs);
    await saveSessions([session, ...sessions]);
    await reload();
    return null;
  }, [sessions, allTabs, reload]);

  const restoreSession = useCallback(async (id: string) => {
    const session = sessions.find((s) => s.id === id);
    if (!session) return;
    for (const tab of session.tabs) {
      chrome.tabs.create({ url: tab.url });
    }
  }, [sessions]);

  const deleteSession = useCallback(async (id: string) => {
    await saveSessions(sessions.filter((s) => s.id !== id));
    await reload();
  }, [sessions, reload]);

  // ─── Feature 5: Tags ─────────────────────────────────────────────────────────

  const toggleUrlTag = useCallback(async (url: string, tagId: string) => {
    const next = toggleTag(url, tagId, urlTags);
    await saveUrlTags(next);
    await reload();
  }, [urlTags, reload]);

  const saveTagDefs = useCallback(async (defs: TagDef[]) => {
    await saveTagDefinitions(defs);
    await reload();
  }, [reload]);

  // ─── Feature 6: Focus ────────────────────────────────────────────────────────

  const startFocus = useCallback((allowedTabIds: number[], durationMinutes: number, pomodoroEnabled: boolean) => {
    chrome.runtime.sendMessage({ type: 'START_FOCUS', allowedTabIds, durationMinutes, pomodoroEnabled }).catch(() => undefined);
  }, []);

  const endFocus = useCallback(() => {
    chrome.runtime.sendMessage({ type: 'END_FOCUS' }).catch(() => undefined);
  }, []);

  // ─── Feature 8: Notes ────────────────────────────────────────────────────────

  const saveNote = useCallback(async (url: string, note: string) => {
    const next = { ...tabNotes };
    if (note.trim()) next[url] = note.trim();
    else delete next[url];
    await saveTabNotes(next);
    await reload();
  }, [tabNotes, reload]);

  // ─── Feature 9: Closed tabs history ─────────────────────────────────────────

  const restoreClosedTab = useCallback((url: string) => {
    chrome.tabs.create({ url });
  }, []);

  const clearClosedHistory = useCallback(async () => {
    await chrome.runtime.sendMessage({ type: 'CLEAR_CLOSED' }).catch(() => undefined);
    await reload();
  }, [reload]);

  // ─── Feature 10: Bulk archive ────────────────────────────────────────────────

  const bulkArchive = useCallback((tabIds: number[]) => {
    chrome.runtime.sendMessage({ type: 'BULK_ARCHIVE', tabIds }).catch(() => undefined);
  }, []);

  // ─── Feature 11: Edit archived title ────────────────────────────────────────

  const editArchivedTitle = useCallback(async (id: string, title: string) => {
    await chrome.runtime.sendMessage({ type: 'RENAME_ARCHIVED', id, title }).catch(() => undefined);
    await reload();
  }, [reload]);

  // ─── Derived values ──────────────────────────────────────────────────────────

  const liveTabs = Object.values(allTabs);

  const stats: TabStats = (() => {
    let active = 0, dormant = 0, forgotten = 0;
    for (const t of liveTabs) {
      if (t.status === 'active') active++;
      else if (t.status === 'dormant') dormant++;
      else if (t.status === 'forgotten') forgotten++;
    }
    return { total: liveTabs.length, active, dormant, forgotten, archived: archivedTabs.length };
  })();

  // Status filter (workspaces/sessions/stats handled by App view switching)
  const statusFiltered =
    filter === 'archived' || filter === 'closed'
      ? []
      : filter === 'all' || filter === 'workspaces' || filter === 'sessions' || filter === 'stats'
      ? liveTabs
      : liveTabs.filter((t) => t.status === filter);

  // Workspace filter
  const workspaceFiltered = workspaceFilter
    ? statusFiltered.filter((t) => {
        const ws = workspaces.find((w) => w.id === workspaceFilter);
        return ws ? matchesAnyDomain(getDomain(t.url), ws.domains) : false;
      })
    : statusFiltered;

  // Tag filter
  const tabs = tagFilter
    ? workspaceFiltered.filter((t) => (urlTags[t.url] ?? t.tags).includes(tagFilter))
    : workspaceFiltered;

  const displayedArchived = filter === 'archived' ? archivedTabs : [];

  return {
    tabs,
    archivedTabs: displayedArchived,
    allLiveTabs: liveTabs,
    settings,
    loading,
    filter,
    stats,
    setFilter,
    archiveTab,
    deleteFromArchive,
    restoreFromArchive,
    clearAllArchive,
    focusTab,
    saveSettings,
    syncNow,
    reload,
    duplicates,
    closeDuplicates,
    workspaces,
    workspaceFilter,
    setWorkspaceFilter,
    saveWorkspacesData,
    getTabsForWorkspace,
    sessions,
    saveCurrentSession,
    restoreSession,
    deleteSession,
    urlTags,
    tagDefinitions,
    toggleUrlTag,
    saveTagDefs,
    tagFilter,
    setTagFilter,
    focusState,
    startFocus,
    endFocus,
    timeTracking,
    storageError,
    dismissStorageError: () => setStorageError(null),
    tabNotes,
    saveNote,
    closedTabs,
    restoreClosedTab,
    clearClosedHistory,
    bulkArchive,
    editArchivedTitle,
  };
}
