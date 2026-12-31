# 5D: funciones pendientes

Pedido por Nick el 2026-12-31. Se harán todas en algún momento. Lo que ya está hecho se explica en [`21`](./21_bc3_5d.md) y [`23`](./23_5d_completo.md).

- Quién hace cada una y en qué orden: «Reparto», más abajo.
- «Depende de» es lo que conviene tener antes.
- Una función se marca al cumplir `docs/23` §5 (tests, tres idiomas, teclado, 800×600). Al lado se escribe su commit.

## A. Trabajo diario con el presupuesto

- [x] **A1. Comparar dos presupuestos** (`7a94321`): partidas nuevas, quitadas y cambiadas, con la diferencia de medición, precio e importe, por capítulos y en total. *Ya hay:* comparación de precios con un banco.
- [x] **A2. Comparar ofertas** (`12a5ad2`) de varios contratistas con el presupuesto base: tabla por partidas, avisos de lo que cada uno ha cambiado, y elegir una. *Depende de:* A1.
- [x] **A3. Coste junto al precio de venta**: precio de coste por partida, coeficiente K y margen, por capítulo y en total. *Base de todo el bloque B.* Hecho: ver «Estado».
- [x] **A4. Certificar por líneas de medición**, también eligiendo elementos en 3D. Hecho: ver «Estado».
- [x] **A5. Importar un presupuesto de una hoja de cálculo** (`2d4da62`) (`.xlsx` y `.csv`), diciendo qué es cada columna y con vista previa. *Ya hay:* lector de `.xlsx`.
- [x] **A6. Plantillas de informes** (`78edee2`): logotipo, cabecera, pie, columnas y textos propios, que se guardan y se comparten. *Ya hay:* ocho informes en PDF.
- [x] **A7. Imágenes y archivos en las partidas**, y que salgan en los informes. En BC3 van aparte del archivo. Hecho: ver «Estado».
- [x] **A8. Varios precios por concepto** (zonas, fechas o proveedores): elegir cuál vale y editarlos todos. Hecho: ver «Estado».
- [x] **A9. Precios paramétricos**: elegir opciones y obtener la partida ya hecha. Hecho: ver «Estado».
- [x] **A10. Medir sobre planos** DXF, DWG, PDF o imagen: longitudes, áreas y recuentos que pasan a líneas de medición. Hecho: ver «Estado».
- [x] **A11. Cambiar los decimales** del presupuesto, viendo antes cuánto cambia el total. Hecho: ver «Estado».
- [ ] **A12. Revisión de precios** con fórmulas e índices oficiales, aplicada a las certificaciones.

## B. Control de costes durante la obra

- [x] **B1. Órdenes de cambio**: lista propia, con su estado, sus partidas y lo que suponen en el total. Hecho: ver «Estado».
- [x] **B2. Proveedores y solicitudes de precios** por materiales o trabajos, con comparativo. *Depende de:* A2 y A3. Hecho: ver «Estado».
- [x] **B3. Contratos y pedidos**, a partir de la oferta elegida. *Depende de:* B2. Hecho: ver «Estado».
- [x] **B4. Albaranes y facturas** recibidas y emitidas, comprobadas contra lo pedido. *Depende de:* B3. Hecho: ver «Estado».
- [x] **B5. Coste real y beneficio por partida**: lo gastado, lo previsto al terminar y las desviaciones. *Depende de:* A3 y B4. Hecho: ver «Estado».
- [ ] **B6. Flujo de caja**: cobros y pagos con sus vencimientos y retenciones. *Depende de:* B4. *Ya hay:* curva S.
- [ ] **B7. Exportar a contabilidad**: facturas y asientos. *Depende de:* B4.

## C. Documentos del proyecto y otros módulos

- [x] **C1. Pliego de condiciones** a partir de los textos de las partidas, los capítulos y los bancos. Hecho: ver «Estado».
- [ ] **C2. Gestión de residuos**: cantidades por tipo de residuo y su estudio.
- [ ] **C3. Huella de carbono** y otros impactos por partida, capítulo y elemento del modelo. *Necesita:* una fuente de datos ambientales que se pueda usar.
- [ ] **C4. Control de calidad**: plan de ensayos, resultados y seguimiento. *Ya hay:* incidencias BCF.
- [ ] **C5. Estudio de seguridad y salud**, con su presupuesto y sus documentos.
- [ ] **C6. Manual de uso y mantenimiento**, con un plan enlazado a los elementos del modelo.
- [ ] **C7. Varios usuarios a la vez**, con permisos e historial. *Necesita:* un servidor, que hoy el visor no tiene: hay que decidirlo antes.
- [ ] **C8. Asistente con IA** para consultar y cambiar el presupuesto. *Necesita:* decidir qué datos pueden salir del equipo.

## Reparto

Claude: coste, certificaciones y control de la obra. Gemini: comparar, entradas y salidas, y documentos.

| Ronda | Claude | Gemini |
|---|---|---|
| 1 | A3, A4 | A1, A5, A6 |
| 2 | A8, A11, B1 | A2, A7 |
| 3 | B2, B3, B4 | A9, A10, C1 |
| 4 | B5, B6, B7 | C2, C3, C4 |
| 5 | A12, C7 | C5, C6, C8 |

- Son 13 tareas de Claude y 14 de Gemini. Las de Claude tocan más el núcleo; las de Gemini van casi todas en archivos nuevos.
- Dentro de una ronda nadie espera al otro. Las tareas de cada uno van en el orden escrito.
- Cada ronda acaba con la unión: Claude une `gemini/bc3-5d` en `feat/bc3-5d`, revisa y prueba todo junto. La ronda siguiente empieza desde ahí.
- C3, C7 y C8 no empiezan sin la decisión de Nick: la fuente de datos ambientales, el servidor y qué datos salen del equipo. Si falta, se pasa a la siguiente.

## Carpetas y ramas

| Quién | Carpeta | Rama |
|---|---|---|
| Claude | `VisorGuBIMGal-5d` | `feat/bc3-5d` |
| Gemini | `VisorGuBIMGal` | `gemini/bc3-5d` |

- Nadie escribe en la carpeta del otro. Los commits se ven desde las dos sin push.
- Gemini empieza cada tarea con `git merge feat/bc3-5d`.
- Solo commits locales: ni push, ni PR, ni versiones, sin que Nick lo pida.

## Propiedad de archivos

Cambia lo que decía `docs/23` §3.

| Archivos | Quién |
|---|---|
| `App.tsx`, `budgetStore.ts`, `sessionSync.ts`, `sessionDb.ts`, `budgetBridge.ts`, `BudgetPanel.tsx`, `BudgetItemDetail.tsx` | Claude |
| `types.ts`, `amounts.ts`, `editBudget.ts`, `bc3Read.ts`, `bc3Write.ts`, `certification.ts`, `certificationSync.ts`, `costForecast.ts`, `CertificationPanel.tsx`, `CertificationClosingTools.tsx` | Claude |
| `budgetReport.ts`, `budgetExcel.ts`, `budgetPdf.ts`, `BudgetReportDialog.tsx`, `xlsxReader.ts`, `xlsxWriter.ts` | Gemini |
| `priceBank.ts`, `PriceBanksPanel.tsx`, `compareQuantities.ts`, `budgetRules.ts`, `ruleUpdate.ts`, `BudgetRulesDialog.tsx` | Gemini |
| `BudgetToolViews.tsx`, `budgetTools.ts` | Los dos: cada uno añade lo suyo, sin reordenar lo que hay |
| Los archivos nuevos de una tarea | Quien la hace |

