# 18. La sesión del visor: recargar sin perder nada

Al recargar la página, o al volver otro día, el visor abre los mismos modelos y queda como estaba.

## Qué se guarda y dónde

Todo queda en el equipo del usuario, en la base IndexedDB `visor-gubim-session`:

| Clave | Contenido |
|---|---|
| `file:<id del modelo>` | El IFC entero, como `File`. El navegador lo copia a su disco sin pasarlo por la memoria de la página |
| `scene` | Lista de modelos (orden, visibilidad, ajustes de georreferencia), referencia de la escena, cámara, aislar y ocultar, colores, corte, selección, mediciones, ejes LandXML y si el 4D está activo |
| `ui`, `views`, `bcf`, `clash`, `selectionSets`, `schedule4d` | Lo que ya se guardaba. `ui` añade el panel GIS, el minimapa, la herramienta abierta y el GIS 3D con sus capas |

En el escritorio no se copia el IFC: el shell guarda su ruta (`keepFile`) y da a la página un identificador con el que volver a abrirlo.

No se guardan los resultados que se recalculan (choques, comparación, QTO, IDS), la medición a medias ni el modo de caminar por una planta.

## Decisiones

- **Sin framework.** Las librerías de persistencia de Solid (`@solid-primitives/storage`, `@solid-hooks/persist`) guardan señales sueltas. Lo difícil aquí son los archivos grandes y el orden de restauración, y eso no lo resuelven. Se amplía la persistencia que ya había.
- **IndexedDB y no OPFS para los IFC.** Admite `File` en todos los navegadores, y cada escritura es una transacción: nunca queda un archivo a medias. OPFS sigue siendo la caché de geometría.
- **La referencia de la escena se guarda aparte.** Si se cerró el modelo que la fijó, los demás no se mueven (docs/17), y las vistas, las mediciones y el BCF siguen en su sitio.
- **Una sola pestaña guarda la escena**, con un Web Lock. Una segunda pestaña empieza vacía y no pisa a la primera.
- **Enlaces `?model=`.** Si la sesión guardada es de ese enlace, se restaura. Si no, se abre el modelo del enlace, y la sesión anterior se sustituye solo cuando el modelo se ha abierto. En el escritorio pasa lo mismo al abrir un `.ifc` con doble clic.
- **Si la pestaña muere al restaurar** (por ejemplo, sin memoria), la vez siguiente los modelos aparecen con «Reintentar» en lugar de abrirse solos.
- **Si no hay sitio**, el visor avisa de qué modelo no se podrá recuperar. Se pide `navigator.storage.persist()` para que el navegador no borre los datos cuando falte disco; puede negarse.

«Limpiar sesión», en «Acerca de», cierra los modelos y lo borra todo.

## Código y pruebas

`src/ui/stores/sceneSession.ts` guarda y restaura, `src/domain/session/persistedScene.ts` valida lo leído, `src/infrastructure/storage/sceneGuard.ts` lleva el turno entre pestañas y la marca de restauración, y `src/infrastructure/storage/sessionDb.ts` accede a la base. Pruebas: `test/t207-scene-session-test.mjs` y `test/e2e/session-check.mjs`.
