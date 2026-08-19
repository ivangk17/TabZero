# DECISIONS

Por qué el código es así y no de la forma obvia. Cada entrada guarda el
**contrafáctico** — qué pasaba con la alternativa —, porque eso es lo que no se
puede reconstruir leyendo el código después.

No es un changelog. Sólo entran decisiones donde la opción descartada era
razonable.

---

## Fase 3 — Time tracking persistente y teardown de Focus

Commit `5197029`. Raíz común: el service worker MV3 muere a los ~30s de
inactividad, y las dos features guardaban estado crítico en memoria.

### Watermark en vez de cap de 30 min

**Alternativa:** persistir `startedAt` y capar cada sesión a un máximo plausible,
para que una noche de sueño no acredite 8h a la última pestaña.

El cap resuelve mal las dos puntas. Trunca las sesiones largas legítimas — una
película de 2h se acredita como 30 min — y sigue inflando el caso que quería
evitar, porque acredita el tope entero de un tramo donde el navegador ni corría.

`lastSeenAt` responde otra pregunta: no *"cuánto pudo haber corrido esto"* sino
*"hasta cuándo podemos probar que el navegador estuvo vivo"*. Cada reconcile lo
pisa. Al cerrar una sesión, si el watermark está fresco se acredita el delta
completo; si está viejo se corta en el último instante probado, no en el reloj
de pared.

`MAX_SESSION_MS` (8h) sigue existiendo, pero como techo contra datos corruptos,
no como mecanismo de uso normal.

### GRACE de 3 min, asimétrico a propósito

El heartbeat es de 1 min. `GRACE_MS = 3 min` da dos latidos de colchón antes de
declarar un hueco de liveness.

La holgura no es prolijidad: `chrome.alarms` se throttlea con ahorro de energía y
con la ventana en segundo plano. Un GRACE ajustado trataría cada throttle como
sueño y comería tiempo real.

**La asimetría es la decisión.** Errar generoso sobrecuenta ≤3 min por evento de
sueño, unas pocas veces por día. Errar ajustado descuenta el lag del throttle en
**cada** cierre de sesión, docenas de veces por día. El error caro es el ajustado.

### Write de la sesión antes del credit

Invariante en las tres ramas de `run()`: la sesión nueva se persiste **antes** de
acreditar la vieja.

Si el worker muere entre las dos operaciones, este orden pierde un tramo. El
orden inverso lo acredita dos veces, porque al despertar la sesión vieja sigue en
storage y se vuelve a cobrar.

Para estadísticas, subcontar es preferible a inflar: un número bajo se nota y se
investiga, uno inflado se cree. Cualquier rama nueva de `run()` hereda la
invariante.

### Consumo incremental de `savedTabUrls`

El teardown restaura de a `RESTORE_BATCH` (5) y saca del storage cada lote ya
restaurado antes de seguir.

Leer la lista una vez y restaurarla entera tiene dos fallas simétricas si el
worker muere a mitad: o se pierden las tabs que faltaban, o al reintentar se
reabren todas desde cero. Consumir a medida que se avanza deja el resto exacto en
storage, así que un teardown reclamado retoma donde quedó.

**Costo aceptado:** una muerte dentro de un lote puede repetir hasta 4 tabs.
`RESTORE_BATCH = 1` da exactly-once a cambio de un write por tab.

### Lock reclamable por `endingSince`

La idempotencia del teardown tiene tres niveles, y cada uno tapa un agujero que
el anterior no ve:

1. La promesa en vuelo (`ending`) serializa llamadas concurrentes dentro de un
   mismo worker.
2. El `phase` persistido sobrevive al reinicio del worker, donde la promesa ya no
   existe.
3. `endingSince` hace que el lock sea **reclamable**.

El tercero es el que importa. Sin él, un worker muerto a mitad del teardown deja
`phase: 'ending'` para siempre: las tabs nunca vuelven y no se puede arrancar
otra sesión. El lock protege contra el doble teardown pero se convierte en un
deadlock permanente.

`ENDING_STALE_MS` (60s) define cuánto silencio hace falta para asumir que un
teardown murió. `endingSince` se refresca en cada lote, así que un teardown lento
pero vivo nunca se lo roban — sólo se reclama el que dejó de dar señales.

---

## Fase 4 — Overlay de Focus y superficie de permisos

### Inyección desde el background en vez de content script

