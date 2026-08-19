import type { StorageData } from '../types';
import { currentContext, trespassedKeys, type StorageKey } from './storageKeys';

/**
 * Primitivas de `chrome.storage.local`.
 *
 * Tres reglas que la forma de estas funciones hace cumplir sola:
 *
 * 1. **Nadie lee todo.** `read()` pide keys. La única excepción es `readAll()`,
 *    que existe para el export.
 * 2. **Un read-modify-write por operación.** `update()` es el único camino para
 *    mutar: una lectura, una mutación, una escritura. No hay dónde meter un
 *    `get()` adentro de un bucle porque el bucle va adentro del `mutate`.
 * 3. **Ningún write falla en silencio.** Todo pasa por `chrome.runtime.lastError`
 *    y lo que venga ahí se propaga como `StorageError`.
 */

export class StorageError extends Error {
  readonly quotaExceeded: boolean;

  constructor(message: string) {
    super(message);
    this.name = 'StorageError';
    // Chrome no expone un código: el único discriminante es el texto.
    this.quotaExceeded = /quota|QUOTA_BYTES/i.test(message);
  }
}

/** Se lanza cuando un contexto escribe una key que no le pertenece. */
export class PartitionError extends Error {
  constructor(keys: string[], context: string) {
    super(
      `[TabZero] ${context} intentó escribir ${keys.join(', ')}, que no le pertenece. ` +
      `Mandalo por mensaje al contexto dueño. Ver lib/storageKeys.ts.`,
    );
    this.name = 'PartitionError';
  }
}

/**
 * Un solo punto de enganche para los errores de escritura.
 *
 * La alternativa era un try/catch en cada mutación del popup — veinte lugares
 * que hay que acordarse de escribir, y donde olvidarse devuelve el silencio que
 * esta fase vino a sacar. Acá el que falla avisa una vez y la UI decide.
 */
type ErrorListener = (error: StorageError) => void;
let errorListener: ErrorListener | null = null;

export function onStorageError(listener: ErrorListener): void {
  errorListener = listener;
}

// ─── Hidratación ─────────────────────────────────────────────────────────────

/**
 * Cómo se convierte el crudo de una key en su valor tipado.
 *
 * Función y no valor por defecto porque `settings` no se defaultea, se mergea:
 * un usuario viejo tiene guardadas las claves que existían entonces y las
 * nuevas tienen que aparecer con su default sin pisar las suyas.
 */
export type Hydrators = { [K in StorageKey]: (raw: unknown) => StorageData[K] };

let hydrators: Hydrators | null = null;

/** Lo llama storage.ts al cargar. Vive acá para no importar en círculo. */
export function registerHydrators(h: Hydrators): void {
  hydrators = h;
}

function hydrate<K extends StorageKey>(key: K, raw: unknown): StorageData[K] {
  if (!hydrators) throw new Error('[TabZero] hydrators sin registrar');
  return hydrators[key](raw);
}

// ─── Lectura ─────────────────────────────────────────────────────────────────

/**
 * Coalescing de lecturas EN VUELO. No es un cache.
 *
 * Dos lecturas del mismo key-set emitidas antes de que la primera resuelva
 * comparten un IPC. Cualquier lectura que arranque después va a storage.
 *
 * La diferencia con un cache importa: un cache retiene el valor más allá del
 * round trip, y ahí aparece la ventana en la que el otro contexto ya escribió y
 * `chrome.storage.onChanged` — que se entrega DESPUÉS del commit — todavía no
 * nos avisó. En esa ventana el dato está mal y no hay forma de saberlo desde
 * adentro. Acá no hay ventana porque no se retiene nada.
 */
const inFlight = new Map<string, Promise<Record<string, unknown>>>();

function rawGet(keys: readonly string[]): Promise<Record<string, unknown>> {
  const cacheKey = [...keys].sort().join(',');
  const existing = inFlight.get(cacheKey);
  if (existing) return existing;

  const promise = new Promise<Record<string, unknown>>((resolve, reject) => {
    chrome.storage.local.get([...keys], (result) => {
      const err = chrome.runtime.lastError;
      if (err) reject(new StorageError(err.message ?? 'lectura fallida'));
      else resolve(result as Record<string, unknown>);
    });
  }).finally(() => inFlight.delete(cacheKey));

  inFlight.set(cacheKey, promise);
  return promise;
}

