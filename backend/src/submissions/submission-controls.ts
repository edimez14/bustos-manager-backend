import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { isIP } from "node:net";
import { HttpStatus } from "@nestjs/common";
import type { PrismaService } from "../database/prisma.service";
import { submissionError } from "./submission-input";

export type ContactHeaders = { [key: string]: string | string[] | undefined };
const windowMs = 10 * 60_000;
const hash = (value: string) => createHash("sha256").update(value).digest();

export function contactSource(headers: ContactHeaders, ip: string | undefined) {
  const stage = process.env.BUSTOS_SITE_ENV;
  const token = process.env.BUSTOS_CONTACT_PROXY_TOKEN;
  const required = stage === "staging" || stage === "production" || !!token;
  if (!required) return { origin: "local", address: ip ?? "loopback" };

  const received = headers["x-bustos-contact-proxy"];
  const origin = headers["x-bustos-contact-source"];
  const claimed = headers["x-bustos-contact-client-ip"];
  if (!token || token.length < 32 || typeof received !== "string" || !timingSafeEqual(hash(received), hash(token)) ||
    typeof origin !== "string" || origin !== process.env.BUSTOS_CONTACT_FORM_ORIGIN ||
    typeof claimed !== "string" || !isIP(claimed)) {
    return submissionError(HttpStatus.FORBIDDEN, "CONTACT_PROXY_FORBIDDEN", "Usa el formulario del sitio");
  }
  const address = isIP(claimed) === 6 ? new URL(`http://[${claimed}]/`).hostname : claimed;
  return { origin, address };
}

export async function chargeContactQuota(db: PrismaService, origin: string, address: string, secret: string) {
  const offset = Math.floor(Date.now() / windowMs);
  const expiresAt = new Date((offset + 1) * windowMs);
  const rows = [{ value: `origin:${origin}`, max: 60 }, { value: `client:${origin}:${address}`, max: 5 }]
    .map(({ value, max }) => ({ key: createHmac("sha256", secret).update(`${offset}:${value}`).digest("hex"), max }))
    .sort((a, b) => a.key.localeCompare(b.key));
  const allowed = await db.$transaction(async (tx) => {
    let allowed = true;
    for (const { key, max } of rows) {
      const [bucket] = await tx.$queryRaw<{ count: number }[]>`
        INSERT INTO "SubmissionQuota" ("key","count","expiresAt") VALUES (${key},1,${expiresAt})
        ON CONFLICT ("key") DO UPDATE SET "count" = LEAST("SubmissionQuota"."count" + 1, ${max + 1})
        RETURNING "count"`;
      allowed = allowed && bucket.count <= max;
    }
    return allowed;
  });
  if (!allowed) submissionError(HttpStatus.TOO_MANY_REQUESTS, "CONTACT_QUOTA", "Espera unos minutos antes de enviar otra consulta");
}
