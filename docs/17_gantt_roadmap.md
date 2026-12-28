# 17 — Hoja de ruta del planificador Gantt (Claude + Gemini)

**Objetivo:** un planificador de obra mejor que MS Project, apoyado en lo que MS Project no tiene: el modelo BIM.
**Rama base:** `feat/gantt-planner-v2`. Fecha: 2026-12-28.

Las convenciones de fechas de [`16_gantt_coordination.md`](./16_gantt_coordination.md) §1 siguen vigentes y hay que leerlas antes de programar. El reparto, los contratos y el estado de esta etapa son los de este documento.

---

## 1. Dónde estamos

**Hecho:** CPM con los cuatro tipos de vínculo y demoras, seis restricciones, fechas límite, avance y fecha de estado, una línea base, deshacer, edición en bloque, EDT, comprobación de calidad, impresión, importación de MS Project y P6, espacio-tiempo, simulación 4D, grúas y auditoría constructiva.

**Falta respecto a MS Project:**

| Falta | Consecuencia |
|---|---|
| Recursos (cuadrillas, máquinas, histograma, nivelación) | No se ve que el plan pide tres cuadrillas y solo hay dos |
| Costes | Sin presupuesto, curva S ni valor ganado |
| Varios calendarios | Hormigonado, noche o subcontratas no pueden tener el suyo |
| Varias líneas base | Solo se guarda una; MS Project guarda 11 |
| Explicar la fecha de una tarea | No se ve qué vínculo o restricción la fija |
| Horas y turnos | Solo días enteros; importa en cortes de vía o de carretera |
| Menores | Tareas repetitivas y partidas, columnas propias, «lo más tarde posible» |

**Pérdida de datos actual:** importar de MS Project o P6 descarta recursos y costes sin avisar (se corrige en C6).

## 2. Ideas de otras herramientas

Las filas con * proceden de conocimiento general, no de una fuente comprobada. Hay que confirmarlas antes de citarlas en público.

| Herramienta | Idea que interesa |
|---|---|
| Primavera P6 | Caminos críticos y casi críticos ordenados; comparar versiones*; códigos de actividad* |
| Asta Powerproject | Varias tareas en una fila; línea de balance para plantas repetidas* |
| Vico / TILOS* | Duración = medición ÷ rendimiento; líneas de flujo |
| Synchro | Previsto contra real en 3D; coste y valor ganado; vídeo |
| Navisworks | Reglas guardadas que vinculan tareas y elementos por propiedad |
| Touchplan / Outbuild | Plan semanal, restricciones por liberar, % de compromisos cumplidos, causas de retraso |
| ALICE | Comparar escenarios con otras cuadrillas, equipos o secuencias |

## 3. Etapas

| Etapa | Contenido | Estado |
|---|---|---|
| **1** | Duraciones desde el modelo | **Próximo PR** |
| **2** | Por qué una tarea está en su fecha, caminos críticos, comparar versiones, varias líneas base | **Próximo PR** |
| 3 | Recursos y varios calendarios, histograma y nivelación | Diseño propuesto en [`18`](./18_gantt_resources.md), pendiente del visto bueno de Nick |
| 4 | Costes, curva S, valor ganado, importar BC3 | Necesita la etapa 1 |
| 5 | Plan semanal: restricciones por liberar, compromisos y causas | Después |
| 6 | Escenarios y riesgo (probabilidad de acabar en una fecha) | Necesita 1 y 3 |

Fuera por ahora: edición simultánea entre usuarios (necesita servidor) y planes generados con IA (necesitan 1 y 3). Las etapas 3 a 6 no se empiezan sin el acuerdo de Nick.

## 4. Reparto de las etapas 1 y 2

### Claude

| Id | Tarea | Archivos |
|---|---|---|
| **C5** | Exportar del motor el cálculo de fechas que necesita G6, sin cambiar su comportamiento. **Va primero** | `schedule.ts` |
| **C6** | Avisar de los recursos y costes que se descartan al importar | `exchange.ts`, `exchangeXer.ts`, `Schedule4dPanel.tsx` |
| **C7** | Duraciones desde el modelo | Nuevo `quantityDuration.ts`; `types.ts`, almacén, puente, editor |
| **C8** | Varias líneas base | `types.ts`, `tracking.ts`, almacén, barra |
| **C9** | Conectar G5–G7 a la ventana y registrar los tests | `GanttPlannerWindow.tsx`, `GanttToolbar.tsx`, `package.json` |

