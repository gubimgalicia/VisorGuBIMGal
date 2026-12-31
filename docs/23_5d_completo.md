# 5D más completo antes del PR

Decidido por Nick el 2026-12-31. Sigue a `docs/21_bc3_5d.md`, cuyos contratos (§6) siguen valiendo. Este documento cambia una decisión de su §4: ahora **sí** hay editor de presupuestos.

No se hace push ni PR hasta que todo lo de aquí esté unido y probado. El PR será uno solo, de `feat/bc3-5d` a `main`.

## 1. Tareas y orden

| Ronda | Id | Quién | Tarea | Depende de |
|---|---|---|---|---|
| 1 | C1 | Claude | Aviso si no se puede guardar el plan; presupuesto en su propia ventana | — |
| 1 | G1 | Gemini | Informes en PDF y exportar a Excel | — |
| 2 | C2 | Claude | Editor de presupuestos y ajuste a un importe | C1 |
| 2 | G2 | Gemini | Presupuesto desde el modelo con reglas | — |
| 3 | G3 | Gemini | Cierre de certificaciones, precios contradictorios, acopios y previsión final | C2 |
| 3 | G4 | Gemini | Bancos de precios | C2 |
| 4 | C3 | Claude | Unir, revisar y probar todo | Todas |

Las de una misma ronda se pueden hacer a la vez. G3 y G4, una después de otra.

**Fuera:** contratos, pedidos y facturas; varios usuarios y nube; medir sobre planos; seguridad y salud; control de calidad; residuos; CO₂; libro del edificio.

> Desde el 2026-12-31, todo lo pendiente, también esto, está en la lista de [`24`](./24_5d_pendiente.md).

## 2. Ramas

| Quién | Carpeta | Rama |
|---|---|---|
| Claude | `VisorGuBIMGal-5d` | `feat/bc3-5d` |
| Gemini | `VisorGuBIMGal` | `gemini/bc3-5d` |

- Son dos carpetas del mismo repositorio: los commits de una se ven en la otra sin push. Nadie escribe en la carpeta del otro.
- Gemini empieza cada tarea con `git merge feat/bc3-5d` en su carpeta.
- Claude une `gemini/bc3-5d` en `feat/bc3-5d` al empezar C2 y C3.

## 3. Propiedad de archivos

| Archivos | Quién |
|---|---|
| `App.tsx`, `main.tsx`, `budgetStore.ts`, `sessionSync.ts`, `sessionDb.ts`, `BudgetPanel.tsx`, `BudgetItemDetail.tsx`, `GanttDock.tsx`, `editBudget.ts` (nuevo) | Claude |
| `certification.ts`, `CertificationPanel.tsx`, `qtoBudget.ts` y los archivos nuevos de G1 a G4 | Gemini |
| `types.ts` de `domain/cost` | Claude; un campo opcional nuevo se puede añadir y se anota en §6 |
| Textos `es`, `gl`, `en` | Claude: bloque `cost`. Gemini: bloques nuevos en `costTools` (`reports`, `rules`, `closing`, `banks`) |
| `package.json` (`test:unit`) | Los dos, solo para añadir su test al final |

Si hace falta tocar un archivo del otro, se hace lo mínimo y se anota en §6. Gemini puede conectar sus botones en `BudgetToolViews.tsx` y `QtoPanel.tsx`; si necesita algo en `App.tsx` o `BudgetPanel.tsx`, lo deja escrito en §6 para C3.

## 4. Contratos

- **Edición (C2).** `editBudget.ts`, en el dominio y sin estado: recibe un `Budget` y un cambio, y devuelve otro `Budget` sin tocar el primero. Los importes salen siempre de `budgetAmounts`. El store lo ofrece como `budgetStore.edit(…)`, con deshacer y rehacer.
- **`BudgetItem.id` es la ruta de códigos.** La usan los enlaces con tareas (`cost_links`), las certificaciones y la selección. Si un cambio renombra, mueve o borra, el editor devuelve también los ids viejos y los nuevos, y todo cambia en un solo paso de deshacer.
- **Un presupuesto editado es su archivo, lo que cambia y una revisión** (decidido en C2, a revisar por Nick):
  - `budgetStore.source` no cambia nunca: es el archivo que se abrió. `base` es ese presupuesto leído, y `read` es el de ahora, con los cambios.
  - Cada cambio da una `revision` nueva, que no se repite. Deshacer vuelve a la de antes; `null` es el archivo tal cual. **Dos pestañas tienen el mismo presupuesto si coinciden la huella del archivo y la revisión** (`huella+revisión`): solo entonces comparten certificaciones.
  - En la sesión se guarda el archivo y un solo `draft`: `{ revision, saved, patch, pem }`. `patch` (`budgetPatch.ts`) es la diferencia entera con el archivo. Al volver se aplica y se comprueba el PEM: si no coincide, se abre el archivo sin cambios y se avisa. El historial de deshacer no se guarda.
  - Entre pestañas viaja la diferencia de cada cambio (`edit`). La que está en la revisión de la que parte la aplica y sigue igual que la otra. Si las dos cambian a la vez, cada una sigue con lo suyo, se guarda la última y la otra avisa.
  - `revision !== saved` es «sin guardar en BC3». El navegador lo conserva igual.
