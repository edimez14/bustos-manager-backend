# Bustos Manager · API

Backend NestJS con PostgreSQL y Prisma. Incluye el editor, la publicación de revisiones, la biblioteca de medios, la gestión bilingüe y los contratos JSON usados por el sitio.

## Desarrollo

Usa Node.js 24. Desde backend instala las dependencias con `npm ci`. Configura las variables de entorno según .env.example en la raíz, usando secretos propios y una base PostgreSQL vacía. Ejecuta `npx prisma generate` y `npx prisma migrate deploy` con el usuario de migraciones. Para ejecutar la aplicación usa una cuenta de servicio con los permisos necesarios.

Compila con `npm run build`. Ejecuta `npm start` y `npm run start:worker` en procesos independientes. La API usa el puerto 3411. Para generar el administrador inicial revisa las variables requeridas en src/database/seed.ts y ejecuta `npm run bootstrap:admin`. Las plantillas importadas y los datos de clientes no están incluidos.

Consulta [la configuración de traducción local](backend/translation/README.md). El contenedor base necesita los modelos y el entorno Python si habilitas la traducción.

El [panel de administración](https://github.com/edimez14/bustos-manager-frontend) se mantiene por separado. Para construir el contenedor desde la raíz ejecuta `docker build -f backend/Dockerfile .`.
