import { classifyTab } from '../lib/classifier';
import {
  archiveTabs,
  clearArchive,
  deleteArchivedTab,
  restoreArchivedTab,
  saveClosedTabs,
  saveSessions,
  saveTabNotes,
  saveTagDefinitions,
  saveUrlTags,
  saveWorkspaces,
  updateArchivedTabTitle,
  updateSettings,
  pushClosedTab,
  removeTabRecord,
  saveActiveSession,
  saveDuplicates,
  saveFocusState,
  saveLastSeenAt,
  readKey,
  readKeys,
  setTabSummaryError,
  updateTimeTracking,
  write,
  ARCHIVE_WARN_RATIO,
  updateTabSummary,
  upsertTabRecord,
} from '../lib/storage';
import { getDomain, isSiteBlocked, isTrackableUrl } from '../lib/utils';
import { hasFocusPermission, hasSummaryPermission } from '../lib/permissions';
import { sameTabMap } from './tabDiff';
import { hideOverlay, showOverlay } from '../lib/focusOverlay';
import { generateTabSummary, getActiveApiKey } from '../lib/ai';
import { detectDuplicates } from '../services/duplicateDetector';
import { matchWorkspace } from '../services/workspaceManager';
import { checkFocusTimer, endFocusSession } from './focusSession';
import { accumulateTime, createTracker, creditableSlices, purgeOldEntries } from '../services/timerTracker';
import type { SessionSeed } from '../services/timerTracker';
import type { BgMessage, FocusState, SummaryFailure, TabRecord } from '../types';

// ─── In-memory state ─────────────────────────────────────────────────────────

const lastAccessMap: Record<number, number> = {};

// Time tracking state lives in chrome.storage.local (`activeSession`), not here:
// this worker is killed after ~30s idle and any in-memory timer dies with it.

// ─── Focus enforcement ───────────────────────────────────────────────────────

// `focusActive` is a cache, not state. onUpdated fires 3-4 times per page load
// and focus is off ~all the time, so hitting storage on every event to answer
// "no" is the one read worth avoiding. Filled once per worker wake, kept fresh
// by the storage listener below. If it ever drifts the cost is an executeScript
// too many, never a block that fails to happen.
let focusActive: boolean | null = null;
let rehydrating: Promise<void> | null = null;

async function isFocusActive(): Promise<boolean> {
  if (focusActive === null) {
    rehydrating ??= readKey('focusState').then((focusState) => {
      focusActive = Boolean(focusState?.active);
    });
    await rehydrating;
  }
  return focusActive ?? false;
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area === 'local' && changes['focusState']) {
    focusActive = Boolean(changes['focusState'].newValue?.active);
  }
});

/**
 * A focus session we can no longer enforce is worse than no session: the tabs
 * stay closed and nothing gets blocked. Revoking the permission ends it through
 * the normal incremental teardown, so the user gets their tabs back.
 */
async function enforceFocusPermission(): Promise<boolean> {
  if (!(await isFocusActive())) return true;
  const settings = await readKey('settings');
  if (await hasFocusPermission(settings)) return true;

  console.warn('[TabZero] focus: permiso de sitios revocado — cerrando la sesión y restaurando tabs');
  await endFocusSession();
  return false;
}

// Revoked while the worker was running…
chrome.permissions.onRemoved.addListener(() => { void enforceFocusPermission(); });
// …and revoked while it was dead, which onRemoved never sees.
void enforceFocusPermission();

/**
 * Bring one tab in line with the focus rules: paint the overlay when its URL is
 * off-limits, take it down when it is not.
 *
 * Symmetric on purpose. A full navigation destroys the DOM and the overlay with
 * it, so painting alone looks correct — until an SPA swaps its route from a
 * blocked URL back to an allowed one. That tears down no DOM, so the overlay
 * only comes down if we take it down.
 */
async function enforceOnTab(tabId: number, url: string | undefined): Promise<void> {
  if (!url || !isTrackableUrl(url)) return;
  if (!(await isFocusActive())) return;

  const { focusState, settings } = await readKeys(['focusState', 'settings']);
  if (!focusState?.active) return;

  if (!isSiteBlocked(url, focusState, settings)) {
    await hideOverlay(tabId);
    return;
  }

  if (await showOverlay(tabId, focusState) === 'blocked') await enforceFocusPermission();
}