**Alternativa:** arreglar el content script — listener de `storage.onChanged` para
reaccionar cuando Focus arranca, más detección de navegación en SPAs.

Se descartó porque el content script obliga a `content_scripts` con
`matches: ["<all_urls>"]`, que es review más estricta en la Web Store y un
warning agresivo al instalar. Y no compraba nada a cambio:

- **Latencia:** el content script corría en `document_idle`, o sea después de que
  la página pintó. La inyección desde el background va en
  `changeInfo.status === 'loading'` con `injectImmediately`, antes del primer
  paint. Es **más rápida**, no más lenta.
- **SPAs:** `chrome.tabs.onUpdated` dispara con `changeInfo.url` en `pushState`,
  `replaceState` y `popstate`. La detección que el content script pedía a mano
  (monkey-patch de `history`, listener de `popstate`, MutationObserver de
  fallback) el navegador ya la da del lado del background.

`activeTab` **no** alcanza como reemplazo: requiere gesto del usuario sobre la
extensión y sólo concede la pestaña activa. Focus necesita inyectar donde el
usuario acaba de navegar, sin tocar el ícono.

### Origins granulares en vez de `<all_urls>`

`<all_urls>` pasó a `optional_host_permissions`, con dos ámbitos separados en
`lib/permissions.ts`:

- **Focus** pide sólo los orígenes de su lista de distracción
  (`*://*.youtube.com/*`). Promptea con *"leer tus datos en youtube.com"*: el
  usuario entiende qué concede.
- **Resúmenes** sí necesitan cualquier URL, así que cargan el prompt ancho y sólo
  para quien los usa.

Los cuatro hosts de API siguen en `host_permissions` obligatorios: el background
hace `fetch` sin gesto del usuario, y *"conectarse a api.anthropic.com"* no es la
advertencia que asustaba.

**Consecuencia que no se puede evitar:** `chrome.permissions.request()` sólo
promptea durante un gesto del usuario, así que el popup es el único lugar donde
se puede pedir. El service worker nunca puede.

### El permiso se pide antes de cerrar ninguna pestaña

`START_FOCUS` cierra todas las tabs fuera del set permitido. Pedir el permiso
después dejaría al usuario en el peor estado posible: **sin sus tabs y sin
bloqueo** si dice que no.

El request va en el handler del click, antes de `startFocus`. Chrome además puede
cerrar el popup mientras su propio diálogo está arriba, y eso se lleva puesto lo
que venga después del `await`. Por eso el orden importa, y por eso el flujo es
auto-reparable: un click perdido cuesta reabrir, y el segundo encuentra el
permiso ya concedido y pasa derecho.

### Overlay + pausa en vez de redirección

**Alternativa:** redirigir la pestaña a una página de bloqueo
(`chrome.tabs.update`). Corta el consumo de raíz, no deja nada corriendo abajo y
es inmune a que la SPA reanude sola.

Se descartó porque destruye el estado de la pestaña — scroll, formularios a medio
llenar, posición del video — y no es reversible: cuando Focus termina, la pestaña
quedó en la página de bloqueo y no en lo que el usuario tenía. Además `onUpdated`
vuelve a disparar en cada intento de volver atrás, así que el botón *back* entra
en ping-pong y ensucia el historial.

**El modelo de amenaza decide.** Acá el adversario es el propio usuario
distrayéndose, no alguien evadiendo un filtro corporativo. Contra eso, pausar
alcanza — y la propiedad que la redirección tira a la basura, que la pestaña siga
siendo la pestaña cuando Focus termina, es justamente la que hace que la feature
no moleste. La redirección es la herramienta correcta para un bloqueador de
contenido; esto es un temporizador de foco.

Del pausado: sólo `pause()`, nunca `muted` global ni sacar elementos, que deja la
página rota después de Focus. Y no se reanuda nada al salir — reanudar arrancaría
video en una pestaña que el usuario dejó quieta.

### Distracción gana sobre productivo

Un dominio en las dos listas es una contradicción de configuración y hay que
resolverla para algún lado. **Gana distracción.**

**Alternativa, y es la que recomendaba `DIFERENCIAS.md`:** que gane productivo, y
que el overlay de Focus consulte `productiveSites` para respetarlo. Es la lectura
intuitiva — el usuario puso el dominio en productivos *después*, así que quiso
decir algo.

