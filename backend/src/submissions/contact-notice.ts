import type { PrismaClient } from "@prisma/client";
import { publicationPath } from "../publication/publication-path";

export async function publishedContactNotice(db: Pick<PrismaClient, "route">, locale: "es" | "en") {
  const noticeVersion = process.env.BUSTOS_CONTACT_NOTICE_VERSION;
  const secret = process.env.BUSTOS_CONTACT_FINGERPRINT_SECRET;
  const value = locale === "en" ? process.env.BUSTOS_CONTACT_NOTICE_PATH_EN : process.env.BUSTOS_CONTACT_NOTICE_PATH;
  if (!noticeVersion || !secret || secret.length < 32 || !value) return null;
  const stage = process.env.BUSTOS_SITE_ENV;
  if (stage === "production" || stage === "staging") {
    const proxyToken = process.env.BUSTOS_CONTACT_PROXY_TOKEN;
    const origin = process.env.BUSTOS_CONTACT_FORM_ORIGIN;
    if (!proxyToken || proxyToken.length < 32 || !origin) return null;
    const parsed = URL.parse(origin);
    if (!parsed || parsed.protocol !== "https:" || parsed.origin !== origin) return null;
  }

  let path: string;
  try {
    path = publicationPath(value, locale);
  } catch {
    return null;
  }
  const current = await db.route.findFirst({
    where: { locale, path, redirectSource: null, content: { kind: "PAGE", archivedAt: null, publishedRevisionId: { not: null } } },
    select: { id: true },
  });
  return current ? { path, noticeVersion } : null;
}
