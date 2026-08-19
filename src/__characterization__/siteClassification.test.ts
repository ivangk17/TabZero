/**
 * Tests de CARACTERIZACIÓN de la clasificación productivo / distracción.
 *
 * Igual que en domainMatching.test.ts: esto registra el comportamiento ACTUAL.
 * Las expectativas marcadas con BUG documentan resultados incorrectos que hoy
 * el código produce de verdad.
 *
 * Todo corre contra DEFAULT_SETTINGS real, así que estos tests también fijan
 * las listas que se shippean por defecto. Si alguien edita productiveSites o
 * distractionSites en storage.ts, estos tests avisan.
 */

import { describe, expect, it } from 'vitest';
import { DEFAULT_SETTINGS } from '../lib/storage';
import { classifySite } from '../services/distractionScore';
import { classifyDomain } from '../lib/classifier';
import { isSiteBlocked } from '../lib/utils';
import { getWeeklyStatsWithClassification } from '../services/timerTracker';
import {
  DOMAIN_CASES,
  impl1_classifySite,
  impl2_timerTrackerInline,
  impl3_contentOverlay,
  impl4_isSiteBlocked,
  type SiteType,
} from './siteClassification';

const S = DEFAULT_SETTINGS;
const urlFor = (domain: string) => (domain ? `https://${domain}/` : '');

// ─── Matriz completa de las 4 implementaciones ─────────────────────────────

describe('matriz de clasificación con las listas por defecto', () => {
  const EXPECTED: Record<string, [SiteType, SiteType, SiteType, SiteType]> = {
    // dominio                    impl1         impl2         impl3(dist)   impl4(dist)
    'productivo exacto':         ['productive', 'productive', 'neutral',     'neutral'],
    'subdominio productivo':     ['productive', 'productive', 'neutral',     'neutral'],
    'prefijo ajeno':             ['productive', 'productive', 'neutral',     'neutral'],
    'phishing con sufijo':       ['productive', 'productive', 'neutral',     'neutral'],
    'distractor exacto':         ['distraction','distraction','distraction', 'distraction'],
    'prefijo ajeno distractor':  ['distraction','distraction','neutral',     'distraction'],
    'subdominio distractor':     ['distraction','distraction','distraction', 'distraction'],
    'colisión con x.com (1)':    ['distraction','distraction','neutral',     'distraction'],
    'colisión con x.com (2)':    ['distraction','distraction','neutral',     'distraction'],
    'localhost':                 ['productive', 'productive', 'neutral',     'neutral'],
    'colisión localhost':        ['productive', 'productive', 'neutral',     'neutral'],
    'dominio vacío':             ['neutral',    'neutral',    'neutral',     'neutral'],
    // substring encuentra "youtube.com" adentro de los dos y los marca como
    // distracción; exacto/sufijo no. La impl 3 es la única que acierta.
    'sufijo falso (subdominio)': ['distraction','distraction','neutral',     'distraction'],
    'sufijo falso (sin punto)':  ['distraction','distraction','neutral',     'distraction'],
  };

  for (const { label, domain } of DOMAIN_CASES) {
    it(label, () => {
      const actual: SiteType[] = [
        impl1_classifySite(urlFor(domain), S),
        impl2_timerTrackerInline(domain, S),
        impl3_contentOverlay(domain, S),
        impl4_isSiteBlocked(urlFor(domain), S),
      ];
      expect(actual).toEqual(EXPECTED[label]);
    });
  }
});

// ─── Falsos positivos de la semántica substring ────────────────────────────

