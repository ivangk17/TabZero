import { classifyTab } from '../lib/classifier';
import {
  archiveTab,
  getStorage,
  pushClosedTab,
  removeTabRecord,
  saveActiveSession,
  saveDuplicates,
  saveFocusState,
  saveLastSeenAt,
  saveTimeTracking,
  setTabSummaryError,
  updateTabSummary,
  upsertTabRecord,
} from '../lib/storage';
import { getDomain, isSiteBlocked } from '../lib/utils';
import { hasFocusPermission, hasSummaryPermission } from '../lib/permissions';
import { hideOverlay, showOverlay } from '../lib/focusOverlay';
import { generateTabSummary, getActiveApiKey } from '../lib/ai';
import { detectDuplicates } from '../services/duplicateDetector';
import { matchWorkspace } from '../services/workspaceManager';
import { checkFocusTimer, endFocusSession } from '../services/focusMode';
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
    rehydrating ??= getStorage().then(({ focusState }) => {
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
  const { settings } = await getStorage();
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
  if (!url || !/^https?:/.test(url)) return;
  if (!(await isFocusActive())) return;

  const { focusState, settings } = await getStorage();
  if (!focusState?.active) return;

  if (!isSiteBlocked(url, focusState, settings)) {
    await hideOverlay(tabId);
    return;
  }

  if (await showOverlay(tabId, focusState) === 'blocked') await enforceFocusPermission();
}

// ─── Lifecycle ───────────────────────────────────────────────────────────────

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('tz-sync', { periodInMinutes: 1 });
  setupContextMenus();
  syncAllTabs();
});

// ─── Context menus ────────────────────────────────────────────────────────────

function setupContextMenus() {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: 'tz-archive',
      title: 'Archivar esta tab — TabZero',
      contexts: ['page'],
    });
    chrome.contextMenus.create({
      id: 'tz-open',
      title: 'Abrir TabZero',
      contexts: ['page'],
    });
  });
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId === 'tz-archive' && tab?.id) {
    getStorage().then(async (s) => {
      const record = s.tabs[tab.id!];
      if (record) {
        await archiveTab(record);
        chrome.tabs.remove(record.id).catch(() => undefined);
      }
    }).catch(() => undefined);
  }
  if (info.menuItemId === 'tz-open') {
    chrome.action.openPopup().catch(() => undefined);
  }
});

// ─── Keyboard commands ────────────────────────────────────────────────────────

chrome.commands.onCommand.addListener((command) => {
  if (command === 'archive-current-tab') {
    chrome.tabs.query({ active: true, currentWindow: true }, async ([tab]) => {
      if (!tab?.id) return;
      const s = await getStorage();
      const record = s.tabs[tab.id];
      if (record) {
        await archiveTab(record);
        chrome.tabs.remove(record.id).catch(() => undefined);
      }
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
  const storage = await getStorage();
  const record = storage.tabs[tabId];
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
  if (!tab?.id || !/^https?:/.test(url)) return null; // chrome://, extensions, blank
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
  readState: async () => {
    const { activeSession, lastSeenAt } = await getStorage();
    return { activeSession, lastSeenAt };
  },
  writeSession: saveActiveSession,
  writeLastSeen: saveLastSeenAt,
  credit: async (session, endsAt) => {
    // Una sesión que cruza la medianoche se acredita partida: cada trozo a su
    // propio día. Un solo write con todos los trozos ya aplicados.
    const slices = creditableSlices(session.startedAt, endsAt);
    if (slices.length === 0) return;
    const storage = await getStorage();
    let entries = purgeOldEntries(storage.timeTracking);
    for (const slice of slices) {
      entries = accumulateTime(entries, session.domain, slice.seconds, slice.date);
    }
    await saveTimeTracking(entries);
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
    getStorage(),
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

  storage.tabs = freshTabs;
  chrome.storage.local.set({ tabs: freshTabs, lastSync: now });

  // Auto-archive forgotten tabs
  if (storage.settings.autoArchiveForgotten) {
    for (const tab of Object.values(storage.tabs)) {
      if (tab.status === 'forgotten') {
        await archiveTab(tab);
        chrome.tabs.remove(tab.id).catch(() => undefined);
      }
    }
  }

  // Detect duplicates (Feature 1)
  const duplicates = detectDuplicates(Object.values(storage.tabs));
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

  const storage = await getStorage();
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

  const storage = await getStorage();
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
      const current = await getStorage();
      if (current.tabs[tabId]) await updateTabSummary(tabId, summary);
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
  if (!/^https?:/.test(url)) return { error: 'not-injectable' };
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
        getStorage().then(async (s) => {
          const tab = s.tabs[message.tabId];
          if (tab) {
            await archiveTab(tab);
            chrome.tabs.remove(tab.id).catch(() => undefined);
          }
          sendResponse({ success: true });
        });
        return true;

      case 'GENERATE_SUMMARY':
        maybeSummarize(message.tabId).then(() => sendResponse({ success: true }));
        return true;

      case 'CLOSE_DUPLICATES':
        getStorage().then(async () => {
          for (const id of message.closeIds) {
            chrome.tabs.remove(id).catch(() => undefined);
          }
          sendResponse({ success: true });
        });
        return true;

      case 'START_FOCUS': {
        const { allowedTabIds, durationMinutes, pomodoroEnabled } = message;
        getStorage().then(async (s) => {
          // Save URLs of tabs not in the focus set
          const allTabs = await chrome.tabs.query({});
          const focusUrls = allowedTabIds
            .map((id) => s.tabs[id]?.url)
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
        getStorage().then(async (s) => {
          for (const tabId of message.tabIds) {
            if (typeof tabId !== 'number') continue;
            const tab = s.tabs[tabId];
            if (tab) {
              await archiveTab(tab);
              chrome.tabs.remove(tab.id).catch(() => undefined);
            }
          }
          sendResponse({ success: true });
        });
        return true;

      default:
        return false;
    }
  }
);
