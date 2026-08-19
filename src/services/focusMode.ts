import type { FocusState } from '../types';

/**
 * Cálculos puros del temporizador de Focus. Los usa la UI para mostrar el
 * contador y el background para decidir cuándo termina la sesión.
 *
 * El teardown vive en `background/focusSession.ts` y NO acá: escribe storage,
 * y la regla es que sólo el background escribe. Un módulo que mezcla funciones
 * puras de UI con escrituras del worker hace que esa regla no se pueda expresar
 * ni verificar.
 */

export function focusMinutesRemaining(focusState: FocusState): number {
  const elapsed = Math.floor((Date.now() - focusState.startedAt) / 60_000);
  return Math.max(0, focusState.durationMinutes - elapsed);
}

export function focusElapsedMinutes(focusState: FocusState): number {
  return Math.floor((Date.now() - focusState.startedAt) / 60_000);
}

export function formatFocusTimer(minutes: number): string {
  const h = Math.floor(minutes / 60);
  const m = minutes % 60;
  if (h > 0) return `${h}h ${m.toString().padStart(2, '0')}m`;
  return `${m}m`;
}
