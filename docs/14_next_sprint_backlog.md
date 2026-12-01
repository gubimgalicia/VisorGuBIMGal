# 14 — Planificación y backlog del siguiente sprint

**Repositorio de trabajo:** `NickNunes26/VisorGuBIMGal`  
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
| **C18** | **Idiomas adicionales (`es`, `gl`, `en`)** (catálogos en gallego e inglés, selector conectado a `setLocale`, eliminar textos fijos en español en `AutoRenderer`/`WasmKernelAdapter`) | M | **Aplazado** (en reserva) |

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

## Próximo sprint (priorizado por el propietario el 2026-11-29)

| Prioridad | ID | Elemento | Tamaño | Dependencias |
|---|---|---|---|---|
| **1** | **E8** | **Kernel nativo en Rust (`x86-64`) en la carcasa de escritorio `desktop/`** (compilar los mismos crates del kernel sin límite de 4 GB WASM ni copia de archivos por red local: extraer los módulos puros de `crates/wasm-api/`, alojar el gestor de modelos en hilos de fondo dentro de `desktop/`, transferencia binaria de lotes de geometría vía `WebView2 SharedBuffer`, segundo adaptador `NativeKernelAdapter` con `openModelFromPath?` en `KernelPort` elegido en `composition.ts`; Fase 2 opcional: evaluación multihilo con `rayon` + caché local en disco equivalente a OPFS) | L | E9 (hecha) |
| **2** | **G1** | **Proyección real del modelo BIM sobre el mapa GIS (`GisMapPanel` / `LeafletService`)** — sustituir el marcador puntual solitario por una proyección georreferenciada real del modelo (usando `IfcMapConversion` / `localToMap` y `mapToLatLng`) con dos modos seleccionables y combinables: **(a) Contornos vectoriales** (huella/planta del modelo extraída con `cad-slicer` en marco `map` y proyectada a polilíneas/polígonos Leaflet sobre PNOA/OSM) y **(b) Vista cenital rasterizada («captura superior»)** (render ortográfico cenital con fondo transparente orientado al norte geográfico superpuesto sobre el mapa con control de opacidad y selector `Marcador` / `Contornos` / `Vista cenital` / `Ambos`) | M | Ninguna |
| **Reserva** | **C18** | **Idiomas adicionales (`es`, `gl`, `en`)** sobre la capa i18n existente | M | Ninguna |

---

## Backlog aprobado para iteraciones posteriores (2026-11-29)
*Propuestos y seleccionados por el propietario tras E8 y G1.*

| ID | Elemento | Tamaño | Notas técnicas / reutilización |
|---|---|---|---|
| **T1** | **Superficies LandXML `<Surfaces>` (terreno TIN) en 3D y planos L2** (parsear triángulos TIN en `landXml.ts`, renderizar malla de terreno en el visor y dibujar automáticamente la rasante de terreno natural/desmonte en secciones transversales por PK y perfil longitudinal L2; opcionalmente ampliar con MDT05 IGN de `godot_4d/terrain/spain_ign_provider.gd`) | M | Amplía `landXml.ts`, `alignmentDrawings.ts` y `RendererPort` |
| **Q1** | **Mediciones / QTO y control geométrico de volúmenes** (tabla agrupada por clase IFC, material, planta o tramo de PK sobre alineación, selección/aislamiento al pulsar fila, exportación CSV/Excel y aviso de QA cuando `IfcQuantityVolume` diverge del volumen real `f64` de la malla) | M | Reutiliza `getElementSnapshots` y volúmenes `f64` de `ifc-geometry` |
| **S4D** | **Planificación 4D / línea temporal de obra** (esquema compatible con `construction_steps.json` de [`NickNunes26/godot_4d`](https://github.com/NickNunes26/godot_4d) v0.7.3 — MIT: portar a `src/domain/schedule4d/` la lógica pura de `ConstructionSchedule` con `depends_on`/FS/`lag_days`, mapeo genérico de Psets `IfcMapping`/`IFCScheduleGenerator`, import/export **MS Project XML** con grupos de fase `{anchor_id, terminal_id}` y **CSV** de 13 columnas; estados `pendiente`/`en curso`/`completado`/`retirado` aplicados sobre visibilidad/fantasma/color-by existentes y filtro de choques por fecha) | L | Reutiliza directamente la lógica pura MIT de `Build4D` (`godot_4d`) |
| **F6** | **Conjuntos de selección inteligentes (*Selection Sets*)** (filtros compuestos por clase, propiedades, material y rango de PK, guardados en IndexedDB P1 y reutilizables en visibilidad, coloración, choques y QTO) | M | Extiende `SearchPanel`, `sessionDb.ts` (P1) y filtros de `ClashPanel` |
| **L3** | **Alzado longitudinal desarrollado a lo largo del eje LandXML** (cortar el modelo por la superficie vertical que sigue el eje en planta —rectas, curvas y clotoides— y desarrollarla en el plano: abscisa = PK, ordenada = cota Z, de modo que un puente curvo y en pendiente se dibuje recto, como en un alzado longitudinal por calzada: tablero, pilas, estribos, encepados y pilotes cortados y proyectados; desplazamiento lateral opcional respecto al eje (p. ej. el eje de cada calzada), profundidad de proyección a cada lado como en las secciones (0 = solo el corte), líneas ocultas y rayado, rasante `<ProfAlign>` y rótulos de PK superpuestos, rango PK inicio–fin y exportación DXF R12 + SVG desde `SectionDxfPanel`) | L | Nuevo tipo de corte «desarrollado» en `cad-slicer`: aproximar la traza por cuerdas con tolerancia (o corte exacto) y transformar cada punto a (PK, Z) con `AlignmentEvaluator` de `landXml.ts`; reutiliza el perfil L2 de `alignmentDrawings.ts` y combina con T1 (terreno) y P2 (cajetín). Pedido por el propietario el 2026-12-01 |
| **P2** | **Cajetín configurable (*Title Block*) en planos 2D (PDF/SVG/DXF)** (título de obra, eje/PK, escala, fecha, flecha de norte y logotipo opcional en `SectionDxfPanel` y planos de alineación L2) | S | Amplía `cad-slicer` / `alignmentDrawings.ts` y exportador PDF |

---

## Orden de ejecución recomendado
1. ~~**Pista 0:** **F1 → F2 → F3 → F4 → F5**~~ (**Completada**).
2. ~~**Ola 1 + Ola 2 + Pistas D y E:** **E9**, **U0 → U1 → U2**, **A1**, **P1**, **K1**, **L1 → L2**~~ (**Completadas** e integradas en `feat/integration-e9-wave2-l2`).
3. **Próximo sprint — Prioridad 1:** **E8** (benchmark rápido 184 MB+ nativo vs. WASM → extracción de fachada pura Rust → puente `SharedBuffer` + `NativeKernelAdapter` → fase multihilo `rayon` y caché en disco).
4. **Próximo sprint — Prioridad 2 (paralelizable con E8):** **G1** (proyección de contornos vectoriales + vista cenital ortográfica georreferenciada en `GisMapPanel`).
5. **Iteraciones siguientes (aprobadas):** **T1** (terreno LandXML TIN), **Q1** (mediciones/QTO), **S4D** (4D reutilizando lógica de `godot_4d`), **F6** (conjuntos de selección), **P2** (cajetín 2D) y **L3** (alzado longitudinal desarrollado por el eje).
6. **En reserva:** **C18** (`es`/`gl`/`en`) cuando se priorice.
