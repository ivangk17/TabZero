# TabZero — Auditoría técnica

**Fecha:** 2026-08-18
**Commit:** `e68a447` (branch `main`, working tree limpio)
**Versión manifest:** 1.1.0 · **Versión package.json:** 1.0.0 ⚠️ (desincronizadas)

Auditoría de solo lectura. No se modificó código.

---

## 1. Árbol de archivos

Excluye `node_modules/`, `dist/`, `.git/`.

```
TabZero/
├── CLAUDE.md                          78   Instrucciones de proyecto para Claude Code.
├── manifest.json                      64   Manifest V3: permisos, entry points, comando Ctrl+Shift+X.
├── package.json                       25   Deps (react 18, react-dom) + scripts build/dev/typecheck.
├── package-lock.json                2290   Lockfile npm.
├── popup.html                         18   HTML del popup. Carga fuentes Google + monta /src/popup/main.tsx.
├── tsconfig.json                      25   TS strict + noUnusedLocals/Parameters, paths @/*.
├── tsconfig.node.json                 11   Config TS para vite.config.ts (ámbito Node).
├── vite.config.ts                     52   3 entry points + plugin custom que copia manifest.json a dist/.
├── .gitignore                          7   node_modules, dist, .env, *.local.
│
├── scripts/
│   └── generate-icons.mjs             27   Genera icon{16,32,48,128}.png desde icon.svg con sharp.
│
├── public/icons/
│   ├── icon.svg                       39   Fuente vectorial del logo (cuadrado + "0" turquesa).
│   ├── icon16.png                       6   Icono 16px generado.
│   ├── icon32.png                       5   Icono 32px generado.
│   ├── icon48.png                       9   Icono 48px (usado también en notifications).
│   └── icon128.png                     20   Icono 128px (Chrome Web Store / gestor de extensiones).
│
├── src/
│   ├── types/index.ts                 172   TODOS los tipos compartidos: TabRecord, Settings, StorageData,
│   │                                        BgMessage/BgResponse, FocusState, TimeEntry, Workspace, etc.
│   │
│   ├── lib/
│   │   ├── storage.ts                 252   Única capa de acceso a chrome.storage.local. DEFAULT_SETTINGS,
│   │   │                                    PRESET_TAG_DEFS, DEFAULT_WORKSPACES, getStorage() y ~18 helpers
│   │   │                                    read-modify-write (archiveTab, saveSessions, pushClosedTab…).
│   │   ├── ai.ts                      191   Router de proveedores IA (anthropic/openrouter/gemini/deepseek).
│   │   │                                    getApiKeyFor, getActiveApiKey, generateTabSummary, semanticSearch.
│   │   ├── classifier.ts               42   classifyTab() (active/dormant/forgotten), statusColor,
│   │   │                                    formatLastAccessed, statusLabel (muerta).
│   │   └── utils.ts                    24   getDomain, todayString, formatDuration. Sin dependencias.
│   │
│   ├── background/index.ts            430   Service worker. Alarma tz-sync (1 min), listeners de tabs/windows/
│   │                                        commands/contextMenus, time tracking, auto-archive, detección de
│   │                                        duplicados, focus timer, resúmenes IA y bridge de mensajes.
│   │
│   ├── content/index.ts                91   Script inyectado en <all_urls>. Handler GET_PAGE_CONTENT (MUERTO,
│   │                                        nadie lo llama) + overlay de Focus Mode construido con DOM manual.
│   │
│   ├── hooks/
│   │   ├── useTabs.ts                 379   Hook principal. 13 useState, carga todo storage, listener
│   │   │                                    onChanged, ~25 operaciones expuestas, filtros derivados
│   │   │                                    (status → workspace → tag) y cálculo de stats.
│   │   └── useContextSearch.ts        135   Búsqueda. Diccionario SYNONYMS es→dominios (~28 entradas) para
│   │                                        matching local + búsqueda semántica IA con debounce 600 ms.
│   │
│   ├── services/
│   │   ├── timerTracker.ts             98   accumulateTime, purgeOldEntries(30d), getTodayStats, getTopSites,
│   │   │                                    getWeeklyStats (MUERTA), getWeeklyStatsWithClassification,
│   │   │                                    getDomainSecondsToday, getDomainFromUrl (MUERTA), re-export.
│   │   ├── duplicateDetector.ts        96   Dos pasadas: URL normalizada exacta + similitud Jaccard >0.7
│   │   │                                    sobre título/path dentro del mismo dominio.
│   │   ├── workspaceManager.ts         49   matchWorkspace, getWorkspaceTabs, suggestWorkspaces (MUERTA),
│   │   │                                    createWorkspace, WORKSPACE_COLORS.
│   │   ├── sessionManager.ts           41   createSession, exportSessionAsJson, formatSessionDate,
│   │   │                                    sessionPreviewTabs (MUERTA), SESSION_LIMIT=20.
│   │   ├── tagManager.ts               36   getTagsForUrl (MUERTA), toggleTag, findTagDef, createTagDef,
│   │   │                                    TAG_COLORS.
│   │   ├── distractionScore.ts         28   classifySite (productive/distraction/neutral), calcDistractionScore,
│   │   │                                    calcFocusScore, siteTypeColor.
│   │   └── focusMode.ts                26   isSiteBlocked (MUERTA), focusMinutesRemaining,
│   │                                        focusElapsedMinutes (MUERTA), formatFocusTimer.
│   │
│   ├── popup/
│   │   ├── App.tsx                   1836   TODA la UI en un archivo: 19 componentes + PROVIDER_DEFAULTS.
│   │   │                                    Ver desglose por componente en §3.
│   │   └── main.tsx                    10   Bootstrap React 18 con StrictMode.
│   │
│   └── styles/globals.css             131   Variables CSS, reset, dimensiones 400×580, scrollbar, keyframes,
│                                            utilidades (.truncate, .clamp-2, .mono).
│
└── .claude/
    ├── settings.local.json             11   Permisos locales de Claude Code (contiene una ruta obsoleta:
    │                                        D:\PROYECTOS\CLUADE\TabZero — typo, proyecto movido).
    └── skills/09-extension-chrome.md  160   Skill local de patrones para extensiones Chrome.
```

