import type { FocusState } from '../types';

/**
 * The focus overlay, injected on demand by the background worker.
 *
 * This replaced a persistent content script on <all_urls>. `renderOverlay` and
 * `removeOverlay` are serialized by `chrome.scripting.executeScript` and run in
 * the page, so they must close over nothing: no imports, no module scope, no
 * helpers. Everything they need arrives through `args`.
 */

export const OVERLAY_ID = 'tz-focus-overlay';

/**
 * Runs in the page, in EVERY frame. Keep self-contained — see the note above.
 *
 * Two jobs con alcances distintos: pausar la media corre en todos los frames,
 * porque un embed reproduce dentro de su iframe; el overlay se pinta sólo
 * arriba, porque adentro de un iframe taparía el embed y no la página.
 */
function renderOverlay(args: { minutesLeft: number | null }): void {
  const ID = 'tz-focus-overlay';
  const FLAG = 'tzFocusPaused';
  const root = document.documentElement;

  // El listener se instala una vez por frame y queda: no hay forma de sacarlo
  // desde otra inyección. Lo que se prende y apaga es el flag que consulta.
  const w = window as unknown as { __tzFocusHooked?: boolean };
  if (!w.__tzFocusHooked) {
    w.__tzFocusHooked = true;
    // En captura: los eventos de media no burbujean, así que en la fase de
    // burbujeo nunca llegarían a document.
    document.addEventListener('play', (ev) => {
      if (document.documentElement.dataset[FLAG] !== '1') return;
      const el = ev.target as HTMLMediaElement | null;
      if (el && typeof el.pause === 'function') el.pause();
    }, true);
  }
  // Prendido antes de pausar: una SPA que llama play() al cambiar de ruta
  // encuentra el listener ya armado.
  root.dataset[FLAG] = '1';

  for (const m of Array.from(document.querySelectorAll('video, audio'))) {
    // Sólo pause(). Tocar muted o sacar el elemento deja la página rota
    // después de Focus, y no se reanuda nada al salir: se deja de re-pausar.
    (m as HTMLMediaElement).pause();
  }

  if (window.top !== window) return;
  if (document.getElementById(ID)) return;

  const overlay = document.createElement('div');
  overlay.id = ID;
  overlay.style.cssText = [
    'position:fixed', 'inset:0', 'z-index:2147483647',
    'background:rgba(10,12,16,0.96)',
    'display:flex', 'flex-direction:column',
    'align-items:center', 'justify-content:center', 'gap:16px',
    'font-family:monospace', 'color:#e8eaf0',
  ].join(';');

  const icon = document.createElement('div');
  icon.textContent = '🎯';
  icon.style.cssText = 'font-size:48px';

  const title = document.createElement('div');
  title.textContent = 'Estás en modo Focus';
  title.style.cssText = 'font-size:20px;font-weight:700;color:#4DFFD2;letter-spacing:0.05em';

  const sub = document.createElement('div');
  sub.style.cssText = 'font-size:13px;color:#8b97b0';
  sub.textContent = args.minutesLeft === null
    ? 'Modo focus activo'
    : `Te quedan ${args.minutesLeft} minutos`;

  const btn = document.createElement('button');
  btn.textContent = 'Salir del focus';
  btn.style.cssText = [
    'margin-top:8px', 'padding:8px 20px',
    'background:transparent',
    'border:1px solid #FF4A4A55', 'border-radius:4px',
    'color:#FF4A4A', 'font-family:monospace',
    'font-size:11px', 'letter-spacing:0.08em',
    'cursor:pointer',
  ].join(';');
  btn.addEventListener('click', () => {
    chrome.runtime.sendMessage({ type: 'END_FOCUS' });
    overlay.remove();
  });

  overlay.append(icon, title, sub, btn);
  // document_start can land before <body> exists.
  (document.body ?? document.documentElement).appendChild(overlay);
}

/** Runs in the page, in every frame. Keep self-contained — see the note above. */
function removeOverlay(): void {
  // Apaga el re-pausado. Lo que ya se pausó queda pausado: reanudar solo
  // arrancaría video en una pestaña que el usuario dejó quieta.
  delete document.documentElement.dataset['tzFocusPaused'];
  document.getElementById('tz-focus-overlay')?.remove();
}

/** Why an injection did not happen. `blocked` is the only one worth reporting. */
export type InjectResult = 'injected' | 'not-injectable' | 'blocked';

/**
 * Paint the overlay on one tab. Returns why it failed, so callers can tell a
 * chrome:// page (expected, harmless) from a missing host permission (the
 * whole feature is broken and the user has to know).
 *
 * HUECO CONOCIDO — allFrames sólo alcanza los frames de orígenes concedidos.
 * Con <all_urls> opcional tenemos permiso sobre los sitios de distracción y
 * nada más, así que un embed servido desde otro dominio (un player de un CDN,
 * un iframe de terceros) no recibe la inyección y sigue sonando abajo del
 * overlay. Chrome saltea esos frames en silencio: no hay error que reportar.
 * Cerrarlo pide <all_urls> concedido, que es justo lo que dejamos de exigir.
 */
export async function showOverlay(tabId: number, focusState: FocusState): Promise<InjectResult> {
  const minutesLeft = focusState.pomodoroEnabled && focusState.durationMinutes > 0
    ? Math.max(0, focusState.durationMinutes - Math.floor((Date.now() - focusState.startedAt) / 60_000))
    : null;

  try {
    await chrome.scripting.executeScript({
      target: { tabId, allFrames: true },
      func: renderOverlay,
      args: [{ minutesLeft }],
      injectImmediately: true,
    });
    return 'injected';
  } catch (err) {
    return /cannot be scripted|Cannot access|chrome:\/\//i.test(String(err))
      ? 'not-injectable'
      : 'blocked';
  }
}

/**
 * Take the overlay down on one tab.
 *
 * Failures are swallowed on purpose and are not reported like showOverlay's:
 * a chrome:// page, a tab that navigated away, or an origin we hold no host
 * permission for all fail here, and none of them is an enforcement failure —
 * there is nothing to remove in the first place.
 */
export function hideOverlay(tabId: number): Promise<void> {
  return chrome.scripting
    .executeScript({ target: { tabId, allFrames: true }, func: removeOverlay })
    .then(() => undefined)
    .catch(() => undefined);
}

/** Best-effort teardown across every open tab. Failures are expected and ignored. */
export async function clearOverlayEverywhere(): Promise<void> {
  const tabs = await chrome.tabs.query({}).catch(() => []);
  await Promise.all(tabs.map((t) => (t.id === undefined ? Promise.resolve() : hideOverlay(t.id))));
}
