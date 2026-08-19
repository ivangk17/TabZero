import { useEffect, useState } from 'react';

/**
 * Un contador que sube cada vez que el panel vuelve a estar visible.
 *
 * Es para los datos que no avisan cuando cambian y sólo se pueden releer:
 * `chrome.commands.getAll()` y `getBytesInUse()`. En el popup se leían una vez
 * al montar y eso alcanzaba, porque el documento vivía lo que durara el click.
 * El panel queda abierto horas, así que "una vez al montar" es "la foto del
 * momento en que lo abriste".
 *
 * El caso que lo vuelve obvio son los atajos: el propio panel tiene un botón
 * que lleva a chrome://extensions/shortcuts. El usuario asigna una tecla, vuelve
 * al panel, y sin esto sigue leyendo "sin asignar" — le mentimos justo después
 * de mandarlo a arreglarlo.
 *
 * Se usa `visibilitychange` además de `focus` porque el panel puede quedar
 * visible sin tener el foco del teclado.
 */
export function useRefreshOnFocus(): number {
  const [tick, setTick] = useState(0);

  useEffect(() => {
    const bump = () => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1);
    };
    window.addEventListener('focus', bump);
    document.addEventListener('visibilitychange', bump);
    return () => {
      window.removeEventListener('focus', bump);
      document.removeEventListener('visibilitychange', bump);
    };
  }, []);

  return tick;
}
