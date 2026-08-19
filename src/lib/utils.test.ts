import { describe, expect, it } from 'vitest';
import type { FocusState, Settings } from '../types';
import { dayOf, getDomain, isSiteBlocked, isTrackableUrl, matchesAnyDomain, matchesDomain, nextMidnight, parseDay, todayString } from './utils';

const focus = (allowedUrls: string[] = []): FocusState => ({
  active: true,
  phase: 'active',
  allowedUrls,
  savedTabUrls: [],
  startedAt: Date.now(),
  durationMinutes: 25,
  pomodoroEnabled: false,
});

const settings = (distractionSites: string[]) =>
  ({ distractionSites } as Settings);

describe('isSiteBlocked', () => {
  const s = settings(['youtube.com', 'reddit.com']);

  it('blocks the exact domain and its subdomains', () => {
    for (const url of [
      'https://youtube.com/watch?v=1',
      'https://www.youtube.com/',
      'https://m.youtube.com/feed',
      'https://music.youtube.com/',
    ]) {
      expect(isSiteBlocked(url, focus(), s), url).toBe(true);
    }
  });

  // The bypass: both of these read as "youtube.com" to a substring or a raw
  // suffix check, and anyone can register them.
  it('does not block lookalike domains', () => {
    for (const url of [
      'https://youtube.com.evil.net/',
      'https://evil-youtube.com/',
      'https://notyoutube.com/',
      'https://youtube.company.io/',
    ]) {
      expect(isSiteBlocked(url, focus(), s), url).toBe(false);
    }
  });

  it('respects allowedUrls, an inactive session, and junk input', () => {
    const url = 'https://youtube.com/watch?v=1';
    expect(isSiteBlocked(url, focus([url]), s)).toBe(false);
    expect(isSiteBlocked(url, { ...focus(), active: false }, s)).toBe(false);
    expect(isSiteBlocked('not-a-url', focus(), s)).toBe(false);
    expect(isSiteBlocked(url, focus(), settings([]))).toBe(false);
    expect(isSiteBlocked(url, focus(), settings(['  YouTube.com  ']))).toBe(true);
    expect(isSiteBlocked(url, focus(), settings(['']))).toBe(false);
  });
});

// ─── El matcher unificado (Fase 2) ───────────────────────────────────────────

describe('matchesDomain', () => {
  it('acepta el dominio exacto y sus subdominios', () => {
    expect(matchesDomain('youtube.com', 'youtube.com')).toBe(true);
    expect(matchesDomain('m.youtube.com', 'youtube.com')).toBe(true);
    expect(matchesDomain('music.m.youtube.com', 'youtube.com')).toBe(true);
  });

  it('rechaza el sufijo falso sin punto: evil-youtube.com no es YouTube', () => {
    expect(matchesDomain('evil-youtube.com', 'youtube.com')).toBe(false);
    expect(matchesDomain('notyoutube.com', 'youtube.com')).toBe(false);
  });

  it('rechaza el sufijo falso por subdominio: youtube.com.evil.net es evil.net', () => {
    expect(matchesDomain('youtube.com.evil.net', 'youtube.com')).toBe(false);
    expect(matchesDomain('github.com.phishing.net', 'github.com')).toBe(false);
  });

  it('rechaza la subcadena en el medio, que es lo que rompía .includes()', () => {
    expect(matchesDomain('citrix.com', 'x.com')).toBe(false);
    expect(matchesDomain('linux.com', 'x.com')).toBe(false);
    expect(matchesDomain('mygithub.com', 'github.com')).toBe(false);
  });

  it('anda con dominios de un solo label, que la guarda d.includes(".") rompía', () => {
    expect(matchesDomain('localhost', 'localhost')).toBe(true);
    expect(matchesDomain('sub.localhost', 'localhost')).toBe(true);
    expect(matchesDomain('notlocalhost.com', 'localhost')).toBe(false);
  });

  it('normaliza el patrón: espacios, mayúsculas y www', () => {
    expect(matchesDomain('youtube.com', '  YouTube.COM ')).toBe(true);
    expect(matchesDomain('youtube.com', 'www.youtube.com')).toBe(true);
  });

  it('un patrón o un host vacío nunca matchean', () => {
    expect(matchesDomain('youtube.com', '')).toBe(false);
    expect(matchesDomain('youtube.com', '   ')).toBe(false);
    expect(matchesDomain('', 'youtube.com')).toBe(false);
    expect(matchesDomain('', '')).toBe(false);
  });
});

describe('matchesAnyDomain', () => {
  const LISTA = ['youtube.com', 'x.com', 'localhost'];

  it('alcanza con que matchee uno', () => {
    expect(matchesAnyDomain('m.youtube.com', LISTA)).toBe(true);
    expect(matchesAnyDomain('sub.localhost', LISTA)).toBe(true);
  });

  it('los sufijos falsos no entran por ninguno de la lista', () => {
    expect(matchesAnyDomain('youtube.com.evil.net', LISTA)).toBe(false);
    expect(matchesAnyDomain('evil-youtube.com', LISTA)).toBe(false);
    expect(matchesAnyDomain('citrix.com', LISTA)).toBe(false);
  });

  it('una lista vacía, o con un patrón vacío, no matchea nada', () => {
    expect(matchesAnyDomain('youtube.com', [])).toBe(false);
    expect(matchesAnyDomain('youtube.com', [''])).toBe(false);
  });
});