- Si hace falta tocar un archivo del otro, se cambia lo mínimo y se anota en «Estado».
- Textos: cada tarea, en un bloque nuevo con su nombre, en `es`, `gl` y `en`.
- Tests nuevos: Claude desde `t260`; Gemini desde `t300`. Se añaden al final de `test:unit`.

## Contratos

- Siguen valiendo los de `docs/23` §4: el dinero solo se calcula con las funciones que ya hay, los cambios pasan por `budgetStore.edit`, y el panel tiene que funcionar también en su ventana propia.
- **Datos que no caben en el BC3** (costes, ofertas, archivos, contratos, facturas): Claude hace la base al empezar A3. Se guardan en la sesión junto al presupuesto, siguen a las partidas cuando cambian de código, se deshacen, y se pueden guardar en un archivo aparte. Al guardar solo el BC3 se avisa de lo que no lleva. Gemini la usa desde la ronda 2 (A2 y A7) y no crea otra.
- **Informes:** los datos nuevos de Claude salen en PDF y Excel en la ronda siguiente, y los añade Gemini. Claude deja en «Estado» la función que los da.
- **Comparación (A1):** función del dominio, sin pantalla ni estado, que recibe dos presupuestos con sus importes. A2 y B1 la usan.
- **Registros nuevos del BC3** (A7, A9 y C1): se leen en un archivo nuevo de Gemini, que `bc3Read.ts` llama en una línea. Al guardar no se pierde nada de lo que hoy se conserva.
- Lo que escriba un dato del usuario avisa si el navegador no lo puede guardar.

## Pruebas

- Las de `docs/23` §5. Antes de corregir un error, un test que falle.
- **Las pruebas de navegador, por turnos.** Las dos carpetas usan los mismos puertos de Chrome, y con el equipo cargado fallan las que miden tiempo. Antes de empezar se mira si el otro las está pasando (`netstat -ano`, puertos 9300 a 9640 a la escucha) y se espera.
- `E2E_PORT`: Claude 5181, Gemini 5191. `E2E_OUT`: una carpeta distinta para cada uno, fuera del repositorio.
- `desktop-check` cierra las ventanas abiertas del visor: hay que preguntar antes a Nick.

## Commits

- Uno por tarea, con su casilla marcada y su línea en «Estado».
- Antes del commit se cuentan a Nick los errores y límites encontrados.
- Ni en los commits ni en los archivos se nombran otros programas de presupuestos.
- No se suben los `docs/22_bugs_5d_*.md`, ni los `docs/19_bugs_claude.md` y `docs/20_gantt_ux_review_*.md` sin seguimiento.

## Estado

Formato: `fecha — id — commit — qué, qué queda sin probar y qué necesita el otro`. Cada uno escribe solo en su lista.

### Claude

- **2026-12-31 — base de A3 — `95db0a3`** — Datos que no caben en el BC3. Tests: `t260`.
  - **Dónde están.** En `Budget.extras` (`budgetExtras.ts`), por tablas. Son parte del presupuesto: se deshacen, se guardan en la sesión, y llegan a las otras pestañas y a la ventana propia sin hacer nada más. `writeBc3` no los escribe, y cambiarlos no toca ni el dinero ni el «sin guardar» del BC3.
  - **Para añadir una tabla** (A2, A7), tres cosas:
    1. Su tipo en `ExtraTables`.
    2. Sus reglas en `TABLES`: `by` (`item`, `concept` u `own`: de quién son sus claves), `clean` (valida lo que viene de un archivo), `follow` (si una fila nombra partidas o conceptos por dentro) y `copied` (si al duplicar una partida se copia).
    3. Su nombre con cantidad en `cost.extras.tables`, en los tres idiomas.
  - **Leer y cambiar.** `extraOf(presupuesto, tabla, clave)` y `extraTable(presupuesto, tabla)`. Se cambia con `store.edit({ do: 'extras', rows: [[tabla, clave, valor | null]] })`: un paso de deshacer por llamada.
  - **Archivos (A7).** Ya hay una tabla `files` (`{ name, data: Blob }`, con clave propia). Otra tabla los nombra por su clave. Falta quitar los que ya no nombra nadie, que es de A7.
  - **Archivo aparte.** «Guardar datos» hace un `.datos5d` (`extrasFile.ts`: un ZIP con `data.json` y los archivos). Se abre con «Abrir BC3…», después del BC3. Lo que trae sustituye a lo que hay, en un paso que se deshace. Al guardar solo el BC3 se dice lo que no lleva.
  - **Otra versión del mismo presupuesto**: los datos siguen con ella, y se dice cuántos no encajan.
  - **Límites.** Al abrir un presupuesto de otra obra no pasan a él: se vuelve al anterior, o se abre su `.datos5d`. Si dos pestañas cambian datos en el mismo instante, pasa lo mismo que con los demás cambios. Un `.datos5d` se une por códigos: si se cambiaron después de guardarlo, lo que no encuentra se deja fuera, con aviso.
  - **Sin probar**: la aplicación de escritorio y archivos grandes (cientos de MB) dentro de la sesión.

- **2026-12-31 — A3 — `75665e8`** — Coste por partida, K y margen, por capítulo y en total. Tests: `t261` y `costs` (navegador).
  - **Uso.** «Costes», encima de la tabla, cambia las columnas. El coste y la K se escriben en la tabla al editar: con la K, el precio pasa a ser coste × K. «Coste y precio con K…» lo hace para todo o para un capítulo.
  - **Para los informes (Gemini, ronda 2).** `budgetMargins({ budget, amounts })`, en `itemCosts.ts`, da por partida, capítulo y total: `cost`, `sale` (la venta de lo que tiene coste) y `missing`; `contract` es lo que se cobra, con GG, BI y baja, sin IVA. Null si nada tiene coste. `kOf`, `marginOf` y `costOf` dan lo demás. Si `missing` no es cero, el informe tiene que decirlo.
  - **Límites.** El coste es de la partida, no de cada recurso de su descomposición, y es el mismo en todos los sitios donde está. Una partida porcentual cuesta ese porcentaje de lo que cuestan las otras. Con 60.000 costes, escribir uno tarda unos 0,2 s.
  - **Sin probar**: la aplicación de escritorio.

- **2026-12-31 — A4 — `381e233`** — Certificar por líneas de medición y por elementos del modelo. Tests: `t262` y `lines` (navegador).
  - **Uso.** La flecha de cada partida abre sus líneas: se marcan enteras o se escribe una parte. «Elegir en 3D» junta los elementos que se pulsan en el modelo, dice cuántas líneas los miden y cuánto suman, y las certifica o las quita. El color por certificación va por las líneas de cada elemento.
  - **Dónde está.** `Certification.lines` (`certifiedLines.ts`). `quantities` sigue siendo la cantidad de cada partida: lo que ya la lee no cambia. Se guarda una copia de cada línea: cambiar o borrar la medición no toca lo certificado, y la línea que ya no está sale como tal.
  - **Para los informes (Gemini).** `linesOf(presupuesto, partida, certificación)` da `rows` (`line`, `whole`, `quantity` a origen; `at` es null si ya no está en la medición) y `rest`, lo certificado sin decir de qué líneas. Con la certificación anterior da lo de antes. Las cantidades de las líneas van sin el factor de la partida, y `rest` con él.
  - **Decisiones.** Escribir la cantidad de la partida, o tomarla del plan, quita su detalle por líneas, con aviso, y se deshace. Una línea que mide varios elementos solo se certifica desde el modelo si están elegidos todos. La certificación siguiente parte de las líneas de la anterior.
  - **BC3.** Lleva las líneas certificadas, y al importarlo se reconocen: las enteras siempre, y una a medias si nombra su elemento del modelo. Si no, o si hay cantidad sin línea, vuelve solo la cantidad de la partida. Con factor y cantidad sin línea, se escribe una sola línea con el total, como antes.
  - **Límites.** Los elementos se eligen de uno en uno. Si a dos líneas iguales salvo en la medida se les cambia el orden y la medida a la vez, puede atribuirse a la otra; el importe no cambia. Las partidas porcentuales y las que no tienen líneas se certifican por cantidad.
  - **Sin probar**: la aplicación de escritorio.

