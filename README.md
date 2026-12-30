# VisorGuBIMGal — Visor BIM/GIS Web y de Escritorio

Visor BIM y GIS de código abierto ejecutado íntegramente en local (client-side), diseñado para abrir, federar, inspeccionar y coordinar archivos IFC (`IFC2X3`, `IFC4` e `IFC4X3`), contextualizarlos en mapas GIS y generar planos vectoriales 2D exportables sin subir nunca los modelos a ningún servidor.

**Demo en vivo (GitHub Pages):** <https://gubimgalicia.github.io/VisorGuBIMGal/>

## Características principales

- **100 % en local (Client-side):** Procesamiento íntegro de archivos IFC mediante nuestro kernel soberano en Rust (`crates/kernel-core/` compilado a WebAssembly en navegador con un Web Worker aislado por modelo, y nativo `x86-64` multihilo con `rayon` en escritorio Windows, **E8**), caché persistente de geometría en **OPFS** / disco local (hasta 2 GiB LRU) y persistencia local de sesión en **IndexedDB (P1)** (al recargar vuelven los modelos abiertos y el estado del visor, [`docs/18`](./docs/18_sesion_del_visor.md); también vistas guardadas, incidencias BCF con capturas, conjuntos inteligentes F6, planificación 4D, reglas/umbral de choques y preferencias de interfaz/idioma). Ningún archivo ni geometría sale del equipo. El GIS 2D y el GIS 3D, si se activan, piden a sus servidores las teselas de la zona.
- **Federación multimodelo y conjuntos inteligentes (F6):** Apertura e inspección simultánea de múltiples modelos IFC con identidad compuesta `(modelId, expressId)`, árbol espacial, panel de propiedades/cantidades, búsqueda avanzada, diagnósticos de carga y **conjuntos de selección inteligentes** (reglas compuestas Y/O por clase, nombre, planta, material, propiedad/cantidad y rango de PK LandXML) reutilizables en visibilidad, coloreado con leyenda, choques, QTO y 4D.
- **Renderizador propio WebGPU + WebGL2:** Pipeline gráfico nativo con respaldo automático a WebGL2, compresión de vértices (`q16`) y normales octaédricas, instanciación en GPU de formas repetidas, niveles de detalle adaptativos (LoD), descarte por frustum/caras traseras, aristas por profundidad y cursor CAD de selección.
- **Navegación, visualización, medición y QTO (Q1):** Órbita sobre el punto de superficie señalado, cubo de vistas, proyección perspectiva/ortográfica, recorrido por planta en primera persona con minimapa, corte 3D (plano, caja y por cara en cualquier ángulo), aislar/ocultar/fantasma, color por propiedad/clase/planta/material/QA/4D, vistas guardadas, monitor de rendimiento, mediciones en `f64` (distancia, desnivel, área, ángulo, coordenadas X/Y/Z y **líneas de arista** que siguen un borde de punta a punta a través de los elementos vecinos de la misma clase, p. ej. una viga cajón por todos sus tramos) con ajuste a vértices/aristas y exportación de los puntos a CSV y panel interactivo **QTO / Mediciones** con auditoría geométrica de volúmenes (`IfcQuantityVolume` frente a malla cerrada `f64`) y exportación directa a Excel `.xlsx` (3 hojas, sin dependencias externas) y CSV.
- **Planos 2D vectoriales (DXF, SVG y PDF) y alineaciones LandXML (L1–L3):** Cortes en planta, sección, plano arbitrario por cara y **alzado longitudinal desarrollado a lo largo de ejes curvos y en pendiente (`L3`)** sobre modelos federados mediante el motor propio `cad-slicer`, con líneas ocultas, tramas por material, rótulos de espacios (`IfcSpace`) con área, cotas generales y exportación a DXF R12, SVG y PDF vectorial a escala (`1:50`, `1:100`, `1:200` en A4/A3) con aviso de desbordamiento. Importador LandXML independiente (`.xml`/`.landxml`) con visualización del eje en 3D y mapa GIS, secciones transversales por PK (individual y lote `.zip` cada N m, desde 1 mm, con todas las secciones juntas en `secciones_all.dxf`), planta del eje con rótulos de PK, perfil longitudinal con guitarra (`<Profile><ProfAlign>`) y alzado desarrollado con rasante y marcas de PK.
- **Coordinación openBIM y planificación 4D (S4D):**
  - **BCF 3.0 / 2.1:** importar y exportar temas, comentarios y puntos de vista 3D con miniatura PNG.
  - **IDS 1.0:** validación de especificaciones `.ids` de buildingSMART con aislamiento de incumplimientos.
  - **Comparación de modelos:** diferencias por `GlobalId` (añadidos, eliminados, cambiados por tipo/nombre/propiedades/geometría) y vista coloreada.
  - **Detección de interferencias (Clash Detection) y planos DXF por alineación LandXML (F1–F5, K1):** choques duros y blandos (con holgura y umbral mínimo de penetración en mm), reglas por clase IFC/planta o conjuntos F6, filtro opcional por fecha activa 4D, punto de máxima penetración y volumen CSG, aislamiento de pares, guardado como incidencia BCF (`Clash`), exportación por lotes a `.zip` de secciones transversales DXF perpendiculares a ejes LandXML (`individual/` + `clashes_all.dxf` + `summary.csv` + vista previa SVG) y reimportación round-trip DXF → parcheo quirúrgico STEP IFC.
  - **Planificación 4D / línea temporal de obra (S4D):** motor de ruta crítica con los cuatro tipos de vínculo y demora, restricciones de fecha, calendario laboral, EDT de varios niveles, avance y línea base, autogeneración desde IFC, enlace por conjuntos F6 / `GlobalId` / `Pset` / clase / planta, importación y exportación **JSON**, **MS Project XML** y **CSV**, importación de **Primavera P6 (`.xer`)**, reproducción temporal en vivo en 3D y sincronización con el filtro temporal de choques.
  - **Planificador Gantt:** ventana propia con filtros, edición en bloque, deshacer, comprobación de calidad del plan, diagrama espacio-tiempo por PK e impresión a PDF.
  - **Constructibilidad:** grúas torre y móviles y bombas de hormigón situadas en obra, con comprobación de alcance, carga, trayectoria de montaje, apoyos y zonas de trabajo simultáneas.
  - **Exportación glTF/GLB:** exportación de la escena visible a `.glb` 2.0.
