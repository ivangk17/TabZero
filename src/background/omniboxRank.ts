/**
 * Orden y corte de las sugerencias del omnibox.
 *
 * Puro y aparte del handler: son cuotas con reparto de sobrante y empates, que
 * es lo que se rompe en silencio. El handler sólo lee storage y dibuja.
 */

/** Lo que Chrome alcanza a mostrar. Mandar más no falla, se trunca. */
export const OMNIBOX_LIMIT = 8;

/** Cuota base de pestañas abiertas: buscar una tab abierta es el caso común. */
export const OPEN_QUOTA = 5;

/** Lo mínimo que el ranking necesita saber de un resultado. */
export interface Rankable {
  /** `lastAccessed` en las abiertas, `archivedAt` en las archivadas. */
  at: number;
}

/**
 * Reparte `limit` lugares entre abiertas y archivadas.
 *
 * Con cuota y no cortando la lista concatenada: 40 pestañas abiertas que
 * matchean dejarían a las archivadas sin una sola línea, y encontrar lo
 * archivado sin abrir el panel es la mitad de la feature.
 *
 * El sobrante de un lado se lo lleva el otro, así que ninguna cuota desperdicia
 * lugares cuando la contraparte tiene poco. Las abiertas cobran primero el
 * sobrante, por el mismo motivo por el que tienen la cuota más grande.
 *
 * Cada lado se ordena por `at` descendente. El orden de entrada se conserva
 * entre empates —`Array.prototype.sort` es estable— así que dos pestañas con el
 * mismo timestamp salen siempre en el mismo orden y no bailan entre tecleadas.
 */
export function rankOmniboxResults<O extends Rankable, A extends Rankable>(
  open: readonly O[],
  archived: readonly A[],
  limit: number = OMNIBOX_LIMIT,
  openQuota: number = OPEN_QUOTA,
): { open: O[]; archived: A[] } {
  // Dos parámetros de tipo y no uno: las abiertas llevan tabId y las archivadas
  // no. Con un solo T, TypeScript unifica las dos listas en el tipo más chico y
  // el tabId desaparece en el call site.
  if (limit <= 0) return { open: [], archived: [] };

  const byRecency = <T extends Rankable>(list: readonly T[]) =>
    [...list].sort((a, b) => b.at - a.at);
  const sortedOpen = byRecency(open);
  const sortedArchived = byRecency(archived);

  const quotaOpen = Math.max(0, Math.min(openQuota, limit));
  let takeOpen = Math.min(sortedOpen.length, quotaOpen);
  let takeArchived = Math.min(sortedArchived.length, limit - quotaOpen);

  // El sobrante: primero a las abiertas, después a las archivadas.
  let spare = limit - takeOpen - takeArchived;
  const moreOpen = Math.min(spare, sortedOpen.length - takeOpen);
  takeOpen += moreOpen;
  spare -= moreOpen;
  takeArchived += Math.min(spare, sortedArchived.length - takeArchived);

  return {
    open: sortedOpen.slice(0, takeOpen),
    archived: sortedArchived.slice(0, takeArchived),
  };
}
