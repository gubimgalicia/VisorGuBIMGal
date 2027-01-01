# 18 — Etapa 3: recursos y varios calendarios (Claude + Gemini)

**Estado: aprobada por Nick el 2026-12-28 (§8).**
**Ramas:** Claude, `feat/gantt-resources`, que sale de `feat/gantt-planner-v2`. Gemini, `gemini/resources`, que sale de `feat/gantt-resources` cuando C10 esté hecha. Fecha: 2026-12-28.

Siguen vigentes las convenciones de fechas de [`16`](./16_gantt_coordination.md) §1 y las reglas de trabajo de [`17`](./17_gantt_roadmap.md) §6. Etapa anterior: `17`.

---

## 1. Qué podrá hacer el usuario

1. **Calendarios:** crear varios (hormigonado de lunes a sábado, cortes de vía en fin de semana, una subcontrata) y asignar uno a cada tarea. Sin asignar, vale el del proyecto.
2. **Recursos:** definir cuadrillas y máquinas, cuántas hay y desde qué fecha cambia esa cantidad, y decir cuántas usa cada tarea.
3. **Histograma:** ver bajo el Gantt, con la misma escala, cuántas se piden cada día y cuántas hay. Al pulsar un exceso se ven las tareas que lo causan.
4. **Nivelar:** pedir una propuesta que retrase tareas hasta que no falten recursos. Se ve antes qué se mueve y cuánto cambia el fin de obra. Se aplica de una vez y se deshace de una vez.
5. **Importar y exportar** calendarios de tarea, recursos y asignaciones de MS Project y P6. Hoy se descartan con aviso (C6).

**Fuera de esta etapa:** materiales y costes (etapa 4), partir una tarea en trozos, turnos y horas, calendarios propios de cada recurso, y nivelar varios proyectos a la vez. Las grúas colocadas en obra siguen aparte: no se convierten solas en recursos.

## 2. Decisiones de diseño

| Tema | Decisión | Por qué |
|---|---|---|
| Calendario de una tarea | El suyo; si no tiene o se ha borrado, el del proyecto (`calendar`) | Los planes guardados dan las mismas fechas |
| Demora de un vínculo | Se cuenta en el calendario de la **sucesora** | Es lo que ya hace `linkCandidateStart` con un solo calendario. En P6 es una opción del proyecto, así que al importar con otra opción se avisa. En MS Project está sin confirmar (§7) |
| Holgura | En días del calendario de la propia tarea | Con varios calendarios la holgura cambia a lo largo de un mismo camino. Para saber qué fija el fin está «Caminos» (G7), que no depende de ella |
| Cuadrillas del rendimiento (C7) | `production.crew_id` dice qué recurso son; se piden `production.crews`. No se repite en `assignments` | Un solo sitio para el número: no pueden contradecirse |
| Resultado de nivelar | Campo propio `leveling`, no una restricción | Una restricción pisaría la del usuario y no se podría quitar después |
| Cuándo se nivela | Solo cuando se pide. Nunca al editar | Igual que las duraciones de C7: nada cambia solo |
| Qué no se mueve nunca | Tareas empezadas o terminadas, `MSO` y `MFO`. Los hitos solo siguen sus vínculos | Son hechos o compromisos |

## 3. Contratos

Los tipos van en `types.ts` y los escribe Claude en C10. Un cambio se anota primero en §7.

```ts
export interface NamedCalendar extends WorkCalendar { id: string; name: string }

export type ResourceKind = 'crew' | 'machine';
export interface PlanResource {
  id: string;
  name: string;
  kind: ResourceKind;
  /** Unidades disponibles. Puede ser 0 o tener decimales (media jornada). */
  units: number;
  /** Cambios de disponibilidad, por fecha. Antes del primero vale `units`. */
  availability?: Array<{ from_date: string; units: number }>;
}
export interface StepAssignment { resource_id: string; units: number }

/** En ConstructionSchedule: calendars?: NamedCalendar[]; resources?: PlanResource[] */
/** En ScheduleStep: calendar_id?: string; assignments?: StepAssignment[]; leveling?: StepLeveling */
/** En StepProduction: crew_id?: string */
export interface StepLeveling {
  /** La tarea no empieza antes de esta fecha. */
  start_date: string;
  /** Su inicio antes de nivelar: el motor guarda la fecha calculada, y sin esto no se podría volver. */
  original_date: string;
}
```