Tests: `t205` (C6), `t206` (C7), `t207` (C8). C5 se prueba con los tests existentes del motor, más un caso en `t190`.

### Gemini

| Id | Tarea | Archivos nuevos |
|---|---|---|
| **G5** | Comparar dos versiones del plan | `src/domain/schedule4d/scheduleCompare.ts`, `src/ui/components/gantt/ScheduleComparePanel.tsx` (+ `.module.css`), `test/t208-schedule-compare-test.mjs` |
| **G6** | Por qué una tarea está en su fecha | `src/domain/schedule4d/scheduleDrivers.ts`, `src/ui/components/gantt/TaskDriversPanel.tsx` (+ `.module.css`), `test/t209-schedule-drivers-test.mjs` |
| **G7** | Caminos críticos y casi críticos | `src/domain/schedule4d/criticalPaths.ts`, `src/ui/components/gantt/CriticalPathsPanel.tsx` (+ `.module.css`), `test/t210-critical-paths-test.mjs` |

Orden: G5 → G6 → G7. G5 no depende de nadie. G6 necesita C5: antes de empezarla, Gemini trae la rama base con `git merge feat/gantt-planner-v2`. G7 usa G6.

### Propiedad de archivos

- **Gemini** crea y edita solo los archivos de su tabla, más dos excepciones: un bloque por tarea dentro de `planning` en `es.ts`, `gl.ts` y `en.ts` (`planning.compare`, `planning.drivers`, `planning.paths`), y en este documento su tabla de §7 y las notas de §8.
- **Claude** edita todo lo demás. No toca los archivos de Gemini ni `planning` hasta C9.
- Un error en un archivo ajeno se anota en §8 con un caso que lo reproduzca. No se corrige ni se copia el código.

## 5. Contratos

Son lo que conecta los dos trabajos. Un cambio se anota en §8 **antes** de hacerlo.

### C5 — Cálculo de fechas compartido

```ts
/** Inicio más temprano que permite un vínculo: el mismo cálculo que usa resolveScheduleDates. */
export function linkCandidateStart(
  link: StepDependency,
  pred: Pick<ScheduleStep, 'start_date' | 'end_date'>,
  durationDays: number,
  calendar?: WorkCalendar
): string;
export function constraintStart(step: ScheduleStep, calendar?: WorkCalendar): string | null;
```

`resolveScheduleDates` pasa a llamar a `linkCandidateStart`: no puede haber dos copias del cálculo.

### C6 — Avisos de importación

`MsProjectImportWarnings` y `XerImportWarnings` ganan `droppedResources: number` y `droppedCosts: number`: recursos del archivo, y tareas con algún coste mayor que cero. El aviso dice que no se han importado.

### C7 — Duraciones desde el modelo

```ts
export type ProductionMeasure = 'volume' | 'area' | 'length' | 'count';
/** En ScheduleStep: production?: StepProduction */
export interface StepProduction {
  measure: ProductionMeasure;
  /** Rendimiento de una cuadrilla en un día del calendario del plan (m³, m², m o unidades). */
  rate_per_day: number;
  crews: number;
  /** Última medición aceptada. Se guarda para que el plan funcione sin el modelo abierto. */
  quantity: number;
  /** El usuario ha escrito la duración a mano: se conserva y se muestra la calculada al lado. */
  manual_duration?: boolean;
}
/** null si no hay medición, rendimiento o cuadrillas válidos: entonces la duración no cambia. */
export function durationFromQuantity(p: StepProduction): number | null; // máx(1, ⌈medición / (rendimiento × cuadrillas)⌉)
```

