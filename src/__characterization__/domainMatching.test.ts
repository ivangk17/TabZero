/**
 * Tests de CARACTERIZACIÓN del matching de dominio.
 *
 * Registran lo que el código hace HOY, no lo que debería hacer. Varias
 * expectativas de acá abajo documentan comportamiento incorrecto a propósito
 * (marcadas con BUG). Cuando unifiquemos las implementaciones, los tests que
 * fallen son exactamente la lista de cambios de comportamiento.
 */

import { describe, expect, it } from 'vitest';
import { matchWorkspace, getWorkspaceTabs } from '../services/workspaceManager';
import {
  URL_CASES,
  impl1_matchWorkspace,
  impl2_getWorkspaceTabs,
  impl3_useTabsInline,
  impl4_focusModalSelectWorkspace,
  impl5_workspacesViewGetCount,
  makeTab,
  makeWorkspace,
} from './domainMatching';

/** Ejecuta un matcher y devuelve el resultado, o 'THROW:<Tipo>' si lanza. */
function attempt(fn: () => boolean): string {
  try {
    return String(fn());
  } catch (err) {
    return `THROW:${(err as Error).constructor.name}`;
  }
}

const GITHUB = ['github.com'];

// ─── Base: getDomain, del que depende la semántica A ───────────────────────

describe('getDomain — comportamiento observado de new URL()', () => {
  it('extrae el hostname y saca el www', () => {
    // Vía impl1, que es getDomain + match exacto contra el propio resultado.
    expect(impl1_matchWorkspace('https://www.github.com/', GITHUB)).toBe(true);
    expect(impl1_matchWorkspace('https://github.com/', GITHUB)).toBe(true);
  });

  it('el puerto NO forma parte del hostname', () => {
    expect(impl1_matchWorkspace('http://localhost:3000/app', ['localhost'])).toBe(true);
    expect(impl1_matchWorkspace('http://localhost:3000/app', ['localhost:3000'])).toBe(false);
  });

  it('BUG: chrome://extensions produce el hostname "extensions"', () => {
    // Un workspace con el dominio de un solo label "extensions" captura las
    // páginas internas de Chrome. Nada filtra los esquemas chrome://.
    expect(impl1_matchWorkspace('chrome://extensions', ['extensions'])).toBe(true);
  });

  it('chrome-extension:// produce el ID de la extensión como hostname', () => {
    expect(
      impl1_matchWorkspace('chrome-extension://abcdefghijklmnop/popup.html', ['abcdefghijklmnop'])
    ).toBe(true);
  });

  it('about: y file: dan hostname vacío', () => {
    expect(impl1_matchWorkspace('about:blank', [''])).toBe(false);
    expect(impl1_matchWorkspace('file:///D:/algo.html', [''])).toBe(false);
  });
});

// ─── Matriz completa: los 11 casos pedidos × cada implementación ───────────

describe('los 11 casos requeridos, dominio de workspace = "github.com"', () => {
  const EXPECTED: Record<string, [string, string, string, string, string]> = {
    // caso                    impl1    impl2    impl3               impl4    impl5
    'URL normal':             ['true',  'true',  'true',             'true',  'true'],
    'subdominio':             ['true',  'true',  'true',             'true',  'true'],
    'con www':                ['true',  'true',  'true',             'true',  'true'],
    'con puerto':             ['false', 'false', 'false',            'false', 'false'],
    'con query y hash':       ['true',  'true',  'true',             'true',  'true'],
    'chrome://extensions':    ['false', 'false', 'false',            'false', 'false'],
    'about:blank':            ['false', 'false', 'false',            'false', 'false'],
    'file:///D:/algo.html':   ['false', 'false', 'false',            'false', 'false'],
    'URL vacía':              ['false', 'false', 'false',            'false', 'false'],
    'URL inválida':           ['false', 'false', 'THROW:TypeError',  'false', 'false'],
    'chrome-extension://':    ['false', 'false', 'false',            'false', 'false'],
    // Ninguna implementación cae: el punto de `.\${d}` es lo que separa un
    // subdominio real de un sufijo casual, y el exacto descarta el resto.
    'sufijo falso (subdominio)': ['false', 'false', 'false',         'false', 'false'],
    'sufijo falso (sin punto)':  ['false', 'false', 'false',         'false', 'false'],
  };

  for (const { label, url } of URL_CASES) {
    it(label, () => {
      const actual = [
        attempt(() => impl1_matchWorkspace(url, GITHUB)),
        attempt(() => impl2_getWorkspaceTabs(url, GITHUB)),
        attempt(() => impl3_useTabsInline(url, GITHUB)),
        attempt(() => impl4_focusModalSelectWorkspace(url, GITHUB)),
        attempt(() => impl5_workspacesViewGetCount(url, GITHUB)),
      ];
      expect(actual).toEqual(EXPECTED[label]);
    });
  }
});

// ─── Las 3 divergencias reales ─────────────────────────────────────────────

describe('DIVERGENCIA 1 — URL inválida: la impl 3 lanza, el resto devuelve false', () => {
  it('impls 1/2/4/5 tragan el error vía el try/catch de getDomain', () => {
    expect(impl1_matchWorkspace('no-es-una-url', GITHUB)).toBe(false);
    expect(impl2_getWorkspaceTabs('no-es-una-url', GITHUB)).toBe(false);
    expect(impl4_focusModalSelectWorkspace('no-es-una-url', GITHUB)).toBe(false);
    expect(impl5_workspacesViewGetCount('no-es-una-url', GITHUB)).toBe(false);
  });

  it('BUG: la impl 3 (useTabs.ts:314) lanza y rompe el render del popup', () => {
    expect(() => impl3_useTabsInline('no-es-una-url', GITHUB)).toThrow(TypeError);
  });
});