```ts
// calendar.ts (C10)
export function calendarOf(
  plan: Pick<ConstructionSchedule, 'calendar' | 'calendars'>,
  step: Pick<ScheduleStep, 'calendar_id'>
): WorkCalendar | undefined;

// schedule.ts (C10): el cálculo de una tarea que hoy está dentro del bucle del motor
export interface StepDates { start_date: string; end_date: string }
export function placeStep(
  plan: ConstructionSchedule,
  step: ScheduleStep,
  /** Fechas ya calculadas de sus predecesoras. */
  datesOf: (stepId: string) => StepDates | undefined,
  /** No antes de esta fecha. Lo usa la nivelación. */
  notBefore?: string
): StepDates;

// resources.ts (C10)
/** `assignments` más la cuadrilla de `production`, sumadas por recurso. Sin recursos que ya no existen. */
export function demandOf(plan: ConstructionSchedule, step: ScheduleStep): StepAssignment[];
export function unitsOn(resource: PlanResource, date: string): number;
```

`leveling` se aplica después de vínculos y restricciones, y solo puede retrasar. No cuenta con inicio real, `MSO` ni `MFO`. Sin vínculos, el motor parte de `original_date`, no de `start_date`. Cambiar el inicio a mano borra `leveling`.

### G8 — Carga e histograma

```ts
// src/domain/schedule4d/resourceLoad.ts
export interface LoadSpan {
  /** [from_date, to_date): días seguidos con la misma demanda y disponibilidad. */
  from_date: string;
  to_date: string;
  demand: number;
  available: number;
  stepIds: string[];
}
export interface ResourceLoad {
  resourceId: string;
  spans: LoadSpan[];       // en orden y sin huecos entre la primera y la última tarea
  peak: number;
  overloadedDays: number;  // días naturales con demand > available
}
export function resourceLoads(resolved: ResolvedScheduleResult): ResourceLoad[]; // en el orden de plan.resources
```

- Una tarea pide recursos solo en los días laborables de **su** calendario. Un hito no pide nada.
- Las comparaciones de unidades admiten el error de los decimales (0,1 + 0,2 no supera 0,3).
- Las tareas en un ciclo no cuentan.
- `ResourceHistogram` recibe `{ loads, resources, scale: GanttScale, scrollLeft, selectedResourceId, onSelectResource(id), onSelectSteps(stepIds), onClose }`. Usa `dateToPx` para alinearse con el Gantt. El exceso se distingue con trama y texto, no solo con color.

### G9 — Nivelación

```ts
// src/domain/schedule4d/leveling.ts
export interface LevelingOptions {
  /** true: usa solo la holgura y no retrasa el fin de obra. Los excesos que queden se devuelven. */
  withinFloat: boolean;
  resourceIds?: string[]; // todos por defecto
}
export interface LevelingMove { stepId: string; from_date: string; to_date: string; delayDays: number; resourceIds: string[] }
export interface LevelingProposal {
  moves: LevelingMove[];
  finishBefore: string;
  finishAfter: string;
  unresolved: Array<{ resourceId: string; span: LoadSpan; reason: 'exceeds-capacity' | 'fixed-tasks' | 'no-float' }>;
}
export function levelSchedule(plan: ConstructionSchedule, options: LevelingOptions): LevelingProposal;
/** El plan con `leveling` en las tareas movidas. */
export function applyLeveling(plan: ConstructionSchedule, proposal: LevelingProposal): ConstructionSchedule;
export function clearLeveling(plan: ConstructionSchedule): ConstructionSchedule;
```