- **Para cambiar el presupuesto (G3 y G4):** `props.store.edit(cambio)`, que devuelve `null` o el motivo por el que no se puede (`EditRefusal`, con su texto en `cost.edit.no`). Los cambios están en `BudgetChange` (`editBudget.ts`). Nunca se cambia `read` por otro camino.
  - Lo que nombre partidas por su `id` tiene que seguir a los cambios de código. Las certificaciones y los enlaces con tareas ya lo hacen, en el mismo paso y al deshacer. Un dato nuevo por partida (acopios, contradictorios, previsión) tiene que ir dentro de `Certification`, o pasar por `movedCertifications` (`budgetStep.ts`) o por `budgetStore.onRename`.
  - **G3:** editar un precio cambia lo que valen las certificaciones que ya hay, también las futuras cerradas. Hoy solo se avisa («La certificación n.º 1 pasa de… a…»). Una cerrada tiene que guardar sus precios, y borrar o renombrar sus partidas no puede cambiar su importe.
- **Bancos (G4).** Una función del dominio da los conceptos que hay que copiar de un presupuesto a otro (la partida, su descomposición y sus textos) y qué hacer si el código ya existe con otro precio. No cambia nada: lo inserta `budgetStore.edit`. Ya existen: `clipOf(presupuesto, ids)` da las partidas con todo lo que necesitan, `conflictsOf(presupuesto, clip)` los códigos que ya están con otros datos, y `edit({ do: 'insert', parent, at, clip, conflict: 'keep' | 'rename' })` las inserta.
- **Reglas (G2).** Crear produce un `Budget` normal, con un GUID por línea, que se abre con `budgetStore.open` a partir de `writeBc3`, como en B4. Actualizar cambia el presupuesto abierto con `budgetStore.edit` (`do: 'measure'`), en un paso que se deshace, y antes enseña qué va a cambiar (`planRuleUpdate`).
- **Certificación cerrada (G3).** Campo opcional `closed` en `Certification`. Una cerrada no cambia por ningún camino: ni a mano, ni al proponer, ni al importar, ni desde otra pestaña.
- **Dinero.** Nadie escribe otro redondeo ni otro cálculo: `roundTo`, `lineValue`, `budgetAmounts`, `amountsOfQuantities`, `certifiedPem`. Lo escrito a mano, con `parseAmount`; en pantalla, con `costFormat.ts`.
- **Ventana propia (C1).** La ventana principal es la única que guarda y la única que tiene el modelo. La otra enseña y pide cambios. Está en `budgetBridge.ts`:
  - El panel no usa `budgetStore` directamente, sino `props.store` (`BudgetPanelStore`) y `props.tools`: así vale en los dos sitios. Lo que se añada al panel tiene que ir por ahí.
  - Un dato nuevo del panel va en `BudgetHostState` y se rellena en `collectBudget` (`App.tsx`). Un botón nuevo, en `BudgetRequest` y en `actOnBudget`. Lo que no cambia tiene que ser el mismo objeto, o se envía cada vez.
  - El presupuesto no viaja: viaja su archivo, y la ventana lo lee en su propio Worker. **Para C2:** lo editado no está en el archivo, así que la ventana necesitará también los cambios.
  - Cada petición lleva la clave del presupuesto al que se refiere. Si ya es otro, no se hace.
  - De una certificación viaja solo lo que cambia, para no deshacer lo que haya cambiado otra pestaña.

## 5. Una tarea está hecha cuando

- Tiene test propio, añadido a `test:unit`, con un caso por cada error de dinero o de datos posible.
- Pasan el typecheck, todos los tests unitarios y los de navegador que toca. Un test de navegador nuevo se añade a `test/e2e/run.mjs`.
- Funciona en español, gallego e inglés, con teclado y en una pantalla de 800×600.
- Está en un commit local, y aquí en §6 con su commit y lo que queda sin probar.
- Antes del commit se le han contado a Nick los errores y límites encontrados.

`desktop-check.mjs` cierra todas las ventanas abiertas de VisorGuBIMGal: hay que preguntar antes.

## 6. Estado, cambios de contrato y avisos

Formato: `fecha — id — commit — qué, y qué queda sin probar`.

