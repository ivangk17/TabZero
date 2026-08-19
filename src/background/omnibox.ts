import { readKeys } from '../lib/storage';
import { matchesQuery } from '../lib/search';
import { getDomain } from '../lib/utils';
import { rankOmniboxResults } from './omniboxRank';

/**
 * Búsqueda desde la barra de direcciones: `tz` + espacio + la consulta.
 *
 * Sólo LEE. Abre pestañas y enfoca ventanas, pero no escribe una sola key de
 * storage — ni siquiera al elegir una archivada, que se abre **sin
 * desarchivar**. El omnibox es acceso rápido: se escriben tres letras y se
 * aprieta Enter sin mirar, y restaurar sería destructivo sobre el archivo sin
 * ningún undo a la vista. Desarchivar sigue siendo una acción deliberada del
 * panel.
 */

/** Ni tan largo que se sienta trabado, ni tan corto que lea storage por tecla. */
const DEBOUNCE_MS = 120;

let debounce: ReturnType<typeof setTimeout> | null = null;

/**
 * El destino viaja adentro del `content` de la sugerencia.
 *
 * Lo obvio sería cachear los resultados de onInputChanged en memoria y usarlos
 * en onInputEntered. El service worker puede morir entre los dos eventos, y ahí
 * el Enter no encuentra nada. Codificado en el content no hay estado que
 * perder.
 */
type Target = { kind: 'tab'; tabId: number } | { kind: 'archived'; url: string };

function encode(target: Target): string {
  return target.kind === 'tab' ? `tab:${target.tabId}` : `arch:${target.url}`;
}

function decode(content: string): Target | null {
  if (content.startsWith('tab:')) {
    const tabId = Number(content.slice(4));
    return Number.isInteger(tabId) ? { kind: 'tab', tabId } : null;
  }
  if (content.startsWith('arch:')) return { kind: 'archived', url: content.slice(5) };
  return null;
}

/**
 * La descripción del omnibox es XML: un `&` o un `<` en el título de una página
 * rompe la sugerencia entera si no se escapa.
 */
function xml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

interface OpenHit { at: number; title: string; url: string; tabId: number }
interface ArchivedHit { at: number; title: string; url: string }

interface SearchResult {
  open: OpenHit[];
  archived: ArchivedHit[];
  totalOpen: number;
  totalArchived: number;
}

async function search(query: string): Promise<SearchResult> {
  const q = query.trim();
  if (!q) return { open: [], archived: [], totalOpen: 0, totalArchived: 0 };

  const { tabs, archivedTabs } = await readKeys(['tabs', 'archivedTabs']);

  const open = Object.values(tabs)
    .filter((t) => matchesQuery(q, t))
    .map((t): OpenHit => ({ at: t.lastAccessed, title: t.title, url: t.url, tabId: t.id }));

  const archived = archivedTabs
    .filter((t) => matchesQuery(q, t))
    .map((t): ArchivedHit => ({ at: t.archivedAt, title: t.title, url: t.url }));

  const ranked = rankOmniboxResults(open, archived);
  return { ...ranked, totalOpen: open.length, totalArchived: archived.length };
}

export function setupOmnibox(): void {
  chrome.omnibox.setDefaultSuggestion({
    description: 'TabZero — buscá en tus pestañas abiertas y archivadas',
  });

  chrome.omnibox.onInputChanged.addListener((text, suggest) => {
    if (debounce) clearTimeout(debounce);
    debounce = setTimeout(() => {
      void search(text).then(({ open, archived, totalOpen, totalArchived }) => {
        chrome.omnibox.setDefaultSuggestion({
          description: `TabZero — ${totalOpen} abiertas · ${totalArchived} archivadas`,
        });

        suggest([
          ...open.map((t) => ({
            content: encode({ kind: 'tab', tabId: t.tabId }),
            description: `<dim>abierta</dim> ${xml(t.title)} <url>${xml(getDomain(t.url))}</url>`,
          })),
          // El texto dice que sigue archivada DESPUÉS de abrirla: con sólo
          // "archivada" el usuario puede leer que el Enter la restauró.
          ...archived.map((t) => ({
            content: encode({ kind: 'archived', url: t.url }),
            description: `<dim>archivada · se abre sin desarchivar</dim> ${xml(t.title)} <url>${xml(getDomain(t.url))}</url>`,
          })),
        ]);
      });
    }, DEBOUNCE_MS);
  });

  chrome.omnibox.onInputEntered.addListener((text) => {
    const target = decode(text);

    if (target?.kind === 'tab') {
      void focusTab(target.tabId);
      return;
    }
    if (target?.kind === 'archived') {
      chrome.tabs.create({ url: target.url }).catch(() => undefined);
      return;
    }

    // Enter sin elegir sugerencia: llega el texto crudo. Se busca de nuevo en
    // vez de recordar nada, y se va al mejor resultado.
    void search(text).then(({ open, archived }) => {
      if (open[0]) return focusTab(open[0].tabId);
      if (archived[0]) {
        chrome.tabs.create({ url: archived[0].url }).catch(() => undefined);
        return;
      }
      // Sin resultados: el panel, que sí tiene búsqueda semántica.
      chrome.windows.getCurrent()
        .then((w) => (w.id === undefined ? undefined : chrome.sidePanel.open({ windowId: w.id })))
        .catch(() => undefined);
    });
  });
}

async function focusTab(tabId: number): Promise<void> {
  const tab = await chrome.tabs.update(tabId, { active: true }).catch(() => null);
  // La pestaña puede haberse cerrado entre la sugerencia y el Enter.
  if (tab?.windowId !== undefined) {
    await chrome.windows.update(tab.windowId, { focused: true }).catch(() => undefined);
  }
}