**Total código fuente (`src/`): 3.936 líneas** en 18 archivos.

---

## 2. Estado real de cada feature

Escala: ✅ funciona · ⚠️ funciona a medias / tiene bug conocido · 🟡 backend listo, UI incompleta · ❌ código muerto.

### ✅ Funcionando

| Feature | Evidencia |
|---|---|
| **Clasificación de tabs** (active/dormant/forgotten) | `classifier.ts:4` + `syncAllTabs()` bg:170-195. Umbrales configurables desde Settings→IA. Funciona. |
| **Sync periódico** | Alarma `tz-sync` cada 1 min + `onStartup` + `onInstalled`. `syncAllTabs` reemplaza `storage.tabs` completo, así que no quedan tabs fantasma. |
| **Archivo (archive/restore/delete/clear)** | `storage.ts:132-160` + `ArchivedCard`. Incluye editar título del archivado (`updateArchivedTabTitle`). |
| **Detección de duplicados** | `duplicateDetector.ts` corre en cada sync, resultado en `storage.duplicates`, UI en `DuplicatePanel`. Radio button para elegir cuál conservar. |
| **Tags** | `urlTags` + `tagDefinitions`. Crear/borrar tags en Settings→TAGS, asignar desde el chip `#` de cada tab, filtrar por chips en el header. Completo. |
| **Sesiones** | Guardar (cap 20), restaurar, exportar JSON, copiar URLs al portapapeles, borrar. Completo. |
| **Notas por tab** | `tabNotes` keyed por URL. Textarea inline en `TabCard`, guarda en blur. |
| **Historial de tabs cerradas** | `pushClosedTab` en `onRemoved` (excluye `chrome://`), cap 30, vista `ClosedTabsView` con restaurar/limpiar. |
| **Modo compacto** | `CompactTabCard`. Toggle `≡` en header. |
| **Selección múltiple + bulk archive** | Checkbox por tab, barra sticky, `BULK_ARCHIVE` con guarda de 500 items. |
| **Búsqueda local + sinónimos** | `matchesLocal` sobre título/url/summary + diccionario español de 28 entradas. |
| **Atajo Ctrl+Shift+X** | `chrome.commands.onCommand` bg:68-80. Archiva la tab activa. |
| **Menú contextual** | `tz-archive` funciona. `tz-open` (ver ⚠️ abajo). |
| **Alerta de exceso de tabs** | Notificación con throttle de 10 min vía `chrome.storage.session`. Configurable. |
| **Export/import de settings** | Settings→DATOS. Dos exports (con y sin API keys) + import por `<input type=file>`. |
| **Estadísticas de tiempo** | `StatsView`: top 5 dominios hoy + barras apiladas de 7 días clasificadas por productivo/distracción/neutro. |
| **4 proveedores IA** | anthropic, openrouter, gemini, deepseek. Resolución de key centralizada en `getApiKeyFor`. Hosts declarados en manifest. |

### ⚠️ Implementado pero con bug real

| Feature | Problema concreto |
|---|---|
| **Time tracking** | **Bug de atribución.** `background/index.ts:99` llama `flushActiveTime()` sin `await` y en la línea siguiente reasigna `activeTabId = tabId`. Dentro de `flushActiveTime` (bg:143) hay un `await getStorage()` **antes** de leer `storage.tabs[activeTabId]` — cuando el `await` resuelve, `activeTabId` ya es la tab NUEVA. El tiempo se acredita al dominio equivocado en cada cambio de tab. Mismo patrón en `onRemoved` (bg:112), donde `activeTabId` ya es `null` y el tiempo simplemente se pierde. |
| **Búsqueda semántica IA** | Los índices que devuelve el modelo son **posicionales** sobre el array `tabs` filtrado. `useContextSearch.ts:110-114` solo invalida cuando cambia `tabs.length`. Si el usuario cambia de filtro o se cierra+abre una tab entre la consulta y la respuesta, los índices apuntan a tabs distintas y se muestran resultados incorrectos sin ningún aviso. |
| **Focus Mode — overlay** | `content/index.ts:87` llama `checkFocusOverlay()` **una sola vez** al cargar la página. No escucha `chrome.storage.onChanged`. Si el usuario activa Focus con una pestaña de distracción ya abierta, esa pestaña nunca muestra el overlay. Solo funciona en navegaciones posteriores al inicio del focus. |
| **Focus Mode — fin de sesión** | `checkFocusTimer()` se invoca desde **dos** rutas que corren cada 1 min: la alarma `tz-focus-tick` **y** el final de `syncAllTabs()` (bg:229). Ambas leen `focusState` de forma asíncrona; si coinciden, `endFocusSession` corre dos veces y `savedTabUrls` se restaura **duplicado**. |
| **Focus Mode — restauración** | `savedTabUrls` guarda las URLs tal cual, incluyendo `chrome://…`. `chrome.tabs.create()` falla en la mayoría de esas y el error se traga con `.catch(() => undefined)` (bg:271). Se pierden silenciosamente. |
| **Filtro por workspace** | `useTabs.ts:314` reimplementa el matching de dominios con `new URL(t.url)` **sin try/catch** y con una regla distinta a la de `workspaceManager.ts` (agrega `d.includes('.') &&`). Una URL malformada lanza y rompe el render. Ver §3 (duplicación). |
| **Menú contextual "Abrir TabZero"** | `chrome.action.openPopup()` (bg:64) requiere gesto de usuario en un contexto que Chrome no siempre concede desde un click de menú contextual. Falla en silencio (`.catch`). |

