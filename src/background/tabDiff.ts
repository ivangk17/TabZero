import type { TabRecord } from '../types';

/**
 * ¿Los dos mapas de tabs describen lo mismo?
 *
 * Compara campo por campo y no por JSON.stringify: el orden de las claves
 * depende del orden en que chrome.tabs.query devolvió las pestañas, así que
 * mover una tab de lugar daría dos strings distintos para el mismo estado.
 */
export function sameTabMap(a: Record<number, TabRecord>, b: Record<number, TabRecord>): boolean {
  const idsA = Object.keys(a);
  if (idsA.length !== Object.keys(b).length) return false;

  for (const id of idsA) {
    const x = a[Number(id)];
    const y = b[Number(id)];
    if (!y || !x) return false;
    if (
      x.title !== y.title || x.url !== y.url || x.status !== y.status ||
      x.lastAccessed !== y.lastAccessed || x.pinned !== y.pinned ||
      x.favIconUrl !== y.favIconUrl || x.windowId !== y.windowId ||
      x.groupId !== y.groupId || x.workspaceId !== y.workspaceId ||
      x.summary !== y.summary || x.summaryError !== y.summaryError ||
      x.visitCount !== y.visitCount ||
      x.tags.length !== y.tags.length || x.tags.some((t, i) => t !== y.tags[i])
    ) return false;
  }
  return true;
}
