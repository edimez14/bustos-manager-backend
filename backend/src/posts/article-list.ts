import { BadRequestException } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import type { PrismaService } from "../database/prisma.service";
// código nuevo edizon
import { extractPreviewSnippet } from "../content/catalog.service";

export const articleStates = ["DRAFT", "SCHEDULED", "PUBLISHED"] as const;
type ArticleState = typeof articleStates[number];
type Filters = { locale?: string; text?: string; state?: ArticleState; author?: string; category?: string };

const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export function articleFilters(raw: Record<string, unknown>): Filters {
  const { q, state, author, category } = raw;
  if ((q !== undefined && (typeof q !== "string" || q.length > 120)) ||
    (state !== undefined && (typeof state !== "string" || !articleStates.includes(state as ArticleState))) ||
    (author !== undefined && (typeof author !== "string" || !uuid.test(author))) ||
    (category !== undefined && (typeof category !== "string" || !uuid.test(category)))) {
    throw new BadRequestException("Revisa los filtros de artículos");
  }
  return { locale:raw.locale==="en"||raw.locale==="es"?raw.locale:undefined, text: typeof q === "string" ? q.trim() : undefined, state: state as ArticleState | undefined,
    author: author as string | undefined, category: category as string | undefined };
}

export function articleList(db: PrismaService, requested: number, filters: Filters) {
  const pending = { revisions: { some: { publicationJobs: { some: { status: "PENDING" as const } } } } };
  const content: Prisma.ContentWhereInput = { kind: "ARTICLE", locale: filters.locale, archivedAt: null };
  if (filters.state === "SCHEDULED") Object.assign(content, pending);
  if (filters.state === "DRAFT") Object.assign(content, { publishedRevisionId: null, NOT: pending });
  if (filters.state === "PUBLISHED") Object.assign(content, { publishedRevisionId: { not: null }, NOT: pending });
  const size = 12;
  return db.$transaction(async (tx) => {
    // código nuevo edizon
    let authorCondition: Prisma.DraftWhereInput | undefined;
    if (filters.author) {
      const profile = await tx.content.findFirst({
        where: { id: filters.author, kind: "PROFILE" },
        select: {
          locale: true,
          routes: { where: { redirectSource: null }, take: 1, select: { path: true } },
        },
      });
      const profileSlug = profile?.routes[0]?.path?.split("/").filter(Boolean).pop();
      let importedIds: string[] = [];
      if (profile && profileSlug) {
        const pattern = `%#${profileSlug}%`;
        const matchedRows = await tx.$queryRaw<{ contentId: string }[]>`
          SELECT d."contentId"
          FROM "Draft" d
          JOIN "Content" c ON c.id = d."contentId"
          LEFT JOIN "Revision" r ON r.id = c."publishedRevisionId"
          WHERE c.kind = 'ARTICLE'
            AND c."archivedAt" IS NULL
            AND c.locale = ${profile.locale}
            AND d."authorId" IS NULL
            AND NOT EXISTS (SELECT 1 FROM "RevisionAuthor" ra WHERE ra."revisionId" = r.id)
            AND d.blocks::text ILIKE ${pattern}
        `;
        importedIds = matchedRows.map((row) => row.contentId);
      }
      authorCondition = {
        OR: [
          { authorId: filters.author },
          { content: { publishedRevision: { is: { authors: { some: { authorId: filters.author } } } } } },
          ...(importedIds.length ? [{ contentId: { in: importedIds } }] : []),
        ],
      };
    }
    const where: Prisma.DraftWhereInput = {
      content,
      ...(filters.text && { title: { contains: filters.text, mode: "insensitive" } }),
      ...(authorCondition ?? {}),
      ...(filters.category && { taxonomies: { some: { taxonomyId: filters.category, taxonomy: { kind: "CATEGORY" } } } }),
    };
    const total = await tx.draft.count({ where });
    const page = Math.min(requested, Math.max(1, Math.ceil(total / size)));
    const rows = await tx.draft.findMany({
      where, orderBy: [{ updatedAt: "desc" }, { contentId: "asc" }], skip: (page - 1) * size, take: size,
      select: {
        // código nuevo edizon
        contentId: true, title: true, updatedAt: true, lockVersion: true, blocks: true,
        pendingRoute: { select: { path: true } },
        mediaUses: { take: 1, select: { mediaId: true } },
        content: {
          select: { locale: true, publishedRevisionId: true,
            routes: { where: { redirectSource: null }, take: 1, select: { path: true } },
            revisions: { where: { publicationJobs: { some: { status: "PENDING" } } }, take: 1, select: { id: true } } },
        },
      },
    });
    const categories = await tx.taxonomy.findMany({
      where: { kind: "CATEGORY", drafts: { some: { draft: { content: { kind: "ARTICLE", archivedAt: null } } } } },
      orderBy: [{ name: "asc" }, { id: "asc" }], select: { id: true, name: true, locale: true },
    });
    const profiles = await tx.content.findMany({
      where: { kind: "PROFILE", OR: [
        { publishedRevisionId: { not: null }, archivedAt: null },
        { authoredDrafts: { some: { content: { kind: "ARTICLE", archivedAt: null } } } },
      ] },
      orderBy: [{ publishedRevision: { title: "asc" } }, { id: "asc" }],
      select: { id: true, locale: true, publishedRevision: { select: { title: true } }, draft: { select: { title: true } } },
    });
    const authors = profiles.map(({ id, locale, publishedRevision, draft }) => ({
      id, locale, name: publishedRevision?.title ?? draft?.title ?? "Perfil archivado",
    }));
    return {
      items: rows.map(({ blocks, pendingRoute, mediaUses, content: details, ...row }) => ({
        ...row,
        previewPath: details.routes[0]?.path ?? pendingRoute?.path ?? undefined,
        previewImageId: mediaUses[0]?.mediaId ?? undefined,
        previewSnippet: extractPreviewSnippet(blocks),
        content: { locale: details.locale },
        state: details.revisions.length ? "SCHEDULED" : details.publishedRevisionId ? "PUBLISHED" : "DRAFT",
      })),
      categories, authors, page, pageSize: size, total,
    };
  }, { isolationLevel: "RepeatableRead" });
}