### 🟡 Backend listo, sin UI

| Feature | Estado |
|---|---|
| **`settings.summaryEnabled`** | Se lee en 3 lugares (`ai.ts:133`, `background:294`, `App.tsx:1485`) y bloquea toda la generación de resúmenes. **No hay ningún control en `SettingsPanel` para cambiarlo.** Queda permanentemente en `true` salvo que se importe un JSON manipulado. |
| **`TabRecord.workspaceId`** | Se calcula con `matchWorkspace()` en cada sync y en cada `refreshTabRecord` (2 llamadas por tab), se persiste, y **nunca se lee**. La UI recalcula el matching desde cero en 4 lugares distintos. |
| **`TabRecord.visitCount`** | Se incrementa en `refreshTabRecord` (bg:247) y se preserva en sync. Nunca se muestra ni se usa para ordenar. |
| **`TabRecord.pinned` / `groupId`** | Se leen de la API de Chrome y se persisten. Cero consumidores. No hay soporte de tab groups ni tratamiento especial de pinneadas (una tab pinneada se puede auto-archivar). |
| **`storage.lastSync`** | Se escribe en 4 lugares. Nunca se muestra en la UI. |
| **`useTabs.getTabsForWorkspace`** | Expuesto en la interfaz `UseTabsReturn` y implementado. `App.tsx` no lo destructura. |
| **`useTabs.reload`** | Igual: expuesto, nunca consumido desde afuera. |

### ❌ Código muerto (existe, compila, nadie lo llama)

| Símbolo | Archivo | Nota |
|---|---|---|
| `GET_PAGE_CONTENT` handler | `content/index.ts:1-7` | El background usa `chrome.scripting.executeScript` en su lugar (`bg:303`). Este mensaje no se envía desde ningún lado. El content script se inyecta en **todas** las páginas casi exclusivamente para esto y para el overlay one-shot. |
| `isSiteBlocked` | `services/focusMode.ts:4` | El content script reimplementa la lógica inline con semántica distinta. |
| `focusElapsedMinutes` | `services/focusMode.ts:17` | — |
| `getWeeklyStats` | `services/timerTracker.ts:49` | Devuelve `productive: 0, distraction: 0` siempre — es un stub. La UI usa `getWeeklyStatsWithClassification`. |
| `getDomainFromUrl` | `services/timerTracker.ts:96` | Re-export trivial de `getDomain`. |
| `suggestWorkspaces` | `services/workspaceManager.ts:25` | — |
| `getTagsForUrl` | `services/tagManager.ts:3` | La UI hace `urlTags[tab.url] ?? tab.tags` inline. |
| `sessionPreviewTabs` | `services/sessionManager.ts:39` | La UI hace `s.tabs.slice(0, 2)` inline. |
| `statusLabel` | `lib/classifier.ts:40` | — |
| `keepId` en `CLOSE_DUPLICATES` | `background/index.ts:346` | Se recibe, se documenta en el tipo, y el handler solo itera `closeIds`. |
| Tipo `BgResponse` | `types/index.ts:170` | Definido, exportado, jamás importado. Los `sendResponse` son objetos literales sin tipar. |
| `TabStats.total` vía `allLiveTabs` | — | (usado, se aclara para descartar) |

> **Nota importante:** `noUnusedLocals` está activo en tsconfig, pero **no detecta exports sin usar entre módulos**. Por eso todo este código muerto compila limpio.

---

## 3. Deuda técnica concreta

### 3.1 Uso de `any`

**Cero.** `grep -rn ": any\|as any\|<any>" src/` no devuelve nada. TS está en `strict` con `noUnusedLocals` y `noUnusedParameters`. Esto está genuinamente bien.

Casts sospechosos (2):
- `App.tsx:46` — `statusColor(status as never)`. `Dot` acepta `status: string` y castea a `never` para pasar el type check. Debería tiparse `TabStatus | 'archived'` y eliminar el cast.
- `background/index.ts:307` — `(result?.result as string) ?? ''`. Aceptable, `executeScript` devuelve `unknown`.

### 3.2 Componentes de más de 200 líneas

