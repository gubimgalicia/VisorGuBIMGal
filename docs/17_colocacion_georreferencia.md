# Colocación de cada modelo por su georreferencia

**Estado:** aprobado e implementado (2026-12-29).
**Decidido por el responsable del proyecto:** colocar en el kernel, de forma automática y con un interruptor por modelo; pedir el sistema de coordenadas y la altura cuando el archivo no los da; conservar el código y las funciones del DXF de choques.

---

## 1. Problema

La vista 3D superponía los modelos como si compartieran origen, aunque cada `IfcMapConversion` fuese distinta. Otras partes del visor sí aplicaban `localToMap`, así que se contradecían:

| Aplica `localToMap` | No lo aplica |
|---|---|
| Mapa 2D (`gisProjection.ts`) | Vista 3D, medidas, secciones |
| Alzado desarrollado (`developedElevationFrame`) | Plantas y secciones en marco `project` |
| Exportación DXF de choques (`relativeModelTransform`) | Detección de choques (`detectClashes`, `detectSweptCollisions`) |

Consecuencias:

- La detección puede dar choques falsos u omitir reales, y el DXF los dibuja con otra colocación.
- Al reimportar un DXF, `plan_edits` aplica el desplazamiento en los ejes de la sección. Si el elemento es de otro modelo, girado respecto al de la sección, se escribe en una dirección equivocada. Leído en el código, no reproducido.
- Los ejes del DXF iban con 6 decimales. Con geometría en UTM y una sección oblicua, un redoblado se escribía a unos 2 m de su sitio (reproducido con una prueba).
- El terreno solo encaja con el primer modelo georreferenciado.

**Caso de referencia.** `ifc4x3-infra-road.ifc` e `ifc4x3-building-structural.ifc` (buildingSMART, `EPSG:32760`) son de la misma obra. En coordenadas propias, la caja del edificio empieza en z = −1,30 m. En las de la carretera, su origen cae en (2,12; 32,08; 1,30), girado 60°, y su base queda en z = 0,00.

**Cómo llega la georreferencia en archivos reales**

| Caso | Ejemplo | Qué se hace |
|---|---|---|
| `IfcMapConversion` con origen local | Exportación con punto base | Se coloca |
| UTM en la geometría y conversión a cero | El mismo edificio, exportado con coordenadas compartidas | Se coloca: ambas exportaciones coinciden al milímetro |
| UTM en la geometría, sin sistema de coordenadas | IFC2X3 de Revit | Se pide el sistema en la ficha |
| Conversión sin altura, que solo está en `IfcSite.RefElevation` | Modelo a 600 m que quedaría a cota 0 | Se ofrece usarla |

## 2. Objetivos y límites

**Objetivos**

1. Todos los modelos con el mismo CRS aparecen en su posición relativa real en todas las funciones.
2. Con un solo modelo, o con georreferencias iguales, los resultados no cambian.
3. El IFC que se descarga tras importar un DXF conserva sus coordenadas originales.

**Fuera de alcance**

- Mover modelos a mano.
- Convertir entre CRS distintos (por ejemplo, `EPSG:25829` y `EPSG:25830`).
- Colocar por `trueNorth` o por la latitud y longitud de `IfcSite`: suelen ser aproximadas o las de por defecto del programa.
- Otras formas de georreferenciar: `ePset_MapConversion` (IFC2X3) y `WorldCoordinateSystem` no se leen.

**Lo que haría que fuese un fracaso:** un IFC parcheado con coordenadas de escena, o dos funciones que vuelvan a situar el mismo modelo en sitios distintos.

## 3. Alternativas

| Opción | Ventaja | Inconveniente |
|---|---|---|
| A. Matriz por modelo en el renderizador | Cambio inmediato, sin recargar | Medidas, cortes, choques, planos, cajas y exportaciones necesitan su propia corrección, en dos renderizadores |
| **B. Colocar en el kernel (elegida)** | Toda la geometría sale ya colocada | Cambiar la colocación recarga el modelo; la caché debe distinguirla |
| C. Colocación manual | Sirve sin georreferencia | No resuelve los choques ni los planos |

## 4. Conceptos