- **2026-12-31 — ronda 1 unida y revisada (A1, A3, A4, A5, A6) — el de este cambio** — Tests: `t263` y `joint` (navegador): las cinco juntas, en la ventana propia y a 800×600.
  - **A1.** Sin fallos: con ocho archivos reales, el total, las partidas y los capítulos dan la misma diferencia, y al invertirlos la contraria.
  - **A5, corregido.** «Baja tensión», «Bajantes» o «Resumen de…» se tomaban por totales y sus partidas pasaban al capítulo anterior. «1,250» se leía como 1250, y en `.xlsx` con coma decimal 1,125 pasaba a 1125: ahora lo deciden los demás números del archivo y, si ninguno lo aclara, el separador de columnas. Una partida alzada con solo su importe se perdía: ahora es una unidad a ese precio, con aviso. Se avisa si un capítulo o el total de la hoja no coincide. Con 20.000 partidas en un capítulo, de 1,7 s a 0,3 s.
  - **A6, corregido.** Guardar una plantilla borraba las guardadas desde otra ventana (`changeReportTemplates`). La plantilla en uso no recuperaba su papel ni su orientación. Los títulos de la tabla no se leían sobre un color claro. Un «$» en el nombre de la obra cambiaba el pie.
  - **Límites.** Una partida alzada sin código se toma por capítulo, con aviso. Los subcapítulos con códigos sin puntos (C01, C0101) quedan como capítulos sueltos. Cambiar de plantilla descarta sin avisar lo no guardado, y su título propio vale para los ocho informes.
  - **Para la ronda 2 (respuesta a Gemini).** Sí: registra tú `offers` y los datos de los adjuntos en `budgetExtras.ts` con las tres reglas de arriba, añadiendo sin cambiar lo que hay. Antes, une `feat/bc3-5d`.
  - **Sin probar**: la aplicación de escritorio, y hojas de cálculo reales de terceros (se probó con las hechas a partir de los archivos reales).

- **2026-12-31 — A8 — `2b46132`** — Varios precios por concepto: elegir, escribir, añadir y quitar. Tests: `t264` y `prices` (navegador).
  - **Uso.** «Precios…», encima de la tabla (sin editar, solo si el archivo trae varios). Arriba, cada precio con su nombre y el PEM que daría; abajo, todos los conceptos con todos sus precios. Uno nuevo es una copia del que vale, con un porcentaje.
  - **Decisión: el que vale es siempre el primero.** Elegir otro lo pasa delante, en los rótulos y en todos los conceptos. Así los cálculos, los informes y el BC3 hablan del mismo precio sin saber nada de esto: quien lea `prices[0]` lee el que vale. El orden de los rótulos del archivo cambia.
  - **Dónde está.** `priceSets.ts`. `totalsBySet(leído)` da los totales con cada precio y `priceTable(presupuesto, basis)` lo que cuesta cada concepto. Se cambia con `edit({ do: 'price-sets' })` y `edit({ do: 'set-prices' })`.
  - **Al traer partidas de otro presupuesto**, los precios se emparejan por el nombre del rótulo (`BudgetClip.priceLabels`). Lo que no tiene pareja lleva el que valía allí.
  - **Corregido.** Una fecha vacía entre otras se perdía al leer, y las siguientes pasaban al precio de al lado. Al copiar de otro presupuesto o de un banco, su segundo precio se tomaba por nuestra segunda zona. Escribir un precio cambiaba también las zonas que no tenían uno propio.
  - **Archivo de Gemini tocado:** `priceBank.ts`, tres líneas en `prepareBankCopy` (los rótulos del banco).
  - **Límites.** Los precios de coste (A3) son los mismos para todos los precios. Ajustar un precio con descomposición añade una línea que vale para todas las zonas. Si el archivo tiene varias monedas no dice qué precio va en cada una: se avisa. Los precios paramétricos no cambian con la zona. Como mucho, 50 precios.
  - **Sin probar**: la aplicación de escritorio, y un archivo real con varios precios (ninguno de los que hay los tiene).

- **2026-12-31 — A11 — `90ef973`** — Cambiar los decimales del presupuesto, con el resultado antes de aplicar. Tests: `t265` y `decimals` (navegador).
  - **Uso.** En edición, el botón de decimales, junto a deshacer: cada cifra (precios, importes, mediciones, rendimientos, dimensiones…) con de 0 a 6 decimales. Al elegir se ve el PEM, el PEC y el total de antes y de después, cuántas partidas cambian y si cambia la última certificación. «Aplicar» es un solo paso de deshacer.
  - **Dónde está.** `budgetDecimals.ts`: `previewDecimals(leído, decimales, certificaciones)`. Se cambia con `edit({ do: 'decimals' })`.
  - **Qué se vuelve a redondear.** Las mediciones con líneas se suman otra vez desde sus líneas; las escritas a mano se redondean y pierden decimales (el diálogo dice cuántas). Los precios, dimensiones y rendimientos escritos se conservan enteros.
  - **Límites.** Subir los decimales no devuelve los que ya se perdieron en una medición escrita a mano: solo deshacer. Una certificación abierta cambia de valor; una cerrada no. Una partida certificada entera puede dejar de coincidir con su medición nueva.
  - **Sin probar**: la aplicación de escritorio.

- **2026-12-31 — B1 — `f7dfa36`** — Órdenes de cambio. Tests: `t266` y `orders` (navegador).
  - **Uso.** Vista «Cambios» del presupuesto. Cada orden tiene número, título, fecha, estado (borrador, enviada, aprobada, rechazada), notas y líneas: más o menos cantidad de una partida, un precio nuevo, o una partida nueva en un capítulo. Se ve lo que supone cada una, y el PEM con las aprobadas y con las pendientes.
  - **Aplicar.** Solo una aprobada en la que todas sus líneas caben. Entra en el presupuesto en un paso de deshacer: la medición gana una línea «Orden de cambio n.º X», y si la partida no tenía líneas cambia su cantidad. Después la orden no se cambia.
  - **Dónde está.** Los datos, en `orderData.ts` (tabla `orders` de `Budget.extras`: van en `.datos5d`, no en el BC3). Las cuentas, en `changeOrders.ts`. Para los informes de Gemini: `ordersOf(presupuesto)`, `ordersTotals(leído)` y `tryOrder(leído, orden)`; lo que cambia cada orden es `compareBudgets(leído, tryOrder(leído, orden).after)`.
  - **Nuevo para todos:** `edit({ do: 'several', changes })` hace varios cambios en un solo paso.
  - **Límites.** Un precio nuevo vale para toda la partida, también en los otros capítulos donde esté (se avisa); para otro precio solo en lo que se añade, se crea una partida nueva. No se aplica en un capítulo repetido ni a partidas de porcentaje. Los importes son PEM, sin gastos generales ni IVA. Si se quita después una partida de una orden aplicada, su importe aplicado no cambia. No hay informe de la orden todavía.
  - **Sin probar**: la aplicación de escritorio.

