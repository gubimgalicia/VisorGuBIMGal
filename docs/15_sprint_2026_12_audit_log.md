# 15 — Registro de Auditoría del Sprint 2026-12 (E8, F6, Q1, G1, L3, S4D, C18)

**Fecha de cierre:** 2026-12-04  
**Rama de trabajo:** `fork-main`  
**Propósito:** Registro completo de trazabilidad (arquitectura, contratos, archivos creados/modificados/eliminados, pruebas ejecutadas, mediciones y lista de verificación) para facilitar una auditoría independiente posterior.

---

## 1. Resumen ejecutivo y alcance

Durante el sprint 2026-12 se completaron y verificaron los **7 elementos planificados** en [`14_next_sprint_backlog.md`](./14_next_sprint_backlog.md), en orden de prioridad:

| Prio. | ID | Funcionalidad | Pruebas principales | Estado |
|---|---|---|---|---|
| 1 | **E8** | Kernel nativo en Rust (`x86-64`) en `desktop/` (Fase 1 + Fase 2 `rayon` + caché en disco 2 GiB LRU + `WebView2 SharedBuffer`) | `cargo test --workspace`, `desktop` (13/13), `parallel_determinism`, `t178`, `desktop-check.mjs` (8/8), `cargo deny` | **Hecho** |
| 2 | **F6** | Conjuntos de selección inteligentes (*Selection Sets*) + cursor CAD de selección (`PICKER_CURSOR`) | `t179` (6/6), `t174` (8/8), `t156` (7/7) | **Hecho** |
| 3 | **Q1** | Panel interactivo **QTO / Mediciones**, auditoría geométrica de volúmenes `f64` y exportador Excel `.xlsx` sin dependencias | `t180` (2/2), `t177` (16/16), `t156` (7/7) | **Hecho** |
| 4 | **G1** | Proyección real del modelo BIM sobre mapa GIS (contornos vectoriales + vista cenital ortográfica GPU transparente) | `t181` (4/4), `t156` (7/7) | **Hecho** |
| 5 | **L3** | Alzado longitudinal desarrollado a lo largo de alineación LandXML (curvas, clotoides y pendientes) en `cad-slicer` + `kernel-core` | `cad-slicer` tests, `t182` (3/3), `test:drawings` (31/31), `desktop` (13/13), `clippy` | **Hecho** |
| 6 | **S4D** | Planificación 4D / línea temporal de obra (`construction_steps.json` MIT, FS + lag, MS Project XML, CSV 13 cols, reproducción 3D y choques por fecha) | `t183` (7/7), `t168` (5/5), `t174` (8/8), `t156` (7/7), `t173` (6/6) | **Hecho** |
| 7 | **C18** | Idiomas adicionales reactivos en vivo (`es`, `gl`, `en`), selector en barra superior persistido en `P1` y localización de adaptadores | `t156` (7/7), `t174` (8/8), `t172` (11/11), `tsc --noEmit`, `vite build` | **Hecho** |

### Nota sobre el alcance del árbol de trabajo
**Corregida en la sección 5.1:** los archivos de *plugins* (`docs/plugins.md`, `plugin/`, `src/domain/plugins/`, `src/ui/plugins/`, `src/ui/components/PluginPanelHost.tsx`, `test/t176-plugin-api-test.mjs`), `src/domain/spreadsheet/xlsxReader.ts` y las órdenes de escritorio `pickFile` / `fetchExternalFile` no eran previos a este sprint: los añade el commit `65c08fd`, fuera del *backlog*. `elementQuantities.ts` y `t177` se ampliaron en **Q1**.
- Directorio heredado `src-tauri/` sin seguimiento en Git (dejado intacto; nota: `test/t169-desktop-test.mjs` comprueba la ausencia de `src-tauri/` cuando se valida la limpieza post-E9).

---

## 2. Detalle técnico por elemento del sprint

### Prioridad 1 — E8: Kernel nativo `x86-64` en escritorio (`desktop/`)

- **Objetivo:** Ejecutar el kernel Rust directamente en `x86-64` dentro de la carcasa Windows (`desktop/`), eliminando el límite de 4 GiB de WASM y las copias HTTP, añadiendo paralelismo determinista con `rayon` y caché local en disco de 2 GiB LRU.
- **Diseño y decisiones clave:**
  - Extracción de toda la lógica pura del kernel desde `crates/wasm-api/src/` a un nuevo crate **`crates/kernel-core/`** sin dependencias de `wasm-bindgen`; `crates/wasm-api/` pasa a ser un envoltorio delgado sobre `kernel-core`.
  - Protocolo binario compacto de lotes **`crates/kernel-core/src/batch_wire.rs`** (`GUBB` v1) decodificado en el cliente mediante **`src/infrastructure/kernel/batchWire.ts`**.
  - Paralelismo determinista (`features = ["parallel"]` en `ifc-geometry` y `kernel-core`): `EvalTemplate` comparte tablas de solo lectura mediante `Arc<SharedTables>`, evalúa fragmentos en paralelo con `rayon` y reordena las salidas por orden determinista de entidad/malla. Verificado byte a byte frente al modo secuencial en `crates/kernel-core/tests/parallel_determinism.rs`, pero solo por debajo del presupuesto de triángulos instanciados y sin ejecutarse en CI; ambas cosas se corrigen en la sección 5.2.
  - Caché persistente en disco **`desktop/src/disk_cache.rs`** (`%LOCALAPPDATA%\VisorGuBIMGal\geometry-cache`, SHA-256 en Rust puro, política LRU 2 GiB, invalidación por huella del ejecutable/kernel).
  - Hilos dedicados por modelo en **`desktop/src/kernel_runtime.rs`**, puente IPC **`desktop/src/kernel_bridge.rs`** y transferencia binaria por **`WebView2 SharedBuffer`** (`ICoreWebView2Environment12` / `ICoreWebView2_17` con respaldo `/__kernel_bin/` en `desktop/src/host.rs`).
  - Adaptador **`src/infrastructure/kernel/NativeKernelAdapter.ts`** con extensión aditiva `KernelPort.openModelFromPath?` (`src/domain/kernel/KernelPort.ts`, `src/domain/files/FilePort.ts`, `src/infrastructure/files/DesktopFilePort.ts`), seleccionado automáticamente en escritorio desde `src/infrastructure/composition.ts`.
