CREATE UNIQUE INDEX "Content_active_site_settings_locale_key"
ON "Content" ("locale")
WHERE "kind" = 'SITE_SETTINGS' AND "archivedAt" IS NULL;
