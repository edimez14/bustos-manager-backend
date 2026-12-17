import {articleBody} from "../posts/article-body";
import { Controller, Get, NotFoundException, Query } from "@nestjs/common";
import type { Prisma } from "@prisma/client";
import { PrismaService } from "../database/prisma.service";
import { visibleEditorialBlocks, type EditorialBlock } from "../content/block-registry";
import { publicationLocale, publicationPath } from "../publication/publication-path";
import { structuredData } from "../seo/structured-data";
import { publicOrigin } from "../seo/public-origin";
import { effectiveSeo, jsonObject } from "../seo/seo-metadata";
import { publishedRelated } from "./published-related";

export const publicContent = {
  id: true, locale: true, kind: true, publishedAt: true,
  importedFrom: { select: { manifest: true } },
  publishedRevision: {
    select: {
      id: true, sequence: true, title: true, blocks: true, metadata: true, createdAt: true,
      authors: { select: { snapshot: true } },
      taxonomies: { orderBy: { taxonomyId: "asc" }, select: { snapshot: true } },
      mediaUses: {
        where: { exposed: true },
        select: { location: true, mediaId: true, altOverride: true, decorative: true,
          media: { select: { width: true, height: true, variants: { orderBy: { width: "asc" }, select: { width: true } } } } },
      },
    },
  },
} as const satisfies Prisma.ContentSelect;

function wordPressPublicationDate(manifest: Prisma.JsonValue | undefined, latest: Date) {
  const { status, originalDate } = jsonObject(manifest);
  if (status !== "publish" || typeof originalDate !== "string" ||
    !/^[1-9][0-9]{3}-[0-9]{2}-[0-9]{2} [0-9]{2}:[0-9]{2}:[0-9]{2}$/.test(originalDate)) return undefined;
  const iso = originalDate.replace(" ", "T") + ".000Z";
  const date = new Date(iso);
  return Number.isFinite(date.getTime()) && date <= latest && date.toISOString() === iso ? date : undefined;
}

export async function toPublicDocument(tx: Prisma.TransactionClient, path: string,
  content: Prisma.ContentGetPayload<{ select: typeof publicContent }> | null | undefined,
) {
  const current = content?.publishedRevision;
  if (!content || !current) throw new NotFoundException("No se encontró una página publicada");
  const blocks = visibleEditorialBlocks(current.blocks as unknown as EditorialBlock[]);
  const related = await publishedRelated(tx, content.locale, blocks);
  const media = Object.fromEntries(current.mediaUses.map((use) => [
    use.location, {
      id: use.mediaId, width: use.media.width, height: use.media.height,
      widths: use.media.variants.map(({ width }) => width),
      alt: use.decorative ? "" : use.altOverride ?? "", url: `/api/v1/public/media/${use.mediaId}`,
    },
  ]));
  const article = content.kind === "ARTICLE";
  const publishedAt = content.publishedAt ?? current.createdAt;
  const originalPublishedAt = article ? wordPressPublicationDate(content.importedFrom?.manifest, publishedAt) : undefined;
  const hero = article ? blocks.find((block) => block.type === "hero") : undefined;
  const featuredImage = hero ? media[`block:${hero.id}:imageId`] : undefined;
  const origin = publicOrigin();
  const effective = effectiveSeo(current.title, blocks, current.metadata);
  const social = media["seo:open-graph"] ?? featuredImage;
  return {
    id: content.id, path, locale: content.locale,
    revision: { id: current.id, sequence: current.sequence, blocks:article?articleBody(blocks):blocks },
    metadata: {
      title: current.title, kind: content.kind, seo: {
        title: effective.title, description: effective.description,
        indexable: effective.indexable !== false,
        canonical: typeof effective.canonical === "string" ? effective.canonical : origin ? new URL(path, origin).href : path,
        openGraph: {
          title: typeof effective.ogTitle === "string" ? effective.ogTitle : effective.title,
          description: typeof effective.ogDescription === "string" ? effective.ogDescription : effective.description,
          ...(social && { image: social }),
        },
      },
      ...(related && { related }), media,
      ...(article && { taxonomies: current.taxonomies.map(({ snapshot }) => snapshot),
        authors: current.authors.map(({ snapshot }) => snapshot), publishedAt,
        ...(originalPublishedAt && { originalPublishedAt }) }),
      ...(featuredImage && { featuredImage }),
    },
  };
}

@Controller("api/v1/public")
export class PublishedDocumentController {
  constructor(private readonly db: PrismaService) {}

  @Get("document")
  async document(@Query("path") rawPath?: string) {
    const path = publicationPath(rawPath);
    return this.db.$transaction(async (tx) => {
      const route = await tx.route.findFirst({
        where: {
          path, locale: publicationLocale(path), redirectSource: null,
          content: { archivedAt: null, publishedRevisionId: { not: null } },
        },
        select: { content: { select: publicContent } },
      });
      const document = await toPublicDocument(tx, path, route?.content);
      const origin = publicOrigin();
      const graph = origin ? await structuredData(tx, document, origin) : undefined;
      if (!graph) return document;
      return { ...document, metadata: { ...document.metadata, structuredData: graph } };
    }, { isolationLevel: "RepeatableRead" });
  }
}
