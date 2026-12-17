# Traducción local de borradores

En un equipo nuevo, desde manager/backend, ejecuta `bash translation/install.sh` con Python 3.12 y curl. El instalador descarga los modelos de Argos para español e inglés y verifica sus hashes. Los modelos y el entorno virtual quedan en var/translation. No se envían borradores a servicios externos.

El iniciador local habilita la sincronización al detectar el entorno. Para ejecutar Nest por separado, configura `BUSTOS_BILINGUAL=1` en el proceso de la API con los modelos instalados. Si falta el traductor con la función activada, un error de traducción cancela la escritura.

Al guardar, se vinculan las versiones por la ruta con y sin /en, por ajustes del sitio o por la asociación registrada en el borrador. Se traducen los textos editables modificados y se comparten los cambios de estructura e imágenes. Revisa la traducción antes de publicar. Si hay un borrador independiente con cambios, revisa ambas versiones antes de reintentar. La publicación vinculada comprueba las versiones dentro de una transacción. No se reemplazan en masa los contenidos anteriores ni se traducen automáticamente taxonomías o metadatos SEO independientes.

Para verificar con la base de demostración local tras compilar el backend, ejecuta desde manager/backend

```sh
BUSTOS_BILINGUAL=1 node --env-file=../.env --env-file=../.env.local-demo translation/verify.cjs
```

La prueba revierte la transacción al terminar.
