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

## Huecos conocidos

Cosas ciertas, decididas, no olvidadas.

| Hueco | Dónde | Por qué sigue abierto |
|---|---|---|
| Un embed de otro origen no recibe el pausado | `lib/focusOverlay.ts` `showOverlay` | `allFrames` sólo alcanza frames de orígenes concedidos. Cerrarlo pide `<all_urls>`, que es justo lo que dejamos de exigir. |
| El día es UTC, no local | `services/timerTracker.ts` `dayOf` | Pasarlo a local reetiquetaría en silencio todo lo guardado. Cambio aparte, con migración. |
| Un crash dentro de un lote repite hasta 4 tabs | `services/focusMode.ts` | `RESTORE_BATCH = 1` lo cierra, a costa de un write por tab. |
| Sin `schemaVersion` ni runner de migraciones | `lib/storage.ts` | `phase` ya está parcheado a mano con un `??` suelto. El segundo campo nuevo va a fallar en silencio. |
