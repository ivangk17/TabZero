/**
 * Migraciones de `chrome.storage.local`.
 *
 * Existe porque agregar un campo y defaultearlo a mano en el punto de lectura
 * funciona una vez y no escala: `focusState.phase` se resolvió con un `?? 'active'`
 * suelto adentro de `phaseOf()`, y anduvo porque alguien se acordó de ese campo.
 * El segundo campo nuevo falla en silencio, con la forma peor posible — un
 * `undefined` que se cuela hasta una comparación y la deja siempre falsa.
 *
 * Reglas para escribir una migración:
 *
 * 1. **Idempotente.** El popup y el service worker leen storage por su cuenta y
 *    pueden migrar a la vez. Las dos escriben el mismo patch y no pasa nada
 *    porque correr dos veces da lo mismo que correr una.
 * 2. **Sobre datos crudos, no tipados.** Recibe lo que hay en storage, que por
 *    definición tiene una forma vieja. Tipar el parámetro con la interfaz de hoy
 *    sería mentir.
 * 3. **No-op sobre una instalación limpia.** Una instalación nueva arranca en
 *    v0 y corre todas las migraciones antes de estampar la versión.
 * 4. **Devuelve sólo las claves que cambia.** Lo que no toca no se reescribe.
 */

import type { StorageKey } from './storageKeys';

/** Versión del esquema que este build espera. Subir al agregar una migración. */
export const SCHEMA_VERSION = 1;

export interface Migration {
  readonly to: number;
  readonly describe: string;
  /**
   * Qué keys necesita leer. El runner lee sólo la unión de estas y nada más:
   * una migración no es excusa para volver a leer el storage entero.
   */
  readonly keys: readonly StorageKey[];
  run(raw: Readonly<Record<string, unknown>>): Record<string, unknown>;
}

export const MIGRATIONS: readonly Migration[] = [
  {
    to: 1,
    describe: 'focusState gana phase — los estados escritos antes no lo tenían',
    keys: ['focusState'],
    run(raw) {
      const focusState = raw['focusState'] as Record<string, unknown> | null | undefined;
      if (!focusState || focusState['phase']) return {};
      // 'active' y no 'ended': un estado viejo con active:true es una sesión que
      // estaba corriendo de verdad, y marcarla terminada dejaría sus tabs sin
      // restaurar. Es el mismo default que ya aplicaba phaseOf() a mano.
      return { focusState: { ...focusState, phase: 'active' } };
    },
  },
];

/** Migraciones que faltan para llegar de `from` a `SCHEMA_VERSION`, en orden. */
export function pendingMigrations(from: number): Migration[] {
  return MIGRATIONS.filter((m) => m.to > from).sort((a, b) => a.to - b.to);
}

/**
 * Calcula el patch a escribir, o `null` si ya está al día.
 *
 * No escribe: devuelve qué escribir. Así la capa de storage decide cuándo, y el
 * test no necesita un chrome falso.
 */
export function migrate(
  raw: Readonly<Record<string, unknown>>,
): { patch: Record<string, unknown>; from: number } | null {
  const stored = raw['schemaVersion'];
  const from = typeof stored === 'number' ? stored : 0;
  if (from >= SCHEMA_VERSION) return null;

  const working: Record<string, unknown> = { ...raw };
  const patch: Record<string, unknown> = {};

  for (const migration of pendingMigrations(from)) {
    const changed = migration.run(working);
    Object.assign(patch, changed);
    Object.assign(working, changed); // la que sigue ve lo que hizo la anterior
  }

  patch['schemaVersion'] = SCHEMA_VERSION;
  return { patch, from };
}