- **2026-12-31 — C1 — `297c488`** — Hecho.
  - Aviso en el panel 4D y en el planificador, también en su ventana, si el navegador no puede guardar el plan. Se quita cuando se guarda.
  - Presupuesto en su propia ventana. Transporte y conexión comunes con el planificador (`windowBridge.ts`, `windowLink.ts`). Al recargar el visor, las dos ventanas lo vuelven a encontrar.
  - Pulsar un elemento del modelo marca sus partidas en la tabla, en la ventana y bajo el modelo.
  - Escritorio: `?view=budget` se abre en una ventana de la aplicación; antes solo se admitía `?view=gantt` (`desktop/src/logic.rs`).
  - Tests: `t241`, `t242`; navegador: `budget-window-check` (`window`).
  - Sin probar: la ventana en la aplicación de escritorio (`desktop-check` cierra las ventanas abiertas) y dos pantallas reales.
  - Siguen fallando sin avisar al guardar: vistas, BCF, reglas de colisiones, conjuntos de selección, preferencias de pantalla y la escena 3D (esta, solo en la consola). Pendiente de lo que decida Nick.
- **2026-12-31 — C2 — `202bf77`** — Hecho. Nick revisó y aprobó el plan el 2026-12-31.
  - **Pantallas.** El panel es el mismo, con un botón «Editar»; sin pulsarlo no se puede cambiar nada. Al editar:
    - Tabla como una hoja de cálculo: flechas, Intro o escribir para cambiar, Tab, Escape. Se cambian el código, la unidad, el resumen, la medición y el precio.
    - Barra: partida, capítulo, subcapítulo, duplicar, subir, bajar, cortar, copiar, pegar, borrar, deshacer, rehacer, «Ajustar importe» y «Datos generales» (título, moneda y porcentajes).
    - Detalle: líneas de medición con fórmulas (`=a*b`) y GUID, pegado desde Excel, descomposición, factor y texto.
    - «Nuevo» crea un presupuesto vacío. «Guardar BC3» dice si hay algo sin guardar (Ctrl+S).
    - Abajo se ve qué ha hecho el último cambio con el PEM y con la última certificación.
  - **Decisiones.** El precio de una partida con descomposición se cambia con una última línea `%AJUSTE`, para que el precio siga siendo la suma de sus líneas. Se pregunta antes de borrar algo certificado o enlazado, o un capítulo que está en varios sitios. Al guardar, el archivo se vuelve a leer y se comparan los importes; si alguno no coincide, se avisa y sigue «sin guardar».
  - **Archivos nuevos.** Dominio: `editBudget`, `budgetPatch`, `budgetStep`, `conceptIndex`, `adjustBudget`, `saveBudget`. Pantalla: `tableEditing`, `editGrid`, `editText`, `EditBar`, `EditDialogs`, `BudgetEditRow`, `LinesEditor`, `BreakdownEditor`, `budgetFiles`.
  - **Tests:** `t243` (cambios, al azar con deshacer, guardar y volver a leer, y BC3 reales), `t244` (store, plan, sesión, pestañas, archivo), `t245` (pegar), `t242` (ventana); navegador: `budget-edit-check` (`edit`).
  - **Límites:**
    - Cambiar el código de una partida rompe el enlace de los elementos que la nombran en su propiedad `BC3` del IFC. Los GUID de las líneas no se pierden.
    - Dos pestañas, o el visor y su ventana, que cambian el presupuesto en el mismo instante: en las pestañas gana la última que se guarda, con aviso; en la ventana se queda lo del visor, sin aviso.
    - Con varios precios por concepto (zonas o fechas) solo se cambia el primero.
    - No se pueden cambiar los decimales del presupuesto.
    - Ajustar 60.000 partidas tarda unos 2 s, con la pantalla parada.
    - Al descargar en el navegador no se sabe si el archivo llegó al disco: se da por guardado.
    - Añadir un GUID desde el modelo es de uno en uno: el del elemento elegido.
  - **Sin probar:** la aplicación de escritorio, pegar desde un Excel real (se ha probado el mismo texto), abrir lo guardado en otro programa de presupuestos, y un lector de pantalla.
