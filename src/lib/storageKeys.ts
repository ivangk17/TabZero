import type { StorageData } from '../types';

export type StorageKey = keyof StorageData;

/**
 * Qué contexto puede ESCRIBIR cada key.
 *
 * El popup y el service worker leen y escriben storage por su cuenta, sin lock
 * entre ellos. Dos read-modify-write sobre la misma key se pisan: el segundo
 * write parte de un snapshot que el primero ya invalidó y su cambio se pierde,
 * en silencio.
 *
 * La respuesta cara sería un mutex entre contextos. La barata es que cada key
 * tenga UN solo escritor: si nadie más la toca, no hay nada con qué correr una
 * carrera. Lo que quedaba contendido era `archivedTabs` — el background
 * archivaba y el popup borraba/restauraba — y se resolvió mandando esas tres
 * operaciones del popup por mensaje al background.
 *
 * Leer no está particionado. Leer nunca pierde una escritura.
 *
 * `'any'` es sólo para `schemaVersion`: las migraciones corren en el contexto
 * que llegue primero, y son idempotentes justamente para eso.
 */
export type WriterContext = 'background' | 'popup';
export type KeyOwner = WriterContext | 'any';

export const KEY_OWNER = {
  tabs:           'background',
  archivedTabs:   'background',
  closedTabs:     'background',
  duplicates:     'background',
  lastSync:       'background',
  focusState:     'background',
  timeTracking:   'background',
  activeSession:  'background',
  lastSeenAt:     'background',

  settings:       'popup',
  urlTags:        'popup',
  tabNotes:       'popup',
  sessions:       'popup',
  workspaces:     'popup',
  tagDefinitions: 'popup',

  schemaVersion:  'any',
} as const satisfies Record<StorageKey, KeyOwner>;

/**
 * En qué contexto corre este módulo.
 *
 * El service worker MV3 no tiene `window`; el popup sí. No hay API que lo diga
 * directamente, y `chrome.extension.getBackgroundPage` no existe en MV3.
 */
export function currentContext(): WriterContext {
  return typeof window === 'undefined' ? 'background' : 'popup';
}

/** Keys del patch que este contexto no tiene permitido escribir. */
export function trespassedKeys(keys: readonly string[], context: WriterContext): string[] {
  return keys.filter((key) => {
    const owner = KEY_OWNER[key as StorageKey] as KeyOwner | undefined;
    // Una key sin dueño declarado es un error de programación, no un permiso.
    // El test de completitud la caza antes, pero acá no se deja pasar.
    if (owner === undefined) return true;
    return owner !== 'any' && owner !== context;
  });
}