- Las mediciones salen de `collectQtoRows` (`src/ui/viewer/qtoEngine.ts`), limitada con `allowedByModel` a los elementos de la tarea (`stepMatches`). El dominio recibe números; no importa de `ui/`.
- Se muestra cuántos elementos no tienen medición fiable (`open-mesh`, `rejected`, `no-geometry`, `divergence`). No se cuentan como cero en silencio.
- **Cuidado con `length`:** `elementQuantities.ts` acepta también altura, canto y ancho como longitud. Hay que comprobar qué se mide antes de ofrecerla.
- **Nada cambia solo.** Si cambia el modelo, se avisa con la lista de duraciones que cambiarían. El usuario las aplica, y es un único paso de deshacer.
- Las tareas empezadas y los hitos no se recalculan.
- No se incluyen rendimientos por defecto: los escribe el usuario. Se pueden aplicar en bloque a varias tareas.
- `production` debe sobrevivir a guardar y abrir la sesión, JSON, deshacer, copiar y pegar, y la ventana separada. CSV y MS Project XML llevan solo la duración.

### C8 — Varias líneas base

```ts
/** En ConstructionSchedule: baselines?: NamedBaseline[] (máximo 11) */
export interface NamedBaseline extends ScheduleBaseline { id: string; name: string }
```

`baseline` sigue siendo la activa, la que usan el Gantt, la variación y la vista 3D, para que los planes ya guardados se abran igual.

### G5 — Comparar versiones

```ts
export type StepChangeField =
  | 'name' | 'phase' | 'start' | 'finish' | 'duration' | 'links' | 'constraint' | 'deadline' | 'percent' | 'elements';
export interface StepChange {
  stepId: string;
  name: string;
  status: 'added' | 'removed' | 'changed';
  fields: StepChangeField[];
  /** Días del calendario del plan nuevo; positivo = más tarde o más largo. */
  startDeltaDays?: number;
  finishDeltaDays?: number;
  durationDeltaDays?: number;
}
export interface ScheduleComparison {
  changes: StepChange[]; // orden del plan nuevo; las eliminadas al final
  unchanged: number;
  projectFinishDeltaDays: number;
}
export function compareSchedules(before: ConstructionSchedule, after: ConstructionSchedule): ScheduleComparison;
/** Una línea base solo tiene fechas y duraciones: solo compara eso, y las tareas nuevas o eliminadas. */
export function compareWithBaseline(baseline: ScheduleBaseline, current: ConstructionSchedule): ScheduleComparison;
```

- Las tareas se emparejan por `id`. En una eliminada que solo está en la línea base, `name` es el `id`.
- Los planes se resuelven con `resolveScheduleDates` antes de comparar. El orden de los vínculos o de los GUID no es un cambio.
- El panel recibe `{ comparison, beforeLabel, afterLabel, onSelectStep(stepId), onClose }`, con filtro por tipo de cambio.

### G6 — Por qué está ahí

```ts
export type StartDriver =
  | { kind: 'actual'; date: string }
  | { kind: 'constraint'; constraint: StepConstraint }
  | { kind: 'link'; link: StepDependency; candidateStart: string }
  | { kind: 'own-date' }   // sin vínculos válidos ni restricción que la fije
  | { kind: 'calendar'; from: string; to: string }; // pasada al siguiente día laborable
export interface StartExplanation {
  stepId: string;
  start: string;
  /** Todas las causas que la fijan: puede haber empate entre vínculos. */
  drivers: StartDriver[];
  /** Vínculos que no la fijan, con los días que podrían retrasarse sin moverla. */
  slackLinks: Array<{ link: StepDependency; slackDays: number }>;
}
export function explainStart(resolved: ResolvedScheduleResult, stepId: string): StartExplanation | null;
```

- Usa `linkCandidateStart` y `constraintStart` de C5. No repite el cálculo.
- `null` si la tarea no existe o está en un ciclo.
- **Prueba principal:** en planes variados (los cuatro tipos de vínculo, demoras negativas, festivos, `MSO` contra vínculos, tareas empezadas), quitar las causas señaladas cambia el inicio, y quitar un vínculo de `slackLinks` no lo cambia.
- El panel recibe `{ explanation, stepNames: Record<string, string>, onSelectStep(stepId), onClose }`.

### G7 — Caminos críticos

