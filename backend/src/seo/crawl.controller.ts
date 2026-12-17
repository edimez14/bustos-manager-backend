import { Controller, Get, Header, ServiceUnavailableException } from "@nestjs/common";
import { PrismaService } from "../database/prisma.service";
import { jsonObject } from "./seo-metadata";
import { publicOrigin } from "./public-origin";

const entities: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };
function xml(value: string) {
  return value.replace(/[&<>"']/g, (character) => entities[character]);
}

@Controller()
export class CrawlController {
  constructor(private readonly db: PrismaService) {}

  @Get("sitemap.xml")
  @Header("Content-Type", "application/xml; charset=utf-8")
  @Header("Cache-Control", "no-store")
  async sitemap() {
    const origin = publicOrigin();
    if (!origin) throw new ServiceUnavailableException("El dominio público aún no está configurado");
    const routes = await this.db.route.findMany({
      where: { redirectSource: null, content: { archivedAt: null, publishedRevisionId: { not: null }, kind: { not: "SITE_SETTINGS" } } },
      orderBy: { path: "asc" },
      select: { path: true, content: { select: {
        publishedAt: true, publishedRevision: { select: { createdAt: true, metadata: true } },
      } } },
    });
    const entries = routes.flatMap(({ path, content }) => {
      if (!content?.publishedRevision) return [];
      const seo = jsonObject(jsonObject(content.publishedRevision.metadata).seo);
      const url = new URL(path, origin).href;
      if (seo.indexable === false || (typeof seo.canonical === "string" && seo.canonical !== url)) return [];
      const modified = (content.publishedAt ?? content.publishedRevision.createdAt).toISOString();
      return [`  <url><loc>${xml(url)}</loc><lastmod>${modified}</lastmod></url>`];
    });
    return ['<?xml version="1.0" encoding="UTF-8"?>',
      '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">', ...entries, "</urlset>", ""].join("\n");
  }

  @Get("robots.txt")
  @Header("Content-Type", "text/plain; charset=utf-8")
  @Header("Cache-Control", "no-cache")
  robots() {
    const origin = publicOrigin();
    if (process.env.BUSTOS_SITE_ENV !== "production" || !origin) return "User-agent: *\nDisallow: /\n";
    return `User-agent: *\nAllow: /\nDisallow: /api/\nDisallow: /preview\nSitemap: ${origin}/sitemap.xml\n`;
  }
}