- **Archivos creados:**
  - `crates/kernel-core/Cargo.toml`
  - `crates/kernel-core/src/{lib.rs,batch_wire.rs,batches.rs,clash.rs,clash_dxf.rs,drawing.rs,encode.rs,json.rs,loaded.rs,section_grid.rs,shape.rs,wire.rs}`
  - `crates/kernel-core/tests/parallel_determinism.rs`
  - `crates/kernel-core/examples/bench_native.rs`
  - `desktop/src/{kernel_runtime.rs,kernel_bridge.rs,disk_cache.rs}`
  - `src/infrastructure/kernel/{NativeKernelAdapter.ts,batchWire.ts}`
  - `test/t178-native-kernel-e8-test.mjs`
- **Archivos modificados / movidos:**
  - `Cargo.toml`, `Cargo.lock`, `crates/ifc-geometry/src/{lib.rs,model.rs}`, `crates/wasm-api/Cargo.toml`, `crates/wasm-api/src/lib.rs` (eliminados de `wasm-api/src/` los 10 módulos movidos a `kernel-core/src/`).
  - `desktop/Cargo.toml`, `desktop/Cargo.lock`, `desktop/src/{main.rs,host.rs,logic.rs}`.
  - `src/domain/kernel/KernelPort.ts`, `src/domain/files/FilePort.ts`, `src/infrastructure/files/DesktopFilePort.ts`, `src/infrastructure/composition.ts`, `src/App.tsx`, `src/ui/components/GeometryCacheControl.tsx`, `src/ui/viewer/modelRetry.ts`.
  - `test/e2e/desktop-check.mjs`, `test/t169-desktop-test.mjs`.
- **Medición de rendimiento (fixture sintético de 20.000 muros, 21,88 MB, mediana de 3):**
  - WASM: 1,39 s total (flujo 1,22 s) → Nativo monohilo: 1,43 s (flujo 1,26 s) → Nativo `rayon`: **0,43 s total** (**flujo 0,245 s**, **5,1×** más rápido en flujo y **3,2×** en carga total).
  - `cargo deny check` limpio en raíz y en `desktop/` (sin dependencias MPL-2.0).

---

### Prioridad 2 — F6: Conjuntos de selección inteligentes + cursor CAD

- **Objetivo:** Reglas compuestas reutilizables (`Y` / `O`) persistidas en IndexedDB (`P1`) e integradas en búsqueda, visualización/leyenda, choques, QTO y 4D, junto con un cursor CAD de selección más intuitivo en el visor 3D.
- **Diseño y decisiones clave:**
  - Evaluador puro **`src/domain/selection/selectionSets.ts`**: soporta 6 tipos de criterio (`class`, `name`, `storey`, `material`, `property` con operadores `contains` / `equals` / `exists` / `gt` / `lt`, y `pkRange` sobre alineación LandXML), excluye `IfcSpace` por defecto, memoiza `getElementDetails`, y proporciona `selectionSetToClashSpecs` y `buildSelectionSetColorScheme` (coloración combinada con prioridad por orden y leyenda).
  - Almacén **`src/ui/stores/selectionSetsStore.ts`** persistido mediante `sessionDb.ts` (`selectionSets`) y `sessionSync.ts`.
  - Pestaña *Conjuntos* en **`src/ui/components/SearchPanel.tsx`** (crear/editar/evaluar/aislar/ocultar/colorear individual y combinado con leyenda en `ColorByBar.tsx` / `displayStore.ts`), e integración como Conjunto A / Conjunto B en **`src/ui/components/ClashPanel.tsx`**.
  - **Cursor CAD (`PICKER_CURSOR`):** cursor SVG de retícula/puntero CAD aplicado en `src/infrastructure/renderer/canvasInput.ts`, `WebGpuRenderer.ts` y `WebGl2Renderer.ts` durante el modo de selección, cambiando a `grabbing` únicamente al arrastrar para orbitar/desplazar.
- **Archivos creados:**
  - `src/domain/selection/selectionSets.ts`
  - `src/ui/stores/selectionSetsStore.ts`
  - `test/t179-selection-sets-f6-test.mjs`
- **Archivos modificados:**
  - `src/infrastructure/storage/sessionDb.ts`, `src/ui/stores/{sessionSync.ts,displayStore.ts,index.ts}`
  - `src/ui/components/{SearchPanel.tsx,ClashPanel.tsx,ColorByBar.tsx}`, `src/App.tsx`
  - `src/infrastructure/renderer/{canvasInput.ts,WebGpuRenderer.ts,WebGl2Renderer.ts}`
  - `src/ui/i18n/es.ts`, `src/ui/styles/index.css`

---

### Prioridad 3 — Q1: Mediciones / QTO, auditoría volumétrica `f64` y Excel `.xlsx`

