import { BadRequestException, Controller, Get, Query } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { publicContent, toPublicDocument } from "./published-document";

@Controller("api/v1/public/articles")
export class PublishedArticlesController {
  constructor(private readonly db: PrismaService) {}

  // código nuevo edizon
  @Get()
  list(
    @Query("page") rawPage?: string,
    @Query("category") category?: string,
    @Query("locale") language?: string,
    @Query("q") rawQuery?: string,
  ) {
    const page = rawPage === undefined ? 1 : Number(rawPage);
    const locale = language ?? "es";
    if (!Number.isSafeInteger(page) || page < 1 || page > 10000 || (locale !== "es" && locale !== "en") ||
      (category !== undefined && (typeof category !== "string" || category.length > 100 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(category))) ||
      (rawQuery !== undefined && (typeof rawQuery !== "string" || rawQuery.length > 120))) {
      throw new BadRequestException("Revisa la página, categoría e idioma solicitados");
    }
    const queryText = typeof rawQuery === "string" ? rawQuery.trim() : "";
    const pageSize = 10;
    return this.db.$transaction(async (tx) => {
      let queryMatchedIds: string[] | undefined;
      if (queryText) {
        const pattern = `%${queryText}%`;
        const matches = await tx.$queryRaw<{ id: string }[]>`
          SELECT c.id
          FROM "Content" c
          JOIN "Revision" r ON r.id = c."publishedRevisionId"
          WHERE c.kind = 'ARTICLE'
            AND c.locale = ${locale}
            AND c."archivedAt" IS NULL
            AND (r.title ILIKE ${pattern} OR r.metadata::text ILIKE ${pattern} OR r.blocks::text ILIKE ${pattern})
        `;
        queryMatchedIds = matches.map((row) => row.id);
      }
      const where: Prisma.RouteWhereInput = {
        locale, redirectSource: null,
        content: {
          kind: "ARTICLE", locale, archivedAt: null, publishedRevisionId: { not: null },
          ...(queryMatchedIds !== undefined && { id: { in: queryMatchedIds } }),
          ...(category && { publishedRevision: { taxonomies: { some: { AND: [
            { snapshot: { path: ["kind"], equals: "CATEGORY" } },
            { snapshot: { path: ["slug"], equals: category } },
          ] } } } }),
        },
      };
      const total = await tx.route.count({ where });
      const routes = await tx.route.findMany({
        where, skip: (page - 1) * pageSize, take: pageSize,
        orderBy: [{ content: { publishedAt: { sort: "desc", nulls: "last" } } }, { path: "asc" }],
        select: { path: true, content: { select: publicContent } },
      });
      const items = await Promise.all(routes.map(({ path, content }) => toPublicDocument(tx, path, content)));
      return { items, page, pageSize, total };
    }, { isolationLevel: "RepeatableRead" });
  }
}
