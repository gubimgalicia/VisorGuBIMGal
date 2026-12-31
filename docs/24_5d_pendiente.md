# 5D: funciones pendientes

Pedido por Nick el 2026-12-31. Se harán todas en algún momento. Lo que ya está hecho se explica en [`21`](./21_bc3_5d.md) y [`23`](./23_5d_completo.md).

- El orden es una propuesta: primero lo que se apoya en lo que ya hay.
- «Depende de» es lo que conviene tener antes.
- Una función se marca al cumplir `docs/23` §5 (tests, tres idiomas, teclado, 800×600). Al lado se escribe su commit.

## A. Trabajo diario con el presupuesto

- [ ] **A1. Comparar dos presupuestos**: partidas nuevas, quitadas y cambiadas, con la diferencia de medición, precio e importe, por capítulos y en total. *Ya hay:* comparación de precios con un banco.
- [ ] **A2. Comparar ofertas** de varios contratistas con el presupuesto base: tabla por partidas, avisos de lo que cada uno ha cambiado, y elegir una. *Depende de:* A1.
- [ ] **A3. Coste junto al precio de venta**: precio de coste por partida, coeficiente K y margen, por capítulo y en total. *Base de todo el bloque B.*
- [ ] **A4. Certificar por líneas de medición**, también eligiendo elementos en 3D. *Ya hay:* un GUID en las líneas medidas del modelo; hoy se certifica una cantidad por partida.
- [ ] **A5. Importar un presupuesto de una hoja de cálculo** (`.xlsx` y `.csv`), diciendo qué es cada columna y con vista previa. *Ya hay:* lector de `.xlsx`.
- [ ] **A6. Plantillas de informes**: logotipo, cabecera, pie, columnas y textos propios, que se guardan y se comparten. *Ya hay:* ocho informes en PDF.
- [ ] **A7. Imágenes y archivos en las partidas**, y que salgan en los informes. En BC3 van aparte del archivo.
- [ ] **A8. Varios precios por concepto** (zonas, fechas o proveedores): elegir cuál vale y editarlos todos. *Ya hay:* se leen todos, y solo se edita el primero.
- [ ] **A9. Precios paramétricos**: elegir opciones y obtener la partida ya hecha. *Hoy* sus registros se conservan sin interpretar.
- [ ] **A10. Medir sobre planos** DXF, DWG, PDF o imagen: longitudes, áreas y recuentos que pasan a líneas de medición.
- [ ] **A11. Cambiar los decimales** del presupuesto, viendo antes cuánto cambia el total.
- [ ] **A12. Revisión de precios** con fórmulas e índices oficiales, aplicada a las certificaciones.

## B. Control de costes durante la obra

- [ ] **B1. Órdenes de cambio**: lista propia, con su estado, sus partidas y lo que suponen en el total.
- [ ] **B2. Proveedores y solicitudes de precios** por materiales o trabajos, con comparativo. *Depende de:* A2 y A3.
- [ ] **B3. Contratos y pedidos**, a partir de la oferta elegida. *Depende de:* B2.
- [ ] **B4. Albaranes y facturas** recibidas y emitidas, comprobadas contra lo pedido. *Depende de:* B3.
- [ ] **B5. Coste real y beneficio por partida**: lo gastado, lo previsto al terminar y las desviaciones. *Depende de:* A3 y B4. *Ya hay:* coste real por tarea y previsión final.
- [ ] **B6. Flujo de caja**: cobros y pagos con sus vencimientos y retenciones. *Depende de:* B4. *Ya hay:* curva S.
- [ ] **B7. Exportar a contabilidad**: facturas y asientos. *Depende de:* B4.

## C. Documentos del proyecto y otros módulos

- [ ] **C1. Pliego de condiciones** a partir de los textos de las partidas, los capítulos y los bancos.
- [ ] **C2. Gestión de residuos**: cantidades por tipo de residuo y su estudio.
- [ ] **C3. Huella de carbono** y otros impactos por partida, capítulo y elemento del modelo. *Necesita:* una fuente de datos ambientales que se pueda usar.
- [ ] **C4. Control de calidad**: plan de ensayos, resultados y seguimiento. *Ya hay:* incidencias BCF.
- [ ] **C5. Estudio de seguridad y salud**, con su presupuesto y sus documentos.
- [ ] **C6. Manual de uso y mantenimiento**, con un plan enlazado a los elementos del modelo.
- [ ] **C7. Varios usuarios a la vez**, con permisos e historial. *Necesita:* un servidor, que hoy el visor no tiene: hay que decidirlo antes.
- [ ] **C8. Asistente con IA** para consultar y cambiar el presupuesto. *Necesita:* decidir qué datos pueden salir del equipo.

## Orden propuesto

1. A1, A3, A4, A5 y A6.
2. A2, A7, A8, A11 y B1.
3. B2 a B7, en ese orden.
4. A9, A10, A12 y C1.
5. El resto de C. C7 y C8 necesitan antes una decisión de Nick.