- **Objetivo:** Panel interactivo de mediciones con agrupación multidimensional, control QA geométrico del volumen declarado frente a la malla cerrada `f64` y exportación nativa a Excel `.xlsx` de 3 hojas sin librerías externas.
- **Diseño y decisiones clave:**
  - Ampliación de **`src/ui/viewer/elementQuantities.ts`** (`resolveElementQuantitiesDetailed`, `classifyVolumeQaStatus`) reutilizando el cálculo existente sobre mallas `f64` y propiedades SI declaradas (`IfcQuantityVolume`, área, longitud, material): clasifica cada elemento en `ok`, `mesh-only`, `divergence` (umbral configurable, 5 % por defecto), `rejected` (`>10×`), `open-mesh` o `no-geometry`.
  - Motor **`src/ui/viewer/qtoEngine.ts`**: agrupa filas por `class`, `material`, `storey`, `pkBin` (tramos de PK sobre alineación LandXML) o `selectionSet` (F6), admite filtro por ámbito F6 y genera esquemas de coloración 3D por estado QA (`ColorOverrideKind: 'qto-qa'`).
  - Escritor Excel sin dependencias **`src/domain/spreadsheet/xlsxWriter.ts`** sobre el compresor ZIP propio (`zipArchive.ts`): produce libros OOXML `.xlsx` válidos con 3 hojas (`Resumen QTO`, `Detalle elementos`, `Avisos QA`), cadenas compartidas y escape XML estricto.
  - Nueva pestaña **QTO** en el panel inspector derecho (**`src/ui/components/QtoPanel.tsx`**) con progreso cancelable, despliegue por grupo, selección/encuadre en 3D, aislamiento/coloreado QA y exportación `.xlsx` / `.csv`.
- **Archivos creados:**
  - `src/domain/spreadsheet/xlsxWriter.ts`
  - `src/ui/viewer/qtoEngine.ts`
  - `src/ui/components/QtoPanel.tsx`
  - `test/t180-qto-q1-test.mjs`
- **Archivos modificados:**
  - `src/ui/viewer/{elementQuantities.ts,csvExport.ts}`
  - `src/ui/components/{PropertiesPanel.tsx,MeasureBar.tsx,ColorByBar.tsx}`, `src/App.tsx`
  - `src/ui/stores/{workspaceStore.ts,displayStore.ts}`, `src/infrastructure/storage/sessionDb.ts`
  - `src/ui/i18n/es.ts`, `src/ui/styles/index.css`

---

### Prioridad 4 — G1: Proyección real del modelo BIM sobre mapa GIS

- **Objetivo:** Proyectar modelos IFC georreferenciados sobre el mapa Leaflet (PNOA / OSM) con contornos vectoriales reales y/o vista cenital rasterizada desde la GPU alineada al norte geográfico.
- **Diseño y decisiones clave:**
  - Módulo puro **`src/domain/gis/gisProjection.ts`** + inversa **`latLngToMap`** en `src/domain/coordinates/Coordinates.ts`: calcula el marco geodésico (`computeModelGeoFrame`) compensando tanto la rotación de `IfcMapConversion` como la convergencia de meridianos UTM hacia el norte geográfico WGS84; extrae polilíneas compactas y envolvente convexa desde planta DXF en marco `map` (`parseDxfPlanLines`, `chainMapSegments`, `computeConvexHull2D`, `projectPlanToGisContours`).
  - Captura GPU fuera de pantalla **`captureOrthoTopDown`** (`RendererPort.ts`, `AutoRenderer.ts`, `WebGpuRenderer.ts`, `WebGl2Renderer.ts`, `Camera.ts`): guarda y restaura síncronamente pose, relación de aspecto y `eyeLock` de la cámara (sin parpadeo en el lienzo visible y antes de `mapAsync` en WebGPU), renderizando sobre fondo transparente (`alpha = 0`).
  - Integración en **`src/infrastructure/gis/LeafletService.ts`** y **`src/ui/components/GisMapPanel.tsx`**: selector de modo (`Marcador`, `Contornos`, `Vista cenital`, `Ambos`), deslizador de opacidad en vivo y botón de actualización manual de captura cenital.
- **Archivos creados:**
  - `src/domain/gis/gisProjection.ts`
  - `test/t181-gis-projection-g1-test.mjs`
- **Archivos modificados:**
  - `src/domain/coordinates/Coordinates.ts`, `src/domain/kernel/RendererPort.ts`
  - `src/infrastructure/renderer/{Camera.ts,AutoRenderer.ts,WebGpuRenderer.ts,WebGl2Renderer.ts}`
  - `src/infrastructure/gis/LeafletService.ts`, `src/ui/components/GisMapPanel.tsx`, `src/App.tsx`
  - `src/ui/i18n/es.ts`, `src/ui/styles/index.css`

---

### Prioridad 5 — L3: Alzado longitudinal desarrollado a lo largo del eje LandXML

- **Objetivo:** Generar alzados longitudinales desarrollados en coordenadas `(PK, Z)` a lo largo de ejes horizontales LandXML con rectas, curvas y clotoides, tanto en WASM como en kernel nativo de escritorio, con líneas ocultas, rayado, rasante `<ProfAlign>` y marcas de PK.
- **Diseño y decisiones clave:**
  - Motor geométrico en Rust **`crates/cad-slicer/src/developed.rs`** (`DevelopedAlignment`): proyecta mallas estancas de forma continua $C^0$ en `(PK, Z, profundidad lateral)` preservando la orientación dextrógira, ejecuta `cad-slicer` sobre el volumen completo para no romper lazos de corte ni rayado en extremos de tramo, y recorta finalmente el `Drawing` 2D al rango `[start_pk, end_pk]` (`clip_drawing`).
  - Codificación wire aditiva `kind = 4.0` en **`crates/kernel-core/src/drawing.rs`**, **`src/domain/drawings/DrawingTypes.ts`** y **`src/infrastructure/kernel/drawingRequest.ts`**; recompilado el binario WASM con `npm run kernel`.
  - Muestreo adaptativo sobre curvas/clotoides y superposición exacta de malla/rótulos de PK, cotas Z y rasante `<ProfAlign>` sobre SVG y DXF (`$EXTMIN`/`$EXTMAX`) en **`src/ui/viewer/alignmentDrawings.ts`** (`sampleDevelopedAlignmentSamples`, `parseDxfDrawingBounds`, `overlayDevelopedElevationAnnotations`, `generateDevelopedElevationSheet`).
  - Controles en **`src/ui/components/SectionDxfPanel.tsx`**: desplazamiento lateral (`+`/`−`), dirección de mirada (derecha/izquierda del eje), profundidad (`0 = solo corte`), rango `[PK inicio, PK fin]` y exportación DXF R12 + SVG.