| Componente | Líneas | Tamaño |
|---|---|---|
| `App()` | 1447–1836 | **~390** |
| `SettingsPanel` | 991–1273 | **~283** |
| `WorkspacesView` | 611–802 | ~192 (borderline) |
| `TabCard` | 177–333 | ~157 |
| `FocusModal` | 494–607 | ~114 |

`App.tsx` completo son **1.836 líneas / 19 componentes**. Está declarado como decisión de diseño en `CLAUDE.md`, pero:

- `App()` mezcla 6 estados de UI local (`showSettings`, `showDuplicates`, `showFocus`, `compactMode`, `selectionMode`, `selectedIds`), el array de filtros, el timer de focus, el render de header/footer y el switch de 5 vistas. Tres botones distintos repiten el patrón `setShowX(true); setShowY(false); setShowZ(false)` — es un enum de panel activo escrito como tres booleanos.
- `SettingsPanel` son 4 pantallas (IA / SITIOS / TAGS / DATOS) en un componente con **12 `useState`**.

**Estados locales derivados de props sin sincronización:** `SettingsPanel` inicializa `provider`, `model`, `activeMin`, `dormantH`, `productiveInput`, `distractionInput` desde `settings` en el `useState` inicial. Si `settings` cambia desde afuera (import de JSON, otro popup), los inputs no se actualizan. Mismo patrón en `ArchivedCard` (`titleInput`) y `TabCard` (`noteInput`).

### 3.3 Lógica duplicada

**a) Matching dominio↔workspace — 5 implementaciones, 2 semánticas distintas**

| Ubicación | Regla |
|---|---|
| `workspaceManager.ts:6` `matchWorkspace` | `domain === d \|\| domain.endsWith('.'+d)` |
| `workspaceManager.ts:20` `getWorkspaceTabs` | idéntica, copiada |
| `useTabs.ts:314` (inline en `workspaceFiltered`) | `domain === d \|\| (d.includes('.') && domain.endsWith('.'+d))` ← **distinta** + `new URL()` sin try/catch |
| `App.tsx:519` `FocusModal.selectWorkspace` | copia de la de workspaceManager |
| `App.tsx:620/682/700` `WorkspacesView` (getCount, preview, unassignedDomains) | tres copias más |

**b) Clasificación productivo/distracción — 3 implementaciones, 2 semánticas**

| Ubicación | Regla |
|---|---|
| `distractionScore.ts:9` `classifySite` | `domain.includes(s)` |
| `timerTracker.ts:78` `getWeeklyStatsWithClassification` | `e.domain.includes(s)` — reimplementado, no llama a `classifySite` |
| `content/index.ts:29` | `hostname === s \|\| hostname.endsWith('.'+s)` ← **distinta** |
| `focusMode.ts:10` `isSiteBlocked` | `domain.includes(s)` (código muerto) |

`String.includes` produce falsos positivos con dominios cortos: `"prefijo-x.com".includes("x.com")` → `true`. `x.com` está en la lista de distracción por defecto.

**c) Cálculo de semana de 7 días** — el bloque `for (let i=6; i>=0; i--) { d.setDate(...) }` está copiado literal en `getWeeklyStats` y `getWeeklyStatsWithClassification` (`timerTracker.ts:50` y `:71`).

**d) Descarga de blob JSON** — el patrón `Blob → createObjectURL → <a download> → click → revoke` aparece 3 veces: `sessionManager.ts:20` y dos veces en `App.tsx:1240` y `:1249`.

**e) Archivar+cerrar tab** — `const record = s.tabs[id]; if (record) { await archiveTab(record); chrome.tabs.remove(record.id).catch(...) }` aparece 4 veces en `background/index.ts` (contextMenu, command, ARCHIVE_TAB, BULK_ARCHIVE) y una quinta variante en `useTabs.ts:159`.

### 3.4 Servicios que hacen más de una cosa

- **`background/index.ts` (430 líneas)** es el peor caso. Un solo módulo carga: gestión de alarmas, menús contextuales, atajos de teclado, 4 listeners de tabs/ventanas, contabilidad de tiempo con estado mutable en memoria, sincronización completa, auto-archivado, detección de duplicados, notificaciones con throttle, timer de Pomodoro con restauración de pestañas, generación de resúmenes IA con inyección de scripts, y un router de 9 mensajes. Cada una de estas responsabilidades comparte y muta el mismo `chrome.storage.local` sin coordinación.
- **`timerTracker.ts`** mezcla acumulación de tiempo, purga de retención, agregaciones de reporte y clasificación productivo/distracción (que ya vive en `distractionScore.ts`). Además re-exporta `formatDuration` de `utils.ts`, creando dos rutas de import para la misma función.
- **`useTabs.ts` (379 líneas)** es un god-hook: 13 `useState`, ~25 operaciones expuestas y toda la cadena de filtrado derivada. La interfaz `UseTabsReturn` tiene 44 miembros. Cualquier cambio en cualquier feature toca este archivo.
- **`storage.ts`** mezcla la capa de acceso con los datos semilla (`DEFAULT_WORKSPACES` con 5 workspaces y ~35 dominios hardcodeados, `PRESET_TAG_DEFS`).

### 3.5 Listeners y cleanup

