import { describe, expect, it } from 'vitest';
import type { TabRecord } from '../types';
import { sameTabMap } from './tabDiff';

const tab = (over: Partial<TabRecord> = {}): TabRecord => ({
  id: 1, title: 'T', url: 'https://a.test/', windowId: 1, status: 'active',
  lastAccessed: 1000, visitCount: 1, pinned: false, tags: [], ...over,
});

describe('sameTabMap', () => {
  it('dos mapas idénticos son iguales', () => {
    expect(sameTabMap({ 1: tab() }, { 1: tab() })).toBe(true);
  });

  it('mapas vacíos son iguales', () => {
    expect(sameTabMap({}, {})).toBe(true);
  });

  it('no depende del orden de las claves', () => {
    // El orden viene de chrome.tabs.query, así que mover una pestaña de lugar
    // daría dos JSON.stringify distintos para el mismo estado.
    const a = { 1: tab({ id: 1 }), 2: tab({ id: 2, url: 'https://b.test/' }) };
    const b = { 2: tab({ id: 2, url: 'https://b.test/' }), 1: tab({ id: 1 }) };
    expect(sameTabMap(a, b)).toBe(true);
  });

  it('detecta el cambio de status, que es el que pasa sin que el usuario haga nada', () => {
    // classifyTab es función del tiempo: una tab pasa a dormant sola.
    expect(sameTabMap({ 1: tab({ status: 'active' }) }, { 1: tab({ status: 'dormant' }) })).toBe(false);
  });

  it('detecta título, url y lastAccessed', () => {
    expect(sameTabMap({ 1: tab() }, { 1: tab({ title: 'otro' }) })).toBe(false);
    expect(sameTabMap({ 1: tab() }, { 1: tab({ url: 'https://z.test/' }) })).toBe(false);
    expect(sameTabMap({ 1: tab() }, { 1: tab({ lastAccessed: 2000 }) })).toBe(false);
  });

  it('detecta que se agregó o se sacó una tab', () => {
    expect(sameTabMap({ 1: tab() }, { 1: tab(), 2: tab({ id: 2 }) })).toBe(false);
    expect(sameTabMap({ 1: tab(), 2: tab({ id: 2 }) }, { 1: tab() })).toBe(false);
  });

  it('detecta el reemplazo de una tab por otra con distinto id', () => {
    // Misma cantidad, ids distintos: comparar sólo el largo no alcanza.
    expect(sameTabMap({ 1: tab({ id: 1 }) }, { 2: tab({ id: 2 }) })).toBe(false);
  });

  it('detecta cambios en los tags, que se editan desde la UI', () => {
    expect(sameTabMap({ 1: tab({ tags: ['a'] }) }, { 1: tab({ tags: ['b'] }) })).toBe(false);
    expect(sameTabMap({ 1: tab({ tags: [] }) }, { 1: tab({ tags: ['a'] }) })).toBe(false);
    expect(sameTabMap({ 1: tab({ tags: ['a'] }) }, { 1: tab({ tags: ['a'] }) })).toBe(true);
  });

  it('detecta el resumen y su error: si no, un resumen nuevo no llegaría a la UI', () => {
    expect(sameTabMap({ 1: tab() }, { 1: tab({ summary: 'hola' }) })).toBe(false);
    expect(sameTabMap({ 1: tab() }, { 1: tab({ summaryError: 'no-permission' }) })).toBe(false);
  });
});