describe('BUG: substring produce falsos positivos que exacto/sufijo no', () => {
  it('"x.com" en distractores captura cualquier dominio terminado en esas letras', () => {
    // citrix.com y linux.com no tienen nada que ver con x.com.
    expect(impl1_classifySite('https://citrix.com/', S)).toBe('distraction');
    expect(impl1_classifySite('https://linux.com/', S)).toBe('distraction');
    // La semántica exacto/sufijo del content script los deja pasar, bien.
    expect(impl3_contentOverlay('citrix.com', S)).toBe('neutral');
    expect(impl3_contentOverlay('linux.com', S)).toBe('neutral');
  });

  it('un prefijo arbitrario alcanza para heredar la clasificación', () => {
    expect(impl1_classifySite('https://notyoutube.com/', S)).toBe('distraction');
    expect(impl1_classifySite('https://mygithub.com/', S)).toBe('productive');
    expect(impl1_classifySite('https://notlocalhost.com/', S)).toBe('productive');
    expect(impl3_contentOverlay('notyoutube.com', S)).toBe('neutral');
  });

  it('BUG DE SEGURIDAD: un dominio de phishing se reporta como productivo', () => {
    // El dominio registrable es phishing.net, pero contiene "github.com".
    expect(impl1_classifySite('https://github.com.phishing.net/', S)).toBe('productive');
    // Exacto/sufijo lo resuelve bien.
    expect(impl3_contentOverlay('github.com.phishing.net', S)).toBe('neutral');
  });

  it('el subdominio legítimo funciona IGUAL en las dos semánticas', () => {
    // Esto es lo que hace que substring no compre nada: el caso que
    // supuestamente justifica ser laxo ya lo cubre exacto/sufijo.
    expect(impl1_classifySite('https://m.youtube.com/', S)).toBe('distraction');
    expect(impl3_contentOverlay('m.youtube.com', S)).toBe('distraction');
  });
});

// ─── Divergencia de alcance ────────────────────────────────────────────────

describe('BUG: la UI y el bloqueo de Focus se contradicen', () => {
  it('un sitio en AMBAS listas se muestra productivo pero igual se bloquea', () => {
    // Caso realista: el usuario agrega youtube.com a productivos para
    // tutoriales, sin sacarlo de distractores.
    const bothLists = {
      ...S,
      productiveSites: [...S.productiveSites, 'youtube.com'],
    };
    // La UI lo pinta de verde…
    expect(impl1_classifySite('https://youtube.com/', bothLists)).toBe('productive');
    // …y el overlay de Focus Mode lo bloquea igual, porque nunca mira
    // productiveSites.
    expect(impl3_contentOverlay('youtube.com', bothLists)).toBe('distraction');
  });

  it('el orden de evaluación hace ganar a productivo en las impls 1 y 2', () => {
    const bothLists = { ...S, productiveSites: ['reddit.com'] };
    expect(impl1_classifySite('https://reddit.com/', bothLists)).toBe('productive');
    expect(impl2_timerTrackerInline('reddit.com', bothLists)).toBe('productive');
  });
});

// ─── www ───────────────────────────────────────────────────────────────────

describe('normalización de www', () => {
  it('las tres implementaciones vivas sacan el www', () => {
    expect(impl1_classifySite('https://www.youtube.com/', S)).toBe('distraction');
    expect(impl2_timerTrackerInline('youtube.com', S)).toBe('distraction');
    expect(impl3_contentOverlay('www.youtube.com', S)).toBe('distraction');
  });
});

// ─── Anclaje contra el código de producción real ───────────────────────────

