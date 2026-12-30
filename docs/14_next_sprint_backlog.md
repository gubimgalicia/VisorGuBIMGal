# 14 — Planificación y backlog del siguiente sprint

**Repositorio de trabajo:** [`gubimgalicia/VisorGuBIMGal`](https://github.com/gubimgalicia/VisorGuBIMGal)  
**Organización:** pistas independientes en paralelo para evitar conflictos entre escritorio nativo, kernel/DXF y frontend.

---

## Pista 0 (completada): Choques LandXML → DXF y round-trip STEP
*Especificación completa: [`12_clash_alignment_dxf.md`](./12_clash_alignment_dxf.md)*

| ID | Elemento | Tamaño | Estado |
|---|---|---|---|
| **F1** | **Parser LandXML de alineación horizontal** (`Line`, `Curve`, `Spiral` clotoide, `grads`/grados/radianes, `staStart` negativo, `Northing Easting`, `localToMap⁻¹`, proyección `PK` + tangente) | M | **Hecho** (`t170-landxml-test`: 7/7) |
| **F2** | **Máxima penetración y motor de banda por Elemento A** (punto de máx. penetración CSG/fallback en `clash-detector`, banda `[s_min, s_max]` vs `depth = 0` longitudinal, agrupación por `PK` a `20 mm` por defecto) | M | **Hecho** (`clash-detector`: 13/13) |
| **F3** | **Corte rápido sin oclusión + DXF maestro sin solapes** (poda 3D banda-AABB en `wasm-api`, modo sin oclusión en `cad-slicer`, normalización `(0,0)` en metros, capas `CLASH_*`, `GUBIM_META`/`GUBIM_ORIG` y `BLOCK`s round-trip, rejilla `clashes_all.dxf`) | L | **Hecho** (`clash_dxf`: 3/3, `test:drawings`: 31/31) |
| **F4** | **Worker por lotes e interfaz en `ClashPanel`** (Worker único secuencial con progreso/cancelación, `.zip` con `individual/` + `clashes_all.dxf` + `summary.csv`, vista previa SVG instantánea por choque) | M | **Hecho** (`t171-clash-dxf-export-test`: 2/2, `test:unit`: 18/18) |
| **F5** | **Reimportación DXF y parcheador quirúrgico STEP IFC** (lectura `GUBIM_META`/`GUBIM_ORIG`/`INSERT`/`POLYLINE`/`LWPOLYLINE`, Nivel 1 `IfcLocalPlacement` + Nivel 2 `IfcSweptDiskSolid`, re-comprobación automática de choques + log CSV) | L | **Hecho** (`roundtrip_dxf_step`: 2/2) |

---

## Siguiente sprint — Pista A (hecha): Carcasa de escritorio soberana (sin MPL-2.0)
*Sin solape con frontend ni crates del kernel (`FilePort`). Ver fila E9 en [`06_mejoras.md`](./06_mejoras.md).*

| ID | Elemento | Tamaño | Estado |
|---|---|---|---|
| **E9** | **Sustituir Tauri v2 por carcasa propia en Rust puro (Win32 + WebView2)** (`windows` MIT/Apache-2.0 + `webview2-com` MIT, instancia única `CreateMutexW`/`WM_COPYDATA`, diálogos nativos, `WebResourceRequested` para `.ifc` grandes, instalador NSIS, pasa `cargo deny check`) | M | **Hecho** (`feat/desktop-E9` `19c68b9`, integrado en `feat/integration-e9-wave2-l2`) |

---

## Siguiente sprint — Pista B (hecha): Rediseño UI/UX y migración a SolidJS
*Especificación completa: [`13_ui_redesign_solidjs.md`](./13_ui_redesign_solidjs.md)*

| ID | Elemento | Tamaño | Estado |
|---|---|---|---|
| **U0** | **Extracción de almacenes `src/ui/stores/*` y contrato `data-testid` E2E** (descomponer `App.tsx`, corregir las 3 fugas hexagonales) | M | **Hecho** (`9604039`, `97e7e70`) |
| **U1** | **Carcasa SolidJS y nuevo diseño CAD/BIM** (React 18 → SolidJS + CSS Modules + `tokens.css`, barra superior ligera, raíl 44 px + paneles plegables, dock único inferior, `BimViewer` y paneles base) | L | **Hecho** (`2cf62a2`) |
| **U2** | **Migración de paneles de coordinación, 2D y GIS a SolidJS** (`SectionDxfPanel`, `SearchPanel`, `ComparePanel`, `ClashPanel` incl. F4/F5, `IdsPanel`, `BcfPanel`, `GisMapPanel`, `MeasureOverlay`, `Minimap`, `ViewCube`) | L | **Hecho** (`2cf62a2`) |

---

## Siguiente sprint — Pista C: Persistencia, accesibilidad e idiomas
*Se apoya directamente en los almacenes de U0 y el nuevo sistema de diseño de U1.*

| ID | Elemento | Tamaño | Estado |
|---|---|---|---|
| **P1** | **Persistencia de sesión en IndexedDB** (vistas guardadas, incidencias BCF con capturas PNG/JPG, reglas de choques incl. umbral K1 y preferencias de paneles/idioma, control de limpieza local en Acerca de; `sessionDb.ts`, `bcfStore.ts`, `clashStore.ts`, `sessionSync.ts`, `t174` + `p1-check.mjs`) | M | **Hecho** (`4fec7db`) |
| **A1** | **Auditoría de accesibilidad, paleta Galicia en modo oscuro y atajos CAD** (colores de la bandera de Galicia `#0099CC` / `#005BBF` en modo oscuro, pruebas automáticas obligatorias de legibilidad WCAG 2.1 AA `test/t173-a11y-contrast-test.mjs`, navegación por teclado `F`/`Shift+F`/`H`/`I`/`M`/`Esc`/`1–6`, flechas en `tablist`, `:focus-visible`, `aria-live`, `prefers-reduced-motion`) | M | **Hecho** (`6d8a23f`) |
| **C18** | **Idiomas adicionales (`es`, `gl`, `en`)** (catálogos en gallego e inglés, selector conectado a `setLocale`, eliminar textos fijos en español en `AutoRenderer`/`WasmKernelAdapter`) | M | **Movido al próximo sprint** (Prio. 7) |

---

## Siguiente sprint — Pista D (hecha): Alineaciones LandXML fuera de los choques
*Pedida por el propietario el 2026-11-27.*

| ID | Elemento | Tamaño | Estado |
|---|---|---|---|
| **L1** | **Importador LandXML propio, fuera de los choques** (barra superior + drag-and-drop en `BimViewer`, almacén compartido `alignmentStore.ts`, lista en `ModelsPanel` con PK inicio/fin, rasante y avisos, proyección 3D en `AlignmentOverlay.tsx`, polilínea en mapa GIS `LeafletService`/`GisMapPanel`; `ClashPanel` comparte `alignmentStore`) | M | **Hecho** (`20a4eec`) |
| **L2** | **Planos y cortes desde la alineación** (sección transversal normal al eje en un PK con corte 3D + DXF/SVG, lote ZIP cada N m entre PK inicio y fin, planta del eje con rótulos de PK, perfil longitudinal desde `<Profile><ProfAlign>` con curvas parabólicas `ParaCurve`/`CircCurve`, guitarra PK/rasante/pendiente y exportación SVG + DXF R12; `alignmentDrawings.ts`, `SectionDxfPanel.tsx`, `t175` + `l1-l2-check.mjs`) | L | **Hecho** (`20a4eec`) |
| **L2a** | **Secciones por PK más densas y profundidad 0** (paso mínimo del lote 1 mm en lugar de 1 m —p. ej. cada 0,15 m o 0,10 m— con tope de 500 secciones que ensancha el paso con aviso, rótulos de PK con los decimales del paso; profundidad de proyección «0» = solo el corte y «sin límite» solo como opción del selector) | S | **Hecho** (`7b40b29`) |
| **L2b** | **DXF combinado del lote de secciones** (`secciones_all.dxf` dentro del ZIP, como `clashes_all.dxf` de los choques: una celda enmarcada por sección en orden de PK con título «PK x (prof. …)», eje marcado, líneas ocultas y rayado según las casillas, escritura por bloques en un Worker propio `SectionGrid`; `section_grid.rs` en `cad-slicer` y `wasm-api`) | M | **Hecho** (`d686267`) |

---

## Siguiente sprint — Pista E (hecha): Revisión de choques
*Pedida por el propietario el 2026-11-27.*

| ID | Elemento | Tamaño | Estado |
|---|---|---|---|
| **K1** | **Ignorar choques menores que un umbral** (campo «Ignorar penetraciones menores de XX mm» junto a la holgura; los choques duros con `penetrationM` por debajo quedan fuera de la lista, del recuento, de la exportación DXF/`summary.csv` y de los temas BCF, con un aviso «N choques ocultos por el umbral» y forma de verlos; el umbral se aplica al resultado sin repetir la detección, y se guarda con las reglas de choques en P1) | S | **Hecho** (`9552fb3`) |

---

## Sprint 2026-12 (completado el 2026-12-04)
*Organizado por prioridad, utilidad práctica y carga de trabajo, minimizando dependencias y retrabajo. Registro completo de auditoría, archivos modificados y pruebas en [`15_sprint_2026_12_audit_log.md`](./15_sprint_2026_12_audit_log.md).*

| Prioridad | ID | Elemento | Utilidad | Carga | Dependencias / Notas |
|---|---|---|---|---|---|
| **1** | **E8** | **Kernel nativo en Rust (`x86-64`) en la carcasa de escritorio `desktop/`** — **Hecho (Fase 1 + Fase 2 `rayon` + caché en disco):** fachada pura extraída a `crates/kernel-core/` (`batch_wire` binario + `features = ["parallel"]` determinista con `EvalTemplate`/`Arc<SharedTables>` y `rayon`, idéntico byte a byte en `parallel_determinism`, también al agotarse el presupuesto de triángulos instanciados desde la auditoría del 2026-12-04, `docs/15` §5), `KernelRuntime` multihilo por modelo + caché local en disco `disk_cache.rs` (2 GiB LRU, SHA-256 puro Rust) en `desktop/`, puente `WebView2 SharedBuffer` (`ICoreWebView2Environment12`/`ICoreWebView2_17` con respaldo `__kernel_bin`), `NativeKernelAdapter` con `openModelFromPath?` en `KernelPort` seleccionado en `composition.ts`. Benchmark `stress 20k walls` (21,88 MB): flujo 1,22 s (WASM) → 0,25 s (nativo `rayon`, **5,1×**), carga total 1,39 s → 0,43 s (**3,2×**). Verificado con `desktop-check.mjs` (8/8), `t178`, `cargo test` y `cargo deny` limpio | **Muy alta** (desbloquea modelos reales pesados y acelera escritorio) | **L** (Alta) | E9 (hecha); pista independiente en `desktop/` y `crates/` |
| **2** | **F6** | **Conjuntos de selección inteligentes (*Selection Sets*)** — **Hecho:** evaluador puro `src/domain/selection/selectionSets.ts` (reglas compuestas Y/O por clase IFC, nombre, planta, material, propiedad/cantidad con `contiene`/`igual`/`existe`/`>`/`<` y rango de PK sobre alineación LandXML), almacén `selectionSetsStore.ts` persistido en IndexedDB (`P1`, `sessionDb.ts` + `sessionSync.ts`), pestaña *Conjuntos* en `SearchPanel.tsx` (crear/editar/evaluar/aislar/ocultar/colorear individual y combinado con leyenda en `ColorByBar`), integración directa en `ClashPanel.tsx` como Conjunto A / Conjunto B y cursor CAD de selección (`PICKER_CURSOR`) en el visor 3D (`canvasInput.ts`). Verificado con `t179-selection-sets-f6-test.mjs` (6/6), `t156` i18n, `t174` P1 y `vite build` | **Muy alta** (habilitador transversal para coordinación, Q1 y S4D) | **M** (Media) | Ninguna (P1 y L1 hechos); base reutilizable para Q1 y S4D |
| **3** | **Q1** | **Mediciones / QTO y control geométrico de volúmenes** — **Hecho:** reutiliza y amplía `elementQuantities.ts` (`resolveElementQuantitiesDetailed` y `classifyVolumeQaStatus` sobre las mallas `f64` y cantidades SI existentes) + motor `src/ui/viewer/qtoEngine.ts` (agrupación por clase IFC, material, planta, tramo de PK sobre alineación LandXML y conjunto inteligente F6; filtro por ámbito F6; aviso QA configurable —5 % por defecto— cuando `IfcQuantityVolume` diverge de la malla cerrada `f64` o se rechaza `>10×`/malla abierta; aislamiento y coloreado 3D por estado QA), nueva pestaña **QTO** (`QtoPanel.tsx`) en el panel inspector con desglose desplegable y selección/encuadre en 3D, y exportador nativo Excel `.xlsx` de 3 hojas (`Resumen QTO`, `Detalle elementos`, `Avisos QA`) sin dependencias externas (`src/domain/spreadsheet/xlsxWriter.ts`) además de CSV. Verificado con `t180-qto-q1-test.mjs` (incl. ida y vuelta `.xlsx`), `t177` (16/16), `t156` i18n y `vite build` | **Muy alta** (uso diario en revisión de proyecto y control de mediciones) | **M** (Media) | Aprovecha F6 y L1; reutiliza `elementQuantities.ts` y `zipArchive.ts` |
| **4** | **G1** | **Proyección real del modelo BIM sobre el mapa GIS (`GisMapPanel` / `LeafletService`)** — **Hecho:** módulo puro `src/domain/gis/gisProjection.ts` + `latLngToMap` en `Coordinates.ts` que proyecta cada modelo georreferenciado (`IfcMapConversion` + `bounds`) en dos modos combinables sobre PNOA/OSM: **(a) Contornos vectoriales** (planta superior en marco `map` extraída con `cad-slicer`, encadenada en polilíneas compactas + envolvente convexa/huella en `LeafletService`) y **(b) Vista cenital rasterizada** (captura GPU ortográfica fuera de pantalla `captureOrthoTopDown` en `WebGpuRenderer` y `WebGl2Renderer` con fondo transparente, sin parpadeo en el visor 3D, alineada al norte geográfico WGS84 compensando rotación `IfcMapConversion` y convergencia de meridianos UTM), con selector `Marcador` / `Contornos` / `Vista cenital` / `Ambos`, control deslizante de opacidad en vivo y botón de actualización en `GisMapPanel.tsx`. Verificado con `t181-gis-projection-g1-test.mjs` (4/4), `t156` i18n y `vite build` | **Alta** (contexto geográfico real sobre PNOA/OSM) | **M** (Media) | Autocontenida en GIS + `cad-slicer` + renderizadores |
| **5** | **L3** | **Alzado longitudinal desarrollado a lo largo del eje LandXML** — **Hecho:** motor geométrico en Rust `crates/cad-slicer/src/developed.rs` (`DevelopedAlignment`: proyección $C^0$ continua sobre rectas, curvas y clotoides, subdivisión adaptativa en zonas curvas, conservación de orientación dextrógira y recorte 2D exacto al rango `[PK inicio, PK fin]` manteniendo lazos cerrados y rayado), conectado en `crates/kernel-core/src/drawing.rs` (`kind = 4.0`, funciona tanto en WASM como en kernel nativo de escritorio, con líneas ocultas BVH, rayado, DXF R12 y SVG federado), superposición exacta de malla/rótulos PK, cotas Z y rasante `<ProfAlign>` en `alignmentDrawings.ts` (`generateDevelopedElevationSheet`), e interfaz en `SectionDxfPanel.tsx` (desplazamiento lateral `+`/`−`, mirar derecha/izquierda, profundidad `0 = solo corte`, rango PK inicio–fin y exportación DXF R12 + SVG). Verificado con `cad-slicer` (puente curvo 90° en pendiente con pilas), `t182-developed-elevation-l3-test.mjs`, `test:drawings` (31/31), `desktop` (13/13), `clippy` y `vite build` | **Muy alta** (diferencial en obra lineal y puentes curvos/en pendiente) | **L** (Alta) | L1–L2 y E8 (hechos); reutiliza `cad-slicer` y `kernel-core` |
| **6** | **S4D** | **Planificación 4D / línea temporal de obra** — **Hecho:** dominio puro `src/domain/schedule4d/` (`types.ts`, `schedule.ts`, `exchange.ts`) compatible con el esquema `construction_steps.json` (MIT): resolución topológica FS (`depends_on` + `lag_days` positivo/negativo + detección segura de ciclos + grupos resumen de fase), enlace de elementos por conjunto inteligente F6 (`selection_set_id`), `ifc_guids`, `pset_filter` genérico y clase/planta, autogeneración desde IFC (`planta`, `clase IFC` o `conjuntos F6`), import/export **JSON**, **MS Project XML** (con tareas resumen de fase y `<PredecessorLink>`/`<LinkLag>`, en días transcurridos desde la auditoría del 2026-12-04, con aviso de vínculos CC/FF/CF y posposiciones en porcentaje al importar) y **CSV de 13 columnas**; almacén `schedule4dStore.ts` persistido en IndexedDB (`P1`), pestaña **4D** (`Schedule4dPanel.tsx`) con reproductor temporal en vivo, mini-Gantt por fases y estados visuales (`pendiente`/`en curso`/`completado`/`retirado`) sobre visibilidad/fantasma/coloreado 3D (`ColorByBar`), y filtro **«Filtrar choques por fecha 4D»** integrado en `ClashPanel.tsx`. Verificado con `t183-schedule-4d-s4d-test.mjs` (7/7; 8/8 tras la auditoría), `t156` i18n (7/7), `t172` (11/11), `t173` A11y (6/6), `t174` P1 (8/8), `t168` choques (5/5) y `vite build` | **Alta** (control de avance y choques por fase temporal) | **L** (Alta) | Ninguna estricta (aprovecha F6) |
| **7** | **C18** | **Idiomas adicionales (`es`, `gl`, `en`)** — **Hecho:** catálogos completos y tipados `src/ui/i18n/gl.ts` (gallego `gl-ES`) y `src/ui/i18n/en.ts` (inglés `en-US`) implementando `I18nCatalogue` con paridad exacta de claves, plurales y marcadores frente a `es.ts`; motor reactivo en `format.ts`/`index.ts` (señal `solid-js` para actualización instantánea en vivo sin recargar la escena 3D ni perder el estado WebGPU/WebGL2), selector de idioma (`Español` / `Galego` / `English`) en `Header.tsx` conectado a `workspaceStore.setLocale` y persistido en IndexedDB (`P1`, `VALID_LOCALES`), y textos de error/progreso en español eliminados en `AutoRenderer.ts`, `WasmKernelAdapter.ts` y `NativeKernelAdapter.ts` (`infra.*`). Verificado con `t156-i18n-test.mjs` (7/7), `t174` P1 (8/8), `t172`–`t183`, `tsc --noEmit` y `vite build` | **Media-alta** (adopción y difusión; cierre sin retrabajo) | **M** (Media) | Al final del sprint para traducir de una sola vez los nuevos paneles de F6, Q1, G1, L3 y S4D |

---

## Después del sprint (diciembre de 2026, hecho)

| Elemento | Detalle | PR |
|---|---|---|
| Planificador Gantt, Primavera P6 y constructibilidad | [`16_gantt_coordination.md`](./16_gantt_coordination.md) | #8, #9, #14, #15 |
| Paso a pnpm y versiones declaradas una sola vez | `package.json`, `pnpm-workspace.yaml` | #10, #11, #12 |
| Colocación de cada modelo por su georreferencia y terreno 3D | [`17_colocacion_georreferencia.md`](./17_colocacion_georreferencia.md) | #16 |
| Recuperar la sesión al recargar | [`18_sesion_del_visor.md`](./18_sesion_del_visor.md) | #17 |
| Capas GIS de todo el mundo | [`19_capas_gis.md`](./19_capas_gis.md) | #18 |

---

## Backlog aprobado para iteraciones posteriores
*Pendientes.*

| ID | Elemento | Tamaño | Notas técnicas / reutilización |
|---|---|---|---|
| **T1** | **Superficies LandXML `<Surfaces>` (terreno TIN) en 3D y planos L2/L3** (parsear triángulos TIN en `landXml.ts`, renderizar malla de terreno en el visor y dibujar automáticamente la rasante de terreno natural/desmonte en secciones transversales por PK, perfil longitudinal L2 y alzado desarrollado L3; opcionalmente ampliar con MDT05 IGN de `godot_4d/terrain/spain_ign_provider.gd`) | M | Amplía `landXml.ts`, `alignmentDrawings.ts` y `RendererPort` |
| **P2** | **Cajetín configurable (*Title Block*) en planos 2D (PDF/SVG/DXF)** (título de obra, eje/PK, escala, fecha, flecha de norte y logotipo opcional en `SectionDxfPanel` y planos de alineación L2/L3) | S | Amplía `cad-slicer` / `alignmentDrawings.ts` y exportador PDF |

---

## Orden de ejecución recomendado
1. ~~**Pista 0:** **F1 → F2 → F3 → F4 → F5**~~ (**Completada**).
2. ~~**Ola 1 + Ola 2 + Pistas D y E:** **E9**, **U0 → U1 → U2**, **A1**, **P1**, **K1**, **L1 → L2b**~~ (**Completadas** e integradas en `fork-main`).
3. **Próximo sprint — Ola 1 (núcleo nativo + victorias rápidas M de alto impacto en paralelo):**
   - **Pista Escritorio/Kernel:** ~~**E8** (L, Prio. 1)~~ (**Hecho** — Fase 1 + Fase 2 `rayon` + caché en disco).
   - **Pista Datos/Coordinación:** ~~**F6** (M, Prio. 2, conjuntos de selección) → **Q1** (M, Prio. 3, mediciones/QTO y QA geométrico de volúmenes)~~ (**Hechas**).
   - **Pista GIS:** ~~**G1** (M, Prio. 4, contornos vectoriales + vista cenital ortográfica georreferenciada en `GisMapPanel`)~~ (**Hecho**).
4. **Próximo sprint — Ola 2 (funcionalidades mayores L en paralelo):**
   - **Pista Planos 2D / LandXML (`cad-slicer`):** ~~**L3** (L, Prio. 5, alzado longitudinal desarrollado por el eje)~~ (**Hecho**).
   - **Pista 4D (`schedule4d` + UI):** ~~**S4D** (L, Prio. 6, planificación 4D reutilizando la lógica MIT de `godot_4d`)~~ (**Hecho**).
5. ~~**Próximo sprint — Ola 3 (cierre):**~~
   - **Pista i18n:** ~~**C18** (M, Prio. 7, catálogos `gl`/`en` y selector, cubriendo de una sola vez todas las pantallas nuevas del sprint)~~ (**Hecho — sprint completo**).
6. **Iteraciones siguientes (aprobadas):** **T1** (terreno LandXML TIN) y **P2** (cajetín configurable 2D).