describe('isTrackableUrl', () => {
  it('acepta http y https', () => {
    expect(isTrackableUrl('https://github.com/a')).toBe(true);
    expect(isTrackableUrl('http://localhost:3000/')).toBe(true);
  });

  it('rechaza los esquemas donde la extensión no puede operar', () => {
    // chrome://extensions parsea con hostname "extensions": sin este filtro, un
    // patrón de un solo label llamado "extensions" capturaría las internas.
    expect(isTrackableUrl('chrome://extensions')).toBe(false);
    expect(isTrackableUrl('chrome-extension://abcdef/popup.html')).toBe(false);
    expect(isTrackableUrl('about:blank')).toBe(false);
    expect(isTrackableUrl('file:///D:/algo.html')).toBe(false);
    expect(isTrackableUrl('')).toBe(false);
  });
});

// ─── El día, en hora local (Fase 3) ──────────────────────────────────────────

describe('dayOf', () => {
  it('usa el reloj local, no UTC', () => {
    // El caso que motivó el cambio: en UTC-3, las 22:00 del 19 son todavía el 19
    // para el usuario, pero toISOString() ya las llama 20. El test no fija un
    // huso — construye la fecha local y verifica que salga esa misma.
    const tarde = new Date(2026, 7, 19, 22, 30);
    expect(dayOf(tarde.getTime())).toBe('2026-08-19');

    const temprano = new Date(2026, 7, 19, 0, 30);
    expect(dayOf(temprano.getTime())).toBe('2026-08-19');
  });

  it('padea mes y día a dos dígitos', () => {
    expect(dayOf(new Date(2026, 0, 5).getTime())).toBe('2026-01-05');
  });

  it('la medianoche local pertenece al día que empieza', () => {
    const medianoche = new Date(2026, 7, 19).getTime();
    expect(dayOf(medianoche)).toBe('2026-08-19');
    expect(dayOf(medianoche - 1)).toBe('2026-08-18');
  });

  it('todayString es dayOf(ahora)', () => {
    expect(todayString()).toBe(dayOf(Date.now()));
  });
});

describe('nextMidnight', () => {
  it('devuelve la medianoche local siguiente', () => {
    const at = new Date(2026, 7, 19, 22, 30).getTime();
    expect(nextMidnight(at)).toBe(new Date(2026, 7, 20).getTime());
  });

  it('desde la medianoche exacta salta al día siguiente, no se queda quieta', () => {
    // Si devolviera el mismo instante, el loop de creditableSlices no avanzaría.
    const medianoche = new Date(2026, 7, 19).getTime();
    expect(nextMidnight(medianoche)).toBe(new Date(2026, 7, 20).getTime());
  });
});

describe('parseDay', () => {
  it('lee la fecha en local, no en UTC', () => {
    // new Date('2026-08-19') da medianoche UTC: en UTC-3 son las 21:00 del 18 y
    // la etiqueta del gráfico salía con el día anterior.
    const d = parseDay('2026-08-19');
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(7);
    expect(d.getDate()).toBe(19);
    expect(d.getHours()).toBe(0);
  });

  it('es la inversa de dayOf', () => {
    for (const date of ['2026-01-01', '2026-08-19', '2026-12-31']) {
      expect(dayOf(parseDay(date).getTime())).toBe(date);
    }
  });

  it('el día de la semana coincide con el que da la fecha local', () => {
    const esperado = new Date(2026, 7, 19).getDay();
    expect(parseDay('2026-08-19').getDay()).toBe(esperado);
  });
});

// ─── getDomain ────────────────────────────────────────────────────────────────
// Migrado de __characterization__: son las observaciones sobre new URL() que
// justifican por qué matchesDomain e isTrackableUrl están escritos como están.

describe('getDomain', () => {
  it('devuelve el hostname y saca el www', () => {
    expect(getDomain('https://www.github.com/a/b')).toBe('github.com');
    expect(getDomain('https://docs.github.com/en')).toBe('docs.github.com');
  });

  it('ignora path, query y hash', () => {
    expect(getDomain('https://github.com/a/b?tab=readme&x=1#L42')).toBe('github.com');
  });

  it('el puerto NO forma parte del hostname', () => {
    // Por eso un patrón "localhost:3000" en una lista no matchea nunca: el host
    // que se compara es "localhost" pelado.
    expect(getDomain('http://localhost:3000/app')).toBe('localhost');
  });

  it('una URL inválida devuelve "" en vez de lanzar', () => {
    // El try/catch no es cosmético: sin él, una URL rara en la lista de tabs
    // rompía el render del panel entero.
    expect(() => getDomain('no-es-una-url')).not.toThrow();
    expect(getDomain('no-es-una-url')).toBe('');
    expect(getDomain('')).toBe('');
  });

  it('about: y file: dan hostname vacío', () => {
    expect(getDomain('about:blank')).toBe('');
    expect(getDomain('file:///D:/algo.html')).toBe('');
  });

  it('chrome:// y chrome-extension:// SÍ parsean, y esa es la trampa', () => {
    // new URL('chrome://extensions').hostname === 'extensions'. Un patrón de un
    // solo label llamado "extensions" capturaría las páginas internas de Chrome,
    // y por eso el filtro de esquema (isTrackableUrl) existe aparte del matcher.
    expect(getDomain('chrome://extensions')).toBe('extensions');
    expect(getDomain('chrome-extension://abcdefghijklmnop/popup.html')).toBe('abcdefghijklmnop');
    expect(isTrackableUrl('chrome://extensions')).toBe(false);
  });
});
