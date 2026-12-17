import type { IncomingMessage, ServerResponse } from "node:http";

const reads = new Set(["GET", "HEAD", "OPTIONS"]);

export function adminOriginMiddleware(
  request: IncomingMessage,
  response: ServerResponse,
  next: () => void,
) {
  response.setHeader("X-Content-Type-Options", "nosniff");
  response.setHeader("Referrer-Policy", "no-referrer");
  response.setHeader("X-Frame-Options", "DENY");
  const path = (request.url ?? "").split("?")[0];
  if (path === "/api/admin" || path.startsWith("/api/admin/")) {
    response.setHeader("Cache-Control", "no-store");
    const origin = request.headers.origin;
    const trusted = new URL(process.env.BUSTOS_ADMIN_ORIGIN ?? "http://127.0.0.1:3410").origin;
    if ((origin !== undefined && origin !== trusted) || (!origin && !reads.has(request.method ?? ""))) {
      response.writeHead(403, { "Content-Type": "application/json; charset=utf-8" });
      response.end(JSON.stringify({ code: "ORIGIN_FORBIDDEN", message: "Origen no permitido" }));
      return;
    }
  }
  next();
}
