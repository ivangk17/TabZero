import { describe, expect, it } from 'vitest';
import { migrate, MIGRATIONS, pendingMigrations, SCHEMA_VERSION } from './migrations';

describe('migrate', () => {
  it('no hace nada si el storage ya está en la versión de este build', () => {
    expect(migrate({ schemaVersion: SCHEMA_VERSION })).toBeNull();
  });

  it('tampoco hace nada si viene de una versión más nueva', () => {
    // Un downgrade de la extensión. Migrar hacia atrás no está soportado, pero
    // pisar datos que no entendemos sería peor que dejarlos quietos.
    expect(migrate({ schemaVersion: SCHEMA_VERSION + 5 })).toBeNull();
  });

  it('un storage sin schemaVersion cuenta como v0 y se migra entero', () => {
    const result = migrate({});
    expect(result).not.toBeNull();
    expect(result!.from).toBe(0);
    expect(result!.patch['schemaVersion']).toBe(SCHEMA_VERSION);
  });

  it('sobre una instalación limpia estampa la versión y no inventa datos', () => {
    const patch = migrate({})!.patch;
    expect(Object.keys(patch)).toEqual(['schemaVersion']);
  });

  it('devuelve sólo las claves que cambia, nunca el storage entero', () => {
    const patch = migrate({ tabs: { 1: {} }, settings: { foo: 1 }, urlTags: {} })!.patch;
    expect(patch['tabs']).toBeUndefined();
    expect(patch['settings']).toBeUndefined();
    expect(patch['urlTags']).toBeUndefined();
  });

  it('es idempotente: el popup y el worker pueden migrar a la vez', () => {
    const raw = { focusState: { active: true, savedTabUrls: ['https://a.test/'] } };
    const primera = migrate(raw)!.patch;
    // El segundo contexto lee el crudo YA migrado por el primero.
    expect(migrate({ ...raw, ...primera })).toBeNull();
    // Y si lo lee antes de que el write aterrice, calcula el mismo patch.
    expect(migrate(raw)!.patch).toEqual(primera);
  });
});

describe('migración 1 — focusState gana phase', () => {
  const run = (raw: Record<string, unknown>) => migrate(raw)!.patch['focusState'];

  it('agrega phase: "active" a un focusState viejo', () => {
    // 'active' y no 'ended': una sesión que estaba corriendo de verdad. Marcarla
    // terminada dejaría sus tabs sin restaurar para siempre.
    const viejo = { active: true, savedTabUrls: ['https://a.test/'], startedAt: 1, durationMinutes: 25 };
    expect(run({ focusState: viejo })).toEqual({ ...viejo, phase: 'active' });
  });

  it('no pisa un phase que ya existe', () => {
    const enCurso = { active: false, phase: 'ending', endingSince: 123, savedTabUrls: [] };
    expect(migrate({ focusState: enCurso })!.patch['focusState']).toBeUndefined();
  });

  it('no toca un focusState nulo — no hay sesión que arreglar', () => {
    expect(run({ focusState: null })).toBeUndefined();
    expect(run({})).toBeUndefined();
  });

  it('conserva el resto de los campos tal cual', () => {
    const viejo = { active: true, allowedUrls: ['https://a.test/'], savedTabUrls: ['https://b.test/'] };
    expect(run({ focusState: viejo })).toMatchObject(viejo);
  });
});

describe('pendingMigrations', () => {
  it('devuelve las que faltan, en orden ascendente', () => {
    const pend = pendingMigrations(0);
    expect(pend.map((m) => m.to)).toEqual([...pend.map((m) => m.to)].sort((a, b) => a - b));
    expect(pend.length).toBe(MIGRATIONS.length);
  });

  it('desde la versión actual no falta ninguna', () => {
    expect(pendingMigrations(SCHEMA_VERSION)).toEqual([]);
  });

  it('SCHEMA_VERSION coincide con la migración más alta', () => {
    // Si alguien agrega una migración y se olvida de subir la constante, el
    // storage nunca la corre y el bug es invisible.
    const mayor = Math.max(...MIGRATIONS.map((m) => m.to));
    expect(SCHEMA_VERSION).toBe(mayor);
  });

  it('no hay dos migraciones con el mismo número', () => {
    const numeros = MIGRATIONS.map((m) => m.to);
    expect(new Set(numeros).size).toBe(numeros.length);
  });
});