```ts
export interface FloatPath {
  /** 1 = el que fija el fin. */
  rank: number;
  stepIds: string[]; // de la primera a la última
  /** Días que puede retrasarse sin alcanzar al camino en el que desemboca. 0 en el primero. */
  slackDays: number;
}
export function criticalPaths(
  resolved: ResolvedScheduleResult,
  options?: { targetId?: string; maxPaths?: number } // la tarea que acaba última; 5
): FloatPath[];
```

- El camino 1 sigue hacia atrás, desde el destino, los vínculos que fijan cada inicio. Los siguientes parten del vínculo pendiente con menos `slackDays` que llega a una tarea ya incluida. Cada tarea sale en un solo camino.
- Un empate se resuelve por el orden del plan, para que el resultado sea siempre el mismo.
- Debe responder en menos de 200 ms con 2.000 tareas.
- El panel recibe `{ paths, stepNames, onSelectStep(stepId), onHighlight(stepIds | null), onClose }`.

## 6. Reglas de trabajo

1. **Un directorio por agente.** Claude: `VisorGuBIMGal`, rama `feat/gantt-planner-v2`. Gemini: `../VisorGuBIMGal-gemini`, rama `gemini/planner-v2`.
2. **Commits locales. Nunca `git push`, PR, merge a `main`, tag ni release sin el consentimiento de Nick** (`.agents/rules/reglas-de-github.md`). El PR se abre cuando las etapas 1 y 2 estén completas.
3. **Avisar antes del commit** de los límites conocidos, errores relacionados y lo que no se ha probado. Un límite que oculta datos al usuario se corrige o se muestra en pantalla.
4. Sin dependencias nuevas.
5. `src/domain/` es puro: sin DOM, SolidJS ni importaciones de `ui/`.
6. Todo texto visible sale de `t()`, en `es`, `gl` y `en`. Los colores salen de `src/ui/styles/tokens.css`, con contraste AA, y nada depende solo del color.
7. Comentarios del código en inglés, breves y sobre el porqué.
8. Las listas largas usan `src/ui/components/LazyRows.tsx`; no se cortan.
9. Antes de cada commit, en verde y sin desactivar pruebas: `npx tsc --noEmit`, el test nuevo y `t156`, `t173`, `t183`, `t190`, `t191`, `t194`, `t204`. Se ejecutan con `node --experimental-strip-types test/<archivo>.mjs`.
10. Un test que falla se informa con su salida. No se da por hecho lo que no se ha ejecutado.
11. Cada agente detiene solo los procesos que ha iniciado.

## 7. Estado

### Claude

| Id | Estado | Commit | Notas |
|---|---|---|---|
| C5 | Hecho | `fc5a931` | Mismas fechas que antes en 4.000 planes aleatorios. Sin probar a mano en la aplicación |
| C6 | Hecho | `0ffebbb`, `88c300a` | Sin probar con archivos reales de MS Project o P6 ni a mano. El segundo commit corrige las horas de P6 con coma decimal |
| C7 | Hecho | `57ceaaf` | No avisa solo cuando cambia el modelo: se mide al pulsar «Revisar duraciones». Sin probar con modelos grandes, en la segunda ventana ni a mano |
| C8 | Hecho | `6bbffa7` | MS Project XML pierde los nombres y las fechas de guardado. Sin probar con archivos reales de MS Project, en la segunda ventana ni a mano |
| C9 | Hecho, falta la prueba a mano | `a44e8dd` | Suite unitaria y de navegador en verde, salvo las capturas `tc001` y `tc002`: 732×709 en vez de 730×708, igual que antes de esta rama. Sin probar en la segunda ventana ni con archivos reales |

### Gemini

| Id | Estado | Commit | Notas |
|---|---|---|---|
| G5 | Hecho | `5863bab` | Test: `t208`. Sin probar a mano en la aplicación ni conectado a la barra (C9) |
| G6 | Hecho | `598a707` | Test: `t209` (incluye prueba aleatoria en 80 planes). Sin probar a mano en la aplicación ni conectado a la barra (C9) |
| G7 | Hecho | `ff8ebd7` | Test: `t210` (incluye benchmark de 2.000 tareas < 200 ms). Sin probar a mano en la aplicación ni conectado a la barra (C9) |

## 8. Preguntas, errores y cambios de contrato

Formato: `fecha — autor — archivo o firma — problema — propuesta`.

