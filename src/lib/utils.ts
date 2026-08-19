import type { FocusState, Settings } from '../types';

/** Extract hostname from a URL, stripping www. prefix. */
export function getDomain(url: string): string {
  try {
    const { hostname } = new URL(url);
    return hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

/** Today's date as "YYYY-MM-DD". */
export function todayString(): string {
  return new Date().toISOString().slice(0, 10);
}

/**
 * ¿`host` es exactamente `pattern` o un subdominio suyo?
 *
 * Exacto-o-sufijo, nunca substring. `.includes()` no entiende la estructura del
 * dominio: `citrix.com` contiene `x.com`, `github.com.phishing.net` contiene
 * `github.com`, y `evil-youtube.com` termina en `youtube.com` sin el punto.
 * Ninguno de los tres tiene nada que ver con el sitio que dice la lista.
 *
 * El punto en `.${d}` es lo que separa un subdominio real de un sufijo
 * casual, y por eso el sufijo se compara con el punto incluido y no sin él.
 *
 * Los patrones se normalizan acá y no en el borde: vienen de un campo de texto
 * de settings, así que " YouTube.com " y "www.youtube.com" son entradas
 * corrientes, no casos raros.
 */
export function matchesDomain(host: string, pattern: string): boolean {
  const d = pattern.trim().toLowerCase().replace(/^www\./, '');
  // Un patrón vacío matchearía todo con endsWith. Única defensa si entra un ''
  // por importación o por edición manual del storage.
  if (!d || !host) return false;
  return host === d || host.endsWith(`.${d}`);
}

/** ¿Alguno de los patrones matchea el host? */
export function matchesAnyDomain(host: string, patterns: string[]): boolean {
  return patterns.some((p) => matchesDomain(host, p));
}

/**
 * URLs sobre las que la extensión puede operar: inyectar, cronometrar, resumir.
 *
 * Deja afuera chrome://, chrome-extension://, about: y file:. No es cosmético:
 * `new URL('chrome://extensions').hostname` devuelve `'extensions'`, así que un
 * patrón de un solo label llamado `extensions` capturaría las páginas internas
 * de Chrome.
 */
export function isTrackableUrl(url: string): boolean {
  return /^https?:/i.test(url);
}

/** Format seconds as "Xh Ym" or "Ym" or "Xs". */
export function formatDuration(seconds: number): string {
  if (seconds < 60) return `${seconds}s`;
  const m = Math.floor(seconds / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const rem = m % 60;
  return rem > 0 ? `${h}h ${rem}m` : `${h}h`;
}

/**
 * True if `url` must be blocked under the current focus session.
 *
 * Matching is host-or-subdomain, never a substring or a raw suffix. A blunter
 * check hands anyone a bypass by registering the right domain:
 * `youtube.com.evil.net` contains "youtube.com" and `evil-youtube.com` ends
 * with it, and neither has anything to do with YouTube.
 */
export function isSiteBlocked(url: string, focusState: FocusState, settings: Settings): boolean {
  if (!focusState.active) return false;
  // An explicitly allowed URL stays reachable even on a distraction domain.
  if (focusState.allowedUrls.includes(url)) return false;

  return matchesAnyDomain(getDomain(url), settings.distractionSites);
}