- **Colocación por georreferencia:** cada modelo se sitúa por la suya, también al medir, cortar, buscar choques y generar planos ([docs/17](docs/17_colocacion_georreferencia.md)).
- **GIS 3D:** terreno bajo los modelos georreferenciados de cualquier país, con ortofotos, mapas base y capas WMS de catastro, zonas inundables y geología, cada una con sus créditos ([docs/19](docs/19_capas_gis.md)).
- **Contexto GIS 2D con proyección BIM real (G1):** Mapa Leaflet con capas IGN PNOA (WMS) y OpenStreetMap, transformación geodésica con Proj4js (`IfcMapConversion` / UTM `EPSG:25829`, `EPSG:25830` y otros CRS), ejes LandXML proyectados, proyección real de **contornos vectoriales** y **vista cenital ortográfica transparente desde GPU** (con control de opacidad y selector de modo) y estado explícito sin conexión.
- **Interfaz CAD/BIM accesible y multilingüe (U0–U2, A1, C18):** Migrada a SolidJS con espacio de trabajo CAD en modo oscuro (paleta Galicia con contraste verificado WCAG 2.1 AA), navegación por teclado y atajos CAD (`F`, `H`, `I`, `M`, `Esc`, `1–6`), `:focus-visible`, `aria-live` y cambio de idioma reactivo en vivo entre **español (`es`)**, **gallego (`gl`)** e **inglés (`en`)** persistido en IndexedDB.
- **Aplicación de escritorio Windows con kernel nativo `x86-64` (E9, E8):** Carcasa propia en Rust puro (Win32 + WebView2, sin Tauri ni dependencias MPL-2.0) con ejecución nativa del kernel Rust (`rayon` paralelo determinista, `WebView2 SharedBuffer` sin copias HTTP, caché local en disco de 2 GiB LRU, sin límite de 4 GiB de WASM), apertura por doble clic en `.ifc`, instancia única, diálogos nativos, `FilePort` desacoplado en `composition.ts`, actualizador que verifica la firma Ed25519 de cada versión e instalador NSIS sin firmar.