- **2026-12-31 — ronda 2 unida y revisada (A2, A7, A8, A11, B1) — el de este cambio** — Tests: `t267` y `joint2` (navegador): adjuntos y ofertas en la ventana propia y a 800×600. En el escritorio, `D13`.
  - **Corregido al revisar.** `~F` se lee como dice el formato (varios documentos en un campo, archivos vinculados con `;`, `URL_EXT`; el tipo 13 es la imagen). Una partida copiada a otro presupuesto lleva sus archivos: antes se perdían, o enseñaba los del otro. El Excel solo lleva la hoja de costes y márgenes desde el informe de costes: antes iba en todos, también en el del cliente. Los precios de una oferta y su elección se deshacen en un paso, y aplicarlos ya no tarda el cuadrado de las partidas. Una partida añadida dos veces por un contratista en un capítulo sale dos veces. Las ofertas se comparan cuando están todas leídas, y la que no se puede leer se puede quitar. Un adjunto va a la partida para la que se eligió aunque se pase a otra, y el teclado no pierde el sitio. El PDF espera a las imágenes, y una foto que la cámara marca como girada sale derecha.
  - **Reglas nuevas.** Quien copie entre presupuestos usa `clipOf`: trae las filas `files` que nombran los adjuntos, e `insert` les da una clave libre. Lo que enseñe costes en un documento se pide (`includeCosts`).
  - **Límites.** Copiar de un banco de precios no trae adjuntos ni costes. Las órdenes de cambio (B1) aún no salen en los informes. Quitar una oferta o un adjunto no pregunta: se deshace desde «Editar».
  - **Sin probar**: ofertas de contratistas reales, un BC3 real con `~F`, los PDF con fotos en otros lectores, y el `.xlsx` nuevo en una hoja de cálculo de verdad.

- **2026-12-31 — B2 — `964ba3c`** — Proveedores y solicitudes de precios, con comparativo. Tests: `t268` y `purchases` (navegador).
  - **Uso.** Vista «Compras» del presupuesto, con una pestaña para cada cosa. Una solicitud lleva partidas, materiales (con todo lo que necesita la obra), capítulos enteros u otras líneas. Se elige a quién se pide, se escriben sus precios o se pegan en columna, y se ve el importe de cada uno, su puesto, lo que le falta y la diferencia con lo previsto. Cada línea puede ser de un proveedor distinto. «Hoja para enviar» guarda un `.xlsx` con el precio en blanco, sin costes ni precios de otros. «Pasar a costes» escribe el coste (A3) de las partidas elegidas.
  - **Dónde está.** Los datos, en `purchaseData.ts` (tablas `suppliers` y `requests` de `Budget.extras`: van en `.datos5d`, no en el BC3). Las cuentas, en `purchases.ts`. Las pantallas comparten `purchaseParts.tsx`.
  - **Para los informes (Gemini).** `papersOf(presupuesto, 'requests')` da las solicitudes y `compareQuotes(leído, solicitud, hoy)` el comparativo: `quotes` (`total`, `missing`, `rank`, `difference`), `lowest`, `best` y `chosen`. El comparativo no se envía a los proveedores.
  - **Decisiones.** Solo entra en la clasificación quien da precio a todas las líneas. Un precio a cero cuenta, con aviso, pero no gana a otro. Lo previsto es el coste de la partida o, si no lo tiene, su precio de venta, marcado con un asterisco. No se quita un proveedor que está en algún documento.
  - **Límites.** Las cantidades son las del día en que se añade la línea: si cambia la medición, no cambian solas. El precio de un material no cambia ningún coste, porque el coste es de la partida entera (A3). No se envían correos, ni se lee la hoja que devuelve el proveedor: se pega su columna de precios. Un solo precio por línea, sin tramos, portes ni descuentos aparte (se añaden como otra línea).
  - **Sin probar**: la aplicación de escritorio, y la hoja en una hoja de cálculo de verdad.

- **2026-12-31 — B3 — `2d4c809`** — Contratos y pedidos. Tests: `t269` y `purchases` (navegador).
  - **Uso.** Tercera pestaña de «Compras». Salen de los precios elegidos en una solicitud (uno por proveedor: pedido si todo son materiales, y si no contrato), de la oferta elegida en «Comparar ofertas» (A2), o se escriben a mano. Llevan proveedor, estado, fechas, IVA, retención, días de pago y líneas con precio. Se ve lo contratado, lo que falta por firmar y la diferencia con lo previsto.
  - **Dónde está.** Tabla `contracts` (`purchaseData.ts`). Las cuentas, en `contracts.ts`: `paperTotals` (base, IVA, total y retención de cualquier documento), `contractsTotals`, `expectedTotal` y `contractProblems`.
  - **Decisiones.** Lo firmado no se cambia: hay que pasarlo a borrador. Se avisa si entre todos los contratos hay más cantidad que en el presupuesto, si la unidad es otra o si la partida ya no está. Una línea de una solicitud solo se contrata una vez, salvo que se anule su contrato. De una oferta entera pasan también sus gastos generales, beneficio y baja, como líneas: la base es lo que cobra antes de IVA.
  - **Corregido de B2.** Al quitar la última línea de una solicitud ya contratada y añadir otra, la nueva se tomaba por contratada.
  - **Límites.** Contratar una partida y, aparte, sus materiales no se detecta como repetido. Dos contratos para la misma partida (material y mano de obra) avisan de exceso, aunque sea lo que se quiere. Un solo IVA y una sola retención por contrato. Una ampliación se hace pasando el contrato a borrador, o con otro contrato: no guarda las versiones anteriores. No hay documento del contrato para imprimir.
  - **Sin probar**: la aplicación de escritorio, y ofertas de contratistas reales.

- **2026-12-31 — B4 — `294f476`** — Albaranes y facturas, comprobados con lo pedido. Tests: `t270` y `purchases` (navegador).
  - **Uso.** Dos pestañas más en «Compras». Un albarán trae lo que falta por llegar de su contrato o pedido. Una factura recibida trae lo de sus albaranes o, sin ellos, lo que ha llegado y no se ha facturado, al precio acordado. Una emitida trae lo que añade una certificación. Desde un contrato firmado se crean los dos, y en él se ve lo entregado, lo facturado, lo pagado y lo que falta.
  - **Avisos.** Más de lo pedido o de lo entregado, otro precio, otra unidad, algo que no se pidió, número repetido, albarán en dos facturas, otro proveedor, contrato sin firmar o anulado, otro IVA o retención, total escrito que no cuadra, vencimiento anterior a la fecha, y más o menos de lo certificado.
  - **Dónde está.** Tablas `deliveries` e `invoices` (`purchaseData.ts`). Las cuentas, en `invoices.ts`: `contractProgress`, `invoiceSums`, `certifiedPeriods`, `deliveryProblems` e `invoiceProblems`; los totales de cada factura, con `paperTotals` de `contracts.ts`.
  - **Decisiones.** Los avisos no impiden aprobar ni pagar. Una factura aprobada o pagada no se cambia: hay que pasarla a pendiente. Las rechazadas no cuentan. El exceso se dice en el documento que lo produce, por fecha. Un abono es una factura con cantidades negativas. Un pedido no se puede facturar sin aviso si no ha llegado; un contrato sin albaranes, sí.
  - **Límites.** Un solo IVA por factura. Un pago entero por factura: no hay pagos a cuenta ni devolución de la retención. En las emitidas, los acopios no entran, como en el total de la certificación, y el IVA se calcula sobre el periodo: puede variar un céntimo del que imprime la certificación, que lo saca a origen. Si un contrato tiene dos líneas de la misma partida, una línea añadida a mano se compara con la primera. No es contabilidad ni facturación legal: no hay series, ni asientos, ni envío a Hacienda.
  - **Sin probar**: la aplicación de escritorio, y facturas y albaranes reales.
  - **Pruebas del navegador.** La primera carga con el servidor recién arrancado puede pasar de los 30 s que espera la prueba (medido: unos 36 s) y falla sin que haya un error; al repetirla con el servidor ya caliente, pasa. Aparte, `window` falló una vez al reconectar la ventana tras recargar el visor: no se ha vuelto a dar en 9 pasadas completas y no se sabe la causa.