Se descartó porque **los dos errores no cuestan lo mismo**:

- Clasificar de más como **distracción** cuesta un color equivocado en la tab y
  un puntaje de foco más bajo. Se ve, y el usuario puede rastrearlo hasta su
  propia lista.
- Clasificar de más como **productivo** apaga el bloqueo de Focus sobre ese
  dominio. En silencio, y justo en el momento en que el usuario pidió que lo
  protegieran. Se entera cuando ya se distrajo.

Para una herramienta de foco, el error que se ve es preferible al que no. Es la
misma forma del argumento de *"write antes de credit"*: entre dos fallas
inevitables, se elige la que se nota.

**Beneficio de migración, que no fue el motivo pero cuenta:** deja el bloqueo
idéntico a como estaba antes de unificar — `isSiteBlocked` nunca miró
`productiveSites` —, así que ninguna configuración de Focus existente se debilita
sola al actualizar. Sólo cambian las estadísticas, y cambian hacia lo que la
propia config del usuario dice.

**Lo que esto NO resuelve:** la contradicción sigue siendo posible de configurar.
Lo correcto de verdad es que la UI no deje agregar a productivos un dominio que
ya está en distractores, o que lo saque de la otra lista al agregarlo. Eso es
trabajo de UI y quedó pendiente; mientras tanto hay una regla única en vez de una
por superficie, que era el problema real.

### Un resumen degradado no se anuncia solo

`maybeSummarize` seguía de largo con `pageContent = ''` cuando `executeScript`
fallaba, y devolvía un resumen hecho de title + URL que en la UI se ve idéntico a
uno real: misma tipografía, mismo lugar, nada que lo distinga.

Con `<all_urls>` obligatorio eso pasaba en `chrome://` y poco más. Al volverlo
opcional, *"no tengo el texto de la página"* pasó de caso raro a caso corriente.
Ahora si no hay contenido no hay resumen: se anota la causa en `summaryError` y
la tab la muestra.

El permiso se consulta **antes** de inyectar en vez de deducirse del texto del
error, porque no tenerlo es el caso corriente y merece su propio mensaje.

---

## Fase 5 — Esquema de storage y el día local

### Un runner de migraciones, no un default más en el punto de lectura

**Alternativa:** seguir como hasta ahora — cada campo nuevo se defaultea donde se
lee. Es una línea y no necesita infraestructura.

Funciona una vez. `focusState.phase` se resolvió así, con un `?? 'active'` suelto
adentro de `phaseOf()`, y anduvo porque alguien se acordó de ese campo en ese
punto de lectura. El problema es la forma de la falla del segundo: un campo nuevo
sin default no explota, se cuela como `undefined` hasta una comparación y la deja
siempre falsa. Es exactamente el modo en que `durationMinutes: undefined` habría
dejado Focus sin apagarse nunca — el bug que perseguimos y que resultó ser otra
cosa, pero cuya mecánica era real.

El runner mueve el arreglo a un solo lugar, una sola vez, y deja el punto de
lectura hablando de la forma de hoy.

**Reglas que las migraciones tienen que cumplir**, y por qué:

- **Idempotentes.** El popup y el service worker leen storage por su cuenta y
  pueden migrar a la vez. No hay lock entre contextos, así que las dos escriben
  el mismo patch y el resultado tiene que ser el mismo que si corriera una.
- **Sobre datos crudos.** Reciben lo que hay en storage, que por definición tiene
  una forma vieja. Tipar el parámetro con la interfaz de hoy sería mentir.
- **No-op sobre instalación limpia.** Una instalación nueva arranca en v0 y corre
  todas las migraciones antes de estampar la versión.

`migrate()` **no escribe**: devuelve el patch. La capa de storage decide cuándo
persistirlo, y el test no necesita un `chrome` falso.

Un downgrade — storage más nuevo que el build — **no migra hacia atrás**. Pisar
datos que esta versión no entiende es peor que dejarlos quietos.

### El día pasa a hora local

Cinco `toISOString().slice(0, 10)` sueltos definían el día en UTC. Para un
usuario en UTC-3 el día cambiaba a las 21:00 de su reloj: el gráfico "de hoy"
no era su hoy, y una sesión de las 22:00 se acreditaba a mañana.

Ahora hay un solo formateador, `dayOf()` en `lib/utils.ts`, y usa componentes
locales. `toISOString()` no sirve ni pasándole un offset, porque convierte a UTC
antes de formatear.