## Pila tecnológica

- **Frontend:** TypeScript, SolidJS, Vite 7.
- **Kernel soberano (Rust → WASM, `crates/`):**
  - `step-parser`: lector léxico e índice STEP ISO 10303-21.
  - `ifc-schema`: tablas de esquemas `IFC2X3`, `IFC4` e `IFC4X3`.
  - `spatial-tree`: árbol espacial, propiedades, cantidades, materiales y georreferenciación.
  - `ifc-geometry`: evaluación geométrica en `f64`, B-splines/NURBS, alineaciones IFC 4.3 y CSG propia.
  - `cad-slicer`: corte vectorial 2D, proyección con líneas ocultas (BVH), alzado longitudinal desarrollado (`developed.rs`), tramas, espacios, cotas y salida DXF R12 / SVG.
  - `clash-detector`: BVH 3D, fase estrecha triángulo-triángulo / distancia mínima en `f64` y volumen CSG.
  - `kernel-core`: fachada pura en Rust sin dependencias WASM (lotes binarios `batch_wire`, evaluación paralela determinista con `rayon`, planos y choques) compartida entre `wasm-api` y el escritorio nativo `desktop/`.
  - `wasm-api`: envoltorio delgado WebAssembly (`wasm-bindgen`) sobre `kernel-core`.
- **Renderizado:** `WebGpuRenderer` y `WebGl2Renderer` propios (sin motores 3D externos).
- **GIS:** Leaflet en 2D, terreno propio sobre el renderizador en 3D y Proj4js para las coordenadas.
- **CI/CD y publicación:** GitHub Actions (`ci.yml`, `deploy-pages.yml` en GitHub Pages y `release-desktop.yml` bajo etiqueta `v*`).

## Desarrollo local y pruebas

Requisitos: Node.js 22.13+, pnpm 11, Rust con el target `wasm32-unknown-unknown` y `wasm-bindgen-cli`.

Cada versión se declara una sola vez y el CI la lee de ahí: Node.js, Rust y cargo-deny en `toolchain`, dentro de `package.json`; pnpm en `devEngines`, en el mismo archivo; `wasm-bindgen` en `Cargo.toml`. Para actualizar una, cambia solo ese valor.

Las dependencias se gestionan solo con pnpm (`npm install -g pnpm@11`); usa automáticamente la versión exacta fijada en `package.json`. Las protecciones contra paquetes maliciosos están en `pnpm-workspace.yaml`: 7 días de espera para versiones nuevas y sin scripts de instalación.

```bash
pnpm install
pnpm run kernel        # Compila el kernel Rust a WASM y genera bindings en src/infrastructure/kernel/pkg/
pnpm run dev           # Servidor de desarrollo Vite
pnpm run build         # Compila kernel + verificación TypeScript + paquete web (dist/)
pnpm run typecheck     # Verificación de tipos TypeScript
```

### Batería de pruebas

```bash
pnpm run test:unit                                    # Suites unitarias en Node (test/t*.mjs)
pnpm run test:drawings                                # 31 pruebas de regresión visual y geométrica 2D (SVG/DXF/PDF)
pnpm run test:e2e                                     # Suites en navegador (test/e2e/), cada una en WebGPU, WebGL2 y sin adaptador
pnpm run bench                                        # Banco de rendimiento del kernel (D2)
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace                               # Pruebas unitarias y de integración en Rust (las de desktop/ van aparte)
cargo test -p kernel-core --features parallel --test parallel_determinism   # kernel multihilo de escritorio = secuencial, byte a byte
```

### Escritorio (Windows)

```bash
pnpm run build:desktop   # Paquete web con base relativa (./)
pnpm run desktop:build   # Ejecutable e instalador NSIS sin firmar en desktop/target/release/bundle/ (necesita NSIS 3)
pnpm run desktop:dev     # Servidor Vite + carcasa apuntando a él
node test/e2e/desktop-check.mjs   # Comprobación de la carcasa real (tras desktop:build)
```

