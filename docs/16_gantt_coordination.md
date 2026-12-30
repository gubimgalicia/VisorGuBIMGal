# 16 — Coordinación del planificador Gantt 4D (Claude + Gemini)

**Propósito:** repartir el trabajo del Gantt entre dos agentes en paralelo sin pisarse los archivos.
**Estado:** completado y fusionado en `main` (PR #14, 2026-12-28). Los contratos de §1 y §4 siguen vigentes.  
**Rama base:** `feat/gantt-wbs-tracking` (parte de `main` en `b6535b7`; código base en `7f19bdc`).

Cada agente edita solo **su** tabla de estado (§6). Lo demás se cambia de acuerdo con Nick.

---

## 1. Qué hay ya hecho

| Pieza | Dónde |
|---|---|
| Motor CPM, restricciones, fechas reales, previsión desde la fecha de estado | `src/domain/schedule4d/schedule.ts` → `resolveScheduleDates` |
| Tipos del plan | `src/domain/schedule4d/types.ts` |
| Calendario laboral | `src/domain/schedule4d/calendar.ts` |
| EDT/WBS (la ruta vive en `phase`: `Torre A / Planta 1`) | `src/domain/schedule4d/wbs.ts` → `buildWbsTree` |
| Línea base, avance, variación, trabajo atrasado | `src/domain/schedule4d/tracking.ts` |
| Importar y exportar JSON, CSV y MS Project XML | `src/domain/schedule4d/exchange.ts` |
| Interfaz del Gantt | `src/ui/components/gantt/` |

### Convenciones que causan errores si se ignoran

- `end_date` es **exclusiva** (el día siguiente al último de trabajo). Para mostrar el fin se usa `lastDayOf()`.
- `deadline`, `actual_finish` y las fechas de las restricciones de fin son **inclusivas** (último día de trabajo).
- `status_date` es inclusiva: el trabajo restante empieza al día siguiente.
- `duration_days` es la duración **prevista**. En una tarea empezada, `end_date` puede no coincidir con inicio + duración.
- `duration_days === 0` es un hito.
- Las fechas son texto ISO `YYYY-MM-DD` en UTC. Se operan con `calendar.ts` y `addDaysIso`, nunca con `Date` local.
- Los vínculos se leen siempre con `normalizeStepLinks(step)`, no con `depends_on` directamente.
- La holgura puede ser negativa (no se cumple una restricción o fecha límite). Las tareas terminadas no son críticas.

## 2. Reparto

### Gemini

| Id | Tarea | Archivos nuevos |
|---|---|---|
| **G1** | Comprobación de calidad de la planificación | `src/domain/schedule4d/scheduleHealth.ts`, `src/ui/components/gantt/ScheduleHealthPanel.tsx` (+ `.module.css`), `test/t195-schedule-health-test.mjs` |
| **G2** | Importar Primavera P6 (`.xer`) | `src/domain/schedule4d/exchangeXer.ts`, `test/t196-xer-import-test.mjs` |
| **G3** | Gantt impreso: SVG y PDF | `src/domain/schedule4d/ganttPrint.ts`, `test/t197-gantt-print-test.mjs` |
| **G4** | Diagrama espacio-tiempo (PK × fecha) | `src/domain/schedule4d/timeLocation.ts`, `src/ui/components/gantt/TimeLocationChart.tsx` (+ `.module.css`), `test/t198-time-location-test.mjs` |

Orden: G1 → G2 → G3 → G4. Cada tarea termina con su commit antes de empezar la siguiente.

### Claude

| Id | Tarea | Archivos |
|---|---|---|
| **C1** | Filtrar, buscar, ordenar y elegir columnas | `src/ui/components/gantt/*` existentes |
| **C2** | Selección múltiple, edición en bloque, copiar y pegar | ídem + `schedule4dStore.ts`, `ganttBridge.ts` |
| **C3** | Reordenar filas y cambiar de nivel | ídem + `wbs.ts` |
| **C4** | Conectar G1–G4 a la barra, menús e importación | `GanttToolbar.tsx`, `Schedule4dPanel.tsx`, `App.tsx` |

**Sin asignar** (cambian `types.ts`, van después): recursos e histograma, costes 5D desde QTO, varios calendarios.

## 3. Propiedad de archivos

- **Gemini** crea y edita solo los archivos nuevos de su tabla, más las dos excepciones de abajo.
- **Solo lectura para Gemini:** todo lo demás. En especial `types.ts`, `schedule.ts`, `calendar.ts`, `tracking.ts`, `wbs.ts`, `exchange.ts`, `ganttBridge.ts`, `schedule4dStore.ts`, `App.tsx`, `Schedule4dPanel.tsx`, `package.json` y los archivos ya existentes de `src/ui/components/gantt/`.
- Si falta algo en un archivo ajeno, o hay un error en él, se anota en §7 con un caso que lo reproduzca. No se corrige ni se copia el código.

**Excepción 1, traducciones.** Gemini añade un bloque propio `planning: { … }` como **último** bloque de nivel superior de `es.ts`, `gl.ts` y `en.ts` (`src/shared/i18n/`), con las mismas claves en los tres. No toca `gantt` ni `schedule4d`. Claude no toca `planning`.

**Excepción 2, este documento.** Gemini edita solo §6 (su tabla) y §7.

Los tests nuevos se registran en `package.json` al integrar (C4). Mientras tanto se ejecutan por su nombre.

## 4. Contratos de las tareas de Gemini

Estas firmas son lo que Claude va a conectar. Si hay que cambiarlas, se anota en §7 antes de hacerlo.

### G1 — Calidad de la planificación

```ts
export type HealthCheckId =
  | 'open-start' | 'open-finish' | 'cycle' | 'missing-predecessor' | 'lead' | 'long-lag'
  | 'non-fs-links' | 'mandatory-date' | 'negative-float' | 'high-float' | 'long-duration'
  | 'invalid-actual' | 'missed-start' | 'no-elements';
export interface HealthFinding {
  check: HealthCheckId;
  severity: 'error' | 'warning' | 'info';
  stepIds: string[];
  /** Tareas examinadas, para mostrar «3 de 120». */
  checked: number;
}
export interface HealthOptions { longLagDays?: number; highFloatDays?: number; longDurationDays?: number }
export function checkScheduleHealth(
  schedule: ConstructionSchedule,
  stepMatchCounts?: Record<string, number>,
  options?: HealthOptions
): HealthFinding[];
```

- Parte de `resolveScheduleDates(schedule)`. Solo devuelve comprobaciones con hallazgos.
- Umbrales por defecto: demora larga > 10 días, holgura alta > 44, duración larga > 44 (referencia: evaluación DCMA de 14 puntos).
- `open-start` / `open-finish`: se admiten una primera y una última tarea sin vínculo; las terminadas no cuentan en `open-finish`.
- `invalid-actual`: fechas reales posteriores a la fecha de estado, o fin real anterior al inicio real.
- `missed-start`: usar `lateStarts()`. `no-elements`: solo si se pasa `stepMatchCounts`; los hitos no cuentan.
- `ScheduleHealthPanel` recibe `{ schedule, stepMatchCounts, onSelectStep(stepId), onClose }`, sin acceso a almacenes.

### G2 — Primavera P6 (`.xer`)

```ts
export interface XerImportWarnings {
  unsupportedConstraints: number; externalLinks: number; skippedActivities: number;
  otherCalendars: number; shiftedTasks: number;
}
export interface XerImport {
  schedule: ConstructionSchedule;
  warnings: XerImportWarnings;
  /** Proyectos del archivo; se importa `projectId` o, si no se indica, el primero con actividades. */
  projects: Array<{ id: string; name: string }>;
}
export function decodeXer(bytes: Uint8Array): string; // windows-1252, o UTF-8 si es válido
export function parseXer(text: string, projectId?: string): XerImport;
```

- Tablas: `PROJECT`, `PROJWBS`, `TASK`, `TASKPRED`, `CALENDAR` (`%T`, `%F`, `%R`, separadas por tabuladores).
- La EDT va a `phase`, con `wbsPartFromName` y `WBS_SEPARATOR`. El código de actividad es el `id`.
- Horas a días con las horas diarias del calendario. Las restricciones, deadlines, avance y fechas reales van a los campos de `ScheduleStep`; la *data date* (`last_recalc_date`) a `status_date`, con cuidado: P6 la da como inicio del trabajo restante, y la nuestra es el día anterior.
- Las actividades *Level of Effort* y *WBS Summary* se omiten y se cuentan en `skippedActivities`.
- **Nada se pierde en silencio:** lo que no se pueda importar suma en un aviso. `shiftedTasks` cuenta las tareas cuyo inicio resuelto difiere del archivo.
- Los `.xer` de prueba se escriben a mano en el propio test. No se descargan ni se incluyen archivos de terceros.

### G3 — Gantt impreso

```ts
export interface GanttPrintOptions {
  paper: 'A4' | 'A3';
  title?: string;
  locale: string;
  showCritical?: boolean;
  showBaseline?: boolean;
  /** Solo las tareas que coinciden con este intervalo (planificación a corto plazo). */
  from?: string;
  to?: string;
}
/** Una página SVG por hoja, en milímetros de papel (viewBox = área imprimible). */
export function ganttToSvgPages(schedule: ConstructionSchedule, options: GanttPrintOptions): string[];
```

- Solo los elementos SVG que admite `src/ui/viewer/svgToPdf.ts`: **no hay `rect`**, se usa `polygon` o `path`. Escapar el texto.
- El PDF se obtiene con `svgToPdf(page, { scale: 100, metresPerUnit: 0.1, paper, title, footerLabel })`: así 1 unidad es 1 mm. El dominio no importa de `ui/`: el tamaño imprimible se pasa como constante propia y el test comprueba que coincide con `printableAreaMm(paper)`.
- `svgToPdf` genera una hoja por llamada. Unir varias en un PDF queda para C4: si hace falta un cambio en `svgToPdf.ts`, se propone en §7.
- Cada página repite cabecera y escala de tiempo. Se distinguen las tareas críticas, el avance, los hitos y la línea base **sin depender solo del color**.

### G4 — Espacio-tiempo

```ts
export interface TimeLocationItem {
  stepId: string; name: string; color?: string; critical: boolean;
  fromStation: number; toStation: number;
  start_date: string; end_date: string;
}
export type StepStations = Record<string, { from: number; to: number }>;
export function buildTimeLocation(schedule: ConstructionSchedule, stations: StepStations): TimeLocationItem[];
/** Tajos que se alcanzan o se acercan más de `distance` metros, y obras fijas con otra tarea en su tramo. */
export function findStationConflicts(items: readonly TimeLocationItem[], distance?: number): StationConflict[];
```

- El dominio recibe los PK ya calculados. Obtenerlos del modelo y de la alineación se hace en C4.
- `TimeLocationChart` recibe `{ items, conflicts, activeDate, onSelectStep }`. PK en horizontal con `formatStationPk`, fechas en vertical.
- Tramos y fechas que solo se tocan en el borde no son conflicto.

## 5. Reglas de trabajo

1. **Directorio propio.** Gemini trabaja en `../VisorGuBIMGal-gemini`, en la rama `gemini/planning-tools`. Nunca en el directorio principal, donde trabaja Claude.
2. **Nunca `git push`, ni PR, ni merge, sin el consentimiento de Nick** (`.agents/rules/reglas-de-github.md`).
3. Nada de dependencias nuevas.
4. El dominio (`src/domain/`) es puro: sin DOM, SolidJS ni importaciones de `ui/`.
5. Todo texto visible sale de `t()`, en `es`, `gl` y `en`. Los colores salen de `src/ui/styles/tokens.css`, con contraste AA.
6. Comentarios del código en inglés, breves y sobre el porqué, como en el resto del repositorio.
7. Antes de cada commit, en verde y sin desactivar pruebas:
   - `npx tsc --noEmit`
   - el test nuevo
   - `t156` (traducciones), `t173` (contraste), `t183`, `t190`, `t191` y `t194`
8. Un test que falla se informa con su salida. No se da por hecho lo que no se ha ejecutado.

## 6. Estado

### Gemini

| Id | Estado | Commit | Notas |
|---|---|---|---|
| G1 | Hecho | `feat(schedule4d): schedule quality check (G1)` | Test: `t195` |
| G2 | Hecho | `feat(schedule4d): Primavera P6 XER import (G2)` | Test: `t196` |
| G3 | Hecho | `feat(schedule4d): printable Gantt SVG pages (G3)` | Test: `t197` |
| G4 | Hecho | `feat(schedule4d): time-location chart (G4)` | Test: `t198` |

### Claude

| Id | Estado | Commit | Notas |
|---|---|---|---|
| C1 | Hecho | `2feacc9` | Test: `t199` |
| C2 | Hecho | `0c51c2d` | Test: `t200` |
| C3 | Hecho | `feat(gantt): reorder…` | Test: `t201` |
| C4 | Hecho | `feat(gantt): connect…` | Tests: `t202` y batería E2E `gantt` |

## 7. Preguntas, errores y cambios de contrato

Formato: `fecha — autor — archivo o firma — problema — propuesta`.

- 2026-12-24 — Gemini — `src/ui/viewer/svgToPdf.ts` (`svgToPdf`) — Solo admite una hoja SVG por llamada (`/Pages /Kids [3 0 R] /Count 1`), mientras `ganttToSvgPages` devuelve varias páginas — Añadir en C4 un `svgsToPdf(pages: readonly string[], options)` (o aceptar `string | readonly string[]`) que emita un objeto `/Page` + `/Contents` por hoja bajo `/Pages /Kids [...] /Count N`, reutilizando la misma fuente `/F1`.
  - 2026-12-24 — Claude — Resuelto en C4: `svgsToPdf(pages, options)`; `svgToPdf` la usa con una sola hoja.
- 2026-12-24 — Claude — `exchangeXer.ts` — Los calendarios reales de P6 anidan días y excepciones bajo un nodo sin nombre, y el lector los ignoraba (quedaba lunes a viernes, sin festivos) — Corregido, con test en `t196`. Una fecha de datos a las 17:00 o después da ese mismo día como fecha de estado.
- 2026-12-24 — Claude — `ganttPrint.ts` — Al imprimir un periodo se renumeraba el esquema — Corregido, con test en `t202`.
- 2026-12-24 — Claude — Segunda revisión de G1–G4 — Corregido: nombres en mayúsculas que pisaban la fecha de inicio y último hito fuera del marco (`ganttPrint.ts`, test en `t202`); eje de PK fuera de la vista y lista de conflictos sin límite de altura (`TimeLocationChart`); umbrales sin decir y «solapes negativos» (textos de calidad).
- 2026-12-24 — Claude — `findStationConflicts` — Cumple el contrato de §4, pero el contrato marca como conflicto los tajos que avanzan uno detrás de otro por el mismo tramo — Resuelto con la regla que aprobó Nick: dos tajos que avanzan están en conflicto si se alcanzan o se acercan más de `crew_distance_m`; una tarea `station_advance: 'fixed'` ocupa todo su tramo. Tests en `t198`.

## 8. Integración

1. Gemini avisa a Nick al terminar cada tarea, con el commit.
2. Claude revisa la rama e integra en `feat/gantt-wbs-tracking`, registra los tests en `package.json` y hace C4.
3. Suite completa y pruebas de navegador en verde. Después, Nick decide el push y el PR.
