import { createHash, timingSafeEqual } from "node:crypto";
import type { NextFunction, Request, Response } from "express";

function digest(value: string) {
  return createHash("sha256").update(value).digest();
}

export function stagingMiddleware(request: Request, response: Response, next: NextFunction) {
  if (process.env.BUSTOS_SITE_ENV !== "staging") return next();
  response.setHeader("X-Robots-Tag", "noindex, nofollow");
  if (request.path !== "/sitemap.xml" && !/^\/api\/v1\/public(?:\/|$)/.test(request.path)) return next();
  response.setHeader("Cache-Control", "private, no-store");
  const token = process.env.BUSTOS_STAGING_ACCESS_TOKEN;
  const supplied = request.headers.authorization;
  if (!token || token.length < 32 || !supplied || !timingSafeEqual(digest(supplied), digest(`Bearer ${token}`))) {
    response.setHeader("WWW-Authenticate", 'Bearer realm="Bustos staging"');
    return response.status(401).json({ message: "Staging requiere autenticación" });
  }
  return next();
}