/** Lectura parcial tipada. */
export async function read<K extends StorageKey>(
  keys: readonly K[],
): Promise<Pick<StorageData, K>> {
  const raw = await rawGet(keys);
  const out = {} as Pick<StorageData, K>;
  for (const key of keys) out[key] = hydrate(key, raw[key]);
  return out;
}

/** Una sola key, sin destructuring en el call site. */
export async function readOne<K extends StorageKey>(key: K): Promise<StorageData[K]> {
  return (await read([key]))[key];
}

// ─── Escritura ───────────────────────────────────────────────────────────────

/**
 * Escribe un patch. Lanza si el contexto no es dueño de alguna key, y si Chrome
 * reporta un error — incluida la cuota.
 */
export function write(patch: Partial<StorageData>): Promise<void> {
  const keys = Object.keys(patch);
  if (keys.length === 0) return Promise.resolve();

  const context = currentContext();
  const trespassed = trespassedKeys(keys, context);
  if (trespassed.length > 0) {
    const error = new PartitionError(trespassed, context);
    // En dev rompe fuerte: es un error de programación y se arregla moviendo la
    // escritura, no manejando la excepción. En producción se registra y se
    // escribe igual — perder el dato del usuario sería peor que la carrera.
    if ((import.meta as { env?: { DEV?: boolean } }).env?.DEV) throw error;
    console.error(error.message);
  }

  return new Promise((resolve, reject) => {
    chrome.storage.local.set(patch, () => {
      const err = chrome.runtime.lastError;
      if (err) {
        const failure = new StorageError(err.message ?? 'escritura fallida');
        errorListener?.(failure);
        reject(failure);
      } else resolve();
    });
  });
}

// ─── Read-modify-write ───────────────────────────────────────────────────────

/**
 * Serializa los RMW de este contexto. Sin esto, dos operaciones que tocan la
 * misma key se intercalan entre su lectura y su escritura y una se pierde —
 * el mismo problema que la partición resuelve entre contextos, pero adentro
 * de uno.
 *
 * Cola única y no por key: las operaciones de storage duran microsegundos y una
 * cola por key-set costaría más en contabilidad que lo que ahorra en paralelismo.
 */
let queue: Promise<unknown> = Promise.resolve();

/**
 * Una lectura, una mutación, una escritura.
 *
 * `mutate` devuelve el patch a escribir, o `null` si no hay nada que cambiar —
 * eso evita el write y su viaje de ida y vuelta.
 *
 * Si necesitás recorrer una lista, el bucle va ADENTRO de `mutate`. Ahí opera
 * sobre datos ya leídos y produce un solo patch.
 */
export function update<K extends StorageKey>(
  keys: readonly K[],
  mutate: (current: Pick<StorageData, K>) => Partial<StorageData> | null,
): Promise<void> {
  const run = async (): Promise<void> => {
    const current = await read(keys);
    const patch = mutate(current);
    if (patch) await write(patch);
  };
  const next = queue.then(run, run); // una falla no envenena la cola
  queue = next.catch(() => undefined);
  return next;
}

// ─── Uso de cuota ────────────────────────────────────────────────────────────

export interface StorageUsage {
  bytes: number;
  quota: number;
  ratio: number;
  /** Bytes por key, de mayor a menor. Con esto se decide qué podar con datos. */
  byKey: Array<{ key: StorageKey; bytes: number }>;
}

function bytesInUse(keys: string[] | null): Promise<number> {
  return new Promise((resolve) => {
    chrome.storage.local.getBytesInUse(keys, (bytes) => {
      // Un error acá no justifica romper la UI que lo muestra.
      if (chrome.runtime.lastError) resolve(0);
      else resolve(bytes);
    });
  });
}

export async function getStorageUsage(allKeys: readonly StorageKey[]): Promise<StorageUsage> {
  const quota = chrome.storage.local.QUOTA_BYTES;
  const [bytes, perKey] = await Promise.all([
    bytesInUse(null),
    Promise.all(allKeys.map(async (key) => ({ key, bytes: await bytesInUse([key]) }))),
  ]);

  return {
    bytes,
    quota,
    ratio: quota > 0 ? bytes / quota : 0,
    byKey: perKey.sort((a, b) => b.bytes - a.bytes),
  };
}