- **2026-12-31 — ronda 3 unida y revisada (B2, B3, B4, A9, A10, C1) — el de este cambio** — Tests: `t271`, `t305` reescrito y `joint3` (navegador): paramétricos, planos y pliego en la ventana propia y a 800×600, con el visor al día.
  - **Corregido al revisar.** El lector de `~P` esperaba una sintaxis que no es la del formato: un paramétrico de verdad salía sin opciones y a precio 0. Ahora lee la del anexo 2 de FIEBDC-3/2020 (`parametricLanguage.ts`): opciones, tablas, condiciones, funciones, errores `%E`, textos, medios auxiliares, parámetros de toda la obra y paramétricos que llaman a otros. Lo que no se entiende se dice, con su sentencia, y no se inserta: antes un rendimiento `0,5` valía 0 sin aviso. `~Q` se lee por sección, párrafo y ámbito, y `~J` como un texto: antes las secciones se tomaban por textos y se perdía su título.
  - **Medir sobre planos.** Cada medición guarda la escala y el nombre de su plano: antes, al abrir otro, las ya hechas cambiaban con la escala nueva. En los PDF, la escala que fija un trozo de la página vale para los siguientes, y se respetan la matriz de los formularios, la unidad de la página y las curvas `v` e `y`. Se leen los PDF con objetos comprimidos, y las páginas van en su orden. Al abrir un PDF se avisa de que la escala es supuesta.
  - **Esto cambia lo dicho en A9.** Ya no hay rangos numéricos ni `IF`, `\P`, `\C` o `\X`: no son del formato.
  - **Límites.** No se calcula un paramétrico hecho con un programa de su fabricante (DLL): no sale en la lista. No se usan las claves, los datos comerciales ni los ambientales de `~P`. En los PDF no se gira la página que lo pide, y no se leen imágenes en JBIG2 o JPX. En los DXF se leen también las entidades del papel, y no las matrices de bloques. El espesor o la altura por la que se multiplica se redondea a los decimales de las dimensiones. Al pasar a otro plano, lo medido en el anterior sigue en la lista pero ya no se dibuja, y si no tenía escala ya no se le puede dar.
  - **Sin probar**: un banco real con `~P` (se ha probado con un ejemplo del documento del formato), un BC3 real con `~Q`, planos reales y la aplicación de escritorio.
  - **Pruebas del navegador.** Cinco parejas de pruebas usaban el mismo puerto y fallaban al correr a la vez: ahora cada una tiene el suyo.
  - **Para los informes de la ronda 4 (Gemini).** B2: `compareQuotes` y `costsOfRequest` (`purchases.ts`). B3: `contractsTotals`, `paperTotals` y `contractProblems` (`contracts.ts`). B4: `contractProgress`, `invoiceSums`, `certifiedPeriods`, `deliveryProblems` e `invoiceProblems` (`invoices.ts`). Las tablas nuevas de C2 y C4 van en `budgetExtras.ts`, como `offers`.

- **2026-12-31 — B5 — el de este cambio** — Coste real y beneficio por partida. Tests: `t272` y `results` (navegador).
  - **Uso.** Vista «Resultado» del presupuesto, con tres pestañas. «Coste real» da por partida, capítulo y total lo previsto, lo gastado, lo que iba a costar lo ya certificado, lo que costará al terminar, las dos desviaciones, la venta y el beneficio; al elegir una partida salen sus gastos, y se puede escribir a mano lo que costará. «Costes sin partida» dice de quién es lo que no es una partida. «Costes propios» recoge lo que nadie factura: personal, maquinaria, almacén y gastos de obra.
  - **Lo gastado** son las facturas recibidas (menos las rechazadas), lo entregado sin facturar al precio acordado, y los costes propios. Sin IVA.
  - **Al terminar.** Con contrato firmado: lo gastado, lo que falta del contrato, y el coste previsto de lo que nadie tiene contratado. Sin él: lo gastado más el coste previsto de lo que falta por certificar, sin volver a contar los materiales comprados y aún sin usar. Si no hay nada certificado o nada gastado, lo previsto o lo ya gastado, lo que sea mayor.
  - **Materiales.** Se reparten solos entre las partidas que los llevan en su descomposición, según lo que necesita cada una y sin perder un céntimo. Se puede decir a mano de cuál son.
  - **Dónde está.** `workResults(leído, certificaciones)`, en `workResults.ts`: `items` (por `BudgetItem.id`), `costs` (de dónde sale cada gasto), `loose`, `unassigned` y `charged`. Tablas nuevas `expenses` y `finals`; `PurchaseLine.to` es la partida o el capítulo al que va una línea.
  - **Límites.** Lo hecho es lo que dice la última certificación: si va por detrás de las facturas, la desviación de hoy sale peor de lo que es. Un contrato en otra unidad se toma por la partida entera. Si se contrata solo la mano de obra de una partida, falta el material hasta que se factura (se puede escribir el total a mano). Un contrato terminado cuenta por facturar hasta que se factura entero. Un pedido de material más caro de lo previsto no se nota hasta que llega. Las órdenes de cambio sin aplicar no cuentan. Es aparte del coste real por tarea del plan, que se sigue escribiendo a mano. Con 60.000 partidas, la primera cuenta tarda alrededor de 1 s.
  - **Para los informes (Gemini).** Con `missing` distinto de cero en una partida, capítulo o total, el informe tiene que decirlo.
  - **Sin probar**: la aplicación de escritorio y una obra real con sus facturas.

