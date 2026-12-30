# 19. Capas GIS del visor 3D

La pestaña «Capas GIS» dibuja el terreno en 3D bajo el primer modelo visible con georreferencia. Tiene tres apartados:

| Apartado | Cuántas a la vez | Qué hay |
|---|---|---|
| Terreno | Una | MDT del IGN en España, Re:Earth Terrain en el resto del mundo |
| Mapas base | Una | Ortofotos y mapas nacionales; Sentinel-2, OpenStreetMap y OpenTopoMap en todo el mundo |
| Proveedores WMS | Las que se quieran, cada una con su opacidad | Catastro, zonas inundables, geología y territorio |

Solo se ofrecen las capas con datos donde está el modelo. Si no se elige nada, se usa la nacional y, si no la hay, la mundial. Cada capa tiene un botón con sus créditos y sus condiciones de uso.

## Dónde está cada cosa

- `src/domain/gis/gisCatalogue.ts`: la lista de capas, única fuente. Las zonas son contornos aproximados.
- `src/domain/gis/gisLayers.ts`: qué capas hay en un punto y qué imágenes cubren una tesela.
- `src/infrastructure/gis/groundTiles.ts`: descarga, guarda lo último descargado y funde las imágenes en una por tesela.
- `src/domain/gis/terrainStreamer.ts`: qué teselas pide la cámara. Al cambiar de capa, la tesela anterior sigue en pantalla hasta que llega la nueva.

## Añadir una capa

1. Comprobar que el servicio responde a un navegador (CORS), por `https` y sin clave, y que su licencia permite usarlo.
2. Añadirla al catálogo con su crédito y el enlace a sus condiciones.
3. Añadir el servidor a `connect-src` en `desktop/content-security-policy.txt`. `test/t208-gis-layers-test.mjs` falla si falta.

Si un WMS deja de dibujar a escalas grandes, `maxZoom` hace que las teselas finas usen un trozo de la última que sí dibuja.

## Decisiones

- **Catastro (España) se pide en una sola imagen** de los alrededores del modelo, porque sus condiciones prohíben las peticiones por teselas. En un modelo de varios kilómetros sale con poco detalle.
- **Sentinel-2 es el mosaico de 2016**: los posteriores no permiten uso comercial.
- **Una capa WMS que falla no detiene el terreno.** Tras cuatro fallos seguidos se deja de pedir, y el panel lo indica. Apagarla y encenderla lo intenta de nuevo.

## Fuentes descartadas (diciembre de 2026)

| Fuente | Motivo |
|---|---|
| Geología del IGME (España) | Errores del servidor, esperas agotadas o imágenes en blanco |
| Catastro de Italia, ISPRA | No permiten el acceso desde un navegador (CORS) |
| Catastro de Portugal (SNIC), inundaciones FEMA (EE. UU.) | No se pudo conectar |
| Catastros de Polonia, Estonia, Letonia y Luxemburgo; ortofotos de Luxemburgo y Eslovaquia; Xunta (IDEG); EGDI | No respondieron bien en las pruebas |
| Esri World Imagery | No son datos abiertos |

Para buscar fuentes se usaron el [catálogo de OpenStreetMap](https://github.com/osmlab/editor-layer-index) y el de [God's Eye View](https://github.com/bilawalsidhu/gods-eye-view).
