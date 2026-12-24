# 13 — Propuesta de rediseño UI/UX y migración a SolidJS (U0–U2)

**Estado:** **U0 + U1 + U2 completados en `feat/ui-solid-shell`** (migración completa React 18 → SolidJS 1.9.20, diseño CAD/BIM con raíl de 44 px, paneles plegables/redimensionables, `BottomDock` único flotante, atajos CAD A1 e integración de K1 de Claude).  
**Alcance:** renovación completa de la interfaz hacia una experiencia CAD/BIM limpia y sustitución de React 18 por **SolidJS** (manteniendo Vite 7, el kernel Rust/WASM, el renderizador WebGPU/WebGL2 y `FilePort` sin cambios).

---

## 1. Motivación

El motor técnico de VisorGuBIMGal ya es soberano y rápido (`crates/*` + renderizador WebGPU/WebGL2 propio), pero la capa de interfaz arrastra deuda visual y estructural:
- **Saturación visual:** hasta **5 barras flotantes apiladas** sobre el lienzo 3D (`DisplayBar`, `SectionBar`, `MeasureBar`, `ColorByBar`, `SavedViewsBar`), dos paneles laterales fijos (5 pestañas a la izquierda y 4 a la derecha), cabecera, barra del visor, ViewCube, minimapa y panel GIS inferior.
- **Componente monolítico:** [App.tsx](../src/App.tsx) supera las 1 500 líneas con ~30 `useState`/`useRef`, efectos `useEffect` sincronizando el renderizador imperativo y contenedores ocultos con `display: none` para preservar estado entre pestañas.
- **Estilos globales:** [index.css](../src/ui/styles/index.css) (1 566 líneas) mezclado con estilos en línea.

Aprovechar el rediseño UI/UX para migrar de **React 18 a SolidJS** (MIT, ~7 KB, sin Virtual DOM, reactividad fina por señales) evita portar componentes obsoletos 1:1 y encaja de forma natural con un visor CAD/BIM imperativo.

---

## 2. Nuevo diseño de espacio de trabajo CAD/BIM

Objetivo: **dedicar más del 80 % de la pantalla al visor 3D**, mostrando solo la herramienta activa en cada momento.

```mermaid
flowchart TB
  Top["Barra superior (40 px): Abrir IFC · Modelos activos · Vistas · GIS · Motor · Idioma/Acerca"]
  subgraph Main["Espacio de trabajo"]
    direction LR
    Rail["Raíl izquierdo (44 px)<br/>Modelos · Árbol · Buscar · Comparar · Choques"]
    LeftDrawer["Panel izquierdo plegable<br/>(280-320 px, redimensionable)"]
    subgraph Canvas["Visor 3D (>80 % del área)"]
      direction TB
      HUD["Arriba dcha.: ViewCube · Píldora discreta de estado/FPS"]
      Dock["Abajo centro: Dock único flotante<br/>(Visualización · Corte 3D · Medir · Color · Vistas · Planta · Minimapa · Aristas · Exportar)<br/>La herramienta activa abre UN único popover compacto"]
    end
    RightDrawer["Inspector derecho plegable<br/>(280-320 px: Propiedades · Planos 2D · IDS · BCF)"]
  end
  GIS["Panel inferior GIS opcional (redimensionable, montado solo al abrir)"]
  Top --> Main
  Main --> GIS
```

### Mejoras clave de UX y accesibilidad
- **Dock único flotante inferior:** sustituye las 5 barras apiladas de `.viewport-tools`. Al pulsar una herramienta se abre un único popover compacto sobre el dock.
- **Paneles laterales plegables y redimensionables:** el raíl de 44 px abre/cierra el panel izquierdo; el inspector derecho se pliega libremente y puede abrirse al seleccionar un elemento.
- **Sin `display: none`:** el estado de búsqueda, comparación, choques, IDS y BCF pasa a almacenes `.ts`, de modo que desmontar una pestaña no pierde resultados.
- **Sistema de diseño modular (modo oscuro + bandera de Galicia):** `src/ui/styles/tokens.css` en **modo oscuro** técnico anclado a los azules de la bandera de Galicia (`--galicia-celeste: #0099CC` y `--galicia-blue: #005BBF`, más `--galicia-celeste-light: #33BCE8` para etiquetas pequeñas sobre superficies elevadas), tipografía tabular para cotas y coordenadas, soporte `prefers-reduced-motion` y **pruebas automáticas obligatorias de legibilidad WCAG 2.1 AA** (`test/t173-a11y-contrast-test.mjs`: `>= 4,5:1` en texto normal y `>= 3,0:1` en foco/controles).
- **Atajos de teclado CAD y A11y (A1):** `F` (encuadrar), `Shift+F` (encuadrar selección), `H` (ocultar), `I` (aislar), `M` (medir), `Esc` (salir/limpiar), `1–6` (vistas), navegación por flechas en `role="tablist"` (`ArrowUp`/`ArrowDown` en el raíl izquierdo, `ArrowLeft`/`ArrowRight` en el inspector derecho), `:focus-visible` y anuncios `aria-live="polite"`.