**Correctos** ✅
- `useTabs.ts:154` — `chrome.storage.local.onChanged` con `removeListener` en el cleanup.
- `App.tsx:137` `TagDropdown` — `document.addEventListener('mousedown')` con `removeEventListener`.
- `App.tsx:1499` — `setInterval` del timer de focus con `clearInterval`.
- `useContextSearch.ts:104` — `clearTimeout` del debounce.

**Con churn innecesario** ⚠️
- `App.tsx:1500` — el `useEffect` del intervalo depende de `[focusState]`, un **objeto**. `reload()` crea una instancia nueva de `focusState` en cada llamada, así que el intervalo se destruye y recrea en cada mutación de storage. Debería depender de `[focusState?.active, focusState?.pomodoroEnabled]`.
- `useContextSearch.ts:105` — el efecto depende de `[query, aiEligible, settings]`, y `settings` es un objeto nuevo tras cada `reload()`. Cada guardado de nota/tag/sesión reinicia el debounce de 600 ms y **puede disparar una llamada de pago a la API de IA** que no pidió el usuario.

**Sin cleanup, pero correcto por lifecycle**
- `content/index.ts:1` — `chrome.runtime.onMessage` vive lo que vive la página. (Aunque el handler está muerto, ver §2.)
- Todos los listeners del service worker (`onInstalled`, `onAlarm`, `onActivated`, `onUpdated`, `onRemoved`, `onFocusChanged`, `onCommand`, `onClicked`, `onMessage`) se registran a nivel de módulo — correcto para MV3.

### 3.6 Fugas y riesgos en el service worker

| # | Problema | Detalle |
|---|---|---|
| 1 | **Estado en memoria que no sobrevive** | `lastAccessMap`, `activeTabId`, `activeTabStart`, `windowFocused` y `summarizingTabs` son variables de módulo. El SW de MV3 se termina tras ~30 s de inactividad. Al despertar, `lastAccessMap` está vacío → `syncAllTabs` cae al fallback `storage.tabs[id]?.lastAccessed`. Pero `activeTabStart = Date.now()` se reinicializa, así que **todo el tiempo transcurrido desde la última escritura se pierde**. En navegación pasiva (leer un artículo largo sin cambiar de tab) el tracking subcontabiliza fuerte. |
| 2 | **`windowFocused = true` por defecto** | Si el SW arranca con Chrome en segundo plano, cuenta tiempo de una ventana sin foco hasta el primer `onFocusChanged`. |
| 3 | **Carreras read-modify-write** | Los ~18 helpers de `storage.ts` hacen `getStorage()` → mutar → `set()` sin transacción. `syncAllTabs` corre en paralelo con `refreshTabRecord` (disparado por `onUpdated`/`onActivated`) y con el loop de auto-archivado. **Actualizaciones perdidas garantizadas** bajo actividad normal. |
| 4 | **`set` sin `await` en el peor lugar** | `background/index.ts:193` — `chrome.storage.local.set({tabs: freshTabs, lastSync: now})` no se espera, y las líneas siguientes (auto-archivado, `saveDuplicates`) vuelven a leer y escribir `tabs`. |
| 5 | **Amplificación de I/O** | Hay **25 llamadas a `getStorage()`** y cada una lee las 13 keys completas. `BULK_ARCHIVE` de 100 tabs ejecuta `archiveTab()` 100 veces en serie → **100 lecturas + 100 escrituras del storage entero** (~53 MB de I/O acumulado con el perfil de §4). Lo mismo con `autoArchiveForgotten`. |
| 6 | **`summarizingTabs` puede quedar sucio** | El `finally` lo limpia, pero si el SW se termina durante el `await fetch` de la API IA, el `Set` se pierde con el SW (benigno). El riesgo real es el inverso: `maybeSummarize` no tiene timeout, así que un `fetch` colgado mantiene el SW vivo indefinidamente. |
| 7 | **Sin límite de concurrencia en los resúmenes** | `onUpdated` con `status === 'complete'` dispara `maybeSummarize` por tab. Restaurar una sesión de 40 tabs lanza 40 fetches simultáneos a la API de IA. Solo hay dedupe por tabId, no throttling. |
| 8 | **Doble ejecución de `endFocusSession`** | Ver §2. Restaura las pestañas por duplicado. |
| 9 | **`storage.session` sin manejo de fallo real** | `background/index.ts:213` envuelve `chrome.storage.session.get` en un `new Promise` que nunca rechaza y le encadena `.catch()`. El `.catch` es inalcanzable; un error real de la API se convierte en unhandled rejection. |
| 10 | **Sin `unlimitedStorage`** | El cuota de `chrome.storage.local` es 10 MB. `archivedTabs`, `urlTags` y `tabNotes` **no tienen tope** (ver §4). No hay manejo de `QUOTA_BYTES` excedido — las escrituras fallarían en silencio porque `set()` ignora `chrome.runtime.lastError`. |

### 3.7 Otros hallazgos

