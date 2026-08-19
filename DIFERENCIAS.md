# DIFERENCIAS — Qué cambia si unificamos

**Fecha:** 2026-08-18 · **Base:** commit `e68a447` · **Red de seguridad:** 48 tests de caracterización en `src/__characterization__/`

Este documento responde dos cosas: **para qué inputs concretos las implementaciones duplicadas dan resultados distintos**, y **cuál de las dos semánticas hay que conservar**.

Todos los valores de las tablas están verificados por tests que hoy pasan. Nada de esto es teórico.

> **Nota (Fase 8).** Los 48 tests de caracterización en `src/__characterization__/`
> que este documento cita como red de seguridad fueron borrados: eran el andamio
> de la Fase 2 y la unificación ya está hecha. La cobertura viva de la semántica
> elegida está en `src/lib/utils.test.ts` (matcher de dominio), `src/lib/classifier.test.ts`
> (clasificación y precedencia) y `src/services/workspaceManager.test.ts`.
> Este documento se conserva como registro de por qué se eligió cada semántica.

---

## Parte A — Matching de dominio ↔ workspace

### Las 5 implementaciones

| # | Ubicación | Parseo de URL | Predicado |
|---|---|---|---|
| 1 | `services/workspaceManager.ts:4` `matchWorkspace` | `getDomain()` (try/catch) + **guarda `if (!domain)`** | `domain === d \|\| domain.endsWith('.'+d)` |
| 2 | `services/workspaceManager.ts:12` `getWorkspaceTabs` | `getDomain()` (try/catch), sin guarda | idem |
| 3 | `hooks/useTabs.ts:314` (inline) | **`new URL()` crudo — lanza** | `domain === d \|\| (`**`d.includes('.') &&`**` domain.endsWith('.'+d))` |
| 4 | `popup/App.tsx:519` `FocusModal.selectWorkspace` | `getDomain()`, sin guarda | idem a la 2 |
| 5 | `popup/App.tsx:620,682,700` `WorkspacesView` | `getDomain()`, sin guarda | idem a la 2 |

**Las impls 2, 4 y 5 son la misma función.** Está probado en `domainMatching.test.ts` → *"las impls 2, 4 y 5 son idénticas"*, sobre 5 listas de dominios × 11 URLs. Unificar esas tres es un no-evento: cero cambio de comportamiento.

El trabajo real está en conciliar **1 vs 2** (una guarda) y **A vs 3** (dos diferencias).

### Divergencia A.1 — URL inválida

| Input | Impls 1, 2, 4, 5 | Impl 3 |
|---|---|---|
| `'no-es-una-url'` | `false` | 💥 **lanza `TypeError`** |

Es el bug de `AUDIT.md` §3.3. `useTabs.ts:314` es el único sitio que llama `new URL()` sin `try/catch`, y corre dentro del cálculo de render del popup: una tab con URL no parseable **rompe la pantalla** cuando hay un filtro de workspace activo.

En la práctica Chrome casi siempre entrega URLs válidas, así que esto está latente, no explotando a diario. Pero `TabRecord.url` cae a `''` cuando `ct.url` es `undefined` (`background/index.ts:180`), y las tabs sin cargar o de páginas restringidas pueden llegar así.

### Divergencia A.2 — patrón de dominio sin punto contra un subdominio

| Input | Impls 1, 2, 4, 5 | Impl 3 |
|---|---|---|
| url `http://sub.localhost:3000/`, workspace domain `localhost` | `true` | **`false`** |

La guarda `d.includes('.')` de la impl 3 **desactiva el matching por sufijo para cualquier dominio de un solo label**. `localhost` es exactamente ese caso, y viene en `productiveSites` por defecto.

Consecuencia observable hoy: un dev con `sub.localhost:3000` abierto ve la tab contada en el workspace en la vista de Workspaces (impl 5), pero al hacer click para filtrar por ese workspace **la tab desaparece de la lista** (impl 3). El contador y la lista se contradicen.

Con dominios que sí tienen punto (`github.com`) las dos coinciden, por eso pasa desapercibido.

### Divergencia A.3 — dominio `''` en la lista del workspace

| Input | Impl 1 | Impls 2, 4, 5 | Impl 3 |
|---|---|---|---|
| `'about:blank'`, domains `['']` | `false` | **`true`** | `true` |
| `'file:///D:/algo.html'`, domains `['']` | `false` | **`true`** | `true` |
| `''`, domains `['']` | `false` | **`true`** | `true` |
| `'no-es-una-url'`, domains `['']` | `false` | **`true`** | 💥 lanza |

La guarda temprana de la impl 1 es lo único que evita que un `''` en la lista de dominios matchee **todo lo que no parsea**.

**Hoy es inalcanzable desde la UI:** `handleCreate` hace `.filter(Boolean)` y `addDomain` tiene `if (!d) return`. No es un bug activo. Lo documento porque al unificar hay que elegir conscientemente si la guarda se queda — y **se tiene que quedar**, porque es la única defensa si alguna vez entra un `''` por importación o por edición manual del storage.

