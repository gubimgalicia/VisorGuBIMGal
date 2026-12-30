# 5D más completo antes del PR

Decidido por Nick el 2026-12-31. Sigue a `docs/21_bc3_5d.md`, cuyos contratos (§6) siguen valiendo. Este documento cambia una decisión de su §4: ahora **sí** hay editor de presupuestos.

No se hace push ni PR hasta que todo lo de aquí esté unido y probado. El PR será uno solo, de `feat/bc3-5d` a `main`.

## 1. Tareas y orden

| Ronda | Id | Quién | Tarea | Depende de |
|---|---|---|---|---|
| 1 | C1 | Claude | Aviso si no se puede guardar el plan; presupuesto en su propia ventana | — |
| 1 | G1 | Gemini | Informes en PDF y exportar a Excel | — |
| 2 | C2 | Claude | Editor de presupuestos y ajuste a un importe | C1 |
| 2 | G2 | Gemini | Presupuesto desde el modelo con reglas | — |
| 3 | G3 | Gemini | Cierre de certificaciones, precios contradictorios, acopios y previsión final | C2 |
| 3 | G4 | Gemini | Bancos de precios | C2 |
| 4 | C3 | Claude | Unir, revisar y probar todo | Todas |

Las de una misma ronda se pueden hacer a la vez. G3 y G4, una después de otra.

**Fuera:** contratos, pedidos y facturas; varios usuarios y nube; medir sobre planos; seguridad y salud; control de calidad; residuos; CO₂; libro del edificio.

## 2. Ramas

| Quién | Carpeta | Rama |
|---|---|---|
| Claude | `VisorGuBIMGal-5d` | `feat/bc3-5d` |
| Gemini | `VisorGuBIMGal` | `gemini/bc3-5d` |

- Son dos carpetas del mismo repositorio: los commits de una se ven en la otra sin push. Nadie escribe en la carpeta del otro.
- Gemini empieza cada tarea con `git merge feat/bc3-5d` en su carpeta.
- Claude une `gemini/bc3-5d` en `feat/bc3-5d` al empezar C2 y C3.

## 3. Propiedad de archivos

| Archivos | Quién |
|---|---|
| `App.tsx`, `main.tsx`, `budgetStore.ts`, `sessionSync.ts`, `sessionDb.ts`, `BudgetPanel.tsx`, `BudgetItemDetail.tsx`, `GanttDock.tsx`, `editBudget.ts` (nuevo) | Claude |
| `certification.ts`, `CertificationPanel.tsx`, `qtoBudget.ts` y los archivos nuevos de G1 a G4 | Gemini |
| `types.ts` de `domain/cost` | Claude; un campo opcional nuevo se puede añadir y se anota en §6 |
| Textos `es`, `gl`, `en` | Claude: bloque `cost`. Gemini: bloques nuevos en `costTools` (`reports`, `rules`, `closing`, `banks`) |
| `package.json` (`test:unit`) | Los dos, solo para añadir su test al final |

Si hace falta tocar un archivo del otro, se hace lo mínimo y se anota en §6. Gemini puede conectar sus botones en `BudgetToolViews.tsx` y `QtoPanel.tsx`; si necesita algo en `App.tsx` o `BudgetPanel.tsx`, lo deja escrito en §6 para C3.

## 4. Contratos