describe('DIVERGENCIA 2 — patrón sin punto contra un subdominio', () => {
  const LOCALHOST = ['localhost'];

  it('impls 1/2/4/5 matchean sub.localhost por sufijo', () => {
    expect(impl1_matchWorkspace('http://sub.localhost:3000/', LOCALHOST)).toBe(true);
    expect(impl2_getWorkspaceTabs('http://sub.localhost:3000/', LOCALHOST)).toBe(true);
    expect(impl4_focusModalSelectWorkspace('http://sub.localhost:3000/', LOCALHOST)).toBe(true);
    expect(impl5_workspacesViewGetCount('http://sub.localhost:3000/', LOCALHOST)).toBe(true);
  });

  it('la impl 3 NO matchea: su guarda d.includes(".") desactiva el sufijo', () => {
    expect(impl3_useTabsInline('http://sub.localhost:3000/', LOCALHOST)).toBe(false);
  });

  it('las cinco coinciden en el localhost pelado', () => {
    for (const fn of [
      impl1_matchWorkspace,
      impl2_getWorkspaceTabs,
      impl3_useTabsInline,
      impl4_focusModalSelectWorkspace,
      impl5_workspacesViewGetCount,
    ]) {
      expect(fn('http://localhost:3000/app', LOCALHOST)).toBe(true);
    }
  });
});

describe('DIVERGENCIA 3 — dominio "" en la lista del workspace', () => {
  const EMPTY = [''];

  it('la impl 1 devuelve false: su guarda temprana corta antes de comparar', () => {
    expect(impl1_matchWorkspace('about:blank', EMPTY)).toBe(false);
    expect(impl1_matchWorkspace('', EMPTY)).toBe(false);
    expect(impl1_matchWorkspace('no-es-una-url', EMPTY)).toBe(false);
  });

  it('BUG: sin esa guarda, las impls 2/4/5 matchean TODO lo que no parsea', () => {
    expect(impl2_getWorkspaceTabs('about:blank', EMPTY)).toBe(true);
    expect(impl2_getWorkspaceTabs('file:///D:/algo.html', EMPTY)).toBe(true);
    expect(impl2_getWorkspaceTabs('', EMPTY)).toBe(true);
    expect(impl2_getWorkspaceTabs('no-es-una-url', EMPTY)).toBe(true);
    expect(impl4_focusModalSelectWorkspace('about:blank', EMPTY)).toBe(true);
    expect(impl5_workspacesViewGetCount('about:blank', EMPTY)).toBe(true);
  });

  it('la impl 3 matchea las que parsean y lanza con las que no', () => {
    expect(impl3_useTabsInline('about:blank', EMPTY)).toBe(true);
    expect(impl3_useTabsInline('', EMPTY)).toBe(true);
    expect(() => impl3_useTabsInline('no-es-una-url', EMPTY)).toThrow(TypeError);
  });
});

// ─── Las impls 2, 4 y 5 son la misma función ───────────────────────────────

describe('las impls 2, 4 y 5 son idénticas', () => {
  const DOMAIN_LISTS = [GITHUB, ['localhost'], ['extensions'], [''], ['github.com', 'notion.so']];

  it('coinciden en todos los casos × todas las listas', () => {
    for (const domains of DOMAIN_LISTS) {
      for (const { url } of URL_CASES) {
        const r2 = attempt(() => impl2_getWorkspaceTabs(url, domains));
        const r4 = attempt(() => impl4_focusModalSelectWorkspace(url, domains));
        const r5 = attempt(() => impl5_workspacesViewGetCount(url, domains));
        expect([r4, r5]).toEqual([r2, r2]);
      }
    }
  });
});

// ─── Anclaje: los espejos coinciden con el código de producción real ───────

describe('anclaje contra las implementaciones reales exportadas', () => {
  const DOMAIN_LISTS = [GITHUB, ['localhost'], ['extensions'], [''], ['github.com', 'notion.so']];

  it('impl1 espejo === matchWorkspace real', () => {
    for (const domains of DOMAIN_LISTS) {
      for (const { url } of URL_CASES) {
        const real = matchWorkspace(url, [makeWorkspace(domains)]) !== undefined;
        expect(real).toBe(impl1_matchWorkspace(url, domains));
      }
    }
  });

  it('impl2 real ya NO matchea todo cuando la lista trae un dominio vacío', () => {
    // Fase 2: getWorkspaceTabs pasó a matchesAnyDomain, que descarta el patrón
    // vacío. El espejo no tenía esa guarda, así que con [''] matcheaba toda URL
    // que no parsea — about:blank, file://, la inválida — porque getDomain
    // devuelve '' y '' === '' da true.
    //
    // La guarda venía de la impl 1 y ahora la tienen las cinco. Es la única
    // defensa si entra un '' por importación o edición manual del storage.
    const ws = makeWorkspace(['']);
    for (const { url } of URL_CASES) {
      expect(getWorkspaceTabs([makeTab(url)], ws.id, [ws]).length > 0).toBe(false);
    }
  });

  it('con listas sin dominio vacío, real y espejo siguen coincidiendo', () => {
    for (const domains of DOMAIN_LISTS.filter((d) => !d.includes(''))) {
      for (const { url } of URL_CASES) {
        const ws = makeWorkspace(domains);
        const real = getWorkspaceTabs([makeTab(url)], ws.id, [ws]).length > 0;
        expect(real, `${domains} / ${url}`).toBe(impl2_getWorkspaceTabs(url, domains));
      }
    }
  });
});