### Las entradas históricas NO se re-etiquetan

Y esto contradice lo que dije al diferir el cambio, que era que necesitaba migrar
las entradas guardadas. **No se puede.**

Un `TimeEntry` es `{ domain, seconds, date }`. No guarda los timestamps del tramo
que lo generó, sólo la fecha ya resuelta. Para re-bucketear de UTC a local haría
falta saber en qué momento del día se consumieron esos segundos, y esa
información no está. Cualquier reparto sería inventado, y correr el día entero
sería peor: acertaría en las horas que hoy están bien y erraría en todas.

Así que la migración no toca `timeTracking`. Queda una costura: las entradas
anteriores al cambio están etiquetadas en UTC, las nuevas en local. Para un
usuario en UTC-3 eso desplaza hasta 3 horas de cada día viejo.

**La costura se cierra sola.** `purgeOldEntries` retiene 30 días, así que a los
30 días de actualizar no queda ninguna entrada con etiqueta UTC. Fabricar
precisión para un problema que caduca solo es el peor negocio disponible.

---

## Fase 6 — La capa de storage

### Partición por escritor en vez de un lock entre contextos

El popup y el service worker leen y escriben `chrome.storage.local` por su
cuenta. Dos read-modify-write sobre la misma key se pisan: el segundo parte de
un snapshot que el primero ya invalidó y su cambio se pierde, en silencio.

**Alternativa:** un mutex entre contextos, o rutear toda escritura por el
background. Correcto, y caro: un mensaje y un round trip por mutación.

Lo que se hizo es más barato y protege más: **cada key tiene un solo escritor**.
Si nadie más la toca, no hay con qué correr una carrera. Al mapear quién escribía
qué, la partición ya estaba casi hecha sola — la única key contendida era
`archivedTabs`, y se resolvió mandando las cuatro operaciones del popup (borrar,
restaurar, limpiar, renombrar) por mensaje al background, que es donde ya vivían
`ARCHIVE_TAB` y `BULK_ARCHIVE`.

Leer no está particionado: leer nunca pierde una escritura.

**Con enforcement, no con un comentario.** Dos capas, y ninguna alcanza sola:

- `write()` mira el contexto en runtime y tira `PartitionError` en dev. Caza
  cualquier camino, incluido uno dinámico — pero sólo si llega a ejecutarse.
- `storage.partition.test.ts` recorre el código fuente. Caza la violación al
  escribirla, sin depender de que un camino raro se ejercite. Verifica que ningún
  archivo del popup importe un mutador de keys del background, que nadie llame
  `chrome.storage.local.set` fuera de `storageCore`, que toda key tenga dueño
  declarado y que **todo export de `storage.ts` esté clasificado** — así agregar
  un mutador y olvidarse de anotarlo rompe la suite.

Una key sin dueño declarado se trata como **prohibida para todos**, no como
permitida. Un default permisivo convertiría el olvido en un agujero silencioso.

### Sin cache, con coalescing

**Alternativa:** cachear en memoria por contexto e invalidar con
`chrome.storage.onChanged`.

Se descartó porque la ventana de staleness no se puede cerrar: `onChanged` se
entrega *después* de que el write commiteó, así que entre la escritura del otro
contexto y la llegada del evento el cache está mal y no hay forma de saberlo
desde adentro. El modo de falla es dato incorrecto en silencio, que es
exactamente lo que esta fase vino a sacar.

Y después de las lecturas parciales y del RMW único, un cache casi no compra
nada: lo que lo justificaría son lecturas repetidas de la misma key en ráfaga, y
esas eran los bucles que `update()` eliminó.

Lo que sí hay es **coalescing de lecturas en vuelo**: dos lecturas del mismo
key-set emitidas antes de que la primera resuelva comparten un IPC. No es un
cache — no se retiene nada más allá del round trip, así que no hay ventana.

### El aviso del archivo tiene dos umbrales

Al 90% del tope avisa que se está llenando; si ya podó, dice cuántas perdió.

El segundo aviso solo no sirve: enterarse de que se borraron 40 tabs archivadas
cuando ya no están llega tarde para hacer algo. El primero es el que permite
subir el tope antes de perder nada.

### El GC de `urlTags` y `tabNotes` está deliberadamente apagado

