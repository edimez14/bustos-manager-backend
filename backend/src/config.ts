import { publicOrigin } from "./seo/public-origin";

export function validateRuntimeConfig(env: NodeJS.ProcessEnv = process.env) {
  const value = env.BUSTOS_DATABASE_URL;
  let url: URL | undefined;
  if (value) {
    try {
      url = new URL(value);
    } catch {
      // Report the variable name only.
    }
  }

  if (
    !url ||
    !["postgres:", "postgresql:"].includes(url.protocol) ||
    url.username !== "bustos_cms_app" ||
    url.pathname !== "/bustos_cms" ||
    url.password.length < 16
  ) {
    throw new Error("Configuración inválida: BUSTOS_DATABASE_URL");
  }

  const environment = env.BUSTOS_SITE_ENV ?? "local";
  if (environment !== "local" && environment !== "staging" && environment !== "production") {
    throw new Error("Configuración inválida: BUSTOS_SITE_ENV");
  }
  if (environment === "staging" && (env.BUSTOS_STAGING_ACCESS_TOKEN?.trim().length ?? 0) < 32) {
    throw new Error("Configuración inválida: BUSTOS_STAGING_ACCESS_TOKEN");
  }
  if (environment === "production") {
    if (!env.BUSTOS_PUBLIC_ORIGIN || !publicOrigin(env.BUSTOS_PUBLIC_ORIGIN)) {
      throw new Error("Configuración inválida: BUSTOS_PUBLIC_ORIGIN");
    }
    if (!env.BUSTOS_ADMIN_ORIGIN || publicOrigin(env.BUSTOS_ADMIN_ORIGIN) !== env.BUSTOS_ADMIN_ORIGIN) {
      throw new Error("Configuración inválida: BUSTOS_ADMIN_ORIGIN");
    }
  }

  return { databaseUrl: url.toString() };
}

