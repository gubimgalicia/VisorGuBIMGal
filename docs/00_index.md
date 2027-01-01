# Índice de Documentación Técnica — VisorGuBIMGal

**Sistema:** Visor BIM/GIS Web y de Escritorio (Windows) de código abierto y cliente puro (Rust/WASM + kernel nativo `x86-64` + WebGPU/WebGL2 + SolidJS + Leaflet).  
**Propósito del índice:** Punto de entrada para descubrimiento progresivo de documentación (AI-ready).

---

## 1. Mapa de Descubrimiento Progresivo

| Documento | Alcance | Cuándo consultar |
|---|---|---|
| [`01_architecture_viewer.md`](./01_architecture_viewer.md) | Especificación del visor web, arquitectura hexagonal, contratos de dominio, MVP y casos de prueba. | Al implementar o modificar lógica de la app web, integración BIM/GIS, o planos 2D. |
| [`02_technical_risks.md`](./02_technical_risks.md) | Matriz de riesgos técnicos, limitaciones críticas de precisión (RTE/RTC), memoria y aislamiento WASM. | Antes de diseñar cambios que afecten a rendimiento, coordenadas grandes o hilos de ejecución. |
| [`03_sovereign_kernel_spec.md`](./03_sovereign_kernel_spec.md) | Especificación del kernel soberano en Rust/WASM. | Al trabajar en los crates del motor nativo en Rust (STEP parser, CSG, BVH). |
| [`04_team_distribution.md`](./04_team_distribution.md) | Asignación por squads para +10 desarrolladores en paralelo, límites de módulo y gobernanza. | Al distribuir tareas de desarrollo paralelo o acordar interfaces entre equipos. |
| [`05_kernel_contract.md`](./05_kernel_contract.md) | Contrato entre kernel, renderizador y aplicación: coordenadas, lotes binarios, identidad, planos 2D y límite WASM. | Antes de tocar cualquier código a ambos lados de ese límite. |
| [`06_mejoras.md`](./06_mejoras.md) | Lista de optimizaciones y nuevas funciones, con evidencia en el código y orden de trabajo. | Al terminar el visor básico, o al elegir la siguiente mejora. |
| [`07_revision_spec_ifclite.md`](./07_revision_spec_ifclite.md) | Revisión crítica de la especificación IFC-Lite. **Histórico:** la arquitectura se abandonó en favor del kernel propio. | Solo para entender por qué se descartó IFC-Lite. |
| [`08_model_survey.md`](./08_model_survey.md) | Estudio de calidad, diagnósticos, rendimiento, memoria y repetición de `IfcMappedItem` del kernel sobre los 285 modelos públicos de buildingSMART. | Al priorizar mejoras del kernel, analizar compatibilidad IFC o evaluar el impacto de instanciado GPU (A13). |
| [`09_propuesta_instancias_compresion.md`](./09_propuesta_instancias_compresion.md) | Propuesta de cambio de contrato para A13 (instancias en GPU) y A11 (vértices comprimidos), con las mediciones que la justifican. Revisión 4 (implementada en T-153 y T-158). | Antes de tocar `GeometryBatch` o los renderizadores por A11 o A13. |
| [`10_lod.md`](./10_lod.md) | Niveles de detalle adaptativos (A14) por agrupación de vértices para formas densas en el renderizador. | Al modificar simplificación LoD o presupuestos de fotograma. |
| [`11_clash.md`](./11_clash.md) | Diseño de detección de interferencias 3D (C22): fase ancha BVH, fase estrecha `f64`, CSG y presupuesto de memoria entre Workers. | Al trabajar en `crates/clash-detector` o el panel de choques. |
| [`12_clash_alignment_dxf.md`](./12_clash_alignment_dxf.md) | Especificación de planos DXF de choques perpendiculares a alineación LandXML (F1–F5): banda por Elemento A, corte sin oclusión, DXF maestro sin solapes y round-trip DXF → IFC. | Al implementar el parser LandXML, el exportador DXF de choques o el parcheador STEP. |
| [`13_ui_redesign_solidjs.md`](./13_ui_redesign_solidjs.md) | Propuesta de rediseño UI/UX CAD/BIM, extracción de almacenes desde `App.tsx` y migración de React 18 a SolidJS (U0–U2). | Antes de abordar el rediseño del frontend o la migración de framework. |
| [`14_next_sprint_backlog.md`](./14_next_sprint_backlog.md) | Backlog priorizado del sprint 2026-12 (`E8`, `F6`, `Q1`, `G1`, `L3`, `S4D`, `C18` — completado) e iteraciones siguientes (`T1`, `P2`). | Al planificar tareas de sprint y revisar el estado del backlog. |
| [`15_sprint_2026_12_audit_log.md`](./15_sprint_2026_12_audit_log.md) | Registro detallado de auditoría del sprint 2026-12 (`E8`, `F6`, `Q1`, `G1`, `L3`, `S4D`, `C18`): archivos tocados, arquitectura, contratos, pruebas y lista de verificación para auditoría externa. | Al auditar los cambios del sprint 2026-12 o verificar trazabilidad de código y pruebas. |
| [`16_gantt_coordination.md`](./16_gantt_coordination.md) | Reparto del planificador Gantt 4D entre Claude y Gemini: tareas, propiedad de archivos, contratos y estado. | Antes de tocar `src/domain/schedule4d/` o `src/ui/components/gantt/`. |
| [`17_gantt_roadmap.md`](./17_gantt_roadmap.md) | Hoja de ruta del planificador Gantt: qué falta, ideas de otras herramientas, etapas y reparto actual entre Claude y Gemini. | Antes de añadir funciones al planificador. |
| [`17_colocacion_georreferencia.md`](./17_colocacion_georreferencia.md) | Colocación de cada modelo por su georreferencia, desde el kernel: referencia de la escena, sistema de coordenadas y altura que faltan, interruptor, caché e ida y vuelta del DXF. | Antes de tocar coordenadas entre modelos, `localToMap` o el DXF de choques. |
| [`18_gantt_resources.md`](./18_gantt_resources.md) | Etapa 3 del planificador Gantt: propuesta de recursos, varios calendarios, histograma y nivelación, con contratos y reparto entre Claude y Gemini. | Antes de tocar calendarios o recursos del planificador. |
| [`18_sesion_del_visor.md`](./18_sesion_del_visor.md) | Qué se guarda en el navegador para que al recargar todo siga igual, dónde, y por qué así: modelos, estado del visor, varias pestañas y enlaces. | Antes de añadir estado al visor o de tocar la apertura de modelos al arrancar. |
| [`19_capas_gis.md`](./19_capas_gis.md) | Capas del GIS 3D: terrenos, mapas base y proveedores WMS, cómo añadir una y qué fuentes se descartaron. | Antes de añadir una capa GIS o de tocar el terreno. |
| [`21_bc3_5d.md`](./21_bc3_5d.md) | BC3 (FIEBDC-3) y 5D: lectura y escritura, visor de presupuesto, enlace con el modelo y el plan, curva S, y reparto entre Claude y Gemini. | Antes de tocar `src/domain/cost/`, la exportación de mediciones o los costes. |
| [`plugins.md`](./plugins.md) | API pública de extensiones (*plugins*) locales y puntos de montaje en la interfaz. | Al crear o auditar extensiones del visor. |

