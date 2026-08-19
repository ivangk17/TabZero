import { describe, expect, it } from 'vitest';
import { OMNIBOX_LIMIT, OPEN_QUOTA, rankOmniboxResults } from './omniboxRank';

/** `id` sólo para poder afirmar el orden. */
const item = (id: string, at: number) => ({ id, at });
const ids = (list: Array<{ id: string }>) => list.map((x) => x.id);

/** N items con `at` descendente: el primero es el más reciente. */
const many = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => item(`${prefix}${i}`, 1000 - i));

describe('rankOmniboxResults', () => {
  it('respeta la cuota cuando los dos lados sobran', () => {
    const { open, archived } = rankOmniboxResults(many('o', 40), many('a', 40));
    expect(open).toHaveLength(OPEN_QUOTA);
    expect(archived).toHaveLength(OMNIBOX_LIMIT - OPEN_QUOTA);
    expect(open.length + archived.length).toBe(OMNIBOX_LIMIT);
  });

  it('200 matches por lado no cambian nada: sigue cortando en 5 + 3', () => {
    const { open, archived } = rankOmniboxResults(many('o', 200), many('a', 200));
    expect(ids(open)).toEqual(['o0', 'o1', 'o2', 'o3', 'o4']);
    expect(ids(archived)).toEqual(['a0', 'a1', 'a2']);
  });

  it('sin archivadas, las abiertas llenan hasta el límite', () => {
    // Sin reparto del sobrante quedarían 5 líneas y 3 lugares vacíos.
    const { open, archived } = rankOmniboxResults(many('o', 40), []);
    expect(open).toHaveLength(OMNIBOX_LIMIT);
    expect(archived).toEqual([]);
  });

  it('sin abiertas, las archivadas llenan hasta el límite', () => {
    const { open, archived } = rankOmniboxResults([], many('a', 40));
    expect(open).toEqual([]);
    expect(archived).toHaveLength(OMNIBOX_LIMIT);
  });

  it('un lado corto: el otro se lleva el sobrante', () => {
    const { open, archived } = rankOmniboxResults(many('o', 2), many('a', 40));
    expect(open).toHaveLength(2);
    expect(archived).toHaveLength(6);
  });

  it('los dos lados por debajo de su cuota: no se inventa nada', () => {
    const { open, archived } = rankOmniboxResults(many('o', 2), many('a', 2));
    expect(open).toHaveLength(2);
    expect(archived).toHaveLength(2);
  });

  it('los dos vacíos dan vacío', () => {
    expect(rankOmniboxResults([], [])).toEqual({ open: [], archived: [] });
  });

  it('ordena por at descendente, no por orden de entrada', () => {
    const desordenado = [item('viejo', 100), item('nuevo', 300), item('medio', 200)];
    expect(ids(rankOmniboxResults(desordenado, []).open)).toEqual(['nuevo', 'medio', 'viejo']);
  });

  it('los empates conservan el orden de entrada, así no bailan entre tecleadas', () => {
    const empatados = [item('a', 500), item('b', 500), item('c', 500)];
    expect(ids(rankOmniboxResults(empatados, []).open)).toEqual(['a', 'b', 'c']);
    // Y la misma entrada da la misma salida, llamada dos veces.
    expect(ids(rankOmniboxResults(empatados, []).open))
      .toEqual(ids(rankOmniboxResults(empatados, []).open));
  });

  it('no muta las listas que recibe', () => {
    // Las de arriba vienen de readKeys: ordenarlas in situ le cambiaría el
    // orden a quien las tenga referenciadas.
    const entrada = [item('viejo', 100), item('nuevo', 300)];
    const copia = [...entrada];
    rankOmniboxResults(entrada, []);
    expect(entrada).toEqual(copia);
  });

  it('un límite de 0 devuelve vacío en vez de romper', () => {
    expect(rankOmniboxResults(many('o', 5), many('a', 5), 0)).toEqual({ open: [], archived: [] });
  });

  it('un límite menor que la cuota no desborda', () => {
    const { open, archived } = rankOmniboxResults(many('o', 10), many('a', 10), 3);
    expect(open.length + archived.length).toBe(3);
    expect(open).toHaveLength(3); // la cuota se recorta al límite
  });

  it('cuota 0: todo para las archivadas', () => {
    const { open, archived } = rankOmniboxResults(many('o', 10), many('a', 10), 8, 0);
    expect(open).toEqual([]);
    expect(archived).toHaveLength(8);
  });
});
