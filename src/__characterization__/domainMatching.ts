/**
 * CARACTERIZACIÓN — Matching de dominio ↔ workspace
 *
 * Las 5 implementaciones que hoy viven duplicadas en el codebase, extraídas
 * VERBATIM a funciones testeables. NO se corrigió nada: los bugs, las guardas
 * faltantes y las divergencias de semántica se preservan tal cual.
 *
 * Estas son COPIAS ESPEJO, no un refactor: el código de producción sigue
 * intacto. `domainMatching.test.ts` incluye tests de anclaje que importan las
 * implementaciones reales exportadas (`matchWorkspace`, `getWorkspaceTabs`) y
 * verifican que el espejo coincide, para que no puedan derivar en silencio.
 * Las otras 3 viven inline dentro de componentes/hooks y no son importables,
 * así que para esas el espejo es la única referencia.
 *
 * ─── DÓNDE DIFIEREN ────────────────────────────────────────────────────────
 *
 * Hay DOS semánticas, no cinco:
 *
 *   SEMÁNTICA A (impls 1, 2, 4, 5) — "exacto o sufijo con punto"
 *       getDomain(url)  →  try/catch, devuelve '' si la URL es inválida
 *       match: domain === d || domain.endsWith('.' + d)
 *
 *   SEMÁNTICA B (impl 3, useTabs.ts:314) — la del filtro de workspace del popup
 *       new URL(url).hostname  →  SIN try/catch, LANZA con URL inválida
 *       match: domain === d || (d.includes('.') && domain.endsWith('.' + d))
 *                               ^^^^^^^^^^^^^^^^^
 *                               guarda extra que A no tiene
 *
 * Divergencias observables (ver el test "matriz de divergencias"):
 *
 *   1. URL INVÁLIDA ('no-es-una-url'):  A → false   ·   B → LANZA TypeError
 *      Es el bug de §3.3 de AUDIT.md: rompe el render del popup.
 *
 *   2. PATRÓN DE DOMINIO SIN PUNTO (ej. 'localhost') contra un subdominio
 *      ('sub.localhost'):              A → true    ·   B → false
 *      La guarda `d.includes('.')` de B desactiva el matching por sufijo para
 *      cualquier dominio de un solo label. 'localhost' está en la lista de
 *      productiveSites por defecto, así que este caso se dispara en la vida real.
 *
 *   3. URL VACÍA (''):                  1 → false (guarda temprana)
 *                                       2, 4, 5 → false (sin guarda, pero
 *                                         '' === d es false para d no vacío)
 *                                       3 → false (ternario `url ? ... : ''`)
 *      Coinciden en el resultado, PERO por caminos distintos: si un workspace
 *      llegara a tener '' en su lista de dominios, la impl 1 seguiría dando
 *      false por la guarda y las impls 2/4/5 darían TRUE. Hoy es inalcanzable
 *      desde la UI (`filter(Boolean)` en handleCreate, `if (!d) return` en
 *      addDomain), pero es una diferencia real de comportamiento.
 *
 * Las impls 2, 4 y 5 son byte-por-byte idénticas entre sí. La única razón de
 * extraerlas por separado es dejar probado que lo son, para que unificarlas
 * sea demostrablemente seguro.
 */

import type { TabRecord, Workspace } from '../types';

// ─── Helper compartido por la semántica A (copia de lib/utils.ts:2) ─────────

function getDomain(url: string): string {
  try {
    const { hostname } = new URL(url);
    return hostname.replace(/^www\./, '');
  } catch {
    return '';
  }
}

// ─── Impl 1 — services/workspaceManager.ts:4 · matchWorkspace ──────────────
// Única con guarda temprana `if (!domain) return`.

export function impl1_matchWorkspace(url: string, domains: string[]): boolean {
  const domain = getDomain(url);
  if (!domain) return false; // original: `return undefined`
  return domains.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// ─── Impl 2 — services/workspaceManager.ts:12 · getWorkspaceTabs ───────────
// Idéntica a la 1 pero SIN la guarda de dominio vacío.

export function impl2_getWorkspaceTabs(url: string, domains: string[]): boolean {
  const domain = getDomain(url);
  return domains.some((d) => domain === d || domain.endsWith(`.${d}`));
}

// ─── Impl 3 — hooks/useTabs.ts:314 · workspaceFiltered (inline) ────────────
// La divergente. `new URL()` crudo (lanza) + guarda `d.includes('.')`.
// En el original el resultado va seguido de `?? false`, que es código muerto:
// `.some()` nunca devuelve null/undefined. El `?.` real está sobre `ws`, no
// sobre `domains`, y queda fuera del alcance del matching de dominio.

export function impl3_useTabsInline(url: string, domains: string[]): boolean {
  const domain = url ? new URL(url).hostname.replace(/^www\./, '') : '';
  return domains.some((d) => domain === d || (d.includes('.') && domain.endsWith(`.${d}`)));
}

// ─── Impl 4 — sidepanel/App.tsx:519 · FocusModal.selectWorkspace ───────────────
// Copia literal de la impl 2 (solo cambian los nombres de las variables).

export function impl4_focusModalSelectWorkspace(url: string, domains: string[]): boolean {
  const d = getDomain(url);
  return domains.some((dom) => d === dom || d.endsWith(`.${dom}`));
}

// ─── Impl 5 — sidepanel/App.tsx:620,682,700 · WorkspacesView ───────────────────
// getCount / preview / unassignedDomains usan las tres el mismo predicado,
// también copia literal de la impl 2.

export function impl5_workspacesViewGetCount(url: string, domains: string[]): boolean {
  const d = getDomain(url);
  return domains.some((dom) => d === dom || d.endsWith(`.${dom}`));
}

// ─── Fixtures para los tests de anclaje contra el código real ──────────────

export function makeWorkspace(domains: string[]): Workspace {
  return { id: 'ws-test', name: 'Test', color: '#4DFFD2', domains };
}

export function makeTab(url: string): TabRecord {
  return {
    id: 1,
    title: 'test',
    url,
    windowId: 1,
    status: 'active',
    lastAccessed: 0,
    visitCount: 0,
    pinned: false,
    tags: [],
  };
}

// ─── Inputs compartidos por las suites ─────────────────────────────────────

export const URL_CASES: Array<{ label: string; url: string }> = [
  { label: 'URL normal',            url: 'https://github.com/anthropics/claude-code' },
  { label: 'subdominio',            url: 'https://docs.github.com/en/rest' },
  { label: 'con www',               url: 'https://www.github.com/' },
  { label: 'con puerto',            url: 'http://localhost:3000/app' },
  { label: 'con query y hash',      url: 'https://github.com/a/b?tab=readme&x=1#L42' },
  { label: 'chrome://extensions',   url: 'chrome://extensions' },
  { label: 'about:blank',           url: 'about:blank' },
  { label: 'file:///D:/algo.html',  url: 'file:///D:/algo.html' },
  { label: 'URL vacía',             url: '' },
  { label: 'URL inválida',          url: 'no-es-una-url' },
  { label: 'chrome-extension://',   url: 'chrome-extension://abcdefghijklmnop/popup.html' },
  // Los dos ataques contra un matcher laxo. Acá las cinco impls ya acertaban:
  // el matching de dominio siempre fue exacto/sufijo. Se agregan para que quede
  // fijado, porque es la propiedad que la Fase 2 extiende a la clasificación.
  { label: 'sufijo falso (subdominio)', url: 'https://github.com.evil.net/x' },
  { label: 'sufijo falso (sin punto)',  url: 'https://evil-github.com/x' },
];
