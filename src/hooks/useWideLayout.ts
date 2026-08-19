import { useSyncExternalStore } from 'react';

/** A partir de acá entra la lista con su mínimo de 320px más el riel de 280. */
const WIDE_LAYOUT_MIN_PX = 640;

const query = window.matchMedia(`(min-width: ${WIDE_LAYOUT_MIN_PX}px)`);

function subscribe(onChange: () => void): () => void {
  query.addEventListener('change', onChange);
  return () => query.removeEventListener('change', onChange);
}

/**
 * ¿Hay lugar para el riel?
 *
 * Va por JS y no por CSS porque el riel se **desmonta** debajo del umbral, no
 * se esconde. Un `display: none` seguiría montando sus componentes, corriendo
 * sus efectos y calculando sus datos para no mostrarlos.
 *
 * `useSyncExternalStore` y no un `useState` + listener: el ancho es estado que
 * vive afuera de React y esta es la API que existe para eso. De paso evita el
 * primer render con el valor equivocado, que con un `useEffect` sería un
 * parpadeo del layout en cada apertura del panel.
 */
export function useWideLayout(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => query.matches,
    () => false, // sin DOM (SSR/tests) se asume compacto: es el layout seguro
  );
}