## Documentación técnica

La documentación técnica completa se organiza en [`docs/`](./docs/00_index.md):

- [Índice de documentación](./docs/00_index.md)
- [01 — Arquitectura y especificación del visor](./docs/01_architecture_viewer.md)
- [02 — Análisis de riesgos técnicos y mitigaciones](./docs/02_technical_risks.md)
- [03 — Especificación del kernel BIM/CAD soberano (Rust/WASM)](./docs/03_sovereign_kernel_spec.md)
- [04 — Plan de trabajo paralelo](./docs/04_team_distribution.md)
- [05 — Contrato del kernel y del renderizador](./docs/05_kernel_contract.md) (v2, revisión 17)
- [06 — Hoja de mejoras y su estado](./docs/06_mejoras.md)
- [08 — Estudio de modelos reales](./docs/08_model_survey.md)
- [09 — Compresión de vértices e instanciación](./docs/09_propuesta_instancias_compresion.md)
- [10 — Niveles de detalle (A14)](./docs/10_lod.md)
- [11 — Detección de interferencias (C22)](./docs/11_clash.md)
- [12 — Planos DXF de choques por alineación LandXML (F1–F5)](./docs/12_clash_alignment_dxf.md)
- [13 — Rediseño UI/UX y migración a SolidJS (U0–U2)](./docs/13_ui_redesign_solidjs.md)
- [14 — Planificación y backlog del sprint](./docs/14_next_sprint_backlog.md)
- [15 — Registro de auditoría del sprint 2026-12 (E8–C18)](./docs/15_sprint_2026_12_audit_log.md)
- [16 — Coordinación del planificador Gantt 4D](./docs/16_gantt_coordination.md)
- [17 — Colocación de cada modelo por su georreferencia](./docs/17_colocacion_georreferencia.md)
- [18 — La sesión del visor](./docs/18_sesion_del_visor.md)
- [19 — Capas GIS del visor 3D](./docs/19_capas_gis.md)
- [API de extensiones (Plugins)](./docs/plugins.md)

## Hoja de ruta