- **Archivos creados:**
  - `crates/cad-slicer/src/developed.rs`
  - `test/t182-developed-elevation-l3-test.mjs`
- **Archivos modificados:**
  - `crates/cad-slicer/src/lib.rs`, `crates/kernel-core/src/drawing.rs`
  - `src/domain/drawings/DrawingTypes.ts`, `src/infrastructure/kernel/drawingRequest.ts`
  - `src/ui/viewer/alignmentDrawings.ts`, `src/ui/components/SectionDxfPanel.tsx`
  - `src/ui/i18n/es.ts`, `src/ui/styles/index.css`

---

### Prioridad 6 — S4D: Planificación 4D / línea temporal de obra

- **Objetivo:** Integrar una planificación 4D completa compatible con el esquema `construction_steps.json` (`godot_4d` v0.7.3 — MIT), con reproducción visual 3D en vivo, persistencia `P1`, intercambio estándar y filtrado temporal de choques.
- **Diseño y decisiones clave:**
  - Dominio puro **`src/domain/schedule4d/`**:
    - `types.ts`: `ConstructionSchedule`, `ScheduleStep` (`construct` / `demolish` / `temporary`), `StepState` (`pending` / `active` / `completed` / `removed`), `StepPsetFilter`, `PhaseAnchorGroup` y validadores.
    - `schedule.ts`: ordenación topológica de Kahn para dependencias Fin-a-Inicio (`depends_on` + `lag_days` positivo/negativo) con detección segura de ciclos (`cyclicStepIds`) y grupos resumen de fase `{ anchor_id, terminal_id }`; vinculación de elementos por conjunto F6 (`selection_set_id`), `ifc_guids`, `pset_filter` y clase/planta; `build4dVisualSnapshot` (visibilidad, modo fantasma, colores, leyenda y `presentMatches` con los elementos físicamente presentes en obra en la fecha activa); y `generateScheduleFromModel` (`storey` / `class` / `selectionSets`).
    - `exchange.ts`: importación/exportación **JSON** (objeto o matriz), **MS Project XML** (tareas resumen de fase `<Summary>1</Summary>` con metadatos `{ anchor_id, terminal_id }`, `<PredecessorLink>` + `<LinkLag>` y metadatos en `<Notes>`) y **CSV de 13 columnas** con BOM UTF-8 (`SCHEDULE_CSV_COLUMNS`).
  - Almacén **`src/ui/stores/schedule4dStore.ts`** persistido en IndexedDB (`P1`: `sessionDb.ts`, `sessionSync.ts`).
  - Nueva pestaña **4D** en el inspector derecho (**`src/ui/components/Schedule4dPanel.tsx`** + **`src/App.tsx`**): importación multi-formato, autogeneración desde IFC, exportación JSON/XML/CSV, alta inline de tareas, reproductor temporal (activar/salir de vista 4D, reproducir/pausar, paso diario, velocidad, deslizador, opciones visuales y recuentos por estado) y mini-Gantt por fases con cursor vivo y salto/aislamiento al hacer clic.
  - Filtro **«Filtrar choques por fecha 4D»** en **`src/ui/components/ClashPanel.tsx`**: intersecta Conjunto A y Conjunto B con `presentMatches` en `executeClashDetection`.
- **Archivos creados:**
  - `src/domain/schedule4d/{types.ts,schedule.ts,exchange.ts}`
  - `src/ui/stores/schedule4dStore.ts`
  - `src/ui/components/Schedule4dPanel.tsx`
  - `test/t183-schedule-4d-s4d-test.mjs`
- **Archivos modificados:**
  - `src/ui/stores/{index.ts,workspaceStore.ts,displayStore.ts,sessionSync.ts}`, `src/infrastructure/storage/sessionDb.ts`
  - `src/ui/components/{ColorByBar.tsx,ClashPanel.tsx,icons.ts}`, `src/App.tsx`
  - `src/ui/i18n/es.ts`, `src/ui/styles/index.css`

---

### Prioridad 7 — C18: Idiomas adicionales (`es`, `gl`, `en`)

- **Objetivo:** Completar la internacionalización con catálogos en gallego (`gl-ES`) e inglés (`en-US`), cambio de idioma reactivo en vivo sin recargar la escena 3D, persistencia en `P1` y eliminación de mensajes fijos en español en los adaptadores de infraestructura.
- **Diseño y decisiones clave:**
  - **`src/ui/i18n/format.ts`** y **`src/ui/i18n/index.ts`**: `LocaleId = 'es' | 'gl' | 'en'` (`es-ES`, `gl-ES`, `en-US`) respaldado por una señal reactiva `createSignal<LocaleId>` de `solid-js` (totalmente compatible tanto en el navegador como bajo Node ESM), de modo que `t(...)` y los formateadores `Intl` se actualizan instantáneamente sin desmontar WebGPU/WebGL2.
  - Catálogos completos **`src/ui/i18n/gl.ts`** y **`src/ui/i18n/en.ts`** tipados con `I18nCatalogue` (verificación en compilación + comprobación automatizada de paridad de claves, tipos de hoja y `{marcadores}` en `t156`).
  - Selector accesible (`data-testid="locale-select"`) en **`src/ui/components/Header.tsx`** conectado a `workspaceStore.setLocale` y persistido en IndexedDB (`VALID_LOCALES` en `sessionDb.ts`), actualizando además el mensaje inicial de barra de estado cuando procede.
  - Localización de todos los mensajes de progreso, diagnóstico, cancelación y error en **`AutoRenderer.ts`**, **`WasmKernelAdapter.ts`** y **`NativeKernelAdapter.ts`** bajo `infra.*`.
