import { BadRequestException } from "@nestjs/common";

const validPath = /^\/(?:[a-z0-9]+(?:-[a-z0-9]+)*(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)*)?$/;

export function publicationPath(path: unknown, locale?: string) {
  if (typeof path !== "string" || path.length > 200 || !validPath.test(path) ||
    /^\/(api|preview|robots|sitemap)(\/|$)/.test(path)) {
    throw new BadRequestException("Introduce una ruta válida, como /areas-de-practica/marcas");
  }
  const english = path === "/en" || path.startsWith("/en/");
  if (locale && english !== (locale === "en")) {
    throw new BadRequestException("La ruta debe corresponder al idioma del borrador");
  }
  return path;
}

export function publicationLocale(path: string) {
  return path === "/en" || path.startsWith("/en/") ? "en" : "es";
}
