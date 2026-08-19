import { useEffect, useState } from 'react';

/**
 * Un reloj que avanza, para todo lo que se calcula en render a partir de la
 * hora: los "5m ago", el corte de día de las stats, el contador de Focus.
 *
 * En el popup no hacía falta: vivía segundos. En el side panel, que queda
 * abierto horas, cualquier texto derivado de `Date.now()` se congela en el
 * instante del último render.
 *
 * Antes esto funcionaba por accidente. La alarma `tz-sync` reescribía `tabs`
 * cada minuto, `onChanged` disparaba y todo se recalculaba de paso. Era un
 * acoplamiento invisible: la primera persona que optimizara `syncAllTabs` para
 * no escribir si nada cambió —la optimización obvia— congelaba los relojes de
 * la UI sin ninguna relación aparente entre las dos cosas.
 *
 * Ese write condicional ya está hecho, así que este hook no convive con el
 * mecanismo viejo: lo reemplaza.
 */
export function useNow(intervalMs: number): number {
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(id);
  }, [intervalMs]);

  return now;
}