- **Edición (C2).** `editBudget.ts`, en el dominio y sin estado: recibe un `Budget` y un cambio, y devuelve otro `Budget` sin tocar el primero. Los importes salen siempre de `budgetAmounts`. El store lo ofrece como `budgetStore.edit(…)`, con deshacer y rehacer.
- **`BudgetItem.id` es la ruta de códigos.** La usan los enlaces con tareas (`cost_links`), las certificaciones y la selección. Si un cambio renombra, mueve o borra, el editor devuelve también los ids viejos y los nuevos, y todo cambia en un solo paso de deshacer.
- **Un presupuesto editado es otro archivo.** Las pestañas se reconocen por la huella de los bytes (`docs/21` §6). C2 decide cómo se guarda lo editado sin romper eso ni perder certificaciones, y lo escribe aquí.
- **Bancos (G4).** Una función del dominio da los conceptos que hay que copiar de un presupuesto a otro (la partida, su descomposición y sus textos) y qué hacer si el código ya existe con otro precio. No cambia nada: lo inserta `budgetStore.edit`.
- **Reglas (G2).** Producen un `Budget` normal, con un GUID por línea, que se abre con `budgetStore.open` a partir de `writeBc3`, como en B4. Actualizar enseña antes qué va a cambiar.
- **Certificación cerrada (G3).** Campo opcional `closed` en `Certification`. Una cerrada no cambia por ningún camino: ni a mano, ni al proponer, ni al importar, ni desde otra pestaña.
- **Dinero.** Nadie escribe otro redondeo ni otro cálculo: `roundTo`, `lineValue`, `budgetAmounts`, `amountsOfQuantities`, `certifiedPem`. Lo escrito a mano, con `parseAmount`; en pantalla, con `costFormat.ts`.
- **Ventana propia (C1).** La ventana principal es la única que guarda y la única que tiene el modelo. La otra enseña y pide cambios. Está en `budgetBridge.ts`:
  - El panel no usa `budgetStore` directamente, sino `props.store` (`BudgetPanelStore`) y `props.tools`: así vale en los dos sitios. Lo que se añada al panel tiene que ir por ahí.
  - Un dato nuevo del panel va en `BudgetHostState` y se rellena en `collectBudget` (`App.tsx`). Un botón nuevo, en `BudgetRequest` y en `actOnBudget`. Lo que no cambia tiene que ser el mismo objeto, o se envía cada vez.
  - El presupuesto no viaja: viaja su archivo, y la ventana lo lee en su propio Worker. **Para C2:** lo editado no está en el archivo, así que la ventana necesitará también los cambios.
  - Cada petición lleva la clave del presupuesto al que se refiere. Si ya es otro, no se hace.
  - De una certificación viaja solo lo que cambia, para no deshacer lo que haya cambiado otra pestaña.

## 5. Una tarea está hecha cuando

- Tiene test propio, añadido a `test:unit`, con un caso por cada error de dinero o de datos posible.
- Pasan el typecheck, todos los tests unitarios y los de navegador que toca. Un test de navegador nuevo se añade a `test/e2e/run.mjs`.
- Funciona en español, gallego e inglés, con teclado y en una pantalla de 800×600.
- Está en un commit local, y aquí en §6 con su commit y lo que queda sin probar.
- Antes del commit se le han contado a Nick los errores y límites encontrados.

`desktop-check.mjs` cierra todas las ventanas abiertas de VisorGuBIMGal: hay que preguntar antes.

## 6. Estado, cambios de contrato y avisos

Formato: `fecha — id — commit — qué, y qué queda sin probar`.

- **2026-12-31 — C1 — el de este cambio** — Hecho.
  - Aviso en el panel 4D y en el planificador, también en su ventana, si el navegador no puede guardar el plan. Se quita cuando se guarda.
  - Presupuesto en su propia ventana. Transporte y conexión comunes con el planificador (`windowBridge.ts`, `windowLink.ts`). Al recargar el visor, las dos ventanas lo vuelven a encontrar.
  - Pulsar un elemento del modelo marca sus partidas en la tabla, en la ventana y bajo el modelo.
  - Escritorio: `?view=budget` se abre en una ventana de la aplicación; antes solo se admitía `?view=gantt` (`desktop/src/logic.rs`).
  - Tests: `t241`, `t242`; navegador: `budget-window-check` (`window`).
  - Sin probar: la ventana en la aplicación de escritorio (`desktop-check` cierra las ventanas abiertas) y dos pantallas reales.
  - Siguen fallando sin avisar al guardar: vistas, BCF, reglas de colisiones, conjuntos de selección, preferencias de pantalla y la escena 3D (esta, solo en la consola). Pendiente de lo que decida Nick.