---

## 3. Arquitectura: almacenes agnósticos + SolidJS

Extraer todo el estado y orquestación de `App.tsx` a almacenes planos en `src/ui/stores/` (siguiendo el patrón de [MeasureController.ts](../src/ui/viewer/MeasureController.ts)):

| Almacén (`src/ui/stores/`) | Responsabilidad | Sinergia directa |
|---|---|---|
| `modelsStore.ts` | Federación `ModelRecord[]`, `spatialTrees`, carga/reintento, mapas `refKey <-> GlobalId`, diagnósticos | Frontera limpia con `KernelPort` |
| `selectionStore.ts` | Selección, hover, detalles del elemento y zoom a selección | Elimina estado muerto en `App.tsx` |
| `displayStore.ts` | `displayRule`, color por propiedad/leyenda, overrides de comparación y choques | Efecto único hacia `renderer` |
| `sectionStore.ts` | Planos/caja de corte 3D y selección de cara | Compartido entre dock 3D y panel 2D DXF |
| `viewsStore.ts` | Vistas guardadas (captura/restauración) | **Persistencia directa en IndexedDB (P1)** |
| `bcfStore.ts` | Temas, comentarios y puntos de vista BCF | **Persistencia directa en IndexedDB (P1)** |
| `clashStore.ts` | Reglas, resultados y estado de exportación DXF | **Persistencia directa en IndexedDB (P1)** |
| `workspaceStore.ts` | Paneles activos, herramienta del dock, GIS, recorrido por planta, minimapa e idioma | Conecta `setLocale` para **C18 (`es`/`gl`/`en`)** |

### Saneamiento hexagonal incluido
1. Inyectar `filePort` desde composición/props en lugar de importarlo directamente en `Header` y `BcfPanel`.
2. Mover tipos de `modelRetry` fuera de `src/ui/viewer/` para que `WasmKernelAdapter.ts` no importe desde `ui/`.
3. Aislar `proj4` tras puerto de dominio si se busca pureza estricta en `Coordinates.ts`.

---

## 4. Cambio de dependencias (todo MIT / ISC)

- **Se mantiene:** `vite` 7 (`vite.config.ts` sigue en ~18 líneas), `typescript`, `leaflet`, `proj4`, todos los crates Rust y las baterías de pruebas (`test:unit`, `test:drawings`, `test:e2e`).
- **Se elimina:** `react`, `react-dom`, `@types/react`, `@types/react-dom`, `@vitejs/plugin-react`, `lucide-react`.
- **Se añade:** `solid-js` (MIT), `vite-plugin-solid` (MIT) y `lucide-solid` (ISC) — o mapa local de iconos SVG sin dependencias.

---

## 5. Fases de migración (protegiendo las 24 suites E2E)

1. **U0 — Extracción de almacenes y contrato E2E (aún en React):**
   - Extraer `src/ui/stores/*` desde `App.tsx` con pruebas unitarias.
   - Añadir atributos estables `data-testid` manteniendo las clases existentes durante la transición para desacoplar `test/e2e/tc.mjs` y `e2e.mjs` del diseño visual.
   - Puerta: 16 suites unitarias + 32 de planos + 24 E2E en verde.
2. **U1 — Carcasa SolidJS y visor principal (`feat/ui-solid-shell`):**
   - Cambiar `vite.config.ts` y `tsconfig.json` (`jsxImportSource: "solid-js"`).
   - Construir `TopBar`, `LeftRail` + panel plegable, `BimViewer` (lienzo, ViewCube, estado/FPS, `MeasureOverlay`, `Minimap`), `BottomDock`, `ModelsPanel`, `SpatialTreePanel` y `PropertiesPanel`.
   - Puerta: `tc.mjs` (TC-001..008) en verde en WebGPU, WebGL2 y sin adaptador.
3. **U2 — Paneles de coordinación, planos 2D y GIS:**
   - Portar `SectionDxfPanel`, `SearchPanel`, `ComparePanel`, `ClashPanel`, `IdsPanel`, `BcfPanel` y `GisMapPanel` sobre los nuevos almacenes y CSS Modules.
   - Puerta: `npm test` completo en verde + actualización controlada de capturas `test/e2e/ref/`.

