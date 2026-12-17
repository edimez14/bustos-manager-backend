import { createHmac, timingSafeEqual } from "node:crypto";

export type PreviewScope = { kind: "draft" | "revision"; id: string }
  | { kind: "snapshot"; id: string; origin: string };

const uuid = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/i;
const MAX_TTL_MS = 5 * 60 * 1000;

function hmac(payload: string) {
  const secret = process.env.BUSTOS_PREVIEW_SECRET;
  if (typeof secret !== "string" || Buffer.byteLength(secret) < 32) {
    throw new Error("Configuración inválida: BUSTOS_PREVIEW_SECRET");
  }
  return createHmac("sha256", secret).update(`bustos-preview-v1:${payload}`).digest();
}

export function createPreviewGrant(scope: PreviewScope, now = Date.now()) {
  const expiresAt = now + MAX_TTL_MS;
  const payload = Buffer.from(JSON.stringify({ ...scope, expiresAt })).toString("base64url");
  return { token: `${payload}.${hmac(payload).toString("base64url")}`, expiresAt: new Date(expiresAt) };
}

export function verifyPreviewGrant(token: string, now = Date.now()): PreviewScope | undefined {
  const match = /^([\w-]{1,700})\.([\w-]{43})$/.exec(token);
  if (!match) return;
  try {
    const [, body, signature] = match;
    const provided = Buffer.from(signature, "base64url");
    if (!timingSafeEqual(hmac(body), provided)) return;
    const value = JSON.parse(Buffer.from(body, "base64url").toString("utf8")) as PreviewScope & { expiresAt: number };
    if ((value.kind !== "draft" && value.kind !== "revision" && value.kind !== "snapshot") || typeof value.id !== "string" ||
      !uuid.test(value.id) || !Number.isSafeInteger(value.expiresAt) ||
      value.expiresAt <= now || value.expiresAt - now > MAX_TTL_MS) return;
    if (value.kind === "snapshot") {
      return typeof value.origin === "string" ? { kind: "snapshot", id: value.id, origin: value.origin } : undefined;
    }
    return { kind: value.kind, id: value.id };
  } catch {
    return;
  }
}