- **2026-12-31 — G1 — `60c69ef`** — Informes en PDF (mediciones, presupuesto y mediciones, resumen por capítulos, cuadro de precios n.º 1 en cifra y letra, cuadro de precios n.º 2 descompuesto, justificación de precios, listado de recursos y certificación) y exportación a Excel (`.xlsx`) con fórmulas vivas (Resumen, Presupuesto, Mediciones y Certificación). Nuevos archivos: `src/domain/cost/amountInWords.ts`, `src/domain/cost/budgetReport.ts`, `src/domain/cost/budgetExcel.ts`, `src/ui/viewer/budgetPdf.ts`, `src/ui/viewer/budgetReport.worker.ts`, `src/ui/viewer/budgetReportRunner.ts`, `src/ui/components/cost/BudgetReportDialog.tsx` (+ `.module.css`). Extensiones retrocompatibles en `src/ui/viewer/svgToPdf.ts` (orientación vertical/horizontal, fuentes negrita/cursiva bajo demanda, transliteración y aviso de caracteres fuera de WinAnsi) y `src/domain/spreadsheet/xlsxWriter.ts` (fórmulas, estilos, formatos numéricos, paneles inmovilizados y celdas combinadas). Botones conectados en `BudgetToolViews.tsx` (`BudgetReportsButtons` dentro de `CertificationsView`) y `saveFile` expuesto en `budgetTools.ts`. Tests: `t241-budget-reports-excel-test.mjs` (en `test:unit`) y `test/e2e/budget-reports-check.mjs` (`reports` en `test/e2e/run.mjs`), pasando `typecheck`, todo `test:unit` y `reports` + `budget` en Chromium.
  - **Para C3 en `BudgetPanel.tsx`**: en la barra principal de `BudgetPanel.tsx` (junto al selector de vistas `VIEWS`), montar `<BudgetReportsButtons tools={props.tools} read={now()} budgetName={state().source?.name ?? ''} />` de `BudgetToolViews.tsx` para tener «Informes / Excel» siempre visible sin entrar en Certificaciones.
  - **Límites y sin probar**: sin abrir todavía los `.pdf` en Adobe Reader ni los `.xlsx` a mano en Microsoft Excel / LibreOffice Calc (sí comprobados leyéndolos de vuelta en `t241` con `inspectPdf`, `readZip`/`xlsxReader` y un evaluador de fórmulas). El PDF usa las fuentes Type 1 estándar (`Helvetica` / `WinAnsiEncoding`): los símbolos técnicos, espacios finos (`\u202F`), signo menos (`−`), subíndices (`CO₂`) y latín extendido se transliteran sin `?`, pero escrituras no latinas (cirílico, CJK, griego completo) salen como `?` con aviso previo en el diálogo. Las fórmulas trigonométricas en `~M` (`SIN`/`COS`/`TAN` en grados) se exportan en Excel con su valor calculado en lugar de fórmula viva para evitar discrepancias grados/radianes. En 60.000 partidas la vista previa se limita a las primeras 20 páginas (`worst: 33 ms` en navegador) y la exportación completa corre en Web Worker.
- **2026-12-31 — unión de G1 — `2c37c94`** — «Informes» está en la barra del panel, también al editar (`BudgetReportsButtons compact`). En la ventana propia, los archivos los guarda el visor (`save-file` en `budgetBridge.ts`): `props.tools.saveFile` vale en los dos sitios. Hay dos tests `t241`, cada uno con su nombre; los siguientes empiezan en `t246`.
- **2026-12-31 — revisión de G1 — `bf32e0b`** — Errores encontrados y corregidos (archivos de Gemini: `budgetExcel.ts`, `budgetReport.ts`, `xlsxWriter.ts`):
  - Excel calculaba otro importe que el visor: fórmulas con signo y potencia (`-a^2`), `INT` de negativos, mediciones que el archivo redondea de otra forma (`guadix.bc3`: 120 € en un capítulo) y porcentajes en un informe de solo algunos capítulos.
  - Excel no abría el archivo: fórmulas de medición mal escritas y sumas de más de 8.192 letras (unos 1.100 capítulos). Estas últimas van con su valor y sin fórmula.
  - En papel, 1,25 % salía como 1,3 %, y rendimientos y mediciones, con menos decimales que los que se multiplican.
  - Test: `t247`. Comprobado también con Excel de verdad: 49 libros (9 presupuestos y 40 al azar) calculados de nuevo sin una sola diferencia.
  - Límite: el cuadro de precios n.º 2 cuenta los precios auxiliares en «Otros», no por sus recursos.
- **2026-12-31 — G2 — `e6a5734`** — Presupuesto desde el modelo IFC mediante reglas. Nuevos archivos: `src/domain/cost/budgetRules.ts` (motor de reglas, deduplicación por GUID entre modelos, diagnóstico de elementos sin regla / no medibles con motivo / en varias reglas, diferencia y actualización preservando precios, textos, líneas escritas a mano y partidas manuales, y JSON portable), `src/ui/viewer/ruleElements.ts` (recolector asíncrono por lotes con clase, tipo, material, planta, propiedades Pset y mediciones fiables sin inventar área/longitud) y `src/ui/components/cost/BudgetRulesDialog.tsx` (+ `.module.css`). Botón «Reglas → Presup.» conectado en `QtoPanel.tsx` (abre el BC3 generado con `budgetStore.open`). Textos en `costTools.rules` (`es`, `gl`, `en`). Tests: `t246-budget-rules-test.mjs` (en `test:unit`, con `building-5d.ifc` vía WASM y verificación de 0 diferencias en Comparar, 25.000 elementos, GUID duplicado, piezas pequeñas y actualización) y `test/e2e/budget-rules-check.mjs` (`rules` en `test/e2e/run.mjs`), 5/5 en Chromium.
  - **Para C3**: las reglas se guardan actualmente en `localStorage` (`gubim.budgetRules.v1`) y en archivos `.json` para no tocar `sessionDb.ts` / `sessionSync.ts` (propiedad de Claude); si se desea guardarlas en IndexedDB junto a la sesión o sincronizarlas entre pestañas, mover esa clave a `sessionDb.ts`.
  - **Límites y sin probar** (lo de «Actualizar» lo cambia la revisión de G2, más abajo): en la pestaña de diagnósticos se muestran las primeras 200 filas por lista para no saturar el DOM en modelos de decenas de miles de elementos, pero el botón «Ver en 3D» aísla todos los elementos del grupo. Sin probar todavía en la aplicación de escritorio ni con modelos reales de >50.000 elementos a través del kernel nativo (sí probado en dominio con 25.000 elementos y en navegador + WASM con `building-5d.ifc`).
