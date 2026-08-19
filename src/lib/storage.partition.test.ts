/**
 * La partición de escritores, verificada — no comentada.
 *
 * Cada key de storage tiene UN contexto que puede escribirla (lib/storageKeys.ts).
 * Eso es lo que evita que el popup y el service worker se pisen los
 * read-modify-write sin un lock entre procesos.
 *
 * Hay dos capas de enforcement y ninguna sirve sola:
 *
 * - `write()` chequea en runtime y tira en dev. Caza cualquier camino, incluido
 *   uno dinámico, pero sólo si ese camino llega a ejecutarse.
 * - Este test recorre el código fuente. Caza la violación cuando se escribe, no
 *   cuando se corre, y no depende de que un camino raro se ejercite.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { MUTATOR_KEYS, NON_MUTATORS } from './storage';
import { KEY_OWNER, trespassedKeys, type StorageKey } from './storageKeys';

const SRC = join(__dirname, '..');

function filesUnder(dir: string, out: string[] = []): string[] {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) filesUnder(full, out);
    else if (/\.tsx?$/.test(entry) && !/\.test\.tsx?$/.test(entry)) out.push(full);
  }
  return out;
}

/**
 * Código sin comentarios.
 *
 * Sin esto el test se acusa a sí mismo: los comentarios que explican la regla
 * nombran justamente lo que la regla prohíbe. Se sacan bloques y líneas que
 * empiezan con // o *, y no `//` en cualquier posición, para no romper las URLs
 * que viven adentro de strings.
 */
function code(file: string): string {
  return readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .split('\n')
    .filter((line) => !/^\s*(\/\/|\*)/.test(line))
    .join('\n');
}

const ALL_FILES = filesUnder(SRC);

/** Separador de path según la plataforma, para no depender de / ni de \. */
const isUnder = (file: string, dir: string) =>
  file.split(/[\\/]/).includes(dir);

/**
 * Todo lo que no es el service worker ni la capa de storage: popup, panel,
 * hooks, servicios. La capa se excluye porque es la que DEFINE los mutadores.
 */
const UI_FILES = ALL_FILES.filter(
  (f) => !isUnder(f, 'background') && !/storage(Core|Keys)?\.ts$/.test(f),
);

/** Mutadores que escriben al menos una key del background: hoy, todos. */
const BACKGROUND_ONLY = Object.entries(MUTATOR_KEYS)
  .filter(([, keys]) => (keys as readonly StorageKey[]).some((k) => KEY_OWNER[k] === 'background'))
  .map(([name]) => name);

/** `foo as bar` importa `foo`. Sin esto un alias esquivaba el chequeo entero. */
function importedName(spec: string): string {
  return spec.trim().split(/\s+as\s+/)[0]!.replace(/^type\s+/, '').trim();
}

describe('la partición se cumple en el código, no sólo en runtime', () => {
  it('ningún archivo fuera del background importa un mutador', () => {
    const offenders: string[] = [];

    for (const file of UI_FILES) {
      const source = code(file);
      // Sólo los imports desde la capa de storage; un nombre homónimo de otro
      // módulo no cuenta.
      for (const match of source.matchAll(/import\s*\{([^}]*)\}\s*from\s*'[^']*lib\/storage'/g)) {
        for (const spec of match[1]!.split(',')) {
          const name = importedName(spec);
          if (BACKGROUND_ONLY.includes(name)) {
            offenders.push(`${file.replace(SRC, 'src')} importa ${name}`);
          }
        }
      }
    }

    expect(
      offenders,
      `Sólo el background escribe storage. Mandalo por BgMessage:\n${offenders.join('\n')}`,
    ).toEqual([]);
  });

  it('nadie llama chrome.storage.local.set fuera de storageCore', () => {
    // Saltearlo sería saltearse el chequeo de partición, el de lastError y la
    // serialización del RMW de una sola vez.
    const offenders = ALL_FILES.filter(
      (f) => !f.endsWith('storageCore.ts') && /chrome\.storage\.local\.set/.test(code(f)),
    ).map((f) => f.replace(SRC, 'src'));

    expect(offenders, `Usá write() o update():\n${offenders.join('\n')}`).toEqual([]);
  });

  it('nadie lee el storage entero fuera del hook que hidrata el popup', () => {
    // readAll existe para el export y la carga inicial del popup. Si aparece
    // adentro de una operación, volvimos a leer 16 keys para usar una.
    const allowed = ['hooks\\useTabs.ts', 'hooks/useTabs.ts', 'lib\\storage.ts', 'lib/storage.ts'];
    const offenders = ALL_FILES.filter(
      (f) => !allowed.some((a) => f.endsWith(a)) && /\breadAll\(/.test(code(f)),
    ).map((f) => f.replace(SRC, 'src'));

    expect(offenders).toEqual([]);
  });
});