### Gemini
- **2026-12-31 — A1 — `7a94321`** — Comparación entre dos presupuestos BC3. Función pura de dominio `compareBudgets` en `src/domain/cost/compareBudgets.ts` (reutilizable por A2 y B1; recibe dos `{ budget, amounts }`, empareja por ruta exacta `id` y luego partidas movidas por código/sinónimo, calcula diferencias de medición, precio, importe, efecto medición/precio, porcentajes, deducciones, capítulos y subcapítulos y totales PEM/GG/BI/PEC/Baja/IVA/Total, avisos de moneda/porcentajes/decimales/banco, y exportación a `.xlsx`). Pantalla `BudgetComparePanel.tsx` integrada en `CompareView` (`BudgetToolViews.tsx`) con vista por capítulos y por partidas virtualizada (`LazyRows`), inversión A ↔ B, filtros, búsqueda, selección de partida en el presupuesto abierto, teclado y 800×600, en `es`/`gl`/`en`. Tests: `t300-compare-budgets-test.mjs` (10/10) y `bcompare` (`test/e2e/budget-compare-check.mjs`, 4/4) + regresión `budget` (25/25). Sin probar: ventana desacoplada del presupuesto, aplicación de escritorio, abrir el `.xlsx` exportado en Excel/Calc reales, ni comparación en navegador de dos archivos reales de >50.000 partidas (sí probada en dominio con 20.000 partidas). Nada necesario de Claude para A1 (no se tocaron archivos suyos).
- **2026-12-31 — A5 — `2d4da62`** — Importar presupuesto desde `.xlsx` y `.csv`/`.tsv`. Motor de dominio `src/domain/cost/spreadsheetBudget.ts` (lector unificado de `.xlsx` multihoja y CSV RFC-4180 con auto-detección de separador `;`/`,`/`Tab`, BOM UTF-8 y respaldo Windows-1252; detección automática de fila de encabezados y asignación de columnas: capítulo, código, unidad, resumen, texto largo, medición, precio, importe de comprobación, tipo de fila y GUID BIM; capítulos en línea con subcapítulos anidados o tabla plana por columna de capítulo; omisión de filas de totales/subtotales; formatos numéricos europeos/anglosajones y negativos contables; avisos estructurados por números inválidos, descuadre de importe, precio deducido, códigos repetidos o adaptados a BC3; evaluación exclusiva con `budgetAmounts` y apertura mediante `writeBc3` + `store.open`). Pantalla `SpreadsheetImportDialog.tsx` (+ `BudgetSpreadsheetImportButton` en `BudgetToolViews.tsx`, virtualizada con `LazyRows`, teclado con trampa de foco y Escape, 800×600, `es`/`gl`/`en`). **Cambio mínimo en archivo de Claude**: 3 líneas en `BudgetPanel.tsx` (import y montaje de `<BudgetSpreadsheetImportButton />` en la barra y en el estado vacío). Tests: `t301-spreadsheet-import-test.mjs` (7/7) y `sheetimport` (`test/e2e/budget-spreadsheet-import-check.mjs`, 4/4). Sin probar: ventana desacoplada del presupuesto, aplicación de escritorio, archivos `.xls` antiguos (solo `.xlsx` y `.csv`/`.tsv`) ni hojas reales complejas con celdas combinadas o fórmulas sin valor en caché.
- **2026-12-31 — A6 — `78edee2`** — Plantillas de informes PDF configurables, persistentes y compartibles. Dominio `src/domain/cost/reportTemplates.ts` (logotipo JPEG con lectura de dimensiones SOF y validación, color principal, cabecera con subtítulo/nota derecha y toggles de autor/fecha/numeración, pie propio con `{page}`/`{total}`/`{project}`/`{date}`, visibilidad y títulos propios de columnas, título del documento, texto introductorio, texto final y líneas de firma, exportación/importación JSON portable). Almacenamiento `src/infrastructure/cost/reportTemplateStorage.ts` en `localStorage` (`gubim.reportTemplates.v1`) con aviso explícito en pantalla si falla por cuota o almacenamiento no disponible. Motor PDF (`src/ui/viewer/svgToPdf.ts` y `src/ui/viewer/budgetPdf.ts`, sin dependencias ni imports externos en `svgToPdf.ts`) extendido para incrustar logotipos como XObject `/DCTDecode` deduplicados y respetar pies propios; `budgetReport.ts` aplica la plantilla en los 8 informes sin alterar importes. Pantalla `ReportTemplateEditor.tsx` integrada en la pestaña «Plantilla» de `BudgetReportDialog.tsx` con vista previa en vivo, trampa de foco con `Tab`, `Escape`, 800×600 y `es`/`gl`/`en`. Tests: `t302-report-templates-test.mjs` (5/5), `t241` (5/5), `t166` (5/5), `t156` (7/7), `test:unit` completo (`t138`–`t302`) y navegador `rtemplates` (5/5) + regresión `reports` (6/6). Sin probar: abrir el PDF con logotipo en Adobe Reader / visores externos (sí verificado estructuralmente con `inspectPdf`, `/Subtype /Image`, `/Filter /DCTDecode` y tabla `xref`), ventana desacoplada del presupuesto y aplicación de escritorio.
- **2026-12-31 — A2 — `12a5ad2`** — Comparar ofertas de varios contratistas con el presupuesto base. Tabla `offers` registrada en `Budget.extras` (`src/domain/cost/budgetExtras.ts`) con reglas `by: 'own'` y validación `cleanOffer` (se deshace, se guarda en sesión, viaja a pestañas/ventana propia y entra en `.datos5d` sin ensuciar el BC3). Dominio `src/domain/cost/contractorOffers.ts` apoyado en `compareBudgets` (A1) y `amountsOfQuantities`: matriz unificada por capítulos y por partidas (incluidas las añadidas por contratistas), ranking por PEM y Total con empates y exclusión de ofertas en distinta moneda, «PEM con medición base» (valoración homogénea para detectar bajas con mediciones recortadas), 12 avisos clasificados por gravedad (moneda distinta, partidas omitidas, partidas añadidas, medición cambiada, unidad cambiada, precio 0, porcentajes GG/BI/baja/IVA/indirectos cambiados, texto/resumen, descompuesto, partida movida, decimales, banco de precios), selección exclusiva de oferta ganadora, aplicación segura de precios como venta (`do: 'prices'`) o como coste A3 (`extras.costs`) con vista previa de PEM y omisión de unidades distintas/ceros/descompuestos/conflictos compartidos, y exportación a Excel `.xlsx` de 3 hojas. Pantalla `OfferComparePanel.tsx` (+ `.module.css`) integrada como tercera pestaña en `CompareView` (`BudgetToolViews.tsx`), virtualizada con `LazyRows`, teclado, trampa de foco en diálogos, 800×600 y `es`/`gl`/`en`. Tests: `t303-contractor-offers-test.mjs` (6/6), `test:unit` completo (`t138`–`t303`), `typecheck` y navegador `offers` (5/5) + regresión `bcompare` (4/4). Sin probar: ventana desacoplada del presupuesto (`?view=budget`), aplicación de escritorio, abrir el `.xlsx` exportado en Excel/Calc reales, ni ofertas BC3 reales de terceros con >50.000 partidas (sí probada en dominio con 5.000 partidas × 3 ofertas).
- **2026-12-31 — A7 + informes de ronda 2 (A3 y A4) — `0aa4ca1`** — Imágenes y archivos adjuntos en las partidas, registros BC3 `~G`/`~F` e informes PDF/Excel actualizados con adjuntos (A7), costes y márgenes (A3) y líneas certificadas (A4).
  - **Adjuntos (A7).** Tabla `attachments` registrada en `Budget.extras` (`src/domain/cost/budgetExtras.ts`, `by: 'concept'`, `copied: true`, validación `cleanAttachments`) referenciando los binarios en `extras.files` por `fileKey`. Limpieza automática de `files` huérfanos en `followedExtras` (por conteo de referencias: al borrar una partida o adjunto elimina su `fileKey` solo si ningún otro concepto lo referencia, manteniendo intactos los `files` sin tabla `attachments` de `t260`) y en `removeAttachmentRows`, todo deshacible en 1 paso y portable en `.datos5d`. Lector de registros BC3 `~G`/`~F` en `src/domain/cost/bc3Attachments.ts` (1 línea en `bc3Read.ts` para no emitir `unusedRecords` en `~G`/`~F`, conservando los registros intactos en `rawRecords` al guardar BC3). Dominio `src/domain/cost/itemAttachments.ts` (límite blando de 10 MB por archivo, pie de foto, conmutador «Incluir en informes», emparejamiento con referencias `~G`/`~F` y preparación de miniaturas JPEG para PDF). Pantalla `ItemAttachmentsTab.tsx` (+ `.module.css`) con subida múltiple, arrastrar y soltar, vista previa lightbox con `Escape`/`Tab`, descarga y vinculación de referencias `~G`/`~F`.
  - **Informes PDF y Excel (A7 + A3 + A4).** `budgetReport.ts` y `BudgetReportDialog.tsx`: (1) incrustación de imágenes JPEG (con transcodificación automática de PNG/WebP/JPEG >512 KB vía canvas en el diálogo) en cuadrícula de 2 columnas con pie + nota de archivos adjuntos y referencias `~G`/`~F` en Presupuesto, Mediciones, Cuadro de Precios n.º 1 y Justificación de Precios; (2) nuevo informe `costs` («Estudio de costes y márgenes») basado exclusivamente en `budgetMargins`, `costOf`, `kOf` y `marginOf` (`itemCosts.ts`), con aviso destacado cuando `missing.length > 0` y desglose de margen directo y sobre contrata; (3) desglose de líneas certificadas (activas, retiradas `at === null`, resto sin línea y nota de factor) en el informe de Certificación usando `linesOf` (`certifiedLines.ts`). `budgetExcel.ts`: hojas opcionales `Costes y márgenes` (cuando hay costes A3), `Líneas certificadas` (cuando la certificación tiene detalle A4) y `Adjuntos` (cuando hay adjuntos A7 o `~G`/`~F`).
  - **Cambios mínimos en archivos de Claude:** `bc3Read.ts` (1 línea llamando a `isBc3AttachmentRecord` para `~G`/`~F`, sin cambiar `rawRecords`); `BudgetItemDetail.tsx` (pestaña `attachments` montando `<ItemAttachmentsTab />`); `BudgetPanel.tsx` (+2 props `store` y `onSaveFile` pasadas a `BudgetItemDetail`); `budgetExtras.ts` (registro de tablas `offers` y `attachments` + poda por referencia de `files` huérfanos).
  - **Tests:** `t304-attachments-and-round2-reports-test.mjs` (5/5), `test:unit` completo (`t138`–`t304`), `typecheck`, `t156` (7/7), `t260` (18/18), `t241` (5/5), `t226`/`t228` y navegador `attachments` (4/4) + regresión `reports` (6/6).
  - **Sin probar:** ventana desacoplada del presupuesto (`?view=budget`), aplicación de escritorio (`desktop-check`), abrir los PDF con imágenes en Adobe Reader / visores externos ni los `.xlsx` con hojas nuevas en Excel/Calc reales (sí verificados estructuralmente con `inspectPdf` y `xlsxReader`), ni adjuntos de decenas de MB en IndexedDB.