- **Archivos creados:**
  - `src/ui/i18n/{gl.ts,en.ts}`
- **Archivos modificados:**
  - `src/ui/i18n/{format.ts,index.ts,es.ts}`
  - `src/ui/components/Header.tsx`, `src/App.tsx`, `src/ui/stores/workspaceStore.ts`, `src/infrastructure/storage/sessionDb.ts`, `src/ui/styles/index.css`
  - `src/infrastructure/renderer/AutoRenderer.ts`, `src/infrastructure/kernel/{WasmKernelAdapter.ts,NativeKernelAdapter.ts}`
  - `test/t156-i18n-test.mjs`, `test/t174-session-persistence-test.mjs`

---

## 3. Matriz de verificación y comandos reproducibles

Todas las suites de verificación se ejecutaron al cierre del sprint con resultado limpio:

```bash
# 1. Verificación de tipos TypeScript (incluye paridad estructural de es/gl/en)
npm run typecheck

# 2. Pruebas unitarias en Node (registradas en package.json -> test:unit)
node --experimental-strip-types test/t156-i18n-test.mjs                  # 7/7 pass
node --experimental-strip-types test/t168-clash-test.mjs                 # 5/5 pass
node --experimental-strip-types test/t172-ui-stores-test.mjs             # 11/11 pass
node --experimental-strip-types test/t173-a11y-contrast-test.mjs         # 6/6 pass
node --experimental-strip-types test/t174-session-persistence-test.mjs   # 8/8 pass
node --experimental-strip-types test/t177-element-quantities-test.mjs    # 16/16 pass
node --experimental-strip-types test/t178-native-kernel-e8-test.mjs      # pass
node --experimental-strip-types test/t179-selection-sets-f6-test.mjs     # 6/6 pass
node --experimental-strip-types test/t180-qto-q1-test.mjs                # 2/2 pass
node --experimental-strip-types test/t181-gis-projection-g1-test.mjs     # 4/4 pass
node --experimental-strip-types test/t182-developed-elevation-l3-test.mjs # 3/3 pass
node --experimental-strip-types test/t183-schedule-4d-s4d-test.mjs       # 7/7 pass

# 3. Regresión visual y geométrica de planos 2D (SVG/DXF/PDF)
npm run test:drawings                                                    # 31/31 pass

# 4. Rust workspace, escritorio nativo, clippy y licencias
cargo test --workspace
cargo test --manifest-path desktop/Cargo.toml                            # 13/13 pass
cargo clippy --workspace --all-targets -- -D warnings
cargo clippy --manifest-path desktop/Cargo.toml --all-targets -- -D warnings
cargo deny check
cargo deny --manifest-path desktop/Cargo.toml check

# 5. Compilación de producción web y verificación escritorio
npx vite build                                                           # limpio
node test/e2e/desktop-check.mjs                                          # 8/8 pass (tras desktop:build)
```

---

## 4. Lista de verificación sugerida para auditoría externa

Para facilitar una auditoría exhaustiva por otro agente o revisor humano, se recomienda centrar la revisión en estos 8 puntos críticos:

1. **Seguridad de memoria y ciclo de vida `SharedBuffer` (E8):** revisar `desktop/src/host.rs`, `desktop/src/kernel_bridge.rs`, `desktop/src/kernel_runtime.rs` y `src/infrastructure/kernel/NativeKernelAdapter.ts` (liberación `releaseBuffer` + `kernel:releaseSharedBuffer`, prevención de fugas si un modelo cierra a medias, y validación de límites en `batchWire.ts`).
2. **Determinismo y concurrencia `rayon` (E8):** revisar `crates/ifc-geometry/src/model.rs` (`EvalTemplate`, `Arc<SharedTables>`) y `crates/kernel-core/tests/parallel_determinism.rs` para confirmar ausencia de condiciones de carrera y equivalencia exacta frente a WASM.
3. **Geometría desarrollada y recorte 2D (L3):** revisar `crates/cad-slicer/src/developed.rs` (`DevelopedAlignment`, cambios de signo de curvatura en clotoides, triángulos que cruzan el eje o los límites `[start_pk, end_pk]` y `clip_drawing`) junto con `src/ui/viewer/alignmentDrawings.ts` (`parseDxfDrawingBounds`, `overlayDevelopedElevationAnnotations`).
4. **Aislamiento de estado GPU en capturas fuera de pantalla (G1):** revisar `captureOrthoTopDown` en `WebGpuRenderer.ts` y `WebGl2Renderer.ts` (restauración síncrona de cámara/aspecto/`eyeLock`, liberación de texturas/búferes temporales, y gestión de rotación + convergencia de meridianos en `gisProjection.ts`).
5. **Integridad del escritor Excel `.xlsx` (Q1):** revisar `src/domain/spreadsheet/xlsxWriter.ts` (escape de caracteres XML especiales y control, fórmulas/cadenas compartidas, nombres de hoja válidos en Excel ≤31 caracteres) y el cálculo de divergencias QA en `elementQuantities.ts` / `qtoEngine.ts`.
6. **Robustez del motor 4D e intercambio (S4D):** revisar `src/domain/schedule4d/{schedule.ts,exchange.ts}` (ciclos en `depends_on`, desfase negativo, sanitización de fechas/campos al importar JSON/MS Project XML/CSV, y sincronización con `ClashPanel.tsx` y `App.tsx` al desactivar vista 4D).
7. **Arquitectura hexagonal, accesibilidad e i18n (F6, C18):** comprobar que ningún panel UI importa `filePort` directamente (`t172`), que no existan textos visibles fuera de `t()` ni marcadores desalineados entre `es`/`gl`/`en` (`t156`), y que no haya colores azules heredados fuera de tokens WCAG AA (`t173`).
8. **Persistencia `P1` ante datos corruptos (R8):** revisar `sanitizeSelectionSetsPayload`, `sanitizeSchedule4dPayload` y `sanitizeUiPrefsPayload` en `src/infrastructure/storage/sessionDb.ts` y el manejo de hidratación/limpieza en `src/ui/stores/sessionSync.ts`.

