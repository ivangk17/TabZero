import { classifyTab } from '../lib/classifier';
import {
  archiveTab,
  getStorage,
  pushClosedTab,
  removeTabRecord,
  saveDuplicates,
  saveFocusState,
  saveTimeTracking,
  updateTabSummary,
  upsertTabRecord,
} from '../lib/storage';
import { getDomain, todayString } from '../lib/utils';
import { generateTabSummary, getActiveApiKey } from '../lib/ai';
import { detectDuplicates } from '../services/duplicateDetector';
import { matchWorkspace } from '../services/workspaceManager';
import { accumulateTime, purgeOldEntries } from '../services/timerTracker';
import type { BgMessage, FocusState, TabRecord } from '../types';

// ─── In-memory state ─────────────────────────────────────────────────────────

const lastAccessMap: Record<number, number> = {};

// Time tracking: current active tab and when it became active
let activeTabId: number | null = null;
let activeTabStart: number = Date.now();
let windowFocused = true;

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
  flushActiveTime();
  activeTabId = tabId;
  activeTabStart = Date.now();
  lastAccessMap[tabId] = Date.now();
  refreshTabRecord(tabId);
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo) => {
  if (changeInfo.status === 'complete') {
    lastAccessMap[tabId] = Date.now();
    refreshTabRecord(tabId);
    maybeSummarize(tabId);
  }
});

chrome.tabs.onRemoved.addListener(async (tabId) => {
  if (activeTabId === tabId) {
    flushActiveTime();
    activeTabId = null;
  }
  const storage = await getStorage();
  const record = storage.tabs[tabId];
  if (record && record.url && !record.url.startsWith('chrome://')) {
    await pushClosedTab({ title: record.title, url: record.url, favIconUrl: record.favIconUrl });
  }
  await removeTabRecord(tabId);
  delete lastAccessMap[tabId];
});

// ─── Window focus (Feature 7: pause timer when browser loses focus) ──────────

chrome.windows.onFocusChanged.addListener((windowId) => {
  windowFocused = windowId !== chrome.windows.WINDOW_ID_NONE;
  if (!windowFocused) {
    flushActiveTime();
  } else {
    activeTabStart = Date.now();
  }
});

// ─── Time tracking helpers ───────────────────────────────────────────────────

async function flushActiveTime(): Promise<void> {
  if (!windowFocused || activeTabId === null) return;
  const elapsed = Math.floor((Date.now() - activeTabStart) / 1000);
  if (elapsed < 1) return;

  const storage = await getStorage();
  const tab = storage.tabs[activeTabId];
  if (!tab) return;

  const domain = getDomain(tab.url);
  if (!domain) return;

  const purged = purgeOldEntries(storage.timeTracking);
  const updated = accumulateTime(purged, domain, elapsed, todayString());
  await saveTimeTracking(updated);

  activeTabStart = Date.now();
}

// ─── Sync ────────────────────────────────────────────────────────────────────

async function syncAllTabs(): Promise<void> {
  await flushActiveTime();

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

  // Check focus timer expiry (Feature 6)
  await checkFocusTimer();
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
    pinned:      ct.pinned,
    groupId:     ct.groupId,
    tags:        storage.urlTags[ct.url ?? ''] ?? existing?.tags ?? [],
    workspaceId: matchWorkspace(ct.url ?? '', storage.workspaces),
  });
}

// ─── Focus Mode helpers ───────────────────────────────────────────────────────

async function checkFocusTimer(): Promise<void> {
  const storage = await getStorage();
  const focus = storage.focusState;
  if (!focus?.active || !focus.pomodoroEnabled) return;

  const elapsed = Math.floor((Date.now() - focus.startedAt) / 60_000);
  if (elapsed >= focus.durationMinutes) {
    await endFocusSession(focus);
  }
}

async function endFocusSession(focus: FocusState): Promise<void> {
  // Restore saved tabs
  for (const url of focus.savedTabUrls) {
    chrome.tabs.create({ url }).catch(() => undefined);
  }
  await saveFocusState(null);
  chrome.alarms.clear('tz-focus-tick');

  chrome.notifications.create({
    type: 'basic',
    iconUrl: 'icons/icon48.png',
    title: 'TabZero — Focus terminado',
    message: `Duración: ${focus.durationMinutes} min. ¡Buen trabajo!`,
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

    let pageContent = '';
    try {
      const [result] = await chrome.scripting.executeScript({
        target: { tabId },
        func: () => document.body?.innerText?.slice(0, 800) ?? '',
      });
      pageContent = (result?.result as string) ?? '';
    } catch {
      // chrome:// pages — ignore
    }

    const summary = await generateTabSummary(tab.title, tab.url, pageContent, storage.settings);
    if (summary) {
      const current = await getStorage();
      if (current.tabs[tabId]) await updateTabSummary(tabId, summary);
    }
  } finally {
    summarizingTabs.delete(tabId);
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
        getStorage().then(async (s) => {
          if (s.focusState) await endFocusSession(s.focusState);
          sendResponse({ success: true });
        });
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
