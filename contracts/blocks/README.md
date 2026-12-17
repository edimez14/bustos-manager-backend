# Registro editorial v1

El documento [registry.v1.json](registry.v1.json) es la referencia para los tipos y variantes que el gestor puede ofrecer. `data` contiene los campos del bloque. La envoltura editorial requiere `id`, `type`, `variant`, `version` y `data`. `anchor` reserva una ubicación semántica opcional y `visible` permite ocultar un bloque compatible. Los bloques de cabecera deben ir primero y se mantienen visibles.

`routeCoverage` asigna familias de bloque a las rutas observadas y `knownAnchors` protege sus identificadores. Las rutas de firma, contacto, privacidad, áreas y blog de índice y la página de preguntas pertenecen a `PAGE`. El detalle de área y el detalle de artículo usan `PRACTICE_AREA` y `ARTICLE`. Los perfiles y las preguntas pueden ser entradas referenciadas. La navegación y los datos globales usan `SITE_SETTINGS`.

## Brechas de integración registradas

- Renderizado de mapa, formulario y video embebido en la landing: confirmar contrato y tratamiento público en T-08.01 a T-08.05. El registro ofrece datos y enlaces, nunca código incrustado editable.
- Corpus y rutas en inglés: inventario de idioma pendiente en T-00.04.
- Texto jurídico de privacidad y aviso de formulario: validación del cliente pendiente en T-00.05.
- Conservación de enlaces heredados y anclas: verificar en migración con T-10.04 y T-14.01.