describe('la declaración no se puede quedar atrás', () => {
  it('toda key de storage tiene dueño declarado', () => {
    // Una key nueva sin dueño se cuela por trespassedKeys como prohibida para
    // todos, así que el olvido rompe fuerte. Igual conviene cazarlo acá.
    const declared = Object.keys(KEY_OWNER);
    const source = readFileSync(join(SRC, 'types', 'index.ts'), 'utf8');
    const block = source.match(/export interface StorageData \{([\s\S]*?)\n\}/)![1]!;
    const keys = [...block.matchAll(/^\s{2}(\w+)[?]?:/gm)].map((m) => m[1]!);

    expect(keys.length).toBeGreaterThan(0);
    expect(declared.sort()).toEqual(keys.sort());
  });

  it('todo export de storage.ts está clasificado como mutador o no-mutador', () => {
    const source = readFileSync(join(SRC, 'lib', 'storage.ts'), 'utf8');
    const exported = [
      ...[...source.matchAll(/export (?:async )?function (\w+)/g)].map((m) => m[1]!),
      ...[...source.matchAll(/export const (\w+)/g)].map((m) => m[1]!),
    ].filter((n) => n !== 'MUTATOR_KEYS' && n !== 'NON_MUTATORS');

    const clasificados = new Set<string>([...Object.keys(MUTATOR_KEYS), ...NON_MUTATORS]);
    const sinClasificar = exported.filter((n) => !clasificados.has(n));

    expect(
      sinClasificar,
      `Agregalos a MUTATOR_KEYS (con las keys que escriben) o a NON_MUTATORS:\n${sinClasificar.join(', ')}`,
    ).toEqual([]);
  });

  it('las keys declaradas en MUTATOR_KEYS existen', () => {
    for (const [name, keys] of Object.entries(MUTATOR_KEYS)) {
      for (const key of keys as readonly string[]) {
        expect(KEY_OWNER[key as StorageKey], `${name} declara ${key}`).toBeDefined();
      }
    }
  });
});

describe('trespassedKeys', () => {
  it('el background puede escribir todo', () => {
    expect(trespassedKeys(['tabs', 'closedTabs', 'settings', 'urlTags'], 'background')).toEqual([]);
  });

  it('la UI no puede escribir ninguna key de feature', () => {
    // Incluidas las seis que escribía directo antes del side panel.
    const antes = ['settings', 'urlTags', 'tabNotes', 'sessions', 'workspaces', 'tagDefinitions'];
    expect(trespassedKeys(antes, 'popup')).toEqual(antes);
    expect(trespassedKeys(['archivedTabs'], 'popup')).toEqual(['archivedTabs']);
  });

  it("'any' pasa en los dos contextos — las migraciones corren donde llegue primero", () => {
    expect(trespassedKeys(['schemaVersion'], 'popup')).toEqual([]);
    expect(trespassedKeys(['schemaVersion'], 'background')).toEqual([]);
  });

  it('una key desconocida se trata como prohibida, no como permitida', () => {
    // Un default permisivo haría que agregar una key sin declarar dueño abra un
    // agujero en silencio. El default es "no".
    expect(trespassedKeys(['inventada'], 'background')).toEqual(['inventada']);
  });

  it('sólo devuelve las ofensoras, no el patch entero', () => {
    expect(trespassedKeys(['schemaVersion', 'settings', 'tabs'], 'popup')).toEqual(['settings', 'tabs']);
  });
});