/**
 * Avisa cuando el archivo se está llenando, y cuando ya perdió entradas.
 *
 * El aviso va ANTES de podar, no después: enterarse de que se borraron 40 tabs
 * cuando ya no están no sirve de nada. Por eso hay dos umbrales.
 */
function warnIfArchiveFilling(pruned: number, total: number, limit: number): void {
  if (pruned > 0) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'TabZero — Archivo lleno',
      message: `Se podaron ${pruned} tabs archivadas, las más viejas. Tope: ${limit}. Subilo en Configuración si querés conservar más.`,
    });
    return;
  }
  if (total >= Math.floor(limit * ARCHIVE_WARN_RATIO)) {
    chrome.notifications.create({
      type: 'basic',
      iconUrl: 'icons/icon48.png',
      title: 'TabZero — El archivo se está llenando',
      message: `${total} de ${limit} tabs archivadas. Al pasar el tope se podan las más viejas.`,
    });
  }
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('tz-sync', { periodInMinutes: 1 });
  setupContextMenus();
  syncAllTabs();
});

// El click en el ícono abre el panel. Sólo funciona si el manifest NO declara
// action.default_popup: con un popup configurado, el popup gana y esto se
// ignora en silencio. Por eso el popup se borró en vez de quedar escondido.
// Se registra en los dos eventos porque onInstalled no corre al reiniciar.
function useActionForPanel(): void {
  chrome.sidePanel.setPanelBehavior({ openPanelOnActionClick: true }).catch(() => undefined);
}
chrome.runtime.onInstalled.addListener(useActionForPanel);
chrome.runtime.onStartup.addListener(useActionForPanel);
useActionForPanel();

// ─── Context menus ────────────────────────────────────────────────────────────

/**
 * Los menús son la superficie VISIBLE de las acciones rápidas.
 *
 * Al sacar el popup, las tres acciones sólo viven en atajos de teclado, y un
 * atajo que nadie sabe que existe no existe. El menú del ícono —click derecho
 * sobre el ícono de la extensión— es donde el usuario las descubre, así que
 * cada título dice el verbo completo y no una abreviatura.
 */
function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    for (const item of [
      { id: 'tz-archive',    title: 'Archivar esta pestaña' },
      { id: 'tz-end-focus',  title: 'Terminar modo Focus' },
      { id: 'tz-sync',       title: 'Sincronizar ahora' },
    ]) {
      chrome.contextMenus.create({ ...item, contexts: ['action'] });
    }

    // La misma acción sobre la página, que es donde el usuario ya la usaba.
    chrome.contextMenus.create({
      id: 'tz-archive-page',
      title: 'Archivar esta pestaña — TabZero',
      contexts: ['page'],
    });
  });
}

/** Archiva la pestaña que recibió el click. Compartida por menú y comando. */
async function archiveTabById(tabId: number): Promise<void> {
  const tabs = await readKey('tabs');
  const record = tabs[tabId];
  if (!record) return;
  const settings = await readKey('settings');
  const { pruned, total } = await archiveTabs([record]);
  warnIfArchiveFilling(pruned, total, settings.archiveLimit);
  chrome.tabs.remove(record.id).catch(() => undefined);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  const id = info.menuItemId;
  if ((id === 'tz-archive' || id === 'tz-archive-page') && tab?.id) {
    void archiveTabById(tab.id);
  }
  if (id === 'tz-end-focus') void endFocusSession();
  if (id === 'tz-sync') void syncAllTabs();
});

// ─── Keyboard commands ────────────────────────────────────────────────────────

// Los tres comandos hacen lo mismo que los tres ítems de menú. Iniciar Focus NO
// está entre ellos: necesita elegir qué pestañas quedan y pedir permiso de
// sitios, y permissions.request() sólo promptea con un gesto del usuario en una
// página de extensión — el worker no puede. Terminar Focus sí es un verbo puro.
chrome.commands.onCommand.addListener((command) => {
  if (command === 'end-focus') { void endFocusSession(); return; }
  if (command === 'sync-now')  { void syncAllTabs(); return; }
  if (command === 'archive-current-tab') {
    chrome.tabs.query({ active: true, currentWindow: true }, ([tab]) => {
      if (tab?.id) void archiveTabById(tab.id);
    });
  }
});