- **`memo` inútil en `TabCard`** (`App.tsx:177`). Todas las props de callback (`onFocus`, `onArchive`, `onSummarize`, `onToggleTag`, `onSaveNote`, `onSelect`) se crean como arrow functions inline en el `.map()` de `App.tsx:1796-1812`, y `urlTags`/`tagDefinitions`/`settings` son objetos nuevos tras cada `reload()`. La comparación shallow **nunca** acierta. El `memo` solo agrega overhead.
- **O(n) por tab en el render.** `App.tsx:1808` llama `getDomainSecondsToday(getDomain(tab.url), timeTracking)` dentro del map, y esa función hace `.filter()` sobre **todo** `timeTracking` (~750 entradas con 30 días de retención). Con 80 tabs son 60.000 comparaciones por render, en cada render.
- **`confirm()` / `alert()` en el popup** (`App.tsx:659, 866, 872, 1258, 1785`). En un popup de extensión, un diálogo modal puede cerrar el popup en algunos flujos y no hay forma de estilarlo.
- **Fuentes desde Google Fonts** (`popup.html:8-12`). El popup depende de red externa para renderizar tipografía; offline cae a fallbacks. También es una petición saliente por apertura.
- **Export "todo" incluye API keys en texto plano** (`App.tsx:1245`). Está etiquetado, pero es un `.json` sin cifrar en Descargas.
- **`URL.revokeObjectURL` inmediatamente después de `a.click()`** (`sessionManager.ts:26`, `App.tsx:1243`, `:1252`). Funciona en Chrome porque el click es síncrono, pero es frágil.
- **Guardado de nota en `onBlur`** (`App.tsx:262`). Si el popup se cierra mientras el textarea tiene foco, la nota se pierde.
- **`normalizeUrl` no ordena query params** (`duplicateDetector.ts:4`). `?a=1&b=2` y `?b=2&a=1` no se detectan como duplicado exacto; caen a la pasada de similitud.
- **`detectDuplicates` es O(n²) por dominio** (`duplicateDetector.ts:70-88`). Con 50 tabs del mismo dominio son 1.225 comparaciones Jaccard, **cada minuto**. Aceptable hoy, degrada mal.
- **Versión desincronizada:** `manifest.json` dice `1.1.0`, `package.json` dice `1.0.0`, el footer de la UI dice `v1.1` hardcodeado (`App.tsx:1832`).
- **`.claude/settings.local.json`** contiene una ruta obsoleta con typo: `D:\PROYECTOS\CLUADE\TabZero`.
- **Cero tests.** No hay archivos de test ni runner en `package.json`. `duplicateDetector.ts` (Jaccard, clustering) y `timerTracker.ts` (acumulación, purga) son lógica pura, determinista y perfectamente testeable — son el punto de partida obvio.
- **Sin linter.** No hay ESLint ni Prettier configurados.

---

## 4. Estructura de `chrome.storage.local`

13 keys, todas declaradas en `ALL_KEYS` (`storage.ts:81`) y tipadas en `StorageData` (`types/index.ts:143`). No hay keys huérfanas ni keys usadas fuera del tipo. Además se usa `chrome.storage.session` para una key efímera de throttle.

### Formas y tamaños medidos

Tamaños calculados con `Buffer.byteLength(JSON.stringify(x))` sobre registros representativos (URL de GitHub larga, favicon remoto, resumen IA de ~80 chars).

| Key | Forma | Escritor | Tope | Bytes/registro |
|---|---|---|---|---|
| `tabs` | `Record<number, TabRecord>` | `syncAllTabs`, `upsertTabRecord` | nº de tabs abiertas | **505** con summary · **413** sin |
| `archivedTabs` | `ArchivedTab[]` (unshift al frente) | `archiveTab` | ❌ **ninguno** | **452** |
| `settings` | `Settings` (objeto único) | `updateSettings` | — | ~**700** (con las 26 entradas de listas por defecto) |
| `lastSync` | `number` | 4 sitios | — | 8 |
| `duplicates` | `DuplicateGroup[]` | `syncAllTabs` | derivado de `tabs` | **35** |
| `sessions` | `SavedSession[]` | `saveSessions` | ✅ 20 | **330/tab** + ~100 de cabecera |
| `urlTags` | `Record<url, tagId[]>` | `saveUrlTags` | ❌ **ninguno** | ~**110** |
| `tagDefinitions` | `TagDef[]` | `saveTagDefinitions` | ❌ ninguno (manual) | **59** |
| `workspaces` | `Workspace[]` | `saveWorkspaces` | ❌ ninguno (manual) | **187** |
| `focusState` | `FocusState \| null` | `saveFocusState` | 1 objeto | **~2.730** con 30 URLs guardadas |
| `timeTracking` | `TimeEntry[]` plano | `saveTimeTracking` | ✅ 30 días (`purgeOldEntries`) | **65** |
| `tabNotes` | `Record<url, string>` | `saveTabNotes` | ❌ **ninguno** | ~**180** |
| `closedTabs` | `ClosedTab[]` | `pushClosedTab` | ✅ 30 | **307** |

`chrome.storage.session` → `tz-last-tab-alert: number`. Efímera, no declarada en `StorageData`. ~30 bytes.

### Peso estimado con uso real

Perfil de un usuario intensivo tras ~3 meses: 80 tabs abiertas, 300 archivadas, 20 sesiones de ~40 tabs, 200 URLs etiquetadas, 50 notas, 25 dominios/día.

