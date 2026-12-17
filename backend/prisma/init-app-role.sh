#!/bin/sh
set -eu

psql --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" --set=ON_ERROR_STOP=1 <<'SQL'
\getenv app_password BUSTOS_DB_APP_PASSWORD
CREATE ROLE bustos_cms_app LOGIN PASSWORD :'app_password';
GRANT CONNECT ON DATABASE bustos_cms TO bustos_cms_app;
GRANT USAGE ON SCHEMA public TO bustos_cms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT SELECT, INSERT, UPDATE, DELETE ON TABLES TO bustos_cms_app;
ALTER DEFAULT PRIVILEGES IN SCHEMA public GRANT USAGE, SELECT ON SEQUENCES TO bustos_cms_app;
SQL