- **2026-12-28 — Claude — G6, prueba principal** — En un plan resuelto, `start_date` ya es la fecha calculada. Si se quita el único vínculo que fija la tarea, esta se queda en su sitio y la prueba falla aunque `explainStart` sea correcta (A de 5 días desde el 5 de enero, B con FC+3: empieza el 13 con el vínculo y sin él). — En la prueba, dar a las tareas con vínculos o restricción un `start_date` propio muy anterior antes de volver a resolver.
- **2026-12-28 — Claude — G6, `drivers`** — Una restricción en sábado y un vínculo que da el lunes fijan los dos el lunes: quitar solo uno no mueve la tarea. — Comparar las causas después de pasarlas al día laborable, y devolver las dos.
- **2026-12-28 — Claude — G6, `slackLinks`** — Con `MSO`, `MFO` o inicio real, un vínculo puede pedir una fecha posterior al inicio. — `slackDays` negativo en ese caso: el vínculo no se cumple. El panel lo dice.
- **2026-12-28 — Claude — C7, mediciones** — El estado de calidad de `qtoEngine.ts` solo juzga el volumen. Sin área declarada, `area` es la superficie total de la malla (todas las caras); sin longitud declarada, `length` es 0. Además, `collectQtoRows` omite los modelos ocultos si hay alguno visible. — Decidir la fiabilidad por magnitud, y medir también los modelos ocultos. Se concreta con el diseño de C7, pendiente del visto bueno de Nick.
- **2026-12-28 — Claude — C8, archivos** — `resolveScheduleDates` y la lectura de JSON copian el plan campo a campo: `baselines` se perdería. — C8 edita también `schedule.ts` y `exchange.ts`.
- **2026-12-28 — Claude — §6.9** — `npx tsc --noEmit` falla con `EBADDEVENGINES`: el proyecto solo admite pnpm. — Usar `pnpm run typecheck`.
- **2026-12-28 — Claude — C6, `droppedCosts`** — El presupuesto de un nivel de la EDT de P6 y el coste fijo de una tarea de resumen de MS Project se perdían sin contarse. — También suman en `droppedCosts`; el aviso dice «tareas o niveles de la EDT».
- **2026-12-28 — Nick — G6** — Aceptados los tres cambios de G6 anotados arriba.
- **2026-12-28 — Nick — C7** — Diseño aceptado. Un volumen del IFC que difiere más de un 5 % de la forma 3D se cuenta, con aviso; sin volumen, área o longitud fiables, el elemento no se cuenta y se dice cuántos son.
- **2026-12-28 — Claude — C8, `baselines`** — La lista incluye la activa. `ScheduleBaseline` gana `id?` y `name?`: los planes anteriores tienen una sola, sin ellos y sin lista. — Para leerlas todas, usar `baselinesOf(plan)` de `tracking.ts`, no `plan.baselines`. C8 edita también el puente, la ventana y el panel 4D: una tarea nueva no puede tomar el id de una borrada que siga en alguna línea base.
- **2026-12-28 — Claude — C8, MS Project** — Project compara siempre con la línea base 0. — La activa se exporta como 0 y las demás como 1 a 10; el nombre y la fecha de guardado no viajan en el XML.
- **2026-12-28 — Claude — G5–G7, revisión** — Correctas: `explainStart` y `criticalPaths` coinciden con un cálculo independiente en miles de planes aleatorios. — En C9 se ha cambiado: el resalte sigue los cambios del plan y se apaga al cerrar el panel; restricciones y vínculos salen con su nombre, no con su código.
- **2026-12-28 — Claude — C9, origen de la comparación** — El contrato no decía de dónde sale la otra versión. — Una línea base o un archivo JSON, MS Project XML o P6 XER, que solo se lee. CSV no: le faltan datos y todo parecería cambiado. En XML y XER sin elementos 3D, estos no se comparan.

## 9. Integración

1. Gemini avisa a Nick al terminar cada tarea, con el commit.
2. Claude revisa `gemini/planner-v2`, la integra en `feat/gantt-planner-v2` y hace C9.
3. Suite completa y pruebas de navegador en verde, y prueba a mano en la aplicación.
4. Nick decide el push, el PR y la beta.