| Key | Cálculo | Peso |
|---|---|---|
| `sessions` | 20 × (40 × 330 + 100) | **~265 KB** ← el más pesado con diferencia |
| `archivedTabs` | 300 × 452 | **~136 KB** |
| `timeTracking` | 30 días × 25 dominios × 65 | **~49 KB** |
| `tabs` | 80 × ~460 | **~37 KB** |
| `urlTags` | 200 × 110 | **~22 KB** |
| `tabNotes` | 50 × 180 | **~9 KB** |
| `closedTabs` | 30 × 307 (topeado) | **~9 KB** |
| `focusState` | 0 si inactivo | **0–3 KB** |
| `settings` + `workspaces` + `tagDefinitions` + `duplicates` + `lastSync` | | **~2 KB** |
| | **TOTAL** | **≈ 530 KB** |

### Conclusiones sobre el storage

1. **Está muy lejos del límite de 10 MB hoy** (~5% ocupado). No es un problema urgente.
2. **Pero tres keys crecen sin tope**: `archivedTabs` (452 B por archivado, para siempre), `urlTags` y `tabNotes` (keyed por URL — las entradas quedan huérfanas cuando la URL deja de existir; nada las limpia jamás). Con un año de uso `archivedTabs` sola puede pasar el megabyte. No hay manejo de `QUOTA_BYTES` en ningún lado: `set()` (`storage.ts:110`) ignora `chrome.runtime.lastError`, así que al llegar al límite las escrituras fallarían **en silencio**.
3. **El problema real no es el tamaño, es la frecuencia de acceso.** Con 530 KB por lectura y 25 sitios que llaman `getStorage()` (varios dentro de bucles), un `BULK_ARCHIVE` de 100 tabs mueve ~53 MB entre lecturas y escrituras. Ahí está el costo, no en el espacio ocupado.
4. `sessions` es desproporcionadamente pesado porque `SessionTab` guarda `favIconUrl` (URLs largas de CDN) y `summary` completo para cada tab. Guardar solo la URL reduciría esa key ~70%.

---

## 5. Salida del build

`npm run build` → `tsc && vite build`.

```
> tabzero@1.0.0 build
> tsc && vite build

vite v5.4.21 building for production...
transforming...
✓ 46 modules transformed.
rendering chunks...
computing gzip size...
dist/popup.html                         0.78 kB │ gzip:  0.43 kB
dist/assets/popup-DnFysi2-.css          2.22 kB │ gzip:  0.95 kB
dist/content.js                         1.90 kB │ gzip:  1.02 kB
dist/background.js                      7.62 kB │ gzip:  2.96 kB
dist/assets/timerTracker-tLp1f1DQ.js    9.59 kB │ gzip:  3.80 kB
dist/assets/popup-CyK64cYC.js         199.98 kB │ gzip: 60.84 kB
✓ built in 1.21s
[TabZero] manifest.json → dist/
```

**Resultado: build limpio. 0 errores de TypeScript, 0 warnings de Vite, exit code 0.**

Observaciones sobre el output (no son errores):

- **`tsc` pasa con `strict` + `noUnusedLocals` + `noUnusedParameters` + `noFallthroughCasesInSwitch`.** La configuración es exigente y el código la cumple. Esto es sólido y hay que decirlo.
- Como aclaré en §2, `tsc` **no puede detectar** los ~10 exports muertos porque cruzan límites de módulo. El build verde no significa que no haya código muerto.
- `popup-CyK64cYC.js` son **200 KB** (61 KB gzip). ~145 KB es React + ReactDOM; el resto es `App.tsx`. Para un popup de 400×580 px es pesado, pero se carga desde disco local, no por red.
- `timerTracker-tLp1f1DQ.js` (9.6 KB) es un chunk compartido entre el popup y el background porque ambos importan de `services/`. Correcto y esperado.
- No hay sourcemaps (`sourcemap: false` en `vite.config.ts`). Depurar el build de producción en `chrome://extensions` es a ciegas.
- `npm run typecheck` (`tsc --noEmit`) pasa igualmente sin salida.

---

## 6. APIs de Chrome — usadas vs. declaradas

### Inventario de llamadas reales

```
  8  chrome.tabs.remove              1  chrome.tabs.onUpdated
  7  chrome.runtime.sendMessage      1  chrome.tabs.onRemoved
  6  chrome.storage.local            1  chrome.tabs.onActivated
  4  chrome.tabs.create              1  chrome.tabs.get
  3  chrome.tabs.query               1  chrome.windows.onFocusChanged
  2  chrome.windows.update           1  chrome.windows.WINDOW_ID_NONE
  2  chrome.tabs.update              1  chrome.scripting.executeScript
  2  chrome.storage.session          1  chrome.runtime.onStartup
  2  chrome.runtime.onMessage        1  chrome.runtime.onInstalled
  2  chrome.notifications.create     1  chrome.contextMenus.removeAll
  2  chrome.contextMenus.create      1  chrome.contextMenus.onClicked
  2  chrome.alarms.create            1  chrome.commands.onCommand
                                     1  chrome.alarms.onAlarm
                                     1  chrome.alarms.clear
                                     1  chrome.action.openPopup
```

### Permisos declarados

