import type { SavedSession, SessionTab, TabRecord } from '../types';

export const SESSION_LIMIT = 20;

export function createSession(name: string, tabs: TabRecord[]): SavedSession {
  return {
    id: crypto.randomUUID(),
    name: name.trim(),
    createdAt: Date.now(),
    tabCount: tabs.length,
    tabs: tabs.map((t) => ({
      url:        t.url,
      title:      t.title,
      favIconUrl: t.favIconUrl,
      summary:    t.summary,
    })),
  };
}

export function exportSessionAsJson(session: SavedSession): void {
  const blob = new Blob([JSON.stringify(session, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `tabzero-session-${session.name.replace(/\s+/g, '-')}.json`;
  a.click();
  URL.revokeObjectURL(url);
}

export function formatSessionDate(ts: number): string {
  return new Date(ts).toLocaleDateString('es-AR', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function sessionPreviewTabs(session: SavedSession, max = 3): SessionTab[] {
  return session.tabs.slice(0, max);
}
