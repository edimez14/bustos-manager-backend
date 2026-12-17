import type { IncomingMessage, ServerResponse } from "node:http";

const minuteMs = 60_000;
const windowMinutes = 5;
const errors = new Map<number, number>();

export function httpMetrics(request: IncomingMessage, response: ServerResponse, next: () => void) {
  if (!request.url?.startsWith("/health/")) {
    response.once("finish", () => {
      if (response.statusCode < 500) return;
      const now = Math.floor(Date.now() / minuteMs);
      for (const minute of errors.keys()) if (now - minute >= windowMinutes) errors.delete(minute);
      errors.set(now, (errors.get(now) ?? 0) + 1);
    });
  }
  next();
}

export function recentServerErrors() {
  const now = Math.floor(Date.now() / minuteMs);
  return [...errors].reduce((count, [minute, value]) => now - minute < windowMinutes ? count + value : count, 0);
}