- **2026-12-31 — G3 — `f11c7c3`** — Cierre de certificaciones, precios contradictorios, acopios y previsión de coste final. Nuevos archivos: `src/domain/cost/costForecast.ts`, `src/ui/components/cost/CertificationClosingTools.tsx` (+ `.module.css`). Cambios en propiedad de Gemini: `src/domain/cost/certification.ts` (`closed`, `materialsOnSite`, `closeCertification`, `canReopenCertification`, `reopenCertification`, `acopiosBalance`, evaluación congelada y `bc3Limitations` al exportar BC3), `src/domain/cost/certificationSync.ts` (protección de certificaciones cerradas entre pestañas), `CertificationPanel.tsx`, `BudgetToolViews.tsx`, `budgetTools.ts` y `costTools.closing` en `es`/`gl`/`en`.
  - **Cambios mínimos en archivos de Claude**:
    - `src/domain/cost/types.ts`: campo opcional `contradictory?: { certificationNumber: number; date?: string }` en `Concept`.
    - `src/domain/cost/budgetStep.ts`: `movedCertifications` no altera certificaciones cerradas (`if (c.closed) return c`).
    - `src/ui/stores/budgetStore.ts`: `putCertification`, `removeCertification` y `undoCertification` protegen las certificaciones cerradas (solo permiten reabrir la última cerrada).
    - `src/ui/components/cost/budgetBridge.ts`: `certificationEdit` y `applyEdit` propagan `closed` y `materialsOnSite` por el puente de la ventana propia.
  - **Para C3 en `App.tsx`**: pasar `earnedValue` (calculado por `earnedValue(schedule, planCosts)`) en `createBudgetTools` / `BudgetTools.earnedValue` para que la pestaña «Previsión final» muestre el EAC del valor ganado automáticamente cuando haya costes reales introducidos en tareas del plan (en `costForecast.ts` ya está implementado y probado en `t247`).
  - **Tests**: `t247-certification-closing-forecast-test.mjs` (en `test:unit`, cubriendo cierre/reapertura, congelado ante cambios de precio/borrado, sincronización entre pestañas, sesiones antiguas, precios contradictorios vía `edit` + deshacer, acopios, sobre-certificación >100 %, deducciones, porcentajes, EAC y límites BC3) y `test/e2e/budget-closing-check.mjs` (`closing` en `test/e2e/run.mjs`), 6/6 en Chromium.
  - **Límites y sin probar**: al abrir un presupuesto editado en otra sesión o exportar/reimportar el BC3 de certificación, el formato FIEBDC-3 no guarda el estado de cierre, los acopios ni la marca de «precio contradictorio» (sí guarda el concepto, su descomposición y su medición, y se muestra aviso al exportar). La marca `contradictory` vive en `Concept` (en memoria y en `BudgetDraft` de la sesión), pero se pierde al exportar y reimportar un `.bc3`. Sin probar a mano en dos pestañas abiertas a la vez en el navegador (sí probado en `t247` sobre `certificationSync.ts`) ni en la ventana propia del presupuesto.