---

## 5. Corrección tras la auditoría independiente (Claude, 2026-12-04)

### 5.1 Alcance no declarado

La nota de la sección 1 describe como «previos a este sprint» archivos que añade el propio commit `65c08fd` (según `git log`, ninguno existía antes). No figuraban en `14_next_sprint_backlog.md` ni en el mensaje del commit:

- **Sistema de complementos:** `docs/plugins.md`, `plugin/.gitkeep`, `src/domain/plugins/PluginApi.ts`, `src/ui/plugins/{pluginLoader.ts,pluginRegistry.ts}`, `src/ui/components/PluginPanelHost.tsx`, `test/t176-plugin-api-test.mjs`.
- **Archivos externos en escritorio:** órdenes `pickFile` y `fetchExternalFile` en `desktop/src/host.rs` (archivo local, carpeta sincronizada de OneDrive o libro de Microsoft 365 abierto con Excel mediante COM) y `src/domain/spreadsheet/xlsxReader.ts`.

Nick decidió el 2026-12-04 mantener el sistema de complementos y endurecerlo.

### 5.2 Hallazgos y correcciones (rama `fix/audit-65c08fd`)

| # | Hallazgo en `65c08fd` | Corrección |
|---|---|---|
| 1 | **Inyección de órdenes:** `fetchExternalFile` componía la orden de PowerShell con la URL de la página y solo duplicaba la comilla ASCII; PowerShell también cierra cadenas con `‘` `’`. Reproducido con un `Write-Output` inofensivo. | La URL y el destino llegan por variables de entorno a un guion fijo (`-EncodedCommand`, sin `ExecutionPolicy Bypass`). Solo `https` en `*.sharepoint.com`, `onedrive.live.com` y `d.docs.live.net`, con confirmación nativa del usuario por URL y sesión. Excel abre el libro con `AutomationSecurity = 3` y sin eventos (sin macros). |
| 2 | **Lectura de cualquier archivo local:** la página podía nombrar cualquier ruta (rompía la regla de E9 de `logic.rs`: solo archivos elegidos por el usuario) y el anfitrión la tocaba en disco (una ruta UNC conecta con ese servidor). | `pickFile` concede el archivo elegido y devuelve un `grantId` opaco, persistente entre sesiones (`%LOCALAPPDATA%\VisorGuBIMGal\file-grants.json`). `fetchExternalFile` solo acepta un `grantId` o la ruta exacta de un archivo concedido, comparada como texto. Las respuestas ya no incluyen `resolvedPath`. |
| 3 | Exportación Excel QTO: `RangeError` a partir de ~100 000 filas (`Math.max(...filas)`), sin capturar en el panel. | Bucle; el panel muestra el error (`qto.exportFailedStatus`). `t180` con 200 000 filas. |
| 4 | `parallel_determinism` no se ejecutaba en CI (función `parallel` desactivada: «running 0 tests»). | Pasos de CI con `--features parallel` (Clippy y prueba). |
| 5 | En paralelo, cada evaluador de hilo tenía su propio presupuesto de 1 M de triángulos instanciados: por encima, el escritorio instanciaba formas que WASM no. | Los hilos registran las formas usadas y `GeometryStream` aplica el presupuesto una vez, en orden de elementos. Prueba con modelo generado (400 productos, 40 formas repetidas) que fallaba antes. |
| 6 | MS Project: vínculos CC/FF/CF importados como FC sin aviso; exportación en días laborables de 8 h (MS Project los extiende sobre fines de semana). | Exportación en días transcurridos (`DurationFormat`/`LagFormat` 8); la importación respeta el formato y `MinutesPerDay` y avisa de vínculos no FC y posposiciones en porcentaje. Pendiente de comprobar en MS Project o ProjectLibre. |

Vueltas a ejecutar en la rama y en verde: `cargo test --workspace`, `cargo clippy` (espacio de trabajo, `kernel-core --features parallel` y `desktop/`, con `-D warnings`), pruebas de `desktop/`, `npm run typecheck`, `test:unit`, `test:drawings` (31/31) y `vite build`. No se volvieron a ejecutar `cargo deny` ni `test/e2e/desktop-check.mjs`.

## 6. Segunda auditoría (Gemini, 2026-12-05) y correcciones

Gemini auditó `db5a444..37d3f93` y encontró tres fallos que bloqueaban la PR, dos graves en las propias correcciones y varios medios y leves. Dejó sin confirmar arreglos parciales de H-01, H-02, M-02 y M-03; Claude los revisó, corrigió dos puntos y terminó el resto.

