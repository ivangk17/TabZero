import { describe, expect, it } from 'vitest';
import { pruneArchive } from './storage';
import type { ArchivedTab } from '../types';

const tab = (id: string, archivedAt: number): ArchivedTab => ({
  id, title: id, url: `https://${id}.test/`, archivedAt, lastAccessed: archivedAt, tags: [],
});

describe('pruneArchive', () => {
  it('no toca nada mientras esté por debajo del tope', () => {
    const list = [tab('a', 3), tab('b', 2), tab('c', 1)];
    expect(pruneArchive(list, 10)).toEqual({ kept: list, pruned: 0 });
  });

  it('justo en el tope tampoco poda', () => {
    const list = [tab('a', 2), tab('b', 1)];
    expect(pruneArchive(list, 2).pruned).toBe(0);
  });

  it('poda las más viejas por archivedAt', () => {
    const list = [tab('nueva', 300), tab('media', 200), tab('vieja', 100)];
    const { kept, pruned } = pruneArchive(list, 2);
    expect(pruned).toBe(1);
    expect(kept.map((t) => t.id)).toEqual(['nueva', 'media']);
  });

  it('ordena antes de cortar: no asume que la lista venga nueva-primero', () => {
    // Una lista importada o editada a mano puede venir en cualquier orden.
    // Cortar por posición borraría entradas nuevas y dejaría viejas.
    const desordenada = [tab('vieja', 100), tab('nueva', 300), tab('media', 200)];
    expect(pruneArchive(desordenada, 2).kept.map((t) => t.id)).toEqual(['nueva', 'media']);
  });

  it('un tope de 0 vacía y reporta todo lo podado', () => {
    expect(pruneArchive([tab('a', 1), tab('b', 2)], 0)).toEqual({ kept: [], pruned: 2 });
  });

  it('un tope negativo se trata como 0, no como "sin límite"', () => {
    // Con `archived.length <= limit` un negativo pasaría de largo y no podaría
    // nada, que es lo contrario de lo que pide un tope negativo.
    expect(pruneArchive([tab('a', 1)], -5).kept).toEqual([]);
  });

  it('una lista vacía no rompe con ningún tope', () => {
    expect(pruneArchive([], 500)).toEqual({ kept: [], pruned: 0 });
    expect(pruneArchive([], 0)).toEqual({ kept: [], pruned: 0 });
  });

  it('el total podado más el conservado es el original', () => {
    const list = Array.from({ length: 50 }, (_, i) => tab(`t${i}`, i));
    const { kept, pruned } = pruneArchive(list, 20);
    expect(kept.length + pruned).toBe(50);
  });
});