- **2026-12-31 — revisión de G3 — `33f1e59`** — Errores encontrados y corregidos. Los nueve primeros se reprodujeron antes de corregir con `t248-closed-certifications-test.mjs`; los de la pantalla, leyendo el código, y ahora los vigila `closing`.
  - Al cambiar de código, mover o borrar una partida, la certificación cerrada perdía su fila: el total seguía bien, pero la lista no lo sumaba y la siguiente certificación volvía a contar esa partida desde cero. Ahora los nombres se cambian también en lo cerrado, y lo certificado de una partida borrada queda al final como «partida retirada»: otra con el mismo código no lo hereda.
  - Una certificación abierta con número menor que una cerrada cambiaba el «periodo» de la cerrada. **Regla nueva** (`certificationRefusal`): todo lo anterior a una cerrada está cerrado. Para cerrar hay que cerrar antes las anteriores; nada se añade, se importa ni se renumera por debajo; la abierta de debajo no se puede borrar.
  - «Deshacer» podía devolver una certificación abierta por debajo de una cerrada, y a veces no hacía nada al pulsarlo.
  - El PDF y el Excel de una cerrada usaban los porcentajes de hoy (GG, BI, baja, IVA), y el Excel también los precios de hoy al recalcular. Si los porcentajes de las dos certificaciones son distintos, se escriben los dos.
  - El BC3 de una cerrada salía con los precios de hoy: 2.675,70 € en vez de 739,82 € en la prueba. Ahora suma lo que se cerró, y las partidas borradas van al final, en la raíz.
  - Un precio nuevo con descomposición costaba lo que sumaba la descomposición, no lo escrito (15 € en vez de 100 €), y con costes indirectos salía más caro. Ahora manda lo escrito, con una línea de ajuste si hace falta; sin precio, vale lo que sume.
  - Dos recursos con el mismo código y distinto precio: el segundo precio se perdía. Ahora se avisa.
  - En los acopios y en la descomposición del precio nuevo, el campo perdía el foco con cada letra. Los números se leen como en el resto del panel (`1.234,5`).
  - La marca de precio nuevo no salía en partidas de código repetido. Los motivos de rechazo salían como `badNumber`.
  - La previsión dibujaba todas las filas a la vez: ahora, solo las que se ven.
  - La barra de certificaciones ocupaba tres líneas y a 800 px se salía: hay botones que ahora son solo el icono.
  - **Conexiones hechas**: `earnedValue` llega a «Previsión final», también en la ventana propia, si la línea base está en la misma moneda. La ventana dice también lo que el BC3 de certificación no recoge.
  - **Límites**: los textos y unidades de una certificación cerrada son los de hoy: solo se congela el dinero. De una partida retirada queda el código, no el resumen. Los acopios no salen en el PDF ni en el Excel. Si dos pestañas cierran y añaden certificaciones a la vez, puede quedar una abierta por debajo de una cerrada: se arregla reabriendo la última.
- **2026-12-31 — G4 — `fec95eb`** — Bancos de precios BC3 en solo lectura junto al presupuesto. Nuevos archivos: `src/domain/cost/priceBank.ts` (preparación de copia de partida o capítulo completo con descomposición, recursos, porcentajes internos y textos; resolución de conflictos conservar/usar banco/renombrar y sinónimos `aliases`; avisos de moneda distinta, otros decimales `~K` y partidas sin precio; comparación de precios con vista previa exacta del PEM/Total; búsqueda acotada para bancos de decenas de MB), `src/infrastructure/cost/priceBankStorage.ts` (persistencia en IndexedDB propio `visor-gubimgal-price-banks` con límite blando de 25 MB y control de cuota), `src/ui/stores/priceBankStore.ts` (múltiples bancos abiertos a la vez sin cerrar el presupuesto, lectura en Worker vía `readBudgetInWorker`), `src/ui/components/cost/PriceBanksPanel.tsx` (+ `.module.css`, árbol virtualizado con `LazyRows`, detalle con texto largo y descomposición, copia por botón, teclado `Intro`/`Ctrl+Mayús+C` y arrastrar sobre capítulos destino, diálogo de conflictos con «Aplicar a todos» y pestaña «Comparar precios»). Textos en `costTools.banks` (`es`, `gl`, `en`). Botón `PriceBanksButton` en `BudgetToolViews.tsx`.
  - **Cambios mínimos en archivos de Claude**:
    - `src/domain/cost/editBudget.ts`: `InsertConflict` (`'keep' | 'rename' | 'replace'`) y `conflict` por clave en `insert`, para soportar «usar el del banco» y respuestas mixtas en un único paso de deshacer (con comprobación de ciclos y `followed()`, y actualización in-place si la partida ya está en el capítulo destino).
    - `src/ui/components/cost/BudgetPanel.tsx`: 2 líneas para montar `<PriceBanksButton compact store={props.store} read={now()} />` en la barra junto a `BudgetReportsButtons`.
  - **Arreglo extra en G3/B20**: `BudgetReportsButtons compact` en `CertificationsView` (`BudgetToolViews.tsx`) y `min-height: 140px` en `CertificationPanel.module.css` para que el área de filas mantenga ≥ 4 filas visibles (`rowsSeen: 4.93` en `B20`).
  - **Tests**: `t248-price-banks-test.mjs` (en `test:unit`, banco sintético inventado, copia en 1 paso + deshacer, conflictos y sinónimos, moneda/decimales/sin precio/porcentajes internos, comparación de precios + vista previa exacta del PEM, banco grande de 20.000 partidas y límite/cuota de sesión) y `test/e2e/budget-banks-check.mjs` (`banks` en `test/e2e/run.mjs`), pasando `typecheck`, todo `test:unit` (`t138`–`t248`) y en Chromium (`gpu`): `banks` (6/6), `budget` (25/25), `edit` (17/17), `reports` (6/6) y `closing` (6/6).
  - **Límites y sin probar**: los bancos abiertos se guardan en una base IndexedDB separada (`visor-gubimgal-price-banks`, tope blando de 25 MB en total) para no tocar `sessionDb.ts`; los bancos que superan ese límite o la cuota del navegador siguen funcionando en memoria durante la sesión con aviso explícito, pero no se restauran tras recargar. Si un banco y el presupuesto usan monedas distintas, nunca se convierte automáticamente: se muestra un aviso visible. Al copiar partidas desde otro presupuesto usado como banco, se descartan sus líneas de medición y GUID de la otra obra (cantidad inicial 1, salvo porcentajes que conservan su coeficiente). No se ha probado todavía con bancos comerciales reales de >30 MB ni en la aplicación de escritorio ni en la ventana desacoplada del presupuesto (sí usa `props.store.edit`, compatible con el puente de la ventana).