- Método: se colocan las tareas una a una, después de sus predecesoras. Primero la de menos holgura; en empate, la que empieza antes; luego el orden del plan. Es una regla práctica: **no garantiza el plan más corto**, y el panel lo dice.
- Parte del plan sin nivelar: nivelar dos veces da lo mismo que una.
- Las tareas fijas ocupan sus recursos antes de colocar las demás.
- Usa `placeStep`. Recalcular el plan entero en cada paso no sirve: con 2.000 tareas tarda unos 0,2 s cada vez.
- **Prueba principal**, en planes aleatorios: al aplicar la propuesta, `resolveScheduleDates` da exactamente las fechas prometidas; `resourceLoads` no tiene más excesos que los de `unresolved`; con `withinFloat` no cambia el fin; ninguna tarea se adelanta; `clearLeveling` devuelve las fechas de partida.
- Objetivo: menos de 2 s con 2.000 tareas y 20 recursos.
- `LevelingPanel` recibe `{ proposal, options, stepNames, resourceNames, hasLeveling, onOptions(options), onApply, onClear, onSelectStep(stepId), onClose }`.

### G10 — MS Project y P6

- **MS Project XML:** calendarios y `CalendarUID` de cada tarea, `Resources` y `Assignments`, en los dos sentidos. Los recursos de material y los costes se siguen contando como descartados.
- **P6 XER**, solo importar: calendario de cada actividad, `RSRC` y `TASKRSRC`. Las unidades salen de la cantidad por hora y las horas por día del calendario. Los tipos que no son mano de obra ni equipo se cuentan como descartados.
- Exportar e importar nuestro propio XML conserva todo. `leveling` viaja en nuestras notas. En el XML va también como fecha, para que Project no adelante la tarea; antes se confirma el formato (§7).
- `droppedResources` cuenta solo lo que de verdad se pierde. Los avisos nuevos se devuelven como números; el texto lo pone Claude.
- **CSV** no cambia.

## 4. Reparto

### Claude

| Id | Tarea | Archivos |
|---|---|---|
| **C10** | Tipos, validación, JSON y sesión; calendario por tarea en el motor; `placeStep`, `calendarOf`, `demandOf`. **Va primero** | `types.ts`, `calendar.ts`, `schedule.ts`, `exchange.ts` (solo JSON), `sessionDb.ts`, nuevo `resources.ts` |
| **C11** | Calendarios en todo lo demás: causas, comparación, seguimiento, edición en bloque, arrastre, sombreado por fila, impresión. Ventana de calendarios, campo en el editor, columna | `scheduleDrivers.ts`, `scheduleCompare.ts`, `tracking.ts`, `ganttPrint.ts`, `ganttLayout.ts`, `ganttBulk.ts`, `GanttTimeline.tsx`, editor, barra, almacén, puente |
| **C12** | Panel de recursos, asignaciones en el editor y en bloque, columna y filtro «con exceso» | Nuevo `ResourcesPanel.tsx`; editor, barra, almacén, puente |
| **C13** | Revisar e integrar G8–G10, avisos de importación, tests de navegador | Ventana, barra, `Schedule4dPanel.tsx`, `package.json` |

Tests: `t211` (C10), `t212` (C11), `t213` (C12).

### Gemini

| Id | Tarea | Archivos |
|---|---|---|
| **G8** | Carga e histograma | Nuevos `resourceLoad.ts`, `ResourceHistogram.tsx` (+ `.module.css`), `test/t214-resource-load-test.mjs` |
| **G9** | Nivelación | Nuevos `leveling.ts`, `LevelingPanel.tsx` (+ `.module.css`), `test/t215-leveling-test.mjs` |
| **G10** | Recursos y calendarios de MS Project y P6 | `exchange.ts`, `exchangeXer.ts`, nuevo `test/t216-resource-exchange-test.mjs`; ajusta lo esperado en `t196` y `t205` |

