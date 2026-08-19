/**
 * CARACTERIZACIÓN — Clasificación productivo / distracción
 *
 * Las implementaciones duplicadas, extraídas VERBATIM. Igual que en
 * `domainMatching.ts`: nada corregido, los bugs se preservan.
 *
 * ─── DÓNDE DIFIEREN ────────────────────────────────────────────────────────
 *
 * Hay DOS semánticas de matching y DOS alcances distintos, que se cruzan:
 *
 *   SEMÁNTICA A — SUBSTRING (impls 1, 2 y 4)
 *       lista.some((s) => domain.includes(s))
 *       Un dominio matchea si la entrada de la lista aparece EN CUALQUIER
 *       POSICIÓN del hostname.
 *
 *   SEMÁNTICA B — EXACTO O SUFIJO (impl 3, content/index.ts:29)
 *       lista.some((s) => host === s || host.endsWith('.' + s))
 *
 *   ALCANCE COMPLETO (impls 1 y 2): evalúan productiveSites Y distractionSites,
 *       con productivo ganando por orden de evaluación.
 *   ALCANCE PARCIAL (impls 3 y 4): SOLO evalúan distractionSites.
 *
 * Divergencias observables (todas verificadas en los tests):
 *
 *   1. FALSOS POSITIVOS DE SUBSTRING. 'x.com' está en distractionSites por
 *      defecto, y cualquier hostname que TERMINE en esas letras matchea:
 *          'citrix.com' → A dice distracción · B dice neutral
 *          'linux.com'  → A dice distracción · B dice neutral
 *      Lo mismo del lado productivo: 'localhost' está en productiveSites, y
 *      'notlocalhost.com' → A dice productivo.
 *
 *   2. PREFIJOS ARBITRARIOS. 'notyoutube.com' → A distracción · B neutral.
 *      'mygithub.com' → A productivo. Son dominios ajenos.
 *
 *   3. RIESGO REAL DE SEGURIDAD. 'github.com.phishing.net' → A lo marca
 *      PRODUCTIVO, porque contiene la subcadena 'github.com'. B lo marca
 *      neutral, que es lo correcto: el dominio registrable es phishing.net.
 *      Este es el argumento más fuerte a favor de B.
 *
 *   4. ALCANCE. Si el usuario pone un dominio en AMBAS listas (caso realista:
 *      agregar 'youtube.com' a productivos para tutoriales, sin sacarlo de
 *      distractores), classifySite lo reporta PRODUCTIVO en la UI, pero el
 *      overlay de Focus Mode igual LO BLOQUEA, porque nunca mira la lista de
 *      productivos. La UI y el bloqueo se contradicen.
 *
 *   5. ENTRADA. La impl 1 recibe una URL y le aplica getDomain(); la 2 recibe
 *      un dominio YA extraído (de TimeEntry.domain); la 3 recibe
 *      location.hostname crudo. La 1 es la única que normaliza vía getDomain,
 *      pero las tres hacen strip de 'www.' en algún punto del camino.
 *
 * NOTA sobre 'm.youtube.com': ambas semánticas coinciden en 'distracción'.
 * El caso legítimo de subdominio funciona igual en las dos, así que la
 * semántica A no compra nada a cambio de sus falsos positivos.
 */

import type { Settings } from '../types';

function getDomain(url: string): string {
  try {
    const { hostname } = new URL(url);
    return hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

export type SiteType = 'productive' | 'distraction' | 'neutral';

// ─── Impl 1 — services/distractionScore.ts:6 · classifySite ────────────────
// Entrada: URL. Substring. Productivo gana sobre distracción.

export function impl1_classifySite(url: string, settings: Settings): SiteType {
  const domain = getDomain(url);
  if (!domain) return 'neutral';
  if (settings.productiveSites.some((s) => domain.includes(s))) return 'productive';
  if (settings.distractionSites.some((s) => domain.includes(s))) return 'distraction';
  return 'neutral';
}

// ─── Impl 2 — services/timerTracker.ts:78 (inline) ─────────────────────────
// Dentro de getWeeklyStatsWithClassification. Entrada: TimeEntry.domain, ya
// extraído. Substring. Reimplementa la impl 1 en vez de llamarla; sin la
// guarda `if (!domain) return 'neutral'` (irrelevante: '' no matchea nada).

export function impl2_timerTrackerInline(domain: string, settings: Settings): SiteType {
  if (settings.productiveSites.some((s) => domain.includes(s))) return 'productive';
  if (settings.distractionSites.some((s) => domain.includes(s))) return 'distraction';
  return 'neutral';
}

// ─── Impl 3 — content/index.ts:29 (inline) ─────────────────────────────────
// Entrada: location.hostname. Exacto o sufijo. SOLO distracción.

export function impl3_contentOverlay(hostname: string, settings: Settings): SiteType {
  const host = hostname.replace(/^www\./, '');
  const isDistraction = (settings.distractionSites ?? []).some(
    (s: string) => host === s || host.endsWith(`.${s}`)
  );
  return isDistraction ? 'distraction' : 'neutral';
}

// ─── Impl 4 — services/focusMode.ts:10 · isSiteBlocked (CÓDIGO MUERTO) ─────
// Nadie la llama. Se caracteriza igual porque es la que "debería" estar
// alimentando al content script, y no coincide con lo que el content script
// hace: substring vs exacto/sufijo.

export function impl4_isSiteBlocked(url: string, settings: Settings): SiteType {
  const domain = getDomain(url);
  return settings.distractionSites.some((s) => domain.includes(s)) ? 'distraction' : 'neutral';
}

// ─── Dominios de prueba ────────────────────────────────────────────────────

export const DOMAIN_CASES: Array<{ label: string; domain: string }> = [
  { label: 'productivo exacto',        domain: 'github.com' },
  { label: 'subdominio productivo',    domain: 'docs.github.com' },
  { label: 'prefijo ajeno',            domain: 'mygithub.com' },
  { label: 'phishing con sufijo',      domain: 'github.com.phishing.net' },
  { label: 'distractor exacto',        domain: 'youtube.com' },
  { label: 'prefijo ajeno distractor', domain: 'notyoutube.com' },
  { label: 'subdominio distractor',    domain: 'm.youtube.com' },
  { label: 'colisión con x.com (1)',   domain: 'citrix.com' },
  { label: 'colisión con x.com (2)',   domain: 'linux.com' },
  { label: 'localhost',                domain: 'localhost' },
  { label: 'colisión localhost',       domain: 'notlocalhost.com' },
  { label: 'dominio vacío',            domain: '' },
  // Los dos ataques clásicos contra un matcher que no entiende la estructura
  // del dominio. El registrable es evil.net en el primero y evil-youtube.com
  // en el segundo: ninguno tiene nada que ver con YouTube.
  { label: 'sufijo falso (subdominio)', domain: 'youtube.com.evil.net' },
  { label: 'sufijo falso (sin punto)',  domain: 'evil-youtube.com' },
];