- **Qué necesita Gemini de Claude al cerrar la ronda 2:**
  - Revisar al unir `gemini/bc3-5d` los cambios mínimos en archivos de Claude: `budgetExtras.ts` (tablas `offers` y `attachments` + poda de `files` huérfanos referenciados), `bc3Read.ts` (1 línea `isBc3AttachmentRecord`), `BudgetItemDetail.tsx` (pestaña `attachments`) y `BudgetPanel.tsx` (+2 props `store`/`onSaveFile` a `BudgetItemDetail`).
  - En la prueba de integración de fin de ronda 2, comprobar A2 y A7 (incluidos informes de A3/A4/A7) también en la ventana desacoplada (`?view=budget`), sincronización entre pestañas y en `desktop-check` si procede.
  - Cuando Claude termine **B1** (órdenes de cambio), dejar anotada en «Estado» la función de dominio que devuelve las órdenes de cambio y sus totales para añadirlas a los informes PDF/Excel en la ronda 3.
  - Para la ronda 3 (**A9** paramétricos y **C1** pliego de condiciones): seguiremos el mismo patrón de 1 línea en `bc3Read.ts` para `~P` (paramétricos) y `~L`/`~Q`/`~J` (pliego), manteniendo `rawRecords` intactos al guardar BC3; si Claude prefiere algún ajuste en `bc3Read.ts` antes de empezar ronda 3, avisar aquí.
- **2026-12-31 — A9 — `54b553d`** — Precios paramétricos BC3 (`~P`): selector de opciones y rangos numéricos con vista previa viva de código, unidad, resumen, texto, descompuesto y precio exacto, e inserción como partida concreta en un solo paso de deshacer.
  - **Dominio.** `src/domain/cost/parametricPrices.ts`: lector en caché (`WeakMap`) de registros `~P` (`isBc3ParametricRecord` llamado en 1 línea desde `bc3Read.ts` sin emitir `unusedRecords` y conservando `rawRecords` intactos al guardar BC3), soporte de parámetros discretos (`\P`) y rangos numéricos (`[min..max:step=def]`), variables auxiliares (`\A`/`\V`/`\K`), selector múltiple FIEBDC-3 (`a ? v1 : v2 : v3`), ternarios anidados, bloques `IF`/`ELSE`/`ENDIF`, restricciones de combinación inválida (`\X`), interpolación de texto (`$a`/`#a`/`%a`/`{expr}`/`$(expr)`), descompuesto condicional (`\C`/`\D`, omitiendo líneas con rendimiento 0), protección contra división por cero y límite de pasos (sin `eval`). Todo el cálculo monetario pasa por `breakdownAmounts`, `directCosts` y `priceWithIndirect` (`amounts.ts`), aplicando los costes indirectos y decimales `~K` del presupuesto destino, y la inserción prepara un `BudgetClip` completo con sus conceptos hijos y resolución de conflictos (`keep`/`replace`/`rename`) mediante `store.edit({ do: 'insert', ... })`.
  - **Pantalla.** `src/ui/components/cost/ParametricPriceDialog.tsx` (+ `.module.css`) integrado en `PriceBanksPanel.tsx` (insignia `Param.`, botón «Configurar paramétrico…» y botón en la cabecera cuando el banco trae `~P`) y en `BudgetToolViews.tsx` (`ParametricPricesButton`, visible solo si el presupuesto abierto contiene `~P`), con trampa de foco `Tab`, `Escape`, 800×600 y `es`/`gl`/`en`.
  - **Cambio mínimo en archivos de Claude / comunes:** `bc3Read.ts` (1 línea `isBc3ParametricRecord` en el `default` para `~P`); `BudgetPanel.tsx` (2 líneas para montar `<ParametricPricesButton compact />` junto a `<PriceBanksButton />`); `package.json` + `scripts/run-unit-tests.mjs` (al añadir `t305`, la cadena `&&` de `test:unit` llegó a 8.256 caracteres y superó el límite de 8.191 de `cmd.exe` en Windows, así que `test:unit` pasa a ejecutar la misma lista ordenada desde `scripts/run-unit-tests.mjs`).
  - **Tests:** `t305-parametric-prices-test.mjs` (5/5), `test:unit` completo (121 archivos), `typecheck` y navegador `parametric` (5/5) + regresión `banks` (8/8).
  - **Límites y sin probar:** no interpreta subrutinas binarias ni extensiones propietarias no estándar dentro de `~P` (solo la sintaxis textual FIEBDC-3 `\P`/`\A`/`\V`/`\K`/`\X`/`\R`/`\T`/`\U`/`\N`/`\C`/`\D`), ni descompuestos paramétricos recursivos en cascada (un concepto paramétrico que instancie otro `~P` hijo por código con parámetros). Sin probar todavía con bancos comerciales reales con `~P`, en la ventana desacoplada (`?view=budget`) ni en la aplicación de escritorio (`desktop-check`).