chrome.runtime.onStartup.addListener(() => {
  syncAllTabs();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'tz-sync') syncAllTabs();
  if (alarm.name === 'tz-focus-tick') checkFocusTimer();
});

// ─── Tab events ──────────────────────────────────────────────────────────────

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void reconcileWithBrowser();
  lastAccessMap[tabId] = Date.now();
  refreshTabRecord(tabId);
  void chrome.tabs.get(tabId).then((t) => enforceOnTab(tabId, t.url)).catch(() => undefined);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  // Navigation of the tracked tab ends its session: the old domain gets the
  // elapsed time, not whatever URL the tab happens to hold at flush time.
  if (changeInfo.url && tab.active) void reconcileWithBrowser();

  // Earliest event carrying a URL: `loading` for a real navigation, a bare
  // `url` change for an SPA route swap (pushState/replaceState/popstate all
  // surface here). Injecting now lands before the page paints.
  if (changeInfo.url || changeInfo.status === 'loading') {
    void enforceOnTab(tabId, changeInfo.url ?? tab.url);
  }

  if (changeInfo.status === 'complete') {
    lastAccessMap[tabId] = Date.now();
    refreshTabRecord(tabId);
    maybeSummarize(tabId);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  // Closing the tracked tab ends its session; closing any other one reconciles
  // to the same session, which is a no-op. No guard needed either way.
  void reconcileWithBrowser();
  const tabs = await readKey('tabs');
  const record = tabs[tabId];
  if (record && record.url && !record.url.startsWith('chrome://')) {
    await pushClosedTab({ title: record.title, url: record.url, favIconUrl: record.favIconUrl });
  }
  await removeTabRecord(tabId);
  delete lastAccessMap[tabId];
});

// ─── Window focus (Feature 7: pause timer when browser loses focus) ──────────

chrome.windows.onFocusChanged.addListener(async (windowId) => {
  void tracker.reconcile(
    windowId === chrome.windows.WINDOW_ID_NONE ? null : await activeTabSessionIn(windowId)
  );
});

// ─── Time tracking ───────────────────────────────────────────────────────────

/** A session descriptor for a tab, or null if the tab is not creditable. */
function sessionFor(tab: chrome.tabs.Tab | null | undefined): SessionSeed | null {
  const url = tab?.url ?? '';
  if (!tab?.id || !isTrackableUrl(url)) return null;
  const domain = getDomain(url);
  return domain ? { tabId: tab.id, url, domain } : null;
}

async function activeTabSessionIn(windowId: number) {
  const [tab] = await chrome.tabs.query({ active: true, windowId }).catch(() => []);
  return sessionFor(tab);
}

/** What we should be timing right now, per the actual browser state. */
async function currentSession(): Promise<SessionSeed | null> {
  const win = await chrome.windows.getLastFocused().catch(() => null);
  if (!win?.focused || win.id === undefined) return null; // browser in background
  return activeTabSessionIn(win.id);
}

/**
 * The state machine lives in timerTracker.ts and knows nothing about chrome.*.
 * This is the only place the two are wired together.
 */
const tracker = createTracker({
  now: Date.now,
  readState: () => readKeys(['activeSession', 'lastSeenAt']),
  writeSession: saveActiveSession,
  writeLastSeen: saveLastSeenAt,
  credit: async (session, endsAt) => {
    // Una sesión que cruza la medianoche se acredita partida: cada trozo a su
    // propio día. Un solo write con todos los trozos ya aplicados.
    const slices = creditableSlices(session.startedAt, endsAt);
    if (slices.length === 0) return;
    await updateTimeTracking((current) => {
      let entries = purgeOldEntries(current);
      for (const slice of slices) {
        entries = accumulateTime(entries, session.domain, slice.seconds, slice.date);
      }
      return entries;
    });
  },
});

/** Realigns the stored session with whatever the browser is actually showing. */
function reconcileWithBrowser(): Promise<void> {
  return currentSession().then((next) => tracker.reconcile(next));
}