### Orden

| Paso | Claude | Gemini |
|---|---|---|
| 1 | C10 | Espera. Puede preparar los casos de prueba de G8 |
| 2 | C11 | G8 |
| 3 | C12 | G9 (usa G8) |
| 4 | Revisa G8 y G9 | G10 |
| 5 | C13 | — |

Gemini empieza cuando Nick le diga que C10 está hecha. Si ya tiene su rama, trae los cambios con `git merge feat/gantt-resources`.

### Propiedad de archivos

- **Gemini** edita solo los archivos de su tabla, los bloques `planning.load` y `planning.leveling` de `es.ts`, `gl.ts` y `en.ts`, su tabla de §6 y las notas de §7.
- **`exchange.ts` cambia de dueño:** es de Claude hasta el commit de C10 y de Gemini desde entonces hasta C13.
- **Claude** edita todo lo demás.

## 5. Riesgos y cómo se controlan

| Riesgo | Control |
|---|---|
| Cambiar fechas de planes existentes | Un plan sin calendarios de tarea da **el mismo resultado** que antes en 4.000 planes aleatorios, y con todos sus calendarios iguales al del proyecto, también |
| Un sitio que siga usando el calendario del proyecto | Hoy unos 30 puntos leen `schedule.calendar`. C11 los revisa uno a uno; `t212` arrastra y edita una tarea con calendario propio y compara lo mostrado con lo guardado |
| Copiar tareas a otro plan sin sus recursos o calendarios | Se quitan las referencias que no existen, y se avisa |
| Borrar un calendario o recurso en uso | Se dice cuántas tareas lo usan. Borrarlo quita también las asignaciones, en un solo paso de deshacer |
| La holgura no tiene en cuenta los recursos | Tras nivelar, una tarea puede tener holgura y no poder retrasarse. El panel lo dice; «Por qué esta fecha» muestra la causa «Nivelación» |
| Las etapas 1 y 2 aún no se han probado a mano | La etapa 3 va en otra rama: los arreglos se hacen en `feat/gantt-planner-v2` y se traen con un merge |

## 6. Estado

### Claude

| Id | Estado | Commit | Notas |
|---|---|---|---|
| C10 | Hecho | `31bbd58` | Mismas fechas que antes en 4.000 planes aleatorios, también con todos los calendarios de tarea iguales al del proyecto. Test: `t211`. Un dato no válido de un JSON (calendario, recurso o asignación) se descarta sin aviso. La holgura con hitos y demoras se corrigió después (§7). Sin probar a mano |
| C11 | Hecho | `c742745` | Test: `t212`, y G14 a G16 en `gantt-check.mjs`. Las fases y el fin de obra cuentan días del calendario del proyecto. Una tarea borrada de la línea base también. Impreso, el sombreado propio no lleva leyenda. Sin probar a mano, ni en la ventana aparte |
| C12 | Hecho | `4e3515b` | Test: `t213`, y G17 y G18 en `gantt-check.mjs`. La comparación de versiones no dice si cambian los recursos de una tarea. CSV, XML y XER no los llevan hasta G10. Sin probar a mano, ni en la ventana aparte |
| C13 | Hecho | `0c1f24d` | Botones «Histograma» y «Nivelar», avisos de importación corregidos, `t211` a `t216` en `pnpm test`, y G19 a G21 en `gantt-check.mjs`. Límites: con «Nivelar» abierto, cada cambio del plan vuelve a nivelar (hasta 1 s con 2.000 tareas); el histograma no se imprime ni sigue una barra mientras se arrastra; en una ventana baja deja sitio a pocas tareas. Sin probar a mano, ni en la ventana aparte, ni con archivos reales de Project o P6 |

### Gemini