- **Coordenadas propias:** las de modelo que hoy define `docs/05`, sección 2.
- **Referencia de la escena** `F`: el `localToMap` y el CRS del primer modelo que se abre con `localToMap`.
- **Coordenadas de escena:** las propias del modelo de referencia. Sustituyen a «coordenadas absolutas de modelo» en todo lo que sale del kernel.
- **Colocación** `P = F⁻¹ · L`, con `L` el `localToMap` propio. Lleva coordenadas propias a escena.

De la definición sale `F · P = L`: **en coordenadas de escena, todos los modelos colocados comparten el mismo `localToMap`, que es `F`**. Si `ModelRecord.coordinateReference.localToMap` pasa a ser `F`, el terreno, el mapa, los alzados y los ejes LandXML quedan bien sin cambiar su código.

## 5. Reglas

### 5.1 Qué se hace con cada modelo

| Caso | Colocación | `localToMap` efectivo | Aviso en la ficha |
|---|---|---|---|
| Primer modelo con `localToMap` | Ninguna; fija `F` | `F` | — |
| Mismo CRS y `L` igual a `F` | Ninguna | `F` | — |
| Mismo CRS y `L` distinta | `P` | `F` | Interruptor «Colocar por su georreferencia» |
| Interruptor desactivado | Ninguna | `F`, o ninguno si no hay | Interruptor |
| Sin `localToMap` | Ninguna | Ninguno | «Sin georreferencia: puede no coincidir con los demás», solo si hay `F` |
| Otro CRS | Ninguna | `L` | «Otro sistema de coordenadas (…): no se ha colocado» |
| Escala relativa fuera de tolerancia | Ninguna | `L` | «Escala de la georreferencia incoherente: no se ha colocado» |

- Con el interruptor desactivado, el modelo comparte origen con el de referencia. Por eso su `localToMap` efectivo es `F` y también cambia su posición en el mapa 2D. Es lo coherente cuando la georreferencia propia es la errónea.
- **Mismo CRS:** `sameCrs`, y un `verticalDatum` solo lo impide si ambos lo declaran y difieren. La función es la misma que usa el marco `map` de los planos (`docs/05`, sección 5).
- **Escala relativa:** la longitud de cada columna de la parte 3×3 de `P` debe estar entre 0,999 y 1,001. Admite factores de cuadrícula UTM y descarta errores de unidades. Dentro del margen se aplica tal cual, de modo que las medidas de ese modelo cambian como mucho un 0,1 %.
- Una matriz que no se pueda invertir cuenta como si no hubiera `localToMap`.

**Sistema de coordenadas que falta.** Si el archivo no declara un código EPSG y el centro del modelo cae en el rango UTM de la península (E 100.000–900.000, N 3.900.000–4.900.000), la ficha pide elegir `EPSG:25829` o `EPSG:25830`, los dos de la península que más se usan. El elegido se guarda con `source: 'user-defined'` y `confidence: 'user-supplied'`. Nunca sustituye a uno declarado.

**Altura que falta.** Si `OrthogonalHeight` es 0 e `IfcSite.RefElevation` no, se ofrece sumarla a `L`. Solo cuando la base del modelo está más cerca de 0 que de esa altura: si no, el modelo ya está dibujado a su cota.

Lo elegido vale para la sesión y se conserva al recargar el modelo.

### 5.2 Vida de la referencia

- Se fija de forma síncrona en cuanto `openModel` devuelve el resumen, antes de cualquier otro `await`: dos cargas simultáneas no pueden fijar dos.
- Se mantiene aunque se retire el modelo que la fijó; si no, los demás saltarían.
- Se borra cuando no queda ningún modelo que la use, incluida la carga fallida del único que había.
- Recargar un modelo (reintento o IFC parcheado) recalcula `P` con la misma `F` y conserva sus ajustes.
- Si cambia un ajuste del modelo de referencia, se recargan todos los colocados. Al desactivar su interruptor, la referencia pasa a ser la del siguiente modelo.

## 6. Kernel

### 6.1 Punto único

`ModelEvaluator` guarda `site: Option<DMat4>`, sin valor por defecto. Se aplica en dos sitios de `crates/ifc-geometry/src/model.rs`:

- `product_meshes`: `site * placement`, también cuando el producto no tiene `ObjectPlacement`.
- `placement_origin`: `site * origin`, del que sale el nivel de las plantas.

`placement_world` **no** lo aplica: lo usa el parcheador STEP y debe seguir en coordenadas propias. La recursión y la caché de `placement` tampoco cambian.

`EvalTemplate` copia `site`, o los evaluadores paralelos de escritorio (`fork`) producirían geometría sin colocar.

### 6.2 `LoadedModel`

- `set_placement(&mut self, [f64; 16])` rechaza valores no finitos, determinante no positivo y última fila distinta de `(0, 0, 0, 1)`. Descarta `stream`, `drawing` y `query`.
- Un único método privado crea los evaluadores con `site` y sustituye a las cinco llamadas a `ModelEvaluator::new` de `loaded.rs`.
- `apply_clash_dxf` crea su propio evaluador sin `site`, como hoy.
- `summary_json` conserva la georreferencia y los ejes en coordenadas propias.

### 6.3 Contrato

`KernelPort` gana un método obligatorio, que se llama entre `openModel` y `streamGeometry`:

```ts
/** Column-major 4x4, own model metres to scene metres; null leaves it as it is. Before streamGeometry. */
placeModel(modelId: ModelId, placement: readonly number[] | null, reference: CoordinateReference): Promise<void>;
```

`reference` es la efectiva; el adaptador la guarda en `references`, que usan los planos. Se llama siempre, con `null` si no hay que mover el modelo.

- **Web:** operación `place` en `protocol.ts` y `kernel.worker.ts`; `Model.setPlacement` en `wasm-api`.
- **Escritorio:** orden equivalente en `kernel_bridge.rs` y `kernel_runtime.rs`.

### 6.4 Caché de geometría

El contenido depende de `P`, así que la caché también. Al recibir una colocación, el Worker:

1. Cierra la repetición en curso **sin borrarla**: sigue sirviendo para el modelo sin colocar.
2. Busca otra vez con la clave `sha256(clave ‖ P)` y el archivo `sha256(archivo ‖ P)`, con `P` como 16 `f64` *little-endian*. La identidad del kernel no cambia, porque la limpieza borra las cachés de otros kernels.
3. Si no hay caché, abre el modelo y la escribe según la regla `seenBefore`.

La escritura empieza con el primer flujo de geometría, no en `openModel`: así nunca se empieza una que luego haya que descartar.

`P` no se redondea: un `P` distinto en el último bit solo provoca un fallo de caché, nunca geometría equivocada. Escritorio hace lo mismo en `kernel_runtime.rs`. Un modelo usado con varias referencias ocupa varias entradas; el límite de 2 GiB no cambia.

## 7. Aplicación

- **`src/domain/coordinates/scenePlacement.ts`** (nuevo, puro): decide el caso de la tabla 5.1 y devuelve `{ status, placement, reference, ownReference }`. Una colocación cuenta como nula por debajo de 1e-6 m en la traslación y 1e-9 en el resto, porque invertir coordenadas UTM deja unos 1e-9 m.
- **`modelsStore`:** guarda la referencia de los modelos que comparten escena. `ModelRecord.georeference` lleva los ajustes del usuario y lo que se muestra en la ficha.
- **`App.loadIfcFile`:** tras `openModel`, calcula la colocación, llama a `placeModel` y sigue como hoy. `ModelRecord.coordinateReference` es la efectiva.
- **Ejes del IFC:** los ejes llegan en coordenadas propias. `registerIfcAlignments` recibe `ownReference`, que es `L` si el modelo está colocado y `F` si el interruptor está desactivado. Con la efectiva, un modelo colocado tendría mal sus ejes.
- **Chincheta del mapa:** está en el origen propio o, si cae fuera del modelo, en el punto de su caja más cercano. Con UTM en la geometría, el origen queda a miles de kilómetros.
- **Interruptor:** recarga el modelo desde su fuente (`modelsStore.getSource`) y borra las medidas y los choques, que se tomaron en la posición anterior. Los otros dos ajustes, igual.
- **Terreno:** encaja con todos los modelos colocados, y se vuelve a cargar si cambia la referencia.
- **Textos** en `es`, `gl` y `en`.

### Código que se conserva