### Casos donde las cinco coinciden

Vale decir qué **no** cambia, porque es la mayoría:

| Input (workspace domain `github.com`) | Todas |
|---|---|
| `https://github.com/anthropics/claude-code` | `true` |
| `https://docs.github.com/en/rest` | `true` |
| `https://www.github.com/` | `true` |
| `https://github.com/a/b?tab=readme&x=1#L42` | `true` |
| `http://localhost:3000/app` | `false` |
| `chrome://extensions` | `false` |
| `about:blank` | `false` |
| `file:///D:/algo.html` | `false` |
| `''` | `false` |
| `chrome-extension://abcdefghijklmnop/popup.html` | `false` |

Query, hash, `www.` y puerto se normalizan igual en las cinco. El puerto **no** forma parte de `hostname`, así que un workspace con `localhost:3000` nunca matchea nada.

### Hallazgo suelto: `chrome://` se parsea como dominio

`new URL('chrome://extensions').hostname` devuelve `'extensions'`. Un workspace con el dominio de un solo label `extensions` captura las páginas internas de Chrome. Lo mismo con `chrome-extension://<id>/`, cuyo hostname es el ID de la extensión.

Ninguna implementación filtra por esquema. No es una divergencia — las cinco se comportan igual — pero es un caso que hay que decidir al unificar. **Recomiendo filtrar los esquemas que no sean `http`/`https`** en el helper unificado.

---

## Parte B — Clasificación productivo / distracción

### Las implementaciones

| # | Ubicación | Entrada | Predicado | Alcance |
|---|---|---|---|---|
| 1 | `services/distractionScore.ts:6` `classifySite` | URL | `domain.includes(s)` | productivos **y** distractores |
| 2 | `services/timerTracker.ts:78` (inline) | dominio ya extraído | `domain.includes(s)` | productivos **y** distractores |
| 3 | `content/index.ts:29` (inline) | `location.hostname` | `host === s \|\| host.endsWith('.'+s)` | **solo distractores** |
| 4 | `services/focusMode.ts:10` `isSiteBlocked` | URL | `domain.includes(s)` | solo distractores — **código muerto** |

Dos ejes independientes que se cruzan: **substring vs exacto/sufijo**, y **alcance completo vs solo distractores**.

### Divergencia B.1 — falsos positivos de substring

Con las listas por defecto (`x.com` está en `distractionSites`, `localhost` y `github.com` en `productiveSites`):

| Dominio | Impls 1, 2, 4 (substring) | Impl 3 (exacto/sufijo) | ¿Cuál acierta? |
|---|---|---|---|
| `citrix.com` | **distracción** | neutral | impl 3 |
| `linux.com` | **distracción** | neutral | impl 3 |
| `notyoutube.com` | **distracción** | neutral | impl 3 |
| `mygithub.com` | **productivo** | neutral | impl 3 |
| `notlocalhost.com` | **productivo** | neutral | impl 3 |
| `m.youtube.com` | distracción | distracción | empatan |
| `youtube.com` | distracción | distracción | empatan |

`citrix.com` y `linux.com` terminan en las letras `x.com`. Eso alcanza para que `.includes('x.com')` dé `true`. Un dev que abre la documentación de Citrix ve su tiempo contabilizado como distracción y su puntaje de foco cae sin explicación.

### Divergencia B.2 — el caso de seguridad

| Dominio | Impls 1, 2 | Impl 3 |
|---|---|---|
| `github.com.phishing.net` | **PRODUCTIVO** | neutral |

El dominio registrable acá es `phishing.net`. La subcadena `github.com` aparece en el medio del hostname y substring la acepta. La extensión pinta de verde un dominio diseñado para parecerse a GitHub.

TabZero no es una herramienta de seguridad y no bloquea nada en base a esto — el impacto real es una señal visual engañosa, no una brecha. Pero es el argumento más limpio de por qué substring está mal: **es un matcher que no entiende la estructura del dominio**.

### Divergencia B.3 — el alcance, que hace que la UI se contradiga con el bloqueo

Caso realista: el usuario agrega `youtube.com` a productivos porque mira tutoriales, y no lo saca de distractores.

| Superficie | Resultado |
|---|---|
| `classifySite` → punto de color en la tab, puntaje de foco, gráfico de stats | **productivo** (gana por orden de evaluación) |
| Overlay de Focus Mode (`content/index.ts`) | **bloqueado** |

La UI dice verde y el overlay igual tapa la pantalla, porque la impl 3 **nunca mira `productiveSites`**. No hay forma de resolverlo desde la configuración: el usuario tiene que sacar el dominio de distractores, y ahí pierde la clasificación en las estadísticas.

### Divergencia B.4 — la implementación muerta no coincide con la viva

