# 01 — Arquitectura y Especificación del Visor Web

**Estado:** Implementación base completada con kernel soberano en Rust/WASM.  
**Objetivo:** Visor BIM/GIS de cliente puro en navegador, publicado en GitHub Pages sin backend propio, y aplicación de escritorio para Windows con el mismo código.

---

## 1. Decisiones de Stack

| Área | Selección | Justificación |
|---|---|---|
| **BIM Core** | Kernel soberano propio (Rust / WASM) | Parseo STEP columnar, streaming de mallas en lotes binarios y árbol espacial. |
| **Render 3D** | `WebGpuRenderer` propio, con respaldo automático `WebGl2Renderer` | Alto rendimiento con buffers directos y renderizado por lotes. |
| **GIS 2D** | Leaflet + Proj4js | Ligero, con capas WMS (PNOA IGN) y conversión entre UTM y WGS84. |
| **GIS 3D** | Terreno propio sobre el renderizador | Teselas de altura y ortofoto según la cámara; capas en [`19_capas_gis.md`](./19_capas_gis.md). |
| **Planos 2D** | `cad-slicer` (Rust / WASM) | Corte vectorial planar, determinación de líneas ocultas, tramas y exportación a DXF R12 / SVG. |
| **UI** | SolidJS + Vite 7 + TypeScript 5 | Reactividad fina sin DOM virtual, estilos CSS y soporte de workers ES. |
| **Publicación** | GitHub Pages | Se publica desde `main`. No admite cabeceras `COOP/COEP`, así que en web no hay hilos WASM: cada modelo usa su propio Worker. |
| **Escritorio** | Win32 + WebView2 en Rust (`desktop/`) | Kernel nativo multihilo, sin el límite de 4 GB de WASM. |

---

## 2. Arquitectura Hexagonal (`src/`)

```text
src/
  domain/             # Reglas y tipos, sin interfaz ni librerías de infraestructura
    kernel/           # KernelPort, RendererPort, GeometryBatch
    models/           # ModelId, ModelRecord, ElementRef
    coordinates/      # CRS y Proj4js, georreferenciación, colocación en la escena
    gis/              # Proyección al mapa 2D, terreno 3D y catálogo de capas
    drawings/         # Tipos neutros de plano 2D y opciones de exportación
    alignment/        # LandXML, secciones por PK y DXF de choques
    clash/ compare/ selection/ measure/ section/ views/ display/
    schedule4d/       # Planificación 4D, Gantt y constructibilidad
    bcf/ session/ plugins/ updater/ files/ archive/ spreadsheet/ xml/
  infrastructure/     # Implementa los contratos del dominio
    composition.ts    # Elige la versión web o de escritorio de cada pieza
    kernel/           # Kernel WASM en Workers y kernel nativo del escritorio
    renderer/         # WebGPU, WebGL2 y su elección automática
    gis/              # LeafletService (2D) y groundTiles (3D)
    storage/          # Sesión en IndexedDB y caché de geometría
    desktop/ export/ files/ updater/
  shared/i18n/        # Catálogos es, gl y en
  ui/
    components/       # Paneles, barras y planificador Gantt
    stores/           # Estado de la aplicación
    viewer/           # Vista 3D y herramientas
    plugins/ i18n/ styles/
```

### Reglas de Dependencias
1. `domain/` no importa UI, ni librerías de infraestructura, ni APIs del navegador.
2. `infrastructure/` implementa los contratos de dominio y aísla las librerías externas.
3. `ui/` solo consume servicios de infraestructura y estado de dominio; no parsea IFC directamente.
4. Identidad compuesta obligatoria: los elementos se identifican por `(modelId, expressId)` para evitar colisiones entre archivos federados.

---

## 3. Contratos de Dominio Principales

Los tipos están en el código y son la única fuente:

- [`ModelRecord.ts`](../src/domain/models/ModelRecord.ts): modelo, georreferencia, límites y detalle del elemento seleccionado.
- [`src/domain/kernel/`](../src/domain/kernel/): `KernelPort`, `RendererPort` y `GeometryBatch`, explicados en [`05_kernel_contract.md`](./05_kernel_contract.md).

---

## 4. Criterios de Aceptación (MVP)

- **TC-001:** Carga de un archivo `.ifc` local y visualización 3D en WebGPU o WebGL2 con el kernel propio.
- **TC-002:** Federación de dos o más modelos sin colisiones de selección por `expressId`.
- **TC-003:** Ocultar, mostrar y retirar modelos individualmente con liberación de GPU.
- **TC-004:** Selección de elemento 3D y visualización de sus Property Sets (Psets) y atributos.
- **TC-005:** Generación de plantas y secciones 2D reproducibles a partir de la geometría con `cad-slicer`.
- **TC-006:** Exportación local de planos a formato **DXF (R12)** y **SVG**.
- **TC-007:** Posicionamiento en mapa GIS Leaflet con capa ortofoto PNOA y conversión UTM 29N.
- **TC-008:** Privacidad garantizada: ningún byte de los modelos sale del equipo. Con el GIS activado, los servidores de mapas reciben la zona que se mira, no el modelo.
