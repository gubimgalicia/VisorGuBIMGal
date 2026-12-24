---
trigger: always_on
---

Nunca hags push a gituhub sin mi consentimiento

## CI en rojo: parar, volver atrás y arreglar

Cuando trabajes con git y cualquier ejecución de CI falle (CI, Pages, Release Desktop o el CI del PR en `gubimgalicia/VisorGuBIMGal`):

1. **Para.** No sigas con el siguiente paso (merge, tag, release, actualizar el PR) mientras haya un fallo sin arreglar.
2. **Vuelve atrás** a la rama de trabajo y busca la causa en los registros del fallo.
3. **Arréglalo** en el código, las pruebas o el workflow. Volver a lanzar la ejecución hasta que salga en verde no cuenta como arreglo, aunque el fallo parezca de GitHub: si el workflow puede protegerse del fallo, se protege.
4. **Después** haz commit y push (con consentimiento, regla de arriba), espera a que todo el CI esté en verde y solo entonces haz merge, push de `main`, tag, release y actualización del PR.
5. Si un fallo aparece tras el merge en `main` (por ejemplo, Pages), se aplica lo mismo antes de dar el trabajo por terminado.