- [x] **Fase 0 (Spike técnico):** Validación de WebGPU/WASM, federación básica y planos 2D.
- [x] **Fase 1 (MVP BIM):** Kernel soberano en Rust/WASM, renderizador WebGPU/WebGL2, federación, árbol espacial y panel de propiedades.
- [x] **Fase 2 (Planos y coordinación):** Cortes 2D (DXF R12, SVG, PDF vectorial), mediciones/CSV, BCF 3.0, IDS 1.0, comparación de modelos, exportación GLB y detección de interferencias.
- [x] **Fase 3 (GIS y rendimiento):** Integración Leaflet + Proj4js con estado sin conexión, caché OPFS, compresión `q16`, instanciación en GPU y LoD adaptativo.
- [x] **Fase 4a (CI/CD y caché local):** CI completo en GitHub Actions (`rust`, `licences`, `web`, `bench`, `browser`), despliegue continuo en GitHub Pages y caché de geometría en OPFS.
- [x] **Fase 4b (Escritorio soberano, rediseño CAD, persistencia, accesibilidad y LandXML):** Carcasa propia Win32 + WebView2 sin Tauri ni MPL-2.0 (**E9**), migración a SolidJS (**U0–U2**), persistencia de sesión en IndexedDB (**P1**), auditoría de accesibilidad y paleta Galicia WCAG AA (**A1**), umbral de penetración de choques (**K1**) e importador/planos por alineación LandXML (**L1–L2**).
- [x] **Sprint 2026-12 (completado):**
  - [x] **Prioridad 1 — E8 (L):** Kernel nativo en Rust (`x86-64`) dentro de la carcasa de escritorio `desktop/` (sin límite de 4 GB WASM, transferencia por `WebView2 SharedBuffer`, evaluación paralela determinista con `rayon` —5,1× más rápida en el flujo de 20.000 muros— y caché local en disco de 2 GiB LRU).
  - [x] **Prioridad 2 — F6 (M):** Conjuntos de selección inteligentes (*Selection Sets*) por clase IFC, nombre, planta, material, propiedades/cantidades (`contiene`, `igual`, `existe`, `>`, `<`) y rango de PK LandXML, persistidos en IndexedDB (`P1`) y reutilizables en visibilidad, coloración con leyenda, `ClashPanel`, QTO y 4D (junto con cursor CAD de selección en el visor 3D).
  - [x] **Prioridad 3 — Q1 (M):** Panel interactivo **QTO / Mediciones** agrupado por clase IFC, material, planta, tramo de PK (LandXML) o conjunto inteligente F6, aislamiento/encuadre desde filas, control QA geométrico de volúmenes (`IfcQuantityVolume` frente a malla cerrada `f64` con tolerancia configurable y coloreado 3D por estado QA) y exportación directa a Excel `.xlsx` (3 hojas, sin dependencias externas) y CSV.
  - [x] **Prioridad 4 — G1 (M):** Proyección real del modelo BIM sobre el mapa GIS (`GisMapPanel` / `LeafletService`): contornos vectoriales georreferenciados (planta `cad-slicer` en marco `map` + huella) y vista cenital ortográfica transparente desde GPU (`WebGpuRenderer` / `WebGl2Renderer`, alineada al norte geográfico WGS84) con selector `Marcador` / `Contornos` / `Vista cenital` / `Ambos` y control de opacidad sobre PNOA/OSM.
  - [x] **Prioridad 5 — L3 (L):** Alzado longitudinal desarrollado a lo largo del eje LandXML en `cad-slicer` + `kernel-core` (WASM y escritorio nativo): puentes curvos y en pendiente unrolled rectos en `(PK, Z)` con desplazamiento lateral, mirar derecha/izquierda, profundidad de proyección (`0 = solo corte`), líneas ocultas, rayado, rasante `<ProfAlign>` + rótulos de PK superpuestos y exportación DXF R12 + SVG desde `SectionDxfPanel`.
  - [x] **Prioridad 6 — S4D (L):** Planificación 4D y línea temporal de obra (`src/domain/schedule4d/` + pestaña **4D** `Schedule4dPanel.tsx`, compatible con `construction_steps.json` de `godot_4d` — MIT): dependencias FS con `lag_days`, detección segura de ciclos, autogeneración desde IFC (planta, clase o conjuntos F6), importación/exportación **JSON**, **MS Project XML** (con grupos resumen de fase y `<PredecessorLink>`) y **CSV de 13 columnas**, reproducción temporal en vivo sobre visibilidad/fantasma/coloreado 3D, persistencia en IndexedDB (`P1`) y filtro de choques por fecha 4D en `ClashPanel`.
  - [x] **Prioridad 7 — C18 (M):** Idiomas adicionales (`es`, `gl`, `en`): catálogos completos en gallego (`gl.ts`) e inglés (`en.ts`) verificados en tiempo de compilación contra `es.ts`, cambio de idioma reactivo en vivo desde la barra superior (`Header.tsx`) persistido en IndexedDB (`P1`) y localización de mensajes de progreso/error en `AutoRenderer`, `WasmKernelAdapter` y `NativeKernelAdapter`.
- [x] **Después del sprint (diciembre de 2026):**
  - [x] Planificador Gantt completo, importación de Primavera P6 y constructibilidad con grúas y bombas.
  - [x] Colocación de cada modelo por su georreferencia.
  - [x] Recuperación de los modelos y del estado del visor al recargar.
  - [x] GIS 3D con terreno, mapas base y capas WMS de datos abiertos de todo el mundo.
  - [x] Paso de npm a pnpm con protección frente a paquetes maliciosos.
- [ ] **Siguientes (aprobadas):** terreno TIN LandXML `<Surfaces>` en 3D y planos L2/L3 (**T1**) y cajetín configurable en planos 2D (**P2**).

## Licencia y avisos

Los crates de Rust bajo `crates/` se distribuyen bajo `MIT OR Apache-2.0`. Consulta [NOTICE.md](./NOTICE.md) para los avisos legales completos y la atribución de los esquemas IFC de buildingSMART (excluidos de la licencia del proyecto).