describe('semántica UNIFICADA — exacto o sufijo, distracción gana', () => {
  // Fase 2: classifySite y el clasificador inline de getWeeklyStatsWithClassification
  // se unificaron en lib/classifier.ts sobre matchesDomain (exacto o sufijo).
  // Antes las dos usaban .includes(), que no entiende la estructura del dominio.
  const UNIFIED: Record<string, SiteType> = {
    'productivo exacto':          'productive',  // sin cambio
    'subdominio productivo':      'productive',  // sin cambio: el sufijo ya lo cubría
    'prefijo ajeno':              'neutral',     // CAMBIA: mygithub.com no es github.com
    'phishing con sufijo':        'neutral',     // CAMBIA: el registrable es phishing.net
    'distractor exacto':          'distraction', // sin cambio
    'prefijo ajeno distractor':   'neutral',     // CAMBIA: notyoutube.com no es youtube.com
    'subdominio distractor':      'distraction', // sin cambio
    'colisión con x.com (1)':     'neutral',     // CAMBIA: citrix.com terminaba en "x.com"
    'colisión con x.com (2)':     'neutral',     // CAMBIA: linux.com, igual
    'localhost':                  'productive',  // sin cambio: un solo label sigue andando
    'colisión localhost':         'neutral',     // CAMBIA: notlocalhost.com no es localhost
    'dominio vacío':              'neutral',     // sin cambio
    'sufijo falso (subdominio)':  'neutral',     // CAMBIA: youtube.com.evil.net → evil.net
    'sufijo falso (sin punto)':   'neutral',     // CAMBIA: falta el punto, no es subdominio
  };

  // Los 8 casos donde la semántica nueva difiere de la vieja. Todos en la misma
  // dirección: dejan de clasificarse. Ninguno pierde una clasificación correcta.
  const CAMBIAN = new Set([
    'prefijo ajeno', 'phishing con sufijo', 'prefijo ajeno distractor',
    'colisión con x.com (1)', 'colisión con x.com (2)', 'colisión localhost',
    'sufijo falso (subdominio)', 'sufijo falso (sin punto)',
  ]);

  for (const { label, domain } of DOMAIN_CASES) {
    it(`${label} → ${UNIFIED[label]}`, () => {
      expect(classifySite(urlFor(domain), S)).toBe(UNIFIED[label]);
    });
  }

  it('classifyDomain y classifySite coinciden: la misma función por dos puertas', () => {
    for (const { domain } of DOMAIN_CASES) {
      expect(classifyDomain(domain, S)).toBe(classifySite(urlFor(domain), S));
    }
  });

  it('getWeeklyStatsWithClassification usa la misma clasificación, no una copia', () => {
    const today = new Date().toISOString().slice(0, 10);
    for (const { label, domain } of DOMAIN_CASES) {
      const week = getWeeklyStatsWithClassification([{ domain, seconds: 100, date: today }], S);
      const day = week[week.length - 1]!;
      const bucket: SiteType =
        day.productive === 100 ? 'productive' : day.distraction === 100 ? 'distraction' : 'neutral';
      expect(bucket, label).toBe(UNIFIED[label]);
    }
  });

  it('la divergencia con la semántica vieja es exactamente la documentada', () => {
    for (const { label, domain } of DOMAIN_CASES) {
      const antes = impl1_classifySite(urlFor(domain), S);
      const ahora = classifySite(urlFor(domain), S);
      expect(ahora !== antes, `${label}: ${antes} → ${ahora}`).toBe(CAMBIAN.has(label));
    }
  });

  it('sólo se pierden clasificaciones incorrectas, nunca una correcta', () => {
    for (const { label } of DOMAIN_CASES) {
      if (!CAMBIAN.has(label)) continue;
      expect(UNIFIED[label], label).toBe('neutral');
    }
  });
});

describe('precedencia: un dominio en las dos listas', () => {
  // Decisión de Fase 2. Antes productivo ganaba en classifySite mientras el
  // bloqueo de Focus ignoraba productiveSites: la UI decía verde y el overlay
  // igual tapaba la pantalla. Ahora hay una sola regla y gana distracción.
  //
  // Los dos errores no cuestan lo mismo: clasificar de más como distracción es
  // un color equivocado, visible y explicable; clasificar de más como productivo
  // apagaría el bloqueo en silencio. Se elige el error que se ve.
  const AMBOS = { ...S, productiveSites: ['youtube.com'], distractionSites: ['youtube.com'] };

  it('gana distracción', () => {
    expect(classifySite('https://youtube.com/watch', AMBOS)).toBe('distraction');
  });

  it('coincide con lo que hace isSiteBlocked, que nunca miró productiveSites', () => {
    const focus = { active: true, phase: 'active' as const, allowedUrls: [], savedTabUrls: [],
                    startedAt: 0, durationMinutes: 25, pomodoroEnabled: false };
    expect(isSiteBlocked('https://youtube.com/watch', focus, AMBOS)).toBe(true);
    expect(classifySite('https://youtube.com/watch', AMBOS)).toBe('distraction');
  });
});