- **2026-12-31 — revisión de G4 — `c28765f`** — Errores encontrados y corregidos. Los siete primeros se reprodujeron antes con `t249-price-banks-review-test.mjs`; el resto, leyendo el código o en una captura.
  - Con costes indirectos en el presupuesto (6 %), una partida igual a la del banco salía como distinta, y «Actualizar precios» le quitaba esos costes. Ahora copiar, comparar y actualizar dan el mismo precio: el coste directo del banco con los indirectos de aquí. Si los porcentajes son distintos, el panel lo dice.
  - Si en el banco manda el precio escrito y en el presupuesto la descomposición, o al revés, la partida copiada cambiaba de precio (100 € pasaba a 90 €). Ahora se conserva, con línea de ajuste si hace falta.
  - «Conservar el nuestro» en una partida y «otro código» en un recurso suyo creaba una partida nueva. Además, los recursos del banco quedaban en el BC3 sin que nada los usara (también al pegar entre presupuestos).
  - Se preguntaba por códigos sin ninguna diferencia visible. Ya no se pregunta y queda el nuestro.
  - Se comparaban precios de unidades distintas (m2 con m3) y se marcaban para actualizar. Ahora se señalan y no se marcan. Con otra moneda tampoco se marca nada.
  - Un precio 0 del banco contaba como precio: actualizar dejaba la partida a 0.
  - Copiar algo que ya está igual en el capítulo creaba un duplicado con otro código.
  - El diálogo usaba colores que no existen: letra clara sobre fondo blanco. El tabulador salía del diálogo, las flechas dejaban la fila fuera de la vista y la comparación dibujaba todas las filas.
  - Los motivos de rechazo salían como `cycle`. Si el presupuesto cambia con la pregunta abierta, se vuelve a preguntar con lo que hay.
  - **Límites**: cada partida copiada entra con medición 1. Lo copiado de un banco sin precio entra a 0, con aviso. «Usar el del banco» cambia ese código en todo el presupuesto. Los bancos abiertos no se sincronizan entre pestañas: se ven al volver a abrir el panel tras recargar.
- **2026-12-31 — revisión de G2 — `89a0dd6`** — Errores encontrados y corregidos, reproducidos antes con `t250-rules-review-test.mjs` (los de pantalla, en capturas o leyendo el código).
  - «Actualizar» borraba toda partida con elementos que ninguna regla midiera, aunque siguieran en el modelo. Ahora solo toca las partidas de las reglas.
  - «Actualizar» abría otro archivo: se perdían el historial de deshacer, los enlaces con el plan y las certificaciones de lo que cambiaba de sitio. Ahora es un cambio más del mismo presupuesto (`ruleUpdate.ts`), en un paso, y la vista previa sale del resultado de verdad: antes no contaba los porcentajes (74,20 € de diferencia en la prueba).
  - Precios: con costes indirectos, 100 € escritos salían a 106 €, y una partida tomada del presupuesto abierto cambiaba de precio.
  - Dos reglas para una partida: el factor de la primera valía para todo y las cifras contaban elementos dos veces.
  - Un código igual al de un capítulo o de un material pisaba al otro. Un código con `%` hacía de la partida un porcentaje. Ahora reciben otro código.
  - «Planta 1» medía también la 10 y la 11. Si hay un nombre exacto, vale solo ese (también en tipo, material y valor). `IfcWall` incluye ahora `IfcWallStandardCase`.
  - Las líneas perdían su comentario y su orden. Una partida en dos capítulos se contaba dos veces. Una partida a la que se cambió el código se creaba de nuevo (ahora se reconoce por el texto y los elementos).
  - Si un elemento ya no se puede medir, se queda lo que tenía. Si falta por abrir algún archivo con el que se midió, no se quita nada suyo y se avisa, con una casilla para decir que es una versión anterior.
  - Pantalla: cada campo perdía el foco con cada letra; la barra del visor salía encima del diálogo; el tabulador se iba detrás; el diálogo no veía los cambios del presupuesto; cargar un JSON borraba las reglas sin vuelta atrás; se dibujaban todas las filas.
  - **Límites**: las reglas se guardan en el navegador (`localStorage`), no en el presupuesto, y con dos pestañas vale la última que se guarda. Al rehacer una medición mandan las reglas: lo escrito a mano en una línea con elemento se cambia por lo medido. Las líneas sin elemento se suman a las del modelo: una partida medida a mano y además con regla cuenta las dos, y se ve en la vista previa. Quitar el factor de una regla no quita el de la partida.
