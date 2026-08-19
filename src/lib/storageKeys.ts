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
 * tenga UN solo escritor, y ese escritor es el background: la UI pide por
 * mensaje y no escribe nada.
 *
 * Antes la UI escribía seis keys directo, y funcionaba por un supuesto que ya
 * no vale: que hubiera un solo popup. El side panel es POR VENTANA, así que dos
 * ventanas abiertas son dos contextos de UI escribiendo las mismas keys — y el
 * `update()` que serializa los RMW es una cola por contexto, ciega a la otra.
 * Con todo ruteado al background el supuesto desaparece: hay un solo worker.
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
  settings:       'background',
  urlTags:        'background',
  tabNotes:       'background',
  sessions:       'background',
  workspaces:     'background',
  tagDefinitions: 'background',

  // Única excepción, y no es una escritura de feature: las migraciones corren
  // en el contexto que lea primero, que puede ser la UI. Son idempotentes
  // justamente para eso. Ver lib/migrations.ts.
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