| Permiso | ¿Usado? | Dónde |
|---|---|---|
| `tabs` | ✅ | `query`, `get`, `create`, `remove`, `update` + 3 listeners. Necesario para `url`/`title`. |
| `storage` | ✅ | `storage.local` (13 keys) y `storage.session` (throttle de alerta). |
| `alarms` | ✅ | `tz-sync` (1 min) y `tz-focus-tick` (1 min). |
| `scripting` | ✅ | `executeScript` en `maybeSummarize` (bg:303) para extraer 800 chars de `innerText`. |
| `windows` | ✅ | `windows.update` (enfocar ventana), `onFocusChanged` (pausar timer), `WINDOW_ID_NONE`. |
| `notifications` | ✅ | Alerta de exceso de tabs y fin de Pomodoro. |
| `contextMenus` | ✅ | `tz-archive` y `tz-open` en `setupContextMenus()`. |

**No hay permisos declarados sin usar.** Los 7 se ejercen en el código.

### `host_permissions`

| Host | ¿Usado? | Nota |
|---|---|---|
| `https://api.anthropic.com/*` | ✅ | `ai.ts:3` |
| `https://openrouter.ai/*` | ✅ | `ai.ts:5` |
| `https://generativelanguage.googleapis.com/*` | ✅ | `ai.ts:7` |
| `https://api.deepseek.com/*` | ✅ | `ai.ts:6` |
| `<all_urls>` | ⚠️ **sobredimensionado** | Ver abajo. |

**`<all_urls>` es el punto débil del manifest.** Se necesita para dos cosas:

1. `chrome.scripting.executeScript` sobre cualquier tab (resúmenes IA).
2. El `content_scripts` con `matches: ["<all_urls>"]`.

El costo es alto y la contrapartida es floja: el content script se inyecta en **cada página que el usuario visita**, y de sus dos responsabilidades una está muerta (`GET_PAGE_CONTENT`, §2) y la otra es una lectura de storage one-shot que además no funciona bien (`checkFocusOverlay`, §2). Además, `<all_urls>` en `host_permissions` es exactamente lo que dispara el aviso "Leer y cambiar todos tus datos en todos los sitios web" en la instalación y las revisiones más lentas de la Chrome Web Store.

Alternativas concretas si se quiere reducir:
- Cambiar `<all_urls>` por `activeTab` + inyección bajo demanda cubriría el caso de resumen manual (`GENERATE_SUMMARY` desde el botón `∑`), pero **no** el resumen automático en `onUpdated`, que es el flujo principal hoy.
- Restringir `content_scripts.matches` a los dominios de `distractionSites` no es viable en el manifest porque esa lista es configurable en runtime — requeriría `chrome.scripting.registerContentScripts` dinámico.

### APIs usadas que NO requieren permiso declarado

`chrome.runtime.*` (mensajería, `onInstalled`, `onStartup`), `chrome.commands.onCommand` (basta la clave `"commands"` del manifest, presente ✅) y `chrome.action.openPopup()` (Chrome 127+; no necesita permiso pero sí un gesto de usuario, ver §2).

### Otras notas del manifest

- `"web_accessible_resources": []` — array vacío, inocuo. Se puede borrar.
- **No se declara `minimum_chrome_version`.** El código usa `chrome.action.openPopup()` (Chrome 127+) y `chrome.storage.session` (Chrome 102+). En versiones anteriores `openPopup` es `undefined` y la línea `bg:64` lanzaría un `TypeError` no capturado (el `.catch()` está sobre el resultado, no sobre el acceso a la propiedad).
- **No se declara `unlimitedStorage`**, lo que fija la cuota en 10 MB. Ver §4.

---

## Resumen ejecutivo

**Lo que está sólido:**
`strict` completo sin un solo `any`, build limpio en 1,2 s, separación clara entre popup/background/content, todos los permisos del manifest justificados, y las features principales (clasificación, archivo, tags, sesiones, duplicados, historial) funcionan de verdad.

**Los 5 problemas que valen la pena arreglar, en orden:**

1. **Bug de atribución en el time tracking** (`background/index.ts:99`). La estadística de tiempo por dominio es incorrecta hoy. Es un `await` faltante y un `activeTabId` capturado antes del `await`. Diff mínimo, impacto directo en una feature visible.
2. **Carreras read-modify-write en `storage.ts`**. `syncAllTabs`, `refreshTabRecord` y los bucles de archivado se pisan entre sí. Se pierden actualizaciones bajo uso normal.
3. **Amplificación de I/O**: 25 llamadas a `getStorage()`, varias dentro de bucles, cada una leyendo 530 KB. `BULK_ARCHIVE` y `autoArchiveForgotten` son cuadráticos en costo de storage.
4. **`settings.summaryEnabled` sin UI**. Bloquea toda la generación de resúmenes y no hay forma de tocarlo desde la interfaz.
5. **`<all_urls>` para un content script cuya mitad está muerta y cuya otra mitad no funciona bien**. Es el permiso más caro de la extensión con la justificación más débil.

**Y una observación transversal:** el matching de dominios está reimplementado 5 veces con 2 semánticas distintas, y la clasificación productivo/distracción 3 veces con 2 semánticas distintas. Unificar cada una en su servicio (`workspaceManager` y `distractionScore`, que ya existen y ya exportan la función correcta) elimina ~60 líneas y las inconsistencias de comportamiento entre popup, background y content script.

**Sin tests ni linter.** `duplicateDetector.ts` y `timerTracker.ts` son lógica pura y determinista — el mejor punto de entrada si se quiere empezar por algún lado.