- **2026-12-31 — C3 — `e99086a`** — Todo unido y probado junto.
  - **Recorrido entero** (`budget-route-check`, `route`): presupuesto desde el modelo por reglas con `building-5d`, y desde tres BC3 reales (`guadix`, `vua1` y `corsam`, si están en `test/models/bc3`). Copiar de un banco, editar, deshacer y rehacer, ajustar, enlazar con el plan, certificar, cerrar, precio nuevo, previsión, PDF, Excel, guardar, volver a leer y recargar. En cada paso, el dinero guardado es el que sale al calcular todo de nuevo.
  - **Errores encontrados y corregidos**:
    - «Previsión final» redondeaba todas las mediciones a los decimales de la cabecera. En `guadix`, que escribe más, daba 329,31 de más sin que nada hubiera cambiado. Test en `t248`.
    - En «Bancos de precios», después de copiar, la lista «Capítulo destino» enseñaba la primera opción, y lo siguiente se copiaba en otro capítulo. Mismo arreglo en las listas de reglas, precio nuevo y tareas de una partida, que se dibujan igual.
  - **Ventana propia y pestañas**: BW17 (bancos, cerrar, precio nuevo y previsión desde la ventana, también a 800×600) y BT8 (cerrar y reabrir llegan a la otra pestaña).
  - **Excel de verdad**: los libros de prueba, con todas sus fórmulas recalculadas, dan las mismas cifras.
  - **Escritorio**: `desktop-check`, 11 de 11, con la aplicación compilada desde `e99086a`. Del 5D prueba (D9) abrir un BC3, compararlo con el modelo por el núcleo nativo, y guardar una certificación y las mediciones.
    - Se compiló con Rust `gnullvm`: con el Rust `gnu` de este equipo falla el enlazado (falta `libgcc`). Así, la aplicación necesita `WebView2Loader.dll` a su lado, y `scripts/desktop.mjs` no lo copia: se puso a mano.
    - No se ha hecho el instalador: falta NSIS en este equipo.
    - Dos pasadas seguidas fallan si el puerto 9555 sigue ocupado: hay que esperar un par de minutos.
  - **Sin probar**: otros programas de presupuestos; Adobe Reader; bancos comerciales de más de 30 MB; un lector de pantalla.
- **2026-12-31 — escritorio y avisos — `7a958e9`** — Lo decidió Nick al revisar C3.
  - **`desktop-check`**, 14 de 14, con tres pasos nuevos en la aplicación de verdad: informes en PDF y Excel guardados en disco (D10); ventana propia con banco, cierre, precio nuevo, informes y BC3 guardado (D11); presupuesto por reglas, actualizar y deshacer (D12).
  - **Vistas guardadas e incidencias BCF**: se avisa si el navegador no las puede guardar, como con el plan y el presupuesto, hasta que se guardan. Test: `t251`; navegador: S9 de `session-check`.
  - **Error encontrado y corregido** en «Bancos de precios»: al terminar de guardarse un banco en el navegador se borraban la búsqueda y la partida elegida, como si se hubiera cambiado de banco. Con uno grande pasan segundos. Test: G4-8 de `budget-banks-check`.
  - **Tests**: `cdp.mjs` ya no espera para siempre a una ventana cerrada. Las pruebas con límite de tiempo (`t210`, BE15) fallan con el equipo cargado: las tres pasadas de navegador, mejor de una en una.
  - **Límites**: los ajustes de los paneles (anchos, pestaña, idioma) siguen sin aviso. En el escritorio no se prueban a mano el diálogo de guardar (se sustituye por una carpeta) ni la edición celda a celda.
- **2026-12-31 — dos arreglos fuera del 5D — el de este cambio** — Los pidió Nick antes del PR.
  - **Conjuntos de selección y reglas de choques**: se avisa en su panel si el navegador no los puede guardar, hasta que se guardan. Sin almacenamiento, las reglas solo avisan si se han cambiado. Tests: `t251`; navegador: S10 de `session-check`.
  - **«Planos y DXF»**: al ocultar o mostrar la alineación, los PK y el paso escritos a mano volvían a su valor inicial. Ya no; al cambiar de alineación sí se ponen los de la nueva. Navegador: L2f de `l1-l2-check`, que antes fallaba.