No existe. No es un olvido.

El riesgo de cuota real está en `archivedTabs`, que sí tiene tope LRU
configurable. Tags y notas con uso real pesan poco, y **el costo de equivocarse
es asimétrico**: perder un tag que el usuario puso a mano para reencontrar algo
es mucho peor que unos KB de más. Un GC por "la URL ya no está abierta ni
archivada" borra los tags de cualquier pestaña cerrada, que es justo el caso de
uso de taggear.

**Con qué evidencia se enciende:** `getStorageUsage()` reporta bytes por key. Si
`urlTags` o `tabNotes` aparecen pesando de verdad en el desglose, ahí se diseña
el GC — con período de gracia, lo que pide un timestamp por entrada y por lo
tanto una migración. Sabiendo cuánto pesan y cada cuánto se abandonan entradas,
no suponiéndolo.

Tampoco se escribió `collectOrphans` "para tenerla": la versión que haría falta
lleva gracia y timestamps, así que escribirla hoy sería escribir la equivocada.

---

## Fase 7 — La vista de stats

### El total de hoy vive en una sola función

El badge STATS sumaba `getTodayStats` entero; el encabezado de `StatsView`
sumaba `top.reduce(...)` sobre el top 5. El mismo rótulo, dos números, y se
separaban más cuanto más navegabas.

No se arregló copiando la suma buena al otro lado: eso deja dos copias que
pueden volver a divergir. `totalSecondsToday()` es la única, y los dos la llaman.
Es la misma lógica que la Fase 2 aplicó al matching de dominio, en chico.

### Etiquetas de día con `parseDay`, nunca con `new Date(fecha)`

`new Date('2026-08-19')` parsea el ISO corto como **medianoche UTC**. En UTC-3
eso son las 21:00 del 18, así que cada barra del gráfico salía etiquetada con el
día anterior — incluida la de hoy, que quedaba resaltada por `isToday` (que sí
compara strings, correcto) y rotulada con el nombre de ayer. Una contradicción
adentro del mismo gráfico.

`parseDay()` vive al lado de `dayOf()` en `lib/utils.ts`: entrar y salir del
formato de día son la misma responsabilidad y tienen que compartir el reloj.

### `Foco %` dice qué mide, y no cambia de base

`calcFocusScore` cuenta qué fracción de las tabs **abiertas** son distracción.
No mide tiempo. Con el gráfico de tiempo a diez píxeles, la barra puede decir
*Foco 90%* mientras el gráfico muestra tres horas de YouTube — porque hay una
tab de YouTube y nueve de trabajo sin tocar.

Se descartó cambiarlo a base tiempo: es una decisión de producto, no una
corrección, y hacerla ahora sería elegir a ojo. Lo que sí se hizo es
**nombrarlo**: la etiqueta dice `(tabs)`. Dos métricas distintas juntas no se
arreglan dejándolas iguales, se arreglan diciendo cuál es cuál.

Queda como hueco conocido, con la pregunta abierta y cómo contestarla.

### `knip` en vez de barrer código muerto por goteo

El stub `getWeeklyStats` —que devolvía todo en `neutral`— seguía exportado sin
que lo llamara nadie, esperando que alguien lo usara por su nombre obvio.
Buscarlo a mano encontró ése; `knip` encontró **24 exports sin usar**, entre
ellos otro stub y varios wrappers de una línea.

Nueve se borraron (cero referencias en el repo) y el resto pasó a interno. La
herramienta queda en `npm run deadcode` para que el próximo barrido no dependa
de que alguien sospeche del archivo correcto.

---

## Fase 8 — Side panel

### El riel se monta por ancho, no por contenido

**Alternativa:** montar el riel sólo cuando alguna sección tiene algo que
mostrar, para no dejar cajas vacías ocupando 280px.

Se descartó por el **disparador**. Las secciones se llenan por eventos del
navegador —se detecta un duplicado, arranca a contar tiempo—, no por una acción
del usuario. Un riel que aparece ahí corre la lista justo cuando la persona iba
a clickear, y el momento lo elige el navegador. Un layout que salta es peor que
una sección de menos.

A partir de 640px el riel está, siempre. Foco y Hoy están siempre presentes, así
que el peor caso son dos secciones con contenido real, no cuatro cajas vacías.
Duplicadas aparece y desaparece **adentro** del riel: movimiento local y chico,
sin reflow de la lista.