| Id | Estado | Commit | Notas |
|---|---|---|---|
| G8 | Hecho | `cb8da00` | Test: `t214` (paridad con `overloadedSteps` en 200 planes aleatorios; 2.000 tareas × 20 recursos en ~46 ms). Sin probar a mano ni conectado a la ventana (C13) |
| G9 | Hecho | `4abaec3`, `31d599a` | Test: `t215` (prueba aleatoria en 250 planes × 2 modos; 2.000 tareas × 20 recursos en ~480 ms). El segundo commit corrige los puntos 1–3 de la revisión (no empeorar faltas de recursos, listar tareas empujadas por vínculos y avisar de límites `deadline`/`SNLT`/`FNLT` incumplidos; §7). Sin probar a mano ni conectado a la ventana (C13) |
| G10 | Hecho | `a33bdda`, `34e9411` | Test: `t216`, y ajustados `t196` y `t205`. Sin archivos reales de MS Project ni P6: usadas las opciones seguras de §7 (`SNET` si no tiene restricción y sin escribir `LevelingDelay` en XML; solo `RT_Labor`/`RT_Equip` en XER, tipos desconocidos a `droppedResources`, y sin adivinar la opción de calendario de demoras de P6). El segundo commit respeta los cambios hechos en MS Project sobre tareas niveladas y corrige las unidades en calendarios P6 de 10 h (§7). Sin probar a mano |

## 7. Preguntas, errores y cambios de contrato

Formato: `fecha — autor — archivo o firma — problema — propuesta`.

- **2026-12-28 — Claude — G10, MS Project** — Sin confirmar en la documentación: qué calendario usa Project para las demoras, y las unidades de `LevelingDelay`. — Comprobarlo con un archivo exportado por Project antes de escribir ese campo. Mientras no se confirme, usar una restricción `SNET` si la tarea no tiene otra.
- **2026-12-28 — Claude — G10, P6** — Sin confirmar los valores de `rsrc_type` y la opción del calendario de demoras en el XER. — Comprobarlo con un archivo real. Un tipo desconocido se cuenta como descartado; no se adivina.
- **2026-12-28 — Claude — G9, `clearLeveling`** — El motor guarda la fecha calculada en `start_date`: borrar solo `leveling` deja una tarea sin vínculos en la fecha nivelada. — Usar `withoutLeveling(step)` de `types.ts`, que también devuelve la fecha de partida. `levelSchedule` empieza igual, para que nivelar dos veces dé lo mismo.
- **2026-12-28 — Claude — G9, `placeStep`** — Necesita la duración en días enteros. — Pasarle tareas de `resolveScheduleDates(plan).schedule`, con `withoutLeveling` aplicado antes de resolver. `notBefore` no mueve tareas empezadas, `MSO` ni `MFO`.
- **2026-12-28 — Claude — G8, `demandOf`** — No mira las fechas ni la duración: también responde para un hito. — `resourceLoads` descarta los hitos y los días no laborables, y `leveling.ts` también.
- **2026-12-28 — Claude — C10, holgura entre calendarios** — El diseño no decía cómo se calculan las fechas tardías entre dos calendarios distintos. — La demora se cuenta en el de la sucesora y se busca la última fecha que no la retrasa. Entre calendarios iguales, el cálculo es el de antes.
- **2026-12-28 — Claude — C10, error anterior, corregido después de C12** — Con hitos y demoras, la holgura puede salir de más: en 1.500 planes aleatorios con un solo calendario, retrasar 20 de 6.765 tareas hasta su fecha tardía cambiaba el fin de obra. Ya pasaba antes de esta rama. — Un hito puede tener su fecha tardía en un día no laborable, y deshacer la demora desde ahí daba un día de más. Ahora se busca la última fecha exacta, como entre calendarios. Solo cambia la holgura, ninguna fecha. En G9, comprobar igualmente el fin de obra: la holgura no cuenta los recursos.
- **2026-12-28 — Claude — C11, `StartDriver`** — No había causa «Nivelación», aunque §5 la promete. — Nuevo caso `{ kind: 'leveling'; date: string }` en `scheduleDrivers.ts`, con texto en el panel. G9 no tiene que añadir nada.
- **2026-12-28 — Claude — C11, `StepChangeField`** — La comparación no veía un cambio de calendario. — Nuevo valor `'calendar'`. Solo sale si la tarea tiene o tenía calendario propio: cambiar el del proyecto no marca todas las tareas.
- **2026-12-28 — Claude — C11, portapapeles** — Dos planes pueden dar el mismo id a calendarios distintos. — Las tareas copiadas llevan el nombre de sus calendarios y se buscan por nombre al pegar. C12 hará lo mismo con los recursos.
- **2026-12-28 — Claude — C11, error anterior corregido** — Con la línea de la fecha fuera de la vista, pulsar una barra devolvía el gráfico a esa línea, y el arrastre acababa en otra fecha. — Corregido en `GanttTimeline.tsx`. También está en `feat/gantt-planner-v2`.
- **2026-12-28 — Claude — C12, «Con exceso»** — G8 aún no estaba hecha y el filtro la necesita. — `overloadedSteps(resolved)` en `resources.ts`: qué recursos le faltan a cada tarea. En C13 se compara con `resourceLoads` y se deja solo un cálculo. Las reglas son las de G8: días laborables de la tarea, sin hitos ni ciclos, y con margen para los decimales.
- **2026-12-29 — Gemini — G9, `LevelingProposal` y `LevelingMove`** — Revisión de Claude: (a) con `withinFloat: false`, las tareas movidas pueden incumplir `deadline`, `SNLT` o `FNLT` sin que el panel lo avise; (b) las tareas empujadas solo por sus vínculos no salían en `moves`, así que el recuento de tareas movidas era bajo. — Añadir `missedLimits: MissedLimit[]` a `LevelingProposal` (con `stepId`, `kind: 'deadline' | 'SNLT' | 'FNLT'`, `limit_date`, `actual_date`, `lateDays`) y mostrarlas en `LevelingPanel`; incluir en `moves` también las tareas empujadas por vínculos con `resourceIds: []` (`applyLeveling` solo pone `step.leveling` en las de `resourceIds.length > 0`).
- **2026-12-29 — Gemini — G10, P6 unidades** — Revisión de Claude: multiplicar `qty_per_hr` por `taskHours / resHours` convertía 1 cuadrilla en calendario de 10 h en 1,25 sobre 1 (falso exceso). — Usar `qty_per_hr` directamente como unidades diarias (y en el respaldo con `target_qty`, dividir por `duration_days × hoursPerDay` del calendario de la tarea).