// Runs on every worker wake-up, not just browser start. Plain reconcile: if the
// stored session is still valid this is a no-op that keeps its startedAt.
void reconcileWithBrowser();

// ─── Sync ────────────────────────────────────────────────────────────────────

async function syncAllTabs(): Promise<void> {
  // Heartbeat: realign the stored session with reality and bump the watermark.
  void reconcileWithBrowser();

  const [chromeTabs, storage] = await Promise.all([
    chrome.tabs.query({}),
    readKeys(['tabs', 'settings', 'urlTags', 'workspaces']),
  ]);

  const now = Date.now();
  const freshTabs: Record<number, TabRecord> = {};

  for (const ct of chromeTabs) {
    if (!ct.id) continue;
    const lastAccessed = lastAccessMap[ct.id] ?? storage.tabs[ct.id]?.lastAccessed ?? now;

    freshTabs[ct.id] = {
      id:          ct.id,
      title:       ct.title ?? 'Untitled',
      url:         ct.url ?? '',
      favIconUrl:  ct.favIconUrl,
      windowId:    ct.windowId,
      status:      classifyTab(lastAccessed, storage.settings),
      lastAccessed,
      visitCount:  storage.tabs[ct.id]?.visitCount ?? 0,
      summary:     storage.tabs[ct.id]?.summary,
      summaryError: storage.tabs[ct.id]?.summaryError,
      pinned:      ct.pinned,
      groupId:     ct.groupId,
      tags:        storage.urlTags[ct.url ?? ''] ?? storage.tabs[ct.id]?.tags ?? [],
      workspaceId: matchWorkspace(ct.url ?? '', storage.workspaces),
    };
  }

  // `lastSync` va siempre —es el latido— pero `tabs` sólo si algo cambió de
  // verdad. Reescribirlo idéntico cada minuto despierta un onChanged y un
  // re-render en cada UI abierta por nada.
  //
  // Esto es lo que rompe el acoplamiento accidental que mantenía vivos los
  // relojes de la UI. Lo reemplaza useNow(); ver hooks/useNow.ts.
  await write(
    sameTabMap(storage.tabs, freshTabs)
      ? { lastSync: now }
      : { tabs: freshTabs, lastSync: now },
  );

  // Auto-archivado: UNA operación para todas, no una por tab. Antes esto llamaba
  // archiveTab dentro del bucle y cada vuelta releía y reescribía todo el mapa.
  if (storage.settings.autoArchiveForgotten) {
    const forgotten = Object.values(freshTabs).filter((t) => t.status === 'forgotten');
    if (forgotten.length > 0) {
      const { pruned, total } = await archiveTabs(forgotten);
      warnIfArchiveFilling(pruned, total, storage.settings.archiveLimit);
      for (const tab of forgotten) chrome.tabs.remove(tab.id).catch(() => undefined);
    }
  }

  // Detect duplicates (Feature 1)
  const duplicates = detectDuplicates(Object.values(freshTabs));
  await saveDuplicates(duplicates);

  // Tab count alert
  if (storage.settings.tabCountAlert && chromeTabs.length >= storage.settings.tabCountAlertThreshold) {
    const lastAlertKey = 'tz-last-tab-alert';
    const stored = await new Promise<Record<string, number>>((r) =>
      chrome.storage.session.get([lastAlertKey], (v) => r(v as Record<string, number>))
    ).catch(() => ({} as Record<string, number>));
    const lastAlert = stored[lastAlertKey] ?? 0;
    if (Date.now() - lastAlert > 10 * 60 * 1000) {
      chrome.notifications.create({
        type: 'basic',
        iconUrl: 'icons/icon48.png',
        title: 'TabZero — Muchas tabs abiertas',
        message: `Tenés ${chromeTabs.length} tabs abiertas (límite: ${storage.settings.tabCountAlertThreshold}).`,
      });
      chrome.storage.session.set({ [lastAlertKey]: Date.now() });
    }
  }
}