| # | Hallazgo | Corrección |
|---|---|---|
| C-01 | `TC-007` fallaba en `gpu`, `gl2` y `none`: con el modo «contornos» por defecto (G1), el modelo georreferenciado perdía su chincheta y la prueba abría la de `SimpleWall.ifc` (Boston). | Cada modelo con posición conserva su chincheta en todos los modos; los contornos y la imagen cenital solo añaden su forma. |
| C-02 | `A3` (a11y) esperaba `tab-dxf` tras `ArrowRight` en `tab-props`. | El orden real es `props, qto, schedule4d, dxf…`: la prueba espera `tab-qto`. Misma comprobación, nuevo orden de pestañas. |
| C-03 | `D7` (escritorio): `net::ERR_FILE_NOT_FOUND` al pedir `plugin/manifest.json` en una copia limpia. | `vite build` escribe `{"plugins":[]}` si no hay manifiesto; el servidor de desarrollo lo sirve igual. |
| H-01 | `CLOUD_FETCH_SCRIPT`: `..` en la URL salía de la carpeta de OneDrive; `allowedExtensions` se ignoraba con URL; sin tiempo límite; instantáneas sin borrar. | (Gemini) rechazo de `.`/`..` crudos o codificados; ruta canónica comprobada en PowerShell y en Rust (`is_within_dir`) más la extensión; 60 s de límite; caché borrada al recargar o cerrar. (Claude) Excel vuelve a recibir la consulta de la URL (`edit.aspx?resid=…` dejaba de abrir), solo se quita el fragmento. |
| H-02 | En paralelo, la cola final de menos de 64 elementos usaba el evaluador principal sin el presupuesto de instancias. | (Gemini) la cola pasa por la misma ola paralela. Prueba con 520 bloques; Claude comprobó que falla sin el arreglo (`batch #0 byte mismatch on 520 repeated blocks, budget 12`). |
| M-01 | Exportar PDF tras un plano L2/L3 avisaba «sin plano» (L3) o exportaba el plano anterior (L2). | El PDF imprime la hoja de alineación en pantalla; L2 descarta el dibujo anterior del núcleo. |
| M-02 | L3: geometría más allá del centro de curvatura invertía el PK; los modelos federados con distinta `IfcMapConversion` quedaban mal situados. | (Gemini) recorte en la zona singular y subdivisión por PK. (Claude) el panel dibuja en marco `map` cuando hay varios modelos con conversiones distintas (`developedElevationFrame`). |
| M-03 | Escritorio: `onModelCrash` nunca se avisaba; cerrar durante la apertura dejaba un hilo zombi; una caché `.gbc` dañada fallaba en cada apertura. | (Gemini) `catch_unwind`, cancelación de apertura, purga de `.gbc`. (Claude) solo un hilo muerto se trata como caída: el anfitrión marca la respuesta con `fatal: true`; antes cualquier error `internal` cerraba el modelo. |
| M-04 | 4D: prioridad fija de estados (un elemento construido y luego demolido salía «completado» antes de construirse); el filtro 4D de choques quitaba los elementos sin programar; hitos `PT0H0M0S` como tareas; WBS repetidos se pisaban. | Estado por ciclo de vida en orden temporal; el filtro conserva los no programados cuando la vista 4D los muestra y detecta coincidencias vacías por paso; hitos de 0 días (también `<Milestone>1`); ids repetidos con sufijo. El color del paso sigue siendo solo del Gantt, a propósito: todos los pasos tienen uno de la paleta. |
| M-05 | F6: propiedad sin valor activa; rango de PK que alcanzaba elementos más allá de los extremos del eje; eje con nombre ausente sustituido por el primero; caché sin invalidar con LandXML o ediciones F5. | Corregidos los tres; la caché se invalida al cambiar los ejes o el árbol de un modelo. |
| L-01..L-03, L-05 | HTML sin escapar en popups de Leaflet; prefijo de ruta y `%2e%2e`/`?.js` en complementos; barras de `makensis`; relleno con `& ~3`, apóstrofos en nombres de hoja, destinos relativos en `xlsxReader`. | Corregidos. |
| L-04 | Etiquetas de medición y búsqueda fijadas al idioma inicial. | Ahora reactivas. |
| L-06 | CI no se ejecutaba al empujar ramas `fix/**`. | Añadido el disparador. |

**Segunda ronda (2026-12-05, a petición de Nick), lo que quedaba abierto:**

| Punto | Qué se hizo | Prueba |
|---|---|---|
| Textos en español | `formatCriterionChip`, valores por defecto e importación/exportación 4D, errores de `xlsxReader`, `DesktopFilePort` y `gltfExport`, y los mensajes del Worker del kernel WASM salen de los catálogos. El anfitrión de escritorio tiene su propio catálogo (`desktop/src/i18n.rs`, unos 54 mensajes: errores, fases de progreso y diálogos nativos). La página le dice su idioma con `setLocale` (`src/infrastructure/desktop/hostLocale.ts`), y al Worker con `set-locale`, al arrancar y en cada cambio. | t178 (envíos de `setLocale`); pruebas de `i18n.rs` (mismos huecos `{}` en los tres idiomas); t156 (paridad de catálogos); `desktop-check` D8 (el anfitrión responde en inglés, en gallego y de nuevo en el idioma previo). |
| Capas | Los catálogos y `t()` pasan a `src/shared/i18n` (`src/ui/i18n` los reexporta). `zipArchive` y `clashRoundTrip` pasan a `domain`. Los tipos que guarda la sesión (BCF, vistas guardadas, regla de visualización, sección, preajuste de choques, pestañas) pasan a `domain`, y los módulos de `ui` los reexportan. `GeometryCacheControl` recibe el kernel por props en vez de importar la infraestructura. | t169: `domain` y `shared` no importan `infrastructure` ni `ui`, e `infrastructure` no importa `ui` (falla si se añade una importación así). |
| `docs/05` | Revisión 16: `getCacheUsage?()` y `clearCache?()` documentados, sin cambiar código ni formatos. **Pendiente del ack de Gemini y DeepSeek (R4).** | — |
| `closed` paralelo | Una forma compartida calcula si es cerrada al guardarse, así que su primer uso da la misma pista que los siguientes, en cualquier trozo paralelo. | `a_kept_shape_reports_closed_on_its_first_use_too` (fallaba antes: `None` en el primer uso); `parallel_determinism`. |
| Excel colgado | El guion escribe el PID de Excel (`EXCELPID\|n`, por `GetWindowThreadProcessId` sobre `Excel.Hwnd`). Si vence el plazo, el anfitrión cierra PowerShell y luego ese Excel con `taskkill /FI "IMAGENAME eq EXCEL.EXE"`, que nunca cierra otro programa con un PID reutilizado. | Prueba de `parse_excel_pid`. Probado a mano con Excel real: el PID es el de `EXCEL`, `taskkill` lo cierra y deja vivo un proceso que no es Excel. |
| `registerIfcPath` | La página solo puede volver a pedir por ruta un archivo que el usuario ya dio al anfitrión; cualquier otra ruta devuelve `null`. En el anfitrión de depuración, `GUBIM_DESKTOP_TEST_REGISTER_ANY` lo permite para la lectura de 300 MB de D3. | Prueba `only_a_file_the_user_gave_counts_as_granted`; `desktop-check` D3 (anfitrión de publicación: ruta dada aceptada, ruta ajena rechazada). |