- **2026-12-29 — Claude — C13, `overloadedSteps`** — Había dos cálculos de los excesos. — Ahora `overloadedSteps(loads)` está en `resourceLoad.ts` y sale de `resourceLoads`: el filtro y el histograma no pueden contradecirse.
- **2026-12-29 — Claude — C13, `LevelingProposal`** — Una tarea retrasada puede caer en días en los que ya faltaban recursos. En 965 planes aleatorios, sin retrasar el fin, la falta total subió en 20 de los 495 con cambios. — Nuevo campo `worse: WorseShortage[]` (unidades que faltan × días, antes y después), con aviso en el panel. No se evita: solo se avisa.
- **2026-12-29 — Claude — C13, `LevelingPanel` y `ResourceHistogram`** — «Aplicar» seguía activo con la propuesta ya aplicada, y el histograma no empezaba donde el gráfico. — Nuevas propiedades `applied` (con `isLevelingApplied` en `leveling.ts`) e `inset` (ancho de la tabla).

## 8. Decisiones de Nick

1. **Nivelar por defecto sin retrasar el fin de obra:** sí. Se muestran los excesos que queden, y otra casilla permite retrasarlo.
2. **Solo cuadrillas y máquinas:** sí. Materiales y costes quedan para la etapa 4.
3. **Probar a mano antes de empezar:** no. Se prueba todo junto cuando Claude y Gemini terminen. Lo pendiente de probar está en las notas de estado de `17` §7 y de este documento (§6).
