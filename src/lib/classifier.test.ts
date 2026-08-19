/**
 * La clasificación productivo / distracción.
 *
 * Migrado de `__characterization__/siteClassification.test.ts`, que era el
 * andamio de la Fase 2 y anclaba cinco implementaciones espejo contra las
 * reales. Lo que queda acá es la parte que prueba la implementación viva; las
 * comparaciones contra las semánticas viejas se fueron con el andamio.
 */

import { describe, expect, it } from 'vitest';
import { classifyDomain, classifySite, type SiteType } from './classifier';
import { isSiteBlocked } from './utils';
import { DEFAULT_SETTINGS } from './storage';
import { getWeeklyStatsWithClassification } from '../services/timerTracker';
import type { FocusState } from '../types';

const S = DEFAULT_SETTINGS;
const urlFor = (domain: string) => (domain ? `https://${domain}/` : '');

/**
 * Casos contra las listas por defecto: `github.com` y `localhost` productivos,
 * `youtube.com` y `x.com` distractores. Corre sobre DEFAULT_SETTINGS real, así
 * que también fija las listas que se shippean.
 */
const CASES: Array<{ label: string; domain: string; expected: SiteType }> = [
  { label: 'dominio productivo exacto',      domain: 'github.com',              expected: 'productive' },
  { label: 'subdominio de uno productivo',   domain: 'docs.github.com',         expected: 'productive' },
  { label: 'un solo label: localhost',       domain: 'localhost',               expected: 'productive' },
  { label: 'distractor exacto',              domain: 'youtube.com',             expected: 'distraction' },
  { label: 'subdominio de un distractor',    domain: 'm.youtube.com',           expected: 'distraction' },

  // Los que la semántica vieja clasificaba mal con .includes(). Cada uno es un
  // dominio registrable distinto del que aparece en la lista.
  { label: 'prefijo ajeno: mygithub.com',    domain: 'mygithub.com',            expected: 'neutral' },
  { label: 'prefijo ajeno: notyoutube.com',  domain: 'notyoutube.com',          expected: 'neutral' },
  { label: 'notlocalhost.com no es localhost', domain: 'notlocalhost.com',      expected: 'neutral' },
  { label: 'citrix.com termina en "x.com"',  domain: 'citrix.com',              expected: 'neutral' },
  { label: 'linux.com termina en "x.com"',   domain: 'linux.com',               expected: 'neutral' },
  { label: 'phishing: github.com.evil.net',  domain: 'github.com.phishing.net', expected: 'neutral' },
  { label: 'sufijo falso: youtube.com.evil.net', domain: 'youtube.com.evil.net', expected: 'neutral' },
  { label: 'sufijo falso sin punto: evil-youtube.com', domain: 'evil-youtube.com', expected: 'neutral' },
  { label: 'dominio vacío',                  domain: '',                        expected: 'neutral' },
];

describe('classifySite', () => {
  for (const { label, domain, expected } of CASES) {
    it(`${label} → ${expected}`, () => {
      expect(classifySite(urlFor(domain), S)).toBe(expected);
    });
  }

  it('normaliza el www de la URL', () => {
    expect(classifySite('https://www.github.com/x', S)).toBe('productive');
  });

  it('no clasifica lo que no es http(s)', () => {
    // `new URL('chrome://extensions').hostname` es "extensions": si alguien
    // pusiera ese label en una lista, capturaría las páginas internas.
    expect(classifySite('chrome://extensions', S)).toBe('neutral');
    expect(classifySite('about:blank', S)).toBe('neutral');
    expect(classifySite('no-es-una-url', S)).toBe('neutral');
  });
});

describe('classifyDomain', () => {
  it('es la misma función que classifySite, entrando por host', () => {
    for (const { domain } of CASES) {
      expect(classifyDomain(domain, S)).toBe(classifySite(urlFor(domain), S));
    }
  });

  it('recibe un host, no una URL: pasarle una URL da neutral', () => {
    // Es el error que hace que un llamador crea que clasifica y no clasifique.
    expect(classifyDomain('https://github.com/', S)).toBe('neutral');
  });
});

describe('getWeeklyStatsWithClassification usa la misma clasificación', () => {
  const hoy = new Date();
  const pad = (n: number) => String(n).padStart(2, '0');
  const today = `${hoy.getFullYear()}-${pad(hoy.getMonth() + 1)}-${pad(hoy.getDate())}`;

  it('cada dominio cae en el mismo bucket que classifyDomain', () => {
    // Antes tenía su propio predicado inline con .includes(). Si alguien
    // vuelve a escribir uno, este test lo caza.
    for (const { label, domain, expected } of CASES) {
      if (!domain) continue;
      const week = getWeeklyStatsWithClassification([{ domain, seconds: 100, date: today }], S);
      const day = week[week.length - 1]!;
      const bucket: SiteType =
        day.productive === 100 ? 'productive' : day.distraction === 100 ? 'distraction' : 'neutral';
      expect(bucket, label).toBe(expected);
    }
  });
});

describe('precedencia: un dominio en las dos listas', () => {
  // Decisión de la Fase 2. Los dos errores no cuestan lo mismo: clasificar de
  // más como distracción es un color equivocado, visible y explicable;
  // clasificar de más como productivo apagaría el bloqueo de Focus en silencio.
  // Ver DECISIONS.md.
  const AMBOS = { ...S, productiveSites: ['youtube.com'], distractionSites: ['youtube.com'] };

  it('gana distracción', () => {
    expect(classifySite('https://youtube.com/watch', AMBOS)).toBe('distraction');
  });

  it('coincide con isSiteBlocked, que nunca miró productiveSites', () => {
    const focus: FocusState = {
      active: true, phase: 'active', allowedUrls: [], savedTabUrls: [],
      startedAt: 0, durationMinutes: 25, pomodoroEnabled: false,
    };
    expect(isSiteBlocked('https://youtube.com/watch', focus, AMBOS)).toBe(true);
    expect(classifySite('https://youtube.com/watch', AMBOS)).toBe('distraction');
  });
});