---

## 6. Paralelismo con E9 (Win32 + WebView2)
La carcasa de escritorio interactúa exclusivamente mediante `FilePort` (`src/domain/files/FilePort.ts`) y `vite build` (`base: './'`). **E9** y el bloque **U0–U2** no comparten archivos y pueden desarrollarse en paralelo.

---

## 7. Registro de avance U0 y frontera con K1 (paralelismo con Claude)

### Implementado en `feat/ui-U0-stores-and-tokens`
- **Almacenes agnósticos (`src/ui/stores/`):** `createStore.ts`, `useStore.ts` (puente React temporal), `workspaceStore.ts`, `modelsStore.ts`, `selectionStore.ts`, `displayStore.ts`, `sectionStore.ts`, `viewsStore.ts` e `index.ts`. Todos siguen el contrato `getState()` / `subscribe()` de `MeasureController` y están cableados en `src/App.tsx`.
- **Tokens de diseño (`src/ui/styles/tokens.css`):** jerarquía de superficies CAD, bordes, tipografía tabular (`.tabular-nums`), contraste WCAG AA, anillo `:focus-visible` y constantes de geometría de Ola 2 (`--topbar-height: 40px`, `--rail-width: 44px`, `--drawer-default-width: 300px`, `--dock-height: 44px`). Importado por `src/ui/styles/index.css` manteniendo los alias legados para cero regresiones visuales.
- **Contrato E2E `data-testid`:** añadido en `App.tsx` y `Header.tsx` (`app-shell`, `top-bar`, `workspace`, `sidebar-left`, `tab-models`, `tab-tree`, `tab-search`, `tab-compare`, `tab-clash`, `viewport-center`, `viewport-tools`, `sidebar-right`, `tab-props`, `tab-dxf`, `tab-ids`, `tab-bcf`), manteniendo intactas las clases CSS existentes.
- **Saneamiento hexagonal:** `Header.tsx` y `BcfPanel.tsx` reciben `filePort` por `props` (sin importar `infrastructure/composition`). Mover `isFatalWorkerErrorCode`/`ModelFileSource` a `src/domain/` queda registrado como `REQUEST` R4 en `COORDINATION.md` para no modificar `src/domain/` sin confirmación.
- **Pruebas:** `test/t172-ui-stores-test.mjs` añadida a `npm run test:unit`.

### Frontera sin conflictos con K1 (Claude) y migración completa (`feat/ui-solid-shell`)
- `feat/clash-threshold-K1` (`9552fb3`) de Claude fue integrado limpiamente en `feat/ui-solid-shell` antes de la migración a SolidJS.
- **Migración completa a SolidJS (`solid-js@1.9.20` MIT, `vite-plugin-solid@2.11.17` MIT, `lucide-solid@1.83.0` ISC):** eliminados `react`, `react-dom`, `@types/react`, `@types/react-dom`, `@vitejs/plugin-react` y `lucide-react`. Los 62 iconos usados se importan directamente en `src/ui/components/icons.ts` (reduciendo el grafo de desarrollo de ~2 675 a 283 módulos y el build de 17,4 s a 5,1 s).
- **Nuevo espacio de trabajo CAD/BIM:** barra superior compacta de 40 px (`Header.tsx`), raíl izquierdo de 44 px (`WorkspaceShell.module.css`) con cajón izquierdo e inspector derecho plegables y redimensionables, dock inferior único flotante (`BottomDock.tsx` + `BottomDock.module.css`) que sustituye las 5 barras apiladas por un único popover activo, píldora de estado con `aria-live="polite"`, y atajos de teclado CAD (`F`/`Shift+F`, `H`, `I`, `M`, `Esc`, `1`–`6`).
- **Saneamiento hexagonal:** `Header.tsx`, `BcfPanel.tsx` y `SectionDxfPanel.tsx` reciben `filePort` por `props`.
- **K1 preservado íntegramente en SolidJS:** `ClashPanel.tsx` mantiene `ignoreBelowText`, `showIgnored`, `splitByPenetrationThreshold` y todos los `data-testid` (`clash-ignore-below`, `clash-threshold-notice`, `clash-threshold-toggle`, `clash-ignored-list`, `data-clash-ignored`); `test/e2e/k1-check.mjs` pasa 6/6.
- **Nota CI Linux:** las capturas de referencia `test/e2e/ref/win32-*` se actualizaron para el nuevo lienzo más amplio (`732×709` y vista previa `269×180`); en Linux CI deberán regenerarse `test/e2e/ref/linux-*` al activar la rama.