**Sigue sin hacer:** el intercambio con MS Project no se ha abierto en MS Project ni en ProjectLibre (ninguno está instalado en este equipo). El color del paso sigue siendo solo del Gantt, a propósito (M-04). D3 mide ahora la memoria con el anfitrión de depuración, no con el de publicación: la lectura por rangos es el mismo código, pero sin optimizar.

## 7. Coordenadas, CSV de puntos y líneas de arista (2026-12-05, a petición de Nick)

Tres herramientas nuevas en la barra de medición, pensadas sobre todo para puentes. No cambian `KernelPort`, `RendererPort` ni `GeometryBatch` (R4).

| Herramienta | Qué hace | Dónde |
|---|---|---|
| **Coordenadas** | Antes del clic, una etiqueta junto al cursor da X, Y y Z del punto ajustado (vértice, arista o superficie), al milímetro; el clic lo guarda en pantalla y en la lista. Son las coordenadas del IFC: en el puente de viga cajón ya son de proyecto (X ≈ 263 830, Y ≈ 4 751 900). | `measure.ts` (`coordinate`), `MeasureOverlay.tsx` |
| **CSV de puntos** | Botón «CSV» en la fila «Puntos»: una fila por punto de cada medición de coordenadas y de cada línea de arista, con modelo, clase IFC, nombre y `GlobalId` del elemento de cada punto. UTF-8 con BOM, CRLF, separador coma. | `coordinatesCsv.ts`, `App.tsx` (`handleExportCoordinates`) |
| **Línea de arista** | Al pasar por encima se resalta la arista bajo el cursor; el clic sigue esa arista por las esquinas mientras gire menos de 30° hacia el tramo más recto, en ambos sentidos, y continúa por los elementos vecinos de la misma clase IFC (soldadura a 1 mm). Da longitud, número de puntos y todos los puntos en orden. En el puente de viga cajón, un clic en el primer vano recorre los 7 `IfcBeam` de la viga (p. ej. 142,842 m y 131 puntos por el borde superior); la clase deja fuera las 5 627 barras de armado que hay dentro. | `edgeChain.ts`, `snap.ts` (`snapEdge`), `MeasureController.ts`, `elementIndex.ts` |

Los vecinos se buscan por cajas de elemento que el hilo principal reúne del propio flujo de geometría (`elementBoxes.ts`, unos 170 ms para los 14 M de vértices del puente de 119 MB), sin preguntar al núcleo. Donde una malla tiene una unión en T (una arista larga sobre dos cortas), el recorrido toma el paso más corto entre los igual de rectos (0,5°), así que la línea es la misma desde cualquier arista suya.

**Modelos de prueba:** los dos IFC de Allplan (`Puente_Viga_Cajon_ALLPLAN.ifc`, `Puente_Vigas_Prefabricadas_ALLPLAN.ifc`) están en `test/models/bridges/`, fuera de git. `t184` y la batería E2E `bridges` los usan; sin ellos se saltan, salvo con `GUBIM_REQUIRE_MODELS=1`, que los exige.

| Prueba | Comprueba |
|---|---|
| `t184` (19) | Cajas `f32`, `q16` e instancias; cadenas: curva, esquina de 90°, vecino cargado al llegar, bucle cerrado, bifurcación, unión en T, tope de puntos; `snapEdge`; textos y CSV. Con los modelos: cajas frente a mallas (2 mm), viga prefabricada de 43,339 m que no pasa al vano siguiente, borde curvo del tablero (177,655 m, 71 puntos), las seis líneas que cruzan los 7 tramos de la viga cajón y que cada una de las más de 200 aristas sobre ellas da la misma línea. |
| `bridges` (E2E, `gpu`/`gl2`/`none`, 8) | Con el ratón: resalte de la arista apuntada, línea completa igual a la del núcleo en Node, lectura X/Y/Z de una esquina antes y después del clic, CSV (filas, orden, `GlobalId` de los 7 tramos) igual al archivo descargado, apertura del puente prefabricado, sin errores de consola. |

El borde superior de la viga cajón queda dentro de la losa de acera (`Acera izquierda`, z 1119,60–1121,56), así que no se ve desde ningún lado: para seguirlo hay que ocultar la acera. La E2E apunta a la primera de las seis líneas que se ve (la de 138,879 m bajo el voladizo).