async function refreshTabRecord(tabId: number): Promise<void> {
  const ct = await chrome.tabs.get(tabId).catch(() => null);
  if (!ct?.id) return;

  const storage = await readKeys(['tabs', 'settings', 'urlTags', 'workspaces']);
  const lastAccessed = lastAccessMap[tabId] ?? Date.now();
  const existing = storage.tabs[tabId];

  await upsertTabRecord({
    id:          ct.id,
    title:       ct.title ?? 'Untitled',
    url:         ct.url ?? '',
    favIconUrl:  ct.favIconUrl,
    windowId:    ct.windowId,
    status:      classifyTab(lastAccessed, storage.settings),
    lastAccessed,
    visitCount:  (existing?.visitCount ?? 0) + 1,
    summary:     existing?.summary,
    summaryError: existing?.summaryError,
    pinned:      ct.pinned,
    groupId:     ct.groupId,
    tags:        storage.urlTags[ct.url ?? ''] ?? existing?.tags ?? [],
    workspaceId: matchWorkspace(ct.url ?? '', storage.workspaces),
  });
}

// ─── AI summary ──────────────────────────────────────────────────────────────

const summarizingTabs = new Set<number>();

async function maybeSummarize(tabId: number): Promise<void> {
  if (summarizingTabs.has(tabId)) return;

  const storage = await readKeys(['tabs', 'settings']);
  const activeKey = getActiveApiKey(storage.settings);
  if (!activeKey || !storage.settings.summaryEnabled) return;
  if (storage.tabs[tabId]?.summary) return;

  summarizingTabs.add(tabId);
  try {
    const tab = storage.tabs[tabId];
    if (!tab) return;

    const page = await readPageText(tabId, tab.url);
    if ('error' in page) {
      // Sin el texto de la página, generateTabSummary sólo tendría title + URL.
      // Ese resumen se lee igual que uno real y no se puede distinguir, así que
      // no se genera: se anota la causa y la UI la muestra.
      await setTabSummaryError(tabId, page.error);
      return;
    }

    const summary = await generateTabSummary(tab.title, tab.url, page.text, storage.settings);
    if (summary) {
      await updateTabSummary(tabId, summary);
    }
  } finally {
    summarizingTabs.delete(tabId);
  }
}

/**
 * El texto de la página, o por qué no se pudo leer.
 *
 * El permiso se consulta antes de inyectar en vez de deducirse del error: con
 * <all_urls> opcional, no tenerlo es el caso corriente y merece un mensaje
 * propio, no quedar mezclado con las fallas raras.
 */
async function readPageText(
  tabId: number,
  url: string,
): Promise<{ text: string } | { error: SummaryFailure }> {
  if (!isTrackableUrl(url)) return { error: 'not-injectable' };
  if (!(await hasSummaryPermission())) return { error: 'no-permission' };

  try {
    const [result] = await chrome.scripting.executeScript({
      target: { tabId },
      func: () => document.body?.innerText?.slice(0, 800) ?? '',
    });
    const text = (result?.result as string) ?? '';
    // Una inyección que anda pero no devuelve texto deja igual de ciego que una
    // que falla: no hay contenido con qué resumir.
    return text.trim() ? { text } : { error: 'injection-failed' };
  } catch (err) {
    return {
      error: /cannot be scripted|Cannot access|chrome:\/\//i.test(String(err))
        ? 'not-injectable'
        : 'injection-failed',
    };
  }
}

// ─── Message bridge ───────────────────────────────────────────────────────────