Debajo de 640 el riel se **desmonta**, no se esconde. `display: none` seguiría
montando sus componentes y corriendo sus efectos para no mostrar nada. Por eso
el umbral se lee con `matchMedia` desde JS y no con una media query de CSS.

### Estado vacío con el mecanismo, no con un guion

"Hoy" sin datos no se oculta: dice *"el conteo arranca cuando cambiás de
pestaña"*.

Ocultarla parece más limpio y enseña menos: a las 9 de la mañana la sección no
existe, a las 11 aparece de la nada, y el usuario nunca supo que estaba ahí ni
por qué estaba vacía. La frase contesta las dos cosas de una.

### Una sola afordancia por vez

El chip `N dup` del header se oculta cuando el riel está visible. Dos caminos
simultáneos para lo mismo son ruido; el chip existe porque debajo de 640px no
hay dónde más ponerlo. Lo mismo con la barra de Foco del footer: se mueve al
riel, no se duplica.

Donde sí hay dos UIs es en **duplicadas**, y no se puede evitar: en compacto el
modal es el único camino. Lo que sí se evita es que se separen — `DuplicateList`
tiene la lógica de qué pestaña conservar y la montan los dos. Es la única
decisión difícil de la feature y no puede tener dos versiones.

### El `(tabs)` del Foco %, en el riel

En el footer el rótulo aclaraba algo que no competía con nada. En el riel queda
inmediatamente arriba del desglose de tiempo por dominio, que es la métrica que
responde la otra pregunta, así que ahí pasa a decir *"% de tus pestañas abiertas
(tabs, no tiempo)"* — más explícito que en el footer, no menos.

Esta convivencia es la que va a generar la evidencia para decidir la base. Ver
el hueco conocido correspondiente.

### Los recordatorios nunca se construyeron

Se venían citando como motivación desde el pitch original —"duplicados, tags,
recordatorios y distraction score escondidos en submenús"— y aparecieron otra
vez al diseñar el riel, como una de sus cuatro secciones.

No existen. `grep -rn "recordatorio\|reminder"` sobre `src/` no devuelve nada:
nunca hubo código, ni tipo, ni key de storage. El riel tiene tres secciones
posibles, no cuatro.

Queda anotado porque una feature inexistente citada lo suficiente empieza a
usarse para justificar decisiones de diseño, y esta ya lo hizo una vez.

---

## Huecos conocidos

Cosas ciertas, decididas, no olvidadas.

| Hueco | Dónde | Por qué sigue abierto |
|---|---|---|
| Un embed de otro origen no recibe el pausado | `lib/focusOverlay.ts` `showOverlay` | `allFrames` sólo alcanza frames de orígenes concedidos. Cerrarlo pide `<all_urls>`, que es justo lo que dejamos de exigir. |
| Un crash dentro de un lote repite hasta 4 tabs | `services/focusMode.ts` | `RESTORE_BATCH = 1` lo cierra, a costa de un write por tab. |
| Los recordatorios no existen | — | Citados desde el pitch original, nunca construidos. Si se van a hacer, son feature nueva y no "sacarlos del submenú". |
| `Foco %` mide tabs, no tiempo | `services/distractionScore.ts` | La etiqueta lo aclara. Cambiar de base es decisión de producto: ¿el usuario quiere saber qué fracción de sus **tabs** son distracción, o qué fracción de su **tiempo**? Con semanas de datos limpios se contesta con evidencia — comparar la serie de `calcFocusScore` contra la de `getWeeklyStatsWithClassification` y ver cuál describe mejor un día que el usuario reconozca como malo. |
| El GC de `urlTags`/`tabNotes` no existe | `lib/storage.ts` | Deliberado. Se enciende si el desglose de `getStorageUsage()` los muestra pesando. |
| Dos contextos pueden migrar el esquema a la vez | `lib/storage.ts` | Las migraciones son idempotentes justamente por eso. Sin lock, a propósito. |
| La UI deja configurar un dominio en las dos listas | `popup/App.tsx` | Hay una regla única que la resuelve, pero lo correcto es que no se pueda crear. |
| Las entradas de `timeTracking` previas a la Fase 5 tienen fecha UTC | `services/timerTracker.ts` | No guardan timestamps, así que no se pueden re-bucketear. Caduca solo a los 30 días por `purgeOldEntries`. |