`relativeModelTransform`, `transformSlabQueryToSource` y el parámetro `transform` de `clash-slab-chunk` siguen como estaban. Con todos los modelos en escena, sus referencias coinciden y no mueven nada.

## 8. DXF de choques, de ida y vuelta

Es la parte con riesgo de dañar datos. El DXF se dibuja en coordenadas de escena, puede importarse en otra sesión con otra referencia y cada edición se escribe en un IFC con coordenadas propias.

**Exportación.** Si algún modelo con elementos en la sección está colocado, el DXF cambia en dos cosas:

1. La cabecera se llama `GUBIM_META3` en vez de `GUBIM_META`, con los mismos campos.
2. Lleva los registros de **cada** modelo con elementos A en la sección, también los no colocados, con su `P` en precisión completa, uno por columna:

```text
GUBIM_PLACE model=<id de sesión> col=<0..3> v=<x>,<y>,<z>
```

El `id` es el de `GUBIM_ORIG model=`. Si ningún modelo está colocado, el DXF solo cambia en que los ejes de una sección oblicua van en precisión completa.

El cambio de nombre protege los datos: el lector actual no comprueba la versión, pero falla si no encuentra `GUBIM_META`. Así, un visor anterior rechaza el archivo en vez de escribir coordenadas equivocadas.

**Importación.** Para cada edición se busca el `GUBIM_PLACE` de su propietario, que es el `model=` de `GUBIM_ORIG`. Se usa la `P` del archivo, nunca la de la sesión.

- `MOVE`: el desplazamiento de mundo se multiplica por la parte 3×3 de `P⁻¹`.
- Redoblado: cada punto se multiplica por `P⁻¹`.
- La conversión se hace antes de restar o sumar notas anteriores. Las notas `GUBIM_F5 w=` siguen en coordenadas propias del IFC, así que las ya escritas valen.
- `delta3d` y `points3d` del informe se dan en coordenadas propias, las que se escriben en el IFC.
- En un archivo `GUBIM_META3`, una edición sin propietario, sin registro o con un registro incompleto o no invertible se rechaza con `invalid-placement`. Nunca se supone la identidad.
- En un archivo `GUBIM_META`, `P` es la identidad y todo sigue como hoy, con una excepción: si el modelo está colocado en esta sesión y el elemento no es del modelo de la sección, la edición se rechaza con `invalid-placement`. Es el caso del apartado 1 que hoy escribe en una dirección equivocada; basta con volver a exportar el DXF.

## 9. Limitaciones aceptadas

- **Vistas guardadas, BCF y equipos del 4D** guardan posiciones en coordenadas de escena. Con varios modelos de distinto origen, cargar primero otro modelo cambia la referencia y esas posiciones dejan de coincidir. Para evitarlo hay que cargar primero el mismo modelo. Con un solo modelo no ocurre.
- BCF no indica a qué modelo pertenecen sus coordenadas, así que otro programa puede situar un punto de vista de varios modelos en otro lugar.
- La exportación GLB sale en coordenadas de escena.

## 10. Pruebas

| Nivel | Qué demuestra |
|---|---|
| Rust, `ifc-geometry` | Con `site`: malla, nivel de planta y producto sin `ObjectPlacement` colocados; `placement_world` sin cambios; `fork` igual que el evaluador original |
| Rust, `kernel-core` | Los lotes colocados, con y sin instancias, equivalen a `P` por los originales, con 1 mm de margen |
| Rust, ida y vuelta | Un `MOVE` y un redoblado en un modelo girado 60° dejan el IFC con los mismos valores que la edición equivalente sin colocar; registro dañado o ausente rechazado; DXF antiguo de un solo modelo sin cambios; el lector anterior rechaza `GUBIM_META3` |
| Unitarias | Cada fila de la tabla 5.1, cargas simultáneas, vida de la referencia, ejes del IFC con y sin interruptor |
| Escritorio, Rust | Sin colocar, colocado y otra vez sin colocar: la caché nunca se mezcla |
| Navegador, WebGL2 y WebGPU | `test/e2e/placement-check.mjs`, con carretera y edificio: sitio del edificio según los IFC, base a 0,00 m, registro en el DXF, caché, interruptor y cambio de referencia |