chrome.runtime.onMessage.addListener(
  (message: BgMessage, _sender, sendResponse) => {
    switch (message.type) {
      case 'SYNC_NOW':
        syncAllTabs().then(() => sendResponse({ success: true }));
        return true;

      case 'FOCUS_TAB':
        chrome.tabs.update(message.tabId, { active: true });
        chrome.windows.update(message.windowId, { focused: true });
        sendResponse({ success: true });
        return false;

      case 'ARCHIVE_TAB':
        readKey('tabs').then(async (tabs) => {
          const tab = tabs[message.tabId];
          if (tab) {
            await archiveTabs([tab]);
            chrome.tabs.remove(tab.id).catch(() => undefined);
          }
          sendResponse({ success: true });
        });
        return true;

      case 'GENERATE_SUMMARY':
        maybeSummarize(message.tabId).then(() => sendResponse({ success: true }));
        return true;

      case 'CLOSE_DUPLICATES':
        for (const id of message.closeIds) {
          chrome.tabs.remove(id).catch(() => undefined);
        }
        sendResponse({ success: true });
        return false;

      case 'START_FOCUS': {
        const { allowedTabIds, durationMinutes, pomodoroEnabled } = message;
        readKey('tabs').then(async (storedTabs) => {
          // Save URLs of tabs not in the focus set
          const allTabs = await chrome.tabs.query({});
          const focusUrls = allowedTabIds
            .map((id) => storedTabs[id]?.url)
            .filter((u): u is string => Boolean(u));
          const savedTabUrls = allTabs
            .filter((t) => t.id !== undefined && !allowedTabIds.includes(t.id!))
            .map((t) => t.url ?? '')
            .filter(Boolean);

          // Close non-focus tabs
          for (const t of allTabs) {
            if (t.id && !allowedTabIds.includes(t.id)) {
              chrome.tabs.remove(t.id).catch(() => undefined);
            }
          }

          const focusState: FocusState = {
            active: true,
            phase: 'active',
            allowedUrls: focusUrls,
            savedTabUrls,
            startedAt: Date.now(),
            durationMinutes,
            pomodoroEnabled,
          };
          await saveFocusState(focusState);

          if (pomodoroEnabled) {
            chrome.alarms.create('tz-focus-tick', { periodInMinutes: 1 });
          }

          sendResponse({ success: true });
        });
        return true;
      }

      case 'END_FOCUS':
        endFocusSession().then(() => sendResponse({ success: true }));
        return true;

      case 'BULK_ARCHIVE':
        if (!Array.isArray(message.tabIds) || message.tabIds.length > 500) {
          sendResponse({ success: false });
          return false;
        }
        readKey('tabs').then(async (storedTabs) => {
          // Una sola operación para las N: antes era un archiveTab por tab, y
          // cada uno releía el storage entero y reescribía el mapa completo.
          const batch = message.tabIds
            .filter((id): id is number => typeof id === 'number')
            .map((id) => storedTabs[id])
            .filter((t): t is TabRecord => t !== undefined);

          if (batch.length > 0) {
            const settings = await readKey('settings');
            const { pruned, total } = await archiveTabs(batch);
            warnIfArchiveFilling(pruned, total, settings.archiveLimit);
            for (const tab of batch) chrome.tabs.remove(tab.id).catch(() => undefined);
          }
          sendResponse({ success: true });
        });
        return true;

      case 'DELETE_ARCHIVED':
        deleteArchivedTab(message.id).then(() => sendResponse({ success: true }));
        return true;

      case 'RESTORE_ARCHIVED':
        restoreArchivedTab(message.id).then((url) => {
          if (url) chrome.tabs.create({ url }).catch(() => undefined);
          sendResponse({ success: true });
        });
        return true;

      case 'CLEAR_ARCHIVE':
        clearArchive().then(() => sendResponse({ success: true }));
        return true;

      case 'RENAME_ARCHIVED':
        updateArchivedTabTitle(message.id, message.title).then(() => sendResponse({ success: true }));
        return true;

      case 'SAVE_SETTINGS':
        updateSettings(message.patch).then(() => sendResponse({ success: true }));
        return true;

      case 'SAVE_WORKSPACES':
        saveWorkspaces(message.workspaces).then(() => sendResponse({ success: true }));
        return true;

      case 'SAVE_SESSIONS':
        saveSessions(message.sessions).then(() => sendResponse({ success: true }));
        return true;

      case 'SAVE_URL_TAGS':
        saveUrlTags(message.urlTags).then(() => sendResponse({ success: true }));
        return true;

      case 'SAVE_TAG_DEFS':
        saveTagDefinitions(message.tagDefinitions).then(() => sendResponse({ success: true }));
        return true;

      case 'SAVE_TAB_NOTES':
        saveTabNotes(message.tabNotes).then(() => sendResponse({ success: true }));
        return true;

      case 'CLEAR_CLOSED':
        saveClosedTabs([]).then(() => sendResponse({ success: true }));
        return true;

      default:
        return false;
    }
  }
);
