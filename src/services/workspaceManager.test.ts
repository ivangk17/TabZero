import { describe, expect, it } from 'vitest';
import { getWorkspaceTabs } from './workspaceManager';
import type { TabRecord, Workspace } from '../types';

const tab = (url: string, id = 1): TabRecord => ({
  id, title: 'T', url, windowId: 1, status: 'active',
  lastAccessed: 0, visitCount: 0, pinned: false, tags: [],
});

const ws = (domains: string[]): Workspace => ({
  id: 'w1', name: 'W', color: '#fff', domains,
});

describe('getWorkspaceTabs', () => {
  const espacio = ws(['github.com']);
  const dentro = (url: string) => getWorkspaceTabs([tab(url)], espacio.id, [espacio]).length > 0;

  it('incluye el dominio exacto y sus subdominios', () => {
    expect(dentro('https://github.com/a/b')).toBe(true);
    expect(dentro('https://docs.github.com/en')).toBe(true);
    expect(dentro('https://www.github.com/')).toBe(true);
    expect(dentro('https://github.com/a/b?x=1#L4')).toBe(true);
  });

  it('deja afuera los sufijos falsos', () => {
    expect(dentro('https://github.com.evil.net/x')).toBe(false);
    expect(dentro('https://evil-github.com/x')).toBe(false);
    expect(dentro('https://mygithub.com/')).toBe(false);
  });

  it('el puerto no forma parte del host, así que un patrón con puerto no matchea nada', () => {
    const conPuerto = ws(['localhost:3000']);
    expect(getWorkspaceTabs([tab('http://localhost:3000/app')], conPuerto.id, [conPuerto])).toEqual([]);

    const sinPuerto = ws(['localhost']);
    expect(getWorkspaceTabs([tab('http://localhost:3000/app')], sinPuerto.id, [sinPuerto])).toHaveLength(1);
  });

  it('una URL que no parsea no rompe ni matchea', () => {
    // La versión inline que vivía en useTabs usaba `new URL()` crudo y lanzaba
    // acá, rompiendo el render del panel entero.
    expect(() => dentro('no-es-una-url')).not.toThrow();
    expect(dentro('no-es-una-url')).toBe(false);
    expect(dentro('')).toBe(false);
  });

  it('un dominio vacío en la lista no convierte al workspace en atrapatodo', () => {
    // Sin la guarda, getDomain('') === '' comparaba igual a igual y el
    // workspace se quedaba con toda URL que no parseara.
    const vacio = ws(['']);
    const urls = ['about:blank', 'file:///D:/x.html', 'no-es-una-url', '', 'https://github.com/'];
    for (const url of urls) {
      expect(getWorkspaceTabs([tab(url)], vacio.id, [vacio]), url).toEqual([]);
    }
  });

  it('un workspace inexistente devuelve vacío en vez de romper', () => {
    expect(getWorkspaceTabs([tab('https://github.com/')], 'no-existe', [espacio])).toEqual([]);
  });
});