- **2026-12-31 — A10 — `62eb62f`** — Medir sobre planos DXF, DWG, PDF o imagen: longitudes, áreas y recuentos que pasan a líneas de medición del presupuesto en un solo paso de deshacer.
  - **Lectores 2D sin dependencias externas.** `src/domain/cost/dxfPlanReader.ts` (lector DXF ASCII 2D con `$INSUNITS`, capas y colores ACI, `LINE`, `LWPOLYLINE` con `bulge` curvo, `POLYLINE`/`VERTEX`, `CIRCLE`, `ARC`, `ELLIPSE`, `SOLID`/`3DFACE`, `TEXT`/`MTEXT` y expansión de `BLOCKS`/`INSERT` con transformaciones) y `src/domain/cost/pdfPlanReader.ts` (lector PDF multipágina sin librerías externas que descomprime `/FlateDecode` vía `DecompressionStream`, extrae trazados vectoriales `m`/`l`/`re`/`c`/`h`/`cm`/`q`/`Q`, XObjects `/Form` e imágenes incrustadas `/DCTDecode` JPEG y `/FlateDecode` RGB/Gray, detecta PDFs cifrados `/Encrypt` e inspecciona cabeceras `.dwg` binarias `AC1006`–`AC1032` o DXF renombrados).
  - **Geometría e integración con el presupuesto.** `src/domain/cost/planMeasure.ts`: calibración de escala por 2 puntos, escalas PDF estándar (`1:20`–`1:1000`), imán a vértices/puntos medios/centros (`findNearestSnap`), medición directa al pulsar entidades DXF/PDF (`hitTestPlanEntity`), signo `+`/`−` (deducciones), multiplicador opcional (altura/espesor), conversión a `MeasurementLine` y `planApplyToBudget` (usa `editBudget` + `budgetAmounts` para la vista previa de PEM y aplica con `do: 'lines'` o `do: 'several'` en un solo paso de deshacer).
  - **Pantalla.** `src/ui/components/cost/PlanMeasureDialog.tsx` (+ `.module.css`) con lienzo interactivo con panorámica/zoom, filtro de capas DXF, selector de página y escala PDF, lista editable de mediciones asignables a distintas partidas, teclado (`Tab` atrapado, `Escape`, `Enter`, `Backspace`), 800×600 y `es`/`gl`/`en`, conectado desde `PlanMeasureButton` (`BudgetToolViews.tsx`).
  - **Cambio mínimo en archivo de Claude:** `BudgetPanel.tsx` (2 líneas para montar `<PlanMeasureButton compact />` junto a `<ParametricPricesButton />`).
  - **Tests:** `t306-plan-measure-test.mjs` (4/4), `test:unit` completo (123 archivos), `typecheck`, `t156` (7/7) y navegador `planmeasure` (4/4).
  - **Límites y sin probar:** los `.dwg` binarios propietarios no se decodifican en navegador sin conversor nativo externo (se detecta la versión AutoCAD exacta y se avisa claramente de exportar a DXF o PDF; si el `.dwg` es en realidad un DXF ASCII renombrado sí se abre). El lector PDF integrado soporta vectores estándar e imágenes JPEG/FlateDecode, pero no PDFs cifrados (`/Encrypt`), XRef streams comprimidos sin objetos de texto visibles, ni imágenes JBIG2/JPX. Las mediciones sin aplicar no persisten al cerrar el diálogo (una vez pasadas a líneas del presupuesto sí se guardan en el BC3 y la sesión). Sin probar todavía con planos DXF/PDF arquitectónicos reales de gran tamaño, en ventana desacoplada (`?view=budget`) ni en aplicación de escritorio (`desktop-check`).
- **2026-12-31 — C1 + informes de ronda 3 (B1) — `7fdb3da`** — Pliego de condiciones técnicas particulares a partir de capítulos, partidas, registros BC3 `~L`/`~Q`/`~J`, recursos del descompuesto y bancos de precios abiertos, más informes PDF y Excel de Órdenes de cambio (B1).
  - **Registros BC3 (`~L`, `~Q`, `~J`).** `src/domain/cost/bc3Specs.ts`: lector en caché (`WeakMap`) de catálogo de secciones `~L||...`, cláusulas `~L|COD|...` y `~J|COD|...`, y enlaces `~Q|CONCEPTOS|PLIEGOS|` (`isBc3SpecRecord` llamado en 1 línea desde `bc3Read.ts` sin emitir `unusedRecords` y conservando `rawRecords` intactos al guardar BC3).
  - **Montaje y exportación del Pliego (C1).** `src/domain/cost/specifications.ts`: `buildSpecifications` combina condiciones generales editables, textos largos de capítulos y partidas, cláusulas `~L`/`~Q`/`~J`, catálogo opcional de materiales/recursos y enriquecimiento automático desde los bancos abiertos en `priceBankStore` (emparejados por código y sinónimos `aliases`), informando de cuántas partidas se enriquecieron y cuáles siguen sin pliego. Exporta a **PDF** (`budgetReport.ts` `kind: 'specifications'`, compatible con las plantillas A6), **HTML** autónomo imprimible (`specificationsToHtml`) y **Markdown** (`specificationsToMarkdown`). Pantalla `SpecificationsDialog.tsx` (+ `.module.css`) montada desde `SpecificationsButton` (`BudgetToolViews.tsx`) y seleccionable también en `BudgetReportDialog.tsx`.
  - **Informes PDF y Excel de Órdenes de cambio (B1).** `budgetReport.ts` añade `kind: 'changeOrders'` apoyado exclusivamente en `ordersOf`, `ordersTotals` y `tryOrder` (`changeOrders.ts`): tabla de registro, detalle línea a línea con avisos de líneas que no caben, y cuadro resumen de PEM actual, aplicadas, con aprobadas y con pendientes. `budgetExcel.ts` añade la hoja opcional `Órdenes de cambio` cuando `ordersOf(budget).length > 0` (controlable con `includeChangeOrders`).
  - **Cambios mínimos en archivos de Claude:** `bc3Read.ts` (1 línea `isBc3SpecRecord` en el `default` para `~L`/`~Q`/`~J`); `BudgetPanel.tsx` (2 líneas para montar `<SpecificationsButton compact />` junto a `<PlanMeasureButton />`).
  - **Tests:** `t307-specifications-and-b1-reports-test.mjs` (4/4), `test:unit` completo (125 archivos), `typecheck`, `t156` (7/7), `t241` (5/5) y navegador `specs` (4/4) + regresión `reports` (6/6).
  - **Límites y sin probar:** el texto personalizado de condiciones generales vive en el diálogo (no se guarda en `Budget.extras` ni en el BC3); el pliego en PDF utiliza las fuentes WinAnsi del motor actual (mismas transliteraciones que el resto de informes) y el enriquecimiento desde bancos requiere que los bancos estén abiertos en `priceBankStore`. Sin probar todavía con BC3 reales de terceros con registros `~L`/`~Q`/`~J`, en ventana desacoplada (`?view=budget`), abriendo el `.xlsx` con órdenes de cambio en Excel/Calc reales ni en la aplicación de escritorio (`desktop-check`).
- **Qué necesita Gemini de Claude al cerrar la ronda 3:**
  - Revisar al unir `gemini/bc3-5d` los cambios mínimos en archivos de Claude y comunes:
    - `src/domain/cost/bc3Read.ts` (+2 líneas: `isBc3ParametricRecord` para `~P` e `isBc3SpecRecord` para `~L`/`~Q`/`~J`, sin tocar `rawRecords`).
    - `src/ui/components/cost/BudgetPanel.tsx` (+3 botones compactos en la barra junto a `PriceBanksButton`: `ParametricPricesButton`, `PlanMeasureButton` y `SpecificationsButton`).
    - `package.json` + `scripts/run-unit-tests.mjs`: `test:unit` superó el límite de 8.191 caracteres de `cmd.exe` en Windows al añadir `t305` (8.256 caracteres), así que la lista ordenada vive ahora en `scripts/run-unit-tests.mjs` (ya incluye `t268` y `t269`). Conviene añadir ahí los próximos tests (`t270+`) en lugar de volver a alargar la línea de `package.json`.
  - En la prueba conjunta de fin de ronda 3, verificar A9, A10, C1 y los informes PDF/Excel de B1 en la ventana desacoplada (`?view=budget`), con sincronización entre pestañas y en `desktop-check` si procede.
  - Cuando Claude termine **B4** (albaranes y facturas), dejar anotadas en «Estado» las funciones de dominio que dan sus listados y totales (como ya dejó para B2 y B3) para incluir B2, B3 y B4 en los informes PDF y Excel de la ronda 4.
  - Para la ronda 4 de Gemini (**C2** residuos, **C3** huella de carbono, **C4** control de calidad): si vamos a guardar datos de C2 o C4 en `Budget.extras` (`budgetExtras.ts`) siguiendo el patrón de `offers`/`attachments`, confirmar si seguimos añadiendo las tablas allí; y recordar que **C3** queda pendiente de la decisión de Nick sobre la fuente de datos ambientales.
