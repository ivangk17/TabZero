import type { Settings, TabStatus } from '../types';
import { getDomain, matchesAnyDomain } from './utils';

/** Classify a tab based on its last access timestamp and user thresholds. */
export function classifyTab(lastAccessed: number, settings: Settings): TabStatus {
  const diffMs = Date.now() - lastAccessed;
  const diffMinutes = diffMs / 60_000;
  const diffHours = diffMinutes / 60;

  if (diffMinutes <= settings.activeThresholdMinutes) return 'active';
  if (diffHours <= settings.dormantThresholdHours) return 'dormant';
  return 'forgotten';
}

/** CSS color for each status, used both in lib and components. */
export function statusColor(status: TabStatus | 'archived'): string {
  const map: Record<string, string> = {
    active:   '#4DFFD2',
    dormant:  '#5B7FA6',
    forgotten:'#FF5E3A',
    archived: '#8B6FBE',
  };
  return map[status] ?? '#666';
}

/**
 * Tiempo relativo legible.
 *
 * `now` entra por parámetro en vez de leer el reloj adentro para que el
 * resultado dependa de algo que React pueda observar. Con `Date.now()` interno,
 * el texto sólo cambia cuando algo MÁS provoca un render.
 */
export function formatLastAccessed(ts: number, now: number = Date.now()): string {
  const diffMs = now - ts;
  const m = Math.floor(diffMs / 60_000);
  const h = Math.floor(m / 60);
  const d = Math.floor(h / 24);

  if (m < 1)  return 'just now';
  if (m < 60) return `${m}m ago`;
  if (h < 24) return `${h}h ago`;
  if (d < 7)  return `${d}d ago`;
  return new Date(ts).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
}


// ─── Clasificación productivo / distracción ──────────────────────────────────

export type SiteType = 'productive' | 'distraction' | 'neutral';

/**
 * Clasifica un host ya extraído contra las listas de settings.
 *
 * Punto único: antes vivía duplicada en classifySite (sobre URL) y en
 * getWeeklyStatsWithClassification (sobre dominio), las dos con `.includes()`.
 *
 * PRECEDENCIA: distracción gana sobre productivo.
 *
 * Un dominio en las dos listas es una contradicción de configuración y hay que
 * resolverla para algún lado. Los dos errores no cuestan lo mismo. Clasificar
 * de más como distracción cuesta un color equivocado y un puntaje de foco más
 * bajo: se ve y se explica solo. Clasificar de más como productivo apaga el
 * bloqueo de Focus sobre ese dominio, en silencio y justo cuando el usuario
 * pidió que lo protegieran.
 *
 * Se elige el error visible. Además deja el bloqueo igual que antes de unificar
 * — isSiteBlocked nunca miró productiveSites — así que ninguna configuración de
 * Focus se debilita sola al actualizar.
 */
export function classifyDomain(host: string, settings: Settings): SiteType {
  if (!host) return 'neutral';
  if (matchesAnyDomain(host, settings.distractionSites)) return 'distraction';
  if (matchesAnyDomain(host, settings.productiveSites)) return 'productive';
  return 'neutral';
}

/** Igual que classifyDomain, entrando por URL. */
export function classifySite(url: string, settings: Settings): SiteType {
  return classifyDomain(getDomain(url), settings);
}