`isSiteBlocked` (`focusMode.ts:10`) es, por nombre y ubicación, la función que *debería* alimentar el bloqueo del content script. Usa substring. El content script usa exacto/sufijo. **Si alguien "arregla" el código muerto conectándolo, cambia el comportamiento del bloqueo sin darse cuenta:** `citrix.com` y `linux.com` pasarían a bloquearse.

Está cubierto por tests justamente para que ese cambio no pase inadvertido.

---

## Veredicto — qué semántica conservar

### Matching de dominio: **semántica A** (exacto o sufijo, vía `getDomain`), **más la guarda de la impl 1**

```ts
const domain = getDomain(url);          // try/catch → '' si no parsea
if (!domain) return false;              // guarda de la impl 1
return domains.some((d) => domain === d || domain.endsWith(`.${d}`));
```

Por qué:

1. **El `try/catch` no es negociable.** La única implementación sin él es la que puede romper el render. No hay ningún beneficio en dejar propagar el `TypeError`.
2. **La guarda `d.includes('.')` de la impl 3 está mal.** Rompe `localhost` y cualquier dominio de un solo label, que es un caso de uso real y activo (`localhost` viene en la config por defecto). No resuelve ningún problema a cambio: sin ella, `domain.endsWith('.' + d)` ya es correcto para dominios con punto.
3. **La guarda de dominio vacío se queda.** Cuesta una línea y es la única defensa contra un `''` en la lista.

**Cambios de comportamiento al unificar:** el filtro de workspace del popup (impl 3) deja de lanzar con URLs inválidas, y pasa a matchear subdominios de dominios sin punto. Las otras cuatro no cambian en nada.

### Clasificación de sitios: **semántica B** (exacto o sufijo) — es decir, la del content script, no la de las otras tres

```ts
const isMatch = (host: string, s: string) => host === s || host.endsWith(`.${s}`);
```

Por qué, en orden de peso:

1. **Substring no compra nada.** El caso que justificaría ser laxo — matchear `m.youtube.com` cuando la lista dice `youtube.com` — **exacto/sufijo ya lo cubre**. Está probado explícitamente (*"el subdominio legítimo funciona IGUAL en las dos semánticas"*). Substring paga falsos positivos a cambio de cero cobertura adicional.
2. **Los falsos positivos son reales y silenciosos.** `citrix.com` y `linux.com` clasificados como distracción por culpa de `x.com`. El usuario no tiene forma de darse cuenta: ve un puntaje de foco malo sin saber por qué. Y no lo puede arreglar sin sacar `x.com` de la lista, perdiendo el bloqueo de Twitter.
3. **Substring no entiende la estructura del dominio.** `github.com.phishing.net` → productivo lo demuestra: cualquier atacante o typosquatter hereda la clasificación del dominio que imita.
4. **Es la misma forma que el matcher de dominio.** Unificando las dos partes en un solo helper `matchesDomainPattern(host, pattern)`, se pasa de 8 implementaciones a 1.

**El alcance también hay que unificarlo**, y esa es una decisión de producto que te dejo a vos: o el overlay de Focus consulta `productiveSites` y respeta que productivo gane (consistente con la UI), o `classifySite` deja de dar prioridad a productivo. Lo que no puede quedar es que cada superficie decida distinto. **Mi recomendación es que el overlay consulte ambas listas**, así "productivo gana" es una regla única del sistema.

**Cambios de comportamiento al unificar:** dominios como `citrix.com`, `linux.com`, `notyoutube.com`, `mygithub.com` y `notlocalhost.com` pasan de estar clasificados a `neutral`. Es el cambio deseado, pero **le va a mover los números históricos de estadísticas al usuario**, porque `getWeeklyStatsWithClassification` reclasifica los `TimeEntry` guardados en cada render. Vale la pena avisarlo en el changelog.

---

## Lo que esta red de seguridad NO cubre

Para que quede claro el alcance, y no te confíes de más:

- **Las impls 3, 4 y 5 del matching y la 3 de clasificación viven inline** dentro de hooks y componentes. No son importables, así que los tests corren contra **copias espejo** que escribí a mano leyendo el original. Si el espejo tiene un typo respecto del original, el test valida el typo. Las revisé línea por línea, pero es una copia, no la fuente.
- **Las 4 implementaciones que sí están exportadas** (`matchWorkspace`, `getWorkspaceTabs`, `classifySite`, `getWeeklyStatsWithClassification`) tienen tests de anclaje que las importan de verdad y verifican que el espejo coincide en todos los casos. Esas cuatro no pueden derivar en silencio.
- **No hay tests de integración.** Nada verifica que el filtro de workspace del popup *renderice* bien, solo que el predicado devuelva lo esperado.
- **Solo se cubrieron las dos áreas que pediste.** El bug de atribución del time tracking (`background/index.ts:99`) y las carreras de storage siguen sin red.