Son **históricos** (reflejan su momento y no se actualizan): 04, 07, 08, 09, 13 y 15.

---

## 2. Resumen Técnico Rápido

- **Despliegue web y escritorio:** GitHub Pages (SPA estática) + aplicación de escritorio Windows propia en Rust puro (`desktop/`, Win32 + WebView2 sin Tauri ni MPL-2.0) con kernel nativo `x86-64` (`rayon` + `SharedBuffer` + caché local en disco de 2 GiB LRU).
- **Motor BIM:** Kernel soberano propio en Rust (`crates/kernel-core/` compartido entre `crates/wasm-api/` y `desktop/`) + renderizador propio `WebGpuRenderer` con respaldo automático `WebGl2Renderer` (`AutoRenderer`).
- **Frontend e i18n:** SolidJS + TypeScript + Vite 7, persistencia local en IndexedDB (`P1`), accesibilidad WCAG 2.1 AA (`A1`) e interfaz multilingüe reactiva en vivo (`es`, `gl`, `en`, `C18`).
- **GIS 2D:** Leaflet + Proj4js + PNOA IGN / OSM, con proyección real de contornos vectoriales y vista cenital GPU (`G1`).
- **GIS 3D:** terreno por teselas bajo los modelos, con mapas base y capas WMS de todo el mundo ([`19`](./19_capas_gis.md)). Admite UTM en cualquier huso y las cuadrículas nacionales más usadas.
- **Exportación 2D y coordinación:** `cad-slicer` en Rust (plantas, secciones, corte por cara y alzado longitudinal desarrollado LandXML `L3` a DXF R12, SVG y PDF a escala), detección de choques (`clash-detector`, `F1–F5`, `K1`), conjuntos inteligentes (`F6`), mediciones QTO + QA volumétrico `f64` + Excel `.xlsx` (`Q1`), planificación 4D con Gantt y constructibilidad (`S4D`, [`16`](./16_gantt_coordination.md)), BCF 3.0 y IDS 1.0.
- **Estructura de código:** Arquitectura hexagonal en `src/` (`domain/`, `infrastructure/`, `ui/`).
